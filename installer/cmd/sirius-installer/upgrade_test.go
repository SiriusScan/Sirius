package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/SiriusScan/sirius-installer/internal/config"
)

const (
	oldDBPassword    = "0123456789abcdef0123456789abcdef"
	oldAdminPassword = "Zm9vYmFyYmF6cXV4"
	oldAuthSecret    = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff"
	oldAPIKey        = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100"
)

// upgradeDir returns a checkout with the current template, an .env as the
// installer of the given release wrote it, and that release's API key file.
func upgradeDir(t *testing.T, release string, edit func(env string) string) string {
	t.Helper()
	dir := t.TempDir()
	template, err := os.ReadFile(filepath.Join("..", "..", "..", ".env.production.example"))
	if err != nil {
		t.Fatal(err)
	}
	old, err := os.ReadFile(filepath.Join("testdata", "env-"+release+".example"))
	if err != nil {
		t.Fatal(err)
	}
	env := strings.NewReplacer(
		"change-me-strong-db-password", oldDBPassword,
		"change-me-strong-admin-password", oldAdminPassword,
		"change-me-long-random-nextauth-secret", oldAuthSecret,
		"DATABASE_URL=\n", "DATABASE_URL=postgresql://postgres:"+oldDBPassword+"@sirius-postgres:5432/sirius\n",
	).Replace(string(old))
	if strings.Contains(env, "change-me") {
		t.Fatalf("fixture for %s still has placeholders", release)
	}
	if edit != nil {
		env = edit(env)
	}
	writeFile(t, filepath.Join(dir, ".env.production.example"), string(template))
	writeFile(t, filepath.Join(dir, ".env"), env)
	writeFile(t, filepath.Join(dir, "secrets", "sirius_api_key.txt"), oldAPIKey+"\n")
	return dir
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func rerun(t *testing.T, dir string, force bool) (*config.EnvFile, string) {
	t.Helper()
	err := run(cliOptions{
		TemplatePath:   filepath.Join(dir, ".env.production.example"),
		OutputPath:     filepath.Join(dir, ".env"),
		NonInteractive: true, Quiet: true, NoPrintSecrets: true, Force: force,
	})
	if err != nil {
		t.Fatalf("run() error = %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, ".env"))
	if err != nil {
		t.Fatal(err)
	}
	env, err := config.ParseEnvFile(filepath.Join(dir, ".env"))
	if err != nil {
		t.Fatal(err)
	}
	return env, string(raw)
}

func replaceLine(key, line string) func(string) string {
	return func(env string) string {
		lines := strings.Split(env, "\n")
		for i := range lines {
			if strings.HasPrefix(lines[i], key+"=") {
				lines[i] = line
				return strings.Join(lines, "\n")
			}
		}
		return env + "\n" + line + "\n"
	}
}

func TestUpgrade_ExistingInstallations(t *testing.T) {
	for _, release := range []string{"v1.2.10", "v1.3.0"} {
		t.Run(release, func(t *testing.T) {
			dir := upgradeDir(t, release, nil)
			env, first := rerun(t, dir, false)

			for key, want := range map[string]string{
				"POSTGRES_PASSWORD":       oldDBPassword,
				"INITIAL_ADMIN_PASSWORD":  oldAdminPassword,
				"NEXTAUTH_SECRET":         oldAuthSecret,
				"DATABASE_URL":            "postgresql://postgres:" + oldDBPassword + "@sirius-postgres:5432/sirius",
				"RABBITMQ_DEFAULT_USER":   "sirius",
				"RABBITMQ_URL":            "amqp://sirius:" + env.Values["RABBITMQ_DEFAULT_PASS"] + "@sirius-rabbitmq:5672/",
				"GRPC_TLS_CERT_HOST_PATH": "./secrets/grpc-server.crt",
				"SIRIUS_INFRA_BIND_ADDR":  "127.0.0.1",
				"IMAGE_TAG":               "",
			} {
				if got := env.Values[key]; got != want {
					t.Errorf("%s = %q, want %q", key, got, want)
				}
			}
			if len(env.Values["RABBITMQ_DEFAULT_PASS"]) != 32 {
				t.Errorf("RABBITMQ_DEFAULT_PASS was not generated")
			}
			if key, _ := readSiriusAPISecretFile(filepath.Join(dir, ".env")); key != oldAPIKey {
				t.Errorf("internal API key changed")
			}
			cert, _ := os.ReadFile(filepath.Join(dir, "secrets", "grpc-server.crt"))

			_, second := rerun(t, dir, false)
			if second != first {
				t.Errorf("second run changed .env")
			}
			if again, _ := os.ReadFile(filepath.Join(dir, "secrets", "grpc-server.crt")); string(again) != string(cert) {
				t.Errorf("second run changed the TLS certificate")
			}
		})
	}
}

func TestUpgrade_RabbitMQURL(t *testing.T) {
	const external = "amqps://scanner:s3cr3t-value@mq.example.com:5671/sirius?heartbeat=30"
	tests := []struct {
		name, url, wantUser, wantURL string
		force                        bool
	}{
		{"external broker", external, "sirius", external, false},
		{"external broker with --force", external, "sirius", external, true},
		{"external broker that uses guest", "amqp://guest:guest@mq.example.com:5672/", "sirius", "amqp://guest:guest@mq.example.com:5672/", false},
		{"variable reference", "amqp://${MQ_USER}:${MQ_PASS}@sirius-rabbitmq:5672/", "sirius", "amqp://${MQ_USER}:${MQ_PASS}@sirius-rabbitmq:5672/", false},
		{"own account on the bundled broker", "amqp://ops:Xy7%40zz@sirius-rabbitmq:5672/", "ops", "amqp://ops:Xy7%40zz@sirius-rabbitmq:5672/", false},
		{"guest with options", "amqp://guest:guest@sirius-rabbitmq:5672/scans?heartbeat=30", "sirius", "amqp://sirius:PASS@sirius-rabbitmq:5672/scans?heartbeat=30", false},
		{"guest with another password", "amqp://guest:other@sirius-rabbitmq:5672/", "sirius", "amqp://sirius:PASS@sirius-rabbitmq:5672/", false},
		{"no login", "amqp://sirius-rabbitmq:5672/", "sirius", "amqp://sirius:PASS@sirius-rabbitmq:5672/", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := upgradeDir(t, "v1.3.0", replaceLine("RABBITMQ_URL", "RABBITMQ_URL="+tt.url))
			env, first := rerun(t, dir, tt.force)
			if got := env.Values["RABBITMQ_DEFAULT_USER"]; got != tt.wantUser {
				t.Errorf("RABBITMQ_DEFAULT_USER = %q, want %q", got, tt.wantUser)
			}
			want := strings.Replace(tt.wantURL, "PASS@", env.Values["RABBITMQ_DEFAULT_PASS"]+"@", 1)
			if got := env.Values["RABBITMQ_URL"]; got != want && !strings.Contains(tt.wantURL, "${") {
				t.Errorf("RABBITMQ_URL = %q, want %q", got, want)
			}
			if !strings.Contains(tt.wantURL, "PASS@") && !strings.Contains(first, "\nRABBITMQ_URL="+tt.wantURL+"\n") {
				t.Errorf("RABBITMQ_URL line was rewritten")
			}
			if !tt.force {
				if _, second := rerun(t, dir, false); second != first {
					t.Errorf("second run changed .env")
				}
			}
		})
	}
}

func TestRotatedOrEditedBrokerPasswordKeepsURLInStep(t *testing.T) {
	dir := upgradeDir(t, "v1.3.0", nil)
	before, _ := rerun(t, dir, false)
	after, _ := rerun(t, dir, true)
	if after.Values["RABBITMQ_DEFAULT_PASS"] == before.Values["RABBITMQ_DEFAULT_PASS"] {
		t.Fatal("--force kept the broker password")
	}
	if want := config.BuildRabbitMQURL(after.Values); after.Values["RABBITMQ_URL"] != want {
		t.Errorf("RABBITMQ_URL does not use the new password")
	}

	raw, _ := os.ReadFile(filepath.Join(dir, ".env"))
	writeFile(t, filepath.Join(dir, ".env"),
		replaceLine("RABBITMQ_DEFAULT_PASS", "RABBITMQ_DEFAULT_PASS=edited-by-hand")(string(raw)))
	edited, _ := rerun(t, dir, false)
	if got := edited.Values["RABBITMQ_URL"]; got != "amqp://sirius:edited-by-hand@sirius-rabbitmq:5672/" {
		t.Errorf("RABBITMQ_URL = %q after editing the password", got)
	}
}

func TestUpgrade_ImageTag(t *testing.T) {
	for tag, want := range map[string]string{
		"v1.0.0": "", "v1.2.10": "", "v1.3.0": "", "1.3.0": "",
		"v1.3.1": "v1.3.1", "v1.3.1-rc.1": "v1.3.1-rc.1", "v1.4.0": "v1.4.0", "v2.0.0": "v2.0.0",
		"latest": "latest", "sha-d7f2cd97": "sha-d7f2cd97", "local-prod": "local-prod",
	} {
		dir := upgradeDir(t, "v1.3.0", replaceLine("IMAGE_TAG", "IMAGE_TAG="+tag))
		if env, _ := rerun(t, dir, false); env.Values["IMAGE_TAG"] != want {
			t.Errorf("IMAGE_TAG %q became %q, want %q", tag, env.Values["IMAGE_TAG"], want)
		}
	}
}

func TestUpgrade_KeepsHandWrittenValues(t *testing.T) {
	lines := []string{
		`INITIAL_ADMIN_PASSWORD="quoted # and $$dollar"`,
		`NEXTAUTH_URL='https://scan.example.com'`,
		`LOG_LEVEL=debug # until the next audit`,
		`EXTRA_REFERENCE=${HOME}/sirius`,
	}
	dir := upgradeDir(t, "v1.3.0", func(env string) string {
		for _, line := range lines {
			key, _, _ := strings.Cut(line, "=")
			env = replaceLine(key, line)(env)
		}
		return env
	})
	env, raw := rerun(t, dir, false)
	for _, line := range lines {
		if !strings.Contains(raw, "\n"+line+"\n") {
			t.Errorf("line was rewritten: %s", line)
		}
	}
	if got := env.Values["CORS_ALLOWED_ORIGINS"]; !strings.HasSuffix(got, ",https://scan.example.com") {
		t.Errorf("CORS_ALLOWED_ORIGINS = %q, want the quoted URL's origin added", got)
	}
}

func TestUpgrade_OperatorTLSFiles(t *testing.T) {
	t.Run("paths the installer cannot see", func(t *testing.T) {
		for _, force := range []bool{false, true} {
			const cert, key = "/etc/sirius-test-missing/server.crt", "/etc/sirius-test-missing/server.key"
			dir := upgradeDir(t, "v1.3.0", func(env string) string {
				return env + "\nGRPC_TLS_CERT_HOST_PATH=" + cert + "\nGRPC_TLS_KEY_HOST_PATH=" + key + "\n"
			})
			env, _ := rerun(t, dir, force)
			if env.Values["GRPC_TLS_CERT_HOST_PATH"] != cert || env.Values["GRPC_TLS_KEY_HOST_PATH"] != key {
				t.Errorf("force=%v: TLS paths were changed", force)
			}
			if _, err := os.Stat(filepath.Join(dir, "secrets", "grpc-server.crt")); !os.IsNotExist(err) {
				t.Errorf("force=%v: an unused certificate was generated", force)
			}
		}
	})

	t.Run("paths exported in the shell", func(t *testing.T) {
		t.Setenv("GRPC_TLS_CERT_HOST_PATH", "/etc/sirius-test-missing/server.crt")
		t.Setenv("GRPC_TLS_KEY_HOST_PATH", "/etc/sirius-test-missing/server.key")
		env, _ := rerun(t, upgradeDir(t, "v1.3.0", nil), false)
		if got := env.Values["GRPC_TLS_KEY_HOST_PATH"]; got != "/etc/sirius-test-missing/server.key" {
			t.Errorf("GRPC_TLS_KEY_HOST_PATH = %q, want the exported path", got)
		}
	})

	t.Run("own files at the default location", func(t *testing.T) {
		dir := upgradeDir(t, "v1.3.0", nil)
		certPath := filepath.Join(dir, "secrets", "grpc-server.crt")
		keyPath := filepath.Join(dir, "secrets", "grpc-server.key")
		writeFile(t, certPath, "operator certificate")
		if err := run(cliOptions{
			TemplatePath: filepath.Join(dir, ".env.production.example"), OutputPath: filepath.Join(dir, ".env"),
			NonInteractive: true, Quiet: true, NoPrintSecrets: true, Force: true,
		}); err == nil {
			t.Error("expected an error when the key for an operator certificate is missing")
		}
		writeFile(t, keyPath, "operator key")
		rerun(t, dir, true)
		cert, _ := os.ReadFile(certPath)
		key, _ := os.ReadFile(keyPath)
		if string(cert) != "operator certificate" || string(key) != "operator key" {
			t.Error("--force replaced the operator's TLS files")
		}
	})
}

func TestTolerateUnsupported(t *testing.T) {
	for _, code := range []error{syscall.EPERM, syscall.ENOTSUP, syscall.EOPNOTSUPP, syscall.EINVAL} {
		changed, err := tolerateUnsupported("mode", "file", &fs.PathError{Op: "chmod", Path: "file", Err: code})
		if changed || err != nil {
			t.Errorf("%v: got (%v, %v), want a warning only", code, changed, err)
		}
	}
	for _, code := range []error{syscall.ENOENT, syscall.EROFS, syscall.EIO} {
		if _, err := tolerateUnsupported("mode", "file", &fs.PathError{Op: "chmod", Path: "file", Err: code}); !errors.Is(err, code) {
			t.Errorf("%v must still be an error, got %v", code, err)
		}
	}
	if changed, err := tolerateUnsupported("mode", "file", nil); !changed || err != nil {
		t.Errorf("success reported as (%v, %v)", changed, err)
	}
}

func TestEnsureContainerReadable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "secret")
	writeFile(t, path, "value")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if containerCanRead(info) {
		t.Skip("the test user has the container's UID")
	}
	if err := ensureContainerReadable(path); err != nil {
		t.Fatal(err)
	}
	if info, _ = os.Stat(path); info.Mode().Perm() != 0o644 {
		t.Errorf("mode = %o, want 644", info.Mode().Perm())
	}
}

func TestTLSPairProblem(t *testing.T) {
	dir := t.TempDir()
	pair := func(name string, made time.Time) (string, string) {
		cert, key, err := config.GenerateSelfSignedGRPCServerCert(made)
		if err != nil {
			t.Fatal(err)
		}
		certPath, keyPath := filepath.Join(dir, name+".crt"), filepath.Join(dir, name+".key")
		writeFile(t, certPath, string(cert))
		writeFile(t, keyPath, string(key))
		return certPath, keyPath
	}
	now := time.Now()
	cert, key := pair("a", now)
	_, otherKey := pair("b", now)
	day := 24 * time.Hour
	for _, tt := range []struct {
		name, key, want string
		at              time.Time
	}{
		{"valid", key, "", now},
		{"nearly expired", key, "expires on", now.Add(800 * day)},
		{"expired", key, "expired on", now.Add(900 * day)},
		{"other key", otherKey, "cannot be used", now},
		{"missing key", filepath.Join(dir, "none"), "", now},
	} {
		got := tlsPairProblem(cert, tt.key, tt.at)
		if !strings.HasPrefix(got, tt.want) || (tt.want == "") != (got == "") {
			t.Errorf("%s: got %q, want %q", tt.name, got, tt.want)
		}
	}
}
