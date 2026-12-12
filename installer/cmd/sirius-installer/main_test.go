package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/SiriusScan/sirius-installer/internal/config"
)

func TestResolveInternalAPIKey_ReplacesPlaceholderSecretFile(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")
	secDir := filepath.Join(dir, "secrets")
	if err := os.MkdirAll(secDir, 0o750); err != nil {
		t.Fatalf("mkdir secrets: %v", err)
	}
	if err := os.WriteFile(filepath.Join(secDir, "sirius_api_key.txt"), []byte("TEST-API-KEY\n"), 0o644); err != nil {
		t.Fatalf("write placeholder key: %v", err)
	}

	got, generated, err := resolveInternalAPIKey(envPath, "", false)
	if err != nil {
		t.Fatalf("resolveInternalAPIKey() error = %v", err)
	}
	if !generated {
		t.Fatalf("expected placeholder test-api-key to be replaced with generated key")
	}
	if len(got) != 64 || config.IsPlaceholder(got) {
		t.Fatalf("unexpected generated key: %q", got)
	}
}

func TestResolveInternalAPIKey_PreservesValidKey(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")
	secDir := filepath.Join(dir, "secrets")
	if err := os.MkdirAll(secDir, 0o750); err != nil {
		t.Fatalf("mkdir secrets: %v", err)
	}
	realKey := "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
	if err := os.WriteFile(filepath.Join(secDir, "sirius_api_key.txt"), []byte(realKey+"\n"), 0o644); err != nil {
		t.Fatalf("write real key: %v", err)
	}

	got, generated, err := resolveInternalAPIKey(envPath, "", false)
	if err != nil {
		t.Fatalf("resolveInternalAPIKey() error = %v", err)
	}
	if generated || got != realKey {
		t.Fatalf("got (%q, generated=%v), want (%q, generated=false)", got, generated, realKey)
	}
}

func TestGatherInteractive_SeedsFromExistingEnv(t *testing.T) {
	existing := map[string]string{
		"NEXTAUTH_URL":               "https://sirius.corp.example",
		"NEXT_PUBLIC_SIRIUS_API_URL": "https://api.sirius.corp.example",
	}
	template := map[string]string{
		"NEXTAUTH_URL":               "http://localhost:3000",
		"NEXT_PUBLIC_SIRIUS_API_URL": "http://localhost:9001",
	}

	// Simulate user pressing Enter on all three prompts.
	got, err := gatherInteractive(strings.NewReader("\n\n\n"), config.Options{}, existing, template)
	if err != nil {
		t.Fatalf("gatherInteractive() error = %v", err)
	}
	if got.NextAuthURL != "https://sirius.corp.example" {
		t.Errorf("NextAuthURL = %q, want existing env value", got.NextAuthURL)
	}
	if got.NextPublicAPIURL != "https://api.sirius.corp.example" {
		t.Errorf("NextPublicAPIURL = %q, want existing env value", got.NextPublicAPIURL)
	}
}

func TestEnsureGRPCTLSFiles_AutoGeneratePreserveForceAndExternalSkip(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")

	// 1) Auto-generates when absent.
	res1, err := ensureGRPCTLSFiles(envPath, "./secrets/grpc-server.crt", "./secrets/grpc-server.key", false)
	if err != nil {
		t.Fatalf("first ensureGRPCTLSFiles() error = %v", err)
	}
	if !res1.Generated || res1.External {
		t.Fatalf("expected Generated=true External=false, got %+v", res1)
	}
	cert1, err := os.ReadFile(res1.CertPath)
	if err != nil {
		t.Fatalf("read cert1: %v", err)
	}
	key1, err := os.ReadFile(res1.KeyPath)
	if err != nil {
		t.Fatalf("read key1: %v", err)
	}

	// 2) Preserves existing files on re-run without --force.
	res2, err := ensureGRPCTLSFiles(envPath, "./secrets/grpc-server.crt", "./secrets/grpc-server.key", false)
	if err != nil {
		t.Fatalf("second ensureGRPCTLSFiles() error = %v", err)
	}
	if res2.Generated {
		t.Fatalf("expected existing cert/key to be preserved")
	}
	cert2, _ := os.ReadFile(res2.CertPath)
	if string(cert2) != string(cert1) {
		t.Fatalf("cert changed on idempotent re-run")
	}

	// 3) Regenerates when --force is passed.
	res3, err := ensureGRPCTLSFiles(envPath, "./secrets/grpc-server.crt", "./secrets/grpc-server.key", true)
	if err != nil {
		t.Fatalf("force ensureGRPCTLSFiles() error = %v", err)
	}
	if !res3.Generated {
		t.Fatalf("expected regeneration with --force")
	}
	key3, _ := os.ReadFile(res3.KeyPath)
	if string(key3) == string(key1) {
		t.Fatalf("expected new key with --force")
	}

	// 4) Skips generation when pointing to existing external cert/key files.
	extDir := t.TempDir()
	extCert := filepath.Join(extDir, "custom.crt")
	extKey := filepath.Join(extDir, "custom.key")
	if err := os.WriteFile(extCert, cert1, 0o644); err != nil {
		t.Fatalf("write extCert: %v", err)
	}
	if err := os.WriteFile(extKey, key1, 0o600); err != nil {
		t.Fatalf("write extKey: %v", err)
	}

	freshDir := t.TempDir()
	freshEnv := filepath.Join(freshDir, ".env")
	resExt, err := ensureGRPCTLSFiles(freshEnv, extCert, extKey, true)
	if err != nil {
		t.Fatalf("external ensureGRPCTLSFiles() error = %v", err)
	}
	if !resExt.External || resExt.Generated {
		t.Fatalf("expected External=true Generated=false, got %+v", resExt)
	}
	if _, err := os.Stat(filepath.Join(freshDir, "secrets", "grpc-server.crt")); !os.IsNotExist(err) {
		t.Fatalf("expected default ./secrets/grpc-server.crt not to be created when external files exist")
	}
}

func TestRun_EndToEndIdempotentWithDollarPasswordAndCORS(t *testing.T) {
	dir := t.TempDir()
	templatePath := filepath.Join(dir, ".env.production.example")
	outputPath := filepath.Join(dir, ".env")

	template := strings.Join([]string{
		"IMAGE_TAG=",
		"SIRIUS_API_KEY_FILE=/run/secrets/sirius_api_key",
		"POSTGRES_USER=postgres",
		"POSTGRES_PASSWORD=change-me-strong-db-password",
		"POSTGRES_DB=sirius",
		"POSTGRES_HOST=sirius-postgres",
		"POSTGRES_PORT=5432",
		"DATABASE_URL=",
		"UI_DATABASE_URL=file:/app/prisma-data/dev.db",
		"NEXTAUTH_SECRET=change-me-long-random-nextauth-secret",
		"NEXTAUTH_URL=http://localhost:3000",
		"INITIAL_ADMIN_PASSWORD=change-me-strong-admin-password",
		"CORS_ALLOWED_ORIGINS=http://localhost:3000",
		"GRPC_TLS_CERT_HOST_PATH=./secrets/grpc-server.crt",
		"GRPC_TLS_KEY_HOST_PATH=./secrets/grpc-server.key",
		"RABBITMQ_DEFAULT_USER=sirius",
		"RABBITMQ_DEFAULT_PASS=change-me-strong-rabbitmq-password",
		"RABBITMQ_URL=",
		"SIRIUS_INFRA_BIND_ADDR=127.0.0.1",
		"",
	}, "\n")
	if err := os.WriteFile(templatePath, []byte(template), 0o644); err != nil {
		t.Fatalf("write template: %v", err)
	}

	opts := cliOptions{
		TemplatePath:   templatePath,
		OutputPath:     outputPath,
		NonInteractive: true,
		Quiet:          true,
		NoPrintSecrets: true,
		AdminPassword:  "Adm1n$Pass$Word",
		NextAuthURL:    "https://sirius.example.com",
	}

	if err := run(opts); err != nil {
		t.Fatalf("first run() error = %v", err)
	}

	raw1, err := os.ReadFile(outputPath)
	if err != nil {
		t.Fatalf("read .env: %v", err)
	}
	if !strings.Contains(string(raw1), "INITIAL_ADMIN_PASSWORD=Adm1n$$Pass$$Word\n") {
		t.Fatalf("expected escaped $ in .env, got:\n%s", string(raw1))
	}
	if !strings.Contains(string(raw1), "CORS_ALLOWED_ORIGINS=http://localhost:3000,https://sirius.example.com\n") {
		t.Fatalf("expected aligned CORS_ALLOWED_ORIGINS in .env, got:\n%s", string(raw1))
	}

	for _, rel := range []string{
		"secrets/sirius_api_key.txt",
		"secrets/grpc-server.crt",
		"secrets/grpc-server.key",
	} {
		if !fileExistsNonEmpty(filepath.Join(dir, rel)) {
			t.Fatalf("expected %s to exist and be non-empty", rel)
		}
	}

	// Re-run without admin password override; values and escaping must stay stable.
	opts.AdminPassword = ""
	opts.NextAuthURL = ""
	if err := run(opts); err != nil {
		t.Fatalf("second run() error = %v", err)
	}
	raw2, err := os.ReadFile(outputPath)
	if err != nil {
		t.Fatalf("read .env after re-run: %v", err)
	}
	if string(raw2) != string(raw1) {
		t.Fatalf(".env drifted on idempotent re-run:\n--- run 1 ---\n%s\n--- run 2 ---\n%s", string(raw1), string(raw2))
	}
}

func TestWorkspaceOwner_ReturnsContainingDirOwner(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")
	uid, gid, ok := workspaceOwner(envPath)
	if !ok {
		t.Fatalf("expected workspaceOwner to succeed on Unix temp dir")
	}
	if uid != os.Getuid() || gid != os.Getgid() {
		t.Errorf("workspaceOwner = (%d, %d), want (%d, %d)", uid, gid, os.Getuid(), os.Getgid())
	}
}
