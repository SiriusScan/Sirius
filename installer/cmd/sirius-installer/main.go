package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/SiriusScan/sirius-installer/internal/config"
	"github.com/SiriusScan/sirius-installer/internal/prompt"
)

type cliOptions struct {
	TemplatePath     string
	OutputPath       string
	Force            bool
	NonInteractive   bool
	Quiet            bool
	PrintSecrets     bool
	NoPrintSecrets   bool
	AdminPassword    string
	NextAuthURL      string
	SiriusAPIURL     string
	NextPublicAPIURL string
	CORSOrigins      string
}

type grpcTLSResult struct {
	Generated      bool
	External       bool
	CertPath       string
	KeyPath        string
	NeedsGroupNote bool
}

func main() {
	opts := parseFlags()
	if err := run(opts); err != nil {
		fmt.Fprintf(os.Stderr, "sirius-installer error: %v\n", err)
		os.Exit(1)
	}
}

func parseFlags() cliOptions {
	var opts cliOptions
	flag.StringVar(&opts.TemplatePath, "template", ".env.production.example", "path to .env template")
	flag.StringVar(&opts.OutputPath, "output", ".env", "path to generated .env output")
	flag.BoolVar(&opts.Force, "force", false, "regenerate required secrets even when already set")
	flag.BoolVar(&opts.NonInteractive, "non-interactive", false, "disable prompts and use generated/default values")
	flag.BoolVar(&opts.Quiet, "quiet", false, "minimize output")
	flag.BoolVar(&opts.PrintSecrets, "print-secrets", true, "print generated secrets to stdout")
	flag.BoolVar(&opts.NoPrintSecrets, "no-print-secrets", false, "never print generated secrets")
	flag.StringVar(&opts.AdminPassword, "admin-password", "", "explicit initial admin password")
	flag.StringVar(&opts.NextAuthURL, "nextauth-url", "", "override NEXTAUTH_URL")
	flag.StringVar(&opts.SiriusAPIURL, "sirius-api-url", "", "override SIRIUS_API_URL")
	flag.StringVar(&opts.NextPublicAPIURL, "next-public-sirius-api-url", "", "override NEXT_PUBLIC_SIRIUS_API_URL")
	flag.StringVar(&opts.CORSOrigins, "cors-origins", "", "override CORS_ALLOWED_ORIGINS")
	flag.Parse()
	return opts
}

func run(opts cliOptions) error {
	if opts.NoPrintSecrets {
		opts.PrintSecrets = false
	}

	templateFile, err := loadOrEmpty(opts.TemplatePath, false)
	if err != nil {
		return fmt.Errorf("failed to read template file %q: %w", opts.TemplatePath, err)
	}

	outputFile, err := loadOrEmpty(opts.OutputPath, true)
	if err != nil {
		return fmt.Errorf("failed to read output file %q: %w", opts.OutputPath, err)
	}

	cfgOpts := config.Options{
		Force:             opts.Force,
		NonInteractive:    opts.NonInteractive,
		AdminPassword:     opts.AdminPassword,
		NextAuthURL:       opts.NextAuthURL,
		SiriusAPIURL:      opts.SiriusAPIURL,
		NextPublicAPIURL:  opts.NextPublicAPIURL,
		CORSAllowedOrigin: opts.CORSOrigins,
	}

	if !opts.NonInteractive {
		cfgOpts, err = gatherInteractive(os.Stdin, cfgOpts, outputFile.Values, templateFile.Values)
		if err != nil {
			return err
		}
	}

	merged := config.Merge(templateFile.Values, outputFile.Values, cfgOpts)
	finalVals, generated, err := config.EnsureRequired(merged, cfgOpts)
	if err != nil {
		return err
	}

	apiKey, wasGenerated, err := resolveInternalAPIKey(opts.OutputPath, finalVals["SIRIUS_API_KEY"], opts.Force)
	if err != nil {
		return err
	}
	if wasGenerated {
		generated["SIRIUS_API_KEY"] = apiKey
	}
	delete(finalVals, "SIRIUS_API_KEY")

	rendered := config.Render(templateFile, finalVals)
	if err := writeSecure(opts.OutputPath, rendered); err != nil {
		return err
	}

	needsGroupNote, err := writeSiriusAPISecretFile(opts.OutputPath, apiKey)
	if err != nil {
		return fmt.Errorf("write internal API secret file: %w", err)
	}
	if err := verifySiriusAPISecretFile(opts.OutputPath, apiKey); err != nil {
		return fmt.Errorf("verify internal API secret file: %w", err)
	}

	tlsRes, err := ensureGRPCTLSFiles(
		opts.OutputPath,
		finalVals["GRPC_TLS_CERT_HOST_PATH"],
		finalVals["GRPC_TLS_KEY_HOST_PATH"],
		opts.Force,
	)
	if err != nil {
		return fmt.Errorf("provision agent gRPC TLS credentials: %w", err)
	}
	if tlsRes.NeedsGroupNote {
		needsGroupNote = true
	}

	if !opts.Quiet {
		fmt.Printf("Sirius installer wrote %s\n", opts.OutputPath)
		fmt.Println("Required startup secrets are configured.")
		switch {
		case tlsRes.External:
			fmt.Printf("Using configured external agent gRPC TLS files (%s, %s).\n", tlsRes.CertPath, tlsRes.KeyPath)
		case tlsRes.Generated:
			fmt.Println("Generated self-signed agent gRPC TLS certificate and key under ./secrets/grpc-server.{crt,key}.")
		default:
			fmt.Println("Preserved existing agent gRPC TLS certificate and key under ./secrets/grpc-server.{crt,key}.")
		}
		if needsGroupNote {
			fmt.Println("Security note: on multi-user hosts, restrict secret key files to container GID 1001:")
			fmt.Println("  sudo chown :1001 secrets/sirius_api_key.txt secrets/grpc-server.key && chmod 640 secrets/sirius_api_key.txt secrets/grpc-server.key")
		}
	}

	if opts.PrintSecrets && len(generated) > 0 {
		fmt.Println("\nGenerated values (save securely):")
		for _, key := range []string{
			"SIRIUS_API_KEY",
			"POSTGRES_PASSWORD",
			"RABBITMQ_DEFAULT_PASS",
			"NEXTAUTH_SECRET",
			"INITIAL_ADMIN_PASSWORD",
		} {
			if v, ok := generated[key]; ok {
				fmt.Printf("- %s=%s\n", key, v)
			}
		}
	}

	if !opts.Quiet {
		loginURL := fallback(finalVals["NEXTAUTH_URL"], "http://localhost:3000")
		fmt.Println("\nNext steps:")
		fmt.Println("1. Start Sirius: docker compose up -d")
		fmt.Printf("2. Open %s and sign in:\n", loginURL)
		fmt.Println("   - Username: admin")
		fmt.Println("   - Password: INITIAL_ADMIN_PASSWORD (printed above or in .env)")
		fmt.Println("3. Agent gRPC TLS defaults to ./secrets/grpc-server.{crt,key} (override via GRPC_TLS_CERT_HOST_PATH / GRPC_TLS_KEY_HOST_PATH).")
	}
	return nil
}

func gatherInteractive(r io.Reader, in config.Options, existingVals, templateVals map[string]string) (config.Options, error) {
	reader := bufio.NewReader(r)

	if strings.TrimSpace(in.AdminPassword) == "" {
		pw, err := prompt.AskOptional(reader, "Initial admin password")
		if err != nil {
			return in, err
		}
		in.AdminPassword = pw
	}

	currentURL := firstNonEmpty(
		in.NextAuthURL,
		existingVals["NEXTAUTH_URL"],
		templateVals["NEXTAUTH_URL"],
		"http://localhost:3000",
	)
	urlVal, err := prompt.Ask(reader, "NEXTAUTH_URL", currentURL)
	if err != nil {
		return in, err
	}
	in.NextAuthURL = urlVal

	currentAPI := firstNonEmpty(
		in.NextPublicAPIURL,
		existingVals["NEXT_PUBLIC_SIRIUS_API_URL"],
		templateVals["NEXT_PUBLIC_SIRIUS_API_URL"],
		"http://localhost:9001",
	)
	pubAPI, err := prompt.Ask(reader, "NEXT_PUBLIC_SIRIUS_API_URL", currentAPI)
	if err != nil {
		return in, err
	}
	in.NextPublicAPIURL = pubAPI
	return in, nil
}

func resolveInternalAPIKey(envOutputPath, legacyEnvValue string, force bool) (string, bool, error) {
	if !force {
		if existing, err := readSiriusAPISecretFile(envOutputPath); err == nil {
			if existing != "" && !config.IsPlaceholder(existing) {
				return existing, false, nil
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return "", false, fmt.Errorf("read existing secrets/sirius_api_key.txt: %w", err)
		}
		if trimmed := strings.TrimSpace(legacyEnvValue); trimmed != "" && !config.IsPlaceholder(trimmed) {
			return trimmed, false, nil
		}
	}

	generated, err := randomHex(32)
	if err != nil {
		return "", false, err
	}
	return generated, true, nil
}

func loadOrEmpty(path string, allowMissing bool) (*config.EnvFile, error) {
	f, err := config.ParseEnvFile(path)
	if err == nil {
		return f, nil
	}
	if allowMissing && errors.Is(err, os.ErrNotExist) {
		return config.NewEmptyEnvFile(), nil
	}
	return nil, err
}

func resolveRootDir(envOutputPath string) string {
	rootDir := filepath.Dir(envOutputPath)
	if rootDir == "" || rootDir == "." {
		return "."
	}
	return rootDir
}

func ensureSecretsDir(envOutputPath string) (secDir string, hostUID int, needsGroupNote bool, err error) {
	rootDir := resolveRootDir(envOutputPath)
	secDir = filepath.Join(rootDir, "secrets")
	if err := os.MkdirAll(secDir, 0o750); err != nil {
		return "", 0, false, fmt.Errorf("create secrets directory: %w", err)
	}

	if isRunningAsRoot() {
		uid, _, ok := workspaceOwner(envOutputPath)
		if ok {
			hostUID = uid
		}
		if err := os.Chmod(secDir, 0o750); err != nil {
			return "", 0, false, fmt.Errorf("chmod secrets directory: %w", err)
		}
		if err := chownPath(secDir, hostUID, containerRuntimeGID); err != nil {
			return "", 0, false, fmt.Errorf("chown secrets directory: %w", err)
		}
		return secDir, hostUID, false, nil
	}

	if !isRunningAsContainerGID() {
		needsGroupNote = true
	}
	return secDir, 0, needsGroupNote, nil
}

func applySecretFilePermissions(path string, isPublic bool, hostUID int) error {
	mode := os.FileMode(0o640)
	if isPublic || (!isRunningAsRoot() && !isRunningAsContainerGID()) {
		mode = 0o644
	}
	if err := os.Chmod(path, mode); err != nil {
		return fmt.Errorf("chmod %s: %w", path, err)
	}
	if isRunningAsRoot() {
		if err := chownPath(path, hostUID, containerRuntimeGID); err != nil {
			return fmt.Errorf("chown %s: %w", path, err)
		}
	}
	return nil
}

func writeSecretFile(path string, data []byte, isPublic bool, hostUID int) error {
	mode := os.FileMode(0o640)
	if isPublic || (!isRunningAsRoot() && !isRunningAsContainerGID()) {
		mode = 0o644
	}
	if err := os.WriteFile(path, data, mode); err != nil {
		return err
	}
	return applySecretFilePermissions(path, isPublic, hostUID)
}

func readSiriusAPISecretFile(envOutputPath string) (string, error) {
	path := filepath.Join(resolveRootDir(envOutputPath), "secrets", "sirius_api_key.txt")
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(raw)), nil
}

// writeSiriusAPISecretFile writes secrets/sirius_api_key.txt next to the .env file
// so docker compose can mount it as the sirius_api_key secret.
func writeSiriusAPISecretFile(envOutputPath, apiKey string) (bool, error) {
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return false, fmt.Errorf("SIRIUS_API_KEY is empty; cannot write secrets/sirius_api_key.txt")
	}
	secDir, hostUID, needsGroupNote, err := ensureSecretsDir(envOutputPath)
	if err != nil {
		return false, err
	}
	path := filepath.Join(secDir, "sirius_api_key.txt")
	content := []byte(apiKey + "\n")
	if err := writeSecretFile(path, content, false, hostUID); err != nil {
		return false, err
	}
	return needsGroupNote, nil
}

func verifySiriusAPISecretFile(envOutputPath, apiKey string) error {
	apiKey = strings.TrimSpace(apiKey)
	path := filepath.Join(resolveRootDir(envOutputPath), "secrets", "sirius_api_key.txt")
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if strings.TrimSpace(string(raw)) != apiKey {
		return fmt.Errorf("%s does not match generated internal API key", path)
	}
	return nil
}

func ensureGRPCTLSFiles(envOutputPath, configuredCertPath, configuredKeyPath string, force bool) (grpcTLSResult, error) {
	rootDir := resolveRootDir(envOutputPath)
	defaultCert := filepath.Join(rootDir, "secrets", "grpc-server.crt")
	defaultKey := filepath.Join(rootDir, "secrets", "grpc-server.key")

	effectiveCert := firstNonEmpty(configuredCertPath, os.Getenv("GRPC_TLS_CERT_HOST_PATH"))
	effectiveKey := firstNonEmpty(configuredKeyPath, os.Getenv("GRPC_TLS_KEY_HOST_PATH"))

	if isExternalExistingFile(effectiveCert, defaultCert, rootDir) &&
		isExternalExistingFile(effectiveKey, defaultKey, rootDir) {
		return grpcTLSResult{
			External: true,
			CertPath: effectiveCert,
			KeyPath:  effectiveKey,
		}, nil
	}

	secDir, hostUID, needsGroupNote, err := ensureSecretsDir(envOutputPath)
	if err != nil {
		return grpcTLSResult{}, err
	}
	certPath := filepath.Join(secDir, "grpc-server.crt")
	keyPath := filepath.Join(secDir, "grpc-server.key")

	if !force && fileExistsNonEmpty(certPath) && fileExistsNonEmpty(keyPath) {
		if err := applySecretFilePermissions(certPath, true, hostUID); err != nil {
			return grpcTLSResult{}, err
		}
		if err := applySecretFilePermissions(keyPath, false, hostUID); err != nil {
			return grpcTLSResult{}, err
		}
		return grpcTLSResult{
			Generated:      false,
			CertPath:       certPath,
			KeyPath:        keyPath,
			NeedsGroupNote: needsGroupNote,
		}, nil
	}

	certPEM, keyPEM, err := config.GenerateSelfSignedGRPCServerCert(time.Now().UTC())
	if err != nil {
		return grpcTLSResult{}, err
	}
	if err := writeSecretFile(keyPath, keyPEM, false, hostUID); err != nil {
		return grpcTLSResult{}, fmt.Errorf("write %s: %w", keyPath, err)
	}
	if err := writeSecretFile(certPath, certPEM, true, hostUID); err != nil {
		return grpcTLSResult{}, fmt.Errorf("write %s: %w", certPath, err)
	}
	return grpcTLSResult{
		Generated:      true,
		CertPath:       certPath,
		KeyPath:        keyPath,
		NeedsGroupNote: needsGroupNote,
	}, nil
}

func isExternalExistingFile(configuredPath, defaultPath, rootDir string) bool {
	trimmed := strings.TrimSpace(configuredPath)
	if trimmed == "" {
		return false
	}
	resolved := trimmed
	if !filepath.IsAbs(resolved) {
		resolved = filepath.Join(rootDir, resolved)
	}
	absResolved, err1 := filepath.Abs(resolved)
	absDefault, err2 := filepath.Abs(defaultPath)
	if err1 == nil && err2 == nil && absResolved == absDefault {
		return false
	}
	return fileExistsNonEmpty(resolved)
}

func fileExistsNonEmpty(path string) bool {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return false
	}
	return info.Size() > 0
}

func randomHex(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("failed to read random bytes: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

func writeSecure(path, content string) error {
	abs, err := filepath.Abs(path)
	if err == nil {
		dir := filepath.Dir(abs)
		if mkErr := os.MkdirAll(dir, 0o755); mkErr != nil {
			return fmt.Errorf("failed to create output directory %q: %w", dir, mkErr)
		}
	}

	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		return fmt.Errorf("failed writing %s: %w", path, err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return fmt.Errorf("failed setting permissions on %s: %w", path, err)
	}
	if isRunningAsRoot() {
		if hostUID, hostGID, ok := workspaceOwner(path); ok {
			if err := chownPath(path, hostUID, hostGID); err != nil {
				return fmt.Errorf("failed setting ownership on %s: %w", path, err)
			}
		}
	}
	return nil
}

func fallback(v, d string) string {
	if strings.TrimSpace(v) == "" {
		return d
	}
	return v
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
