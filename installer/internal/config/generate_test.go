package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/x509"
	"encoding/pem"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestBuildDatabaseURL(t *testing.T) {
	tests := []struct {
		name   string
		values map[string]string
		want   string
	}{
		{
			name: "simple password",
			values: map[string]string{
				"POSTGRES_USER":     "postgres",
				"POSTGRES_PASSWORD": "secret",
				"POSTGRES_HOST":     "db-host",
				"POSTGRES_PORT":     "5432",
				"POSTGRES_DB":       "mydb",
			},
			want: "postgresql://postgres:secret@db-host:5432/mydb",
		},
		{
			name: "defaults when keys missing",
			values: map[string]string{
				"POSTGRES_PASSWORD": "pw",
			},
			want: "postgresql://postgres:pw@sirius-postgres:5432/sirius",
		},
		{
			name: "password with @",
			values: map[string]string{
				"POSTGRES_PASSWORD": "p@ss",
			},
			want: "postgresql://postgres:p%40ss@sirius-postgres:5432/sirius",
		},
		{
			name: "password with colon",
			values: map[string]string{
				"POSTGRES_PASSWORD": "p:ss",
			},
			want: "postgresql://postgres:p%3Ass@sirius-postgres:5432/sirius",
		},
		{
			name: "password with slash",
			values: map[string]string{
				"POSTGRES_PASSWORD": "p/ss",
			},
			want: "postgresql://postgres:p%2Fss@sirius-postgres:5432/sirius",
		},
		{
			name: "password with spaces",
			values: map[string]string{
				"POSTGRES_PASSWORD": "my pass word",
			},
			want: "postgresql://postgres:my%20pass%20word@sirius-postgres:5432/sirius",
		},
		{
			name: "complex special characters",
			values: map[string]string{
				"POSTGRES_PASSWORD": "p@ss:w/rd#123!",
			},
			want: "postgresql://postgres:p%40ss%3Aw%2Frd%23123%21@sirius-postgres:5432/sirius",
		},
		{
			name: "custom host and port",
			values: map[string]string{
				"POSTGRES_USER":     "admin",
				"POSTGRES_PASSWORD": "secret",
				"POSTGRES_HOST":     "10.0.0.5",
				"POSTGRES_PORT":     "5433",
				"POSTGRES_DB":       "sirius_prod",
			},
			want: "postgresql://admin:secret@10.0.0.5:5433/sirius_prod",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := BuildDatabaseURL(tt.values)
			if got != tt.want {
				t.Errorf("BuildDatabaseURL() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestEnsureRequired_SetsDatabaseURL(t *testing.T) {
	values := map[string]string{
		"POSTGRES_PASSWORD":      "abcdef1234567890abcdef1234567890",
		"NEXTAUTH_SECRET":        "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcd",
		"INITIAL_ADMIN_PASSWORD": "SomeStr0ng!Pass",
		"POSTGRES_USER":          "postgres",
		"POSTGRES_HOST":          "sirius-postgres",
		"POSTGRES_PORT":          "5432",
		"POSTGRES_DB":            "sirius",
	}

	result, _, err := EnsureRequired(values, Options{})
	if err != nil {
		t.Fatalf("EnsureRequired() error = %v", err)
	}

	expected := "postgresql://postgres:abcdef1234567890abcdef1234567890@sirius-postgres:5432/sirius"
	if result["DATABASE_URL"] != expected {
		t.Errorf("DATABASE_URL = %q, want %q", result["DATABASE_URL"], expected)
	}
}

func TestEnsureRequired_PreservesManualDatabaseURL(t *testing.T) {
	manual := "postgresql://custom:pass@remote:5432/otherdb"
	values := map[string]string{
		"POSTGRES_PASSWORD":      "abcdef1234567890abcdef1234567890",
		"NEXTAUTH_SECRET":        "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcd",
		"INITIAL_ADMIN_PASSWORD": "SomeStr0ng!Pass",
		"DATABASE_URL":           manual,
	}

	result, _, err := EnsureRequired(values, Options{})
	if err != nil {
		t.Fatalf("EnsureRequired() error = %v", err)
	}

	if result["DATABASE_URL"] != manual {
		t.Errorf("DATABASE_URL = %q, want %q (should be preserved)", result["DATABASE_URL"], manual)
	}
}

func TestMerge_ClearsLegacyImageTagFromExistingEnv(t *testing.T) {
	// Regression: v1.0.0's template hard-coded IMAGE_TAG=v1.0.0. The current
	// template ships IMAGE_TAG= (empty) so docker-compose.yaml's `:-latest`
	// fallback wins. Without IMAGE_TAG being template-authoritative the old
	// value stays sticky and pins upgraders to v1.0.0 forever.
	template := map[string]string{
		"IMAGE_TAG":         "",
		"POSTGRES_PASSWORD": "change-me-strong-db-password",
	}
	existing := map[string]string{
		"IMAGE_TAG":         "v1.0.0",
		"POSTGRES_PASSWORD": "user-set-password",
	}

	out := Merge(template, existing, Options{})
	if got := out["IMAGE_TAG"]; got != "" {
		t.Errorf("IMAGE_TAG = %q, want empty (template-authoritative)", got)
	}
	if got := out["POSTGRES_PASSWORD"]; got != "user-set-password" {
		t.Errorf("POSTGRES_PASSWORD = %q, want user-set value preserved", got)
	}
}

func TestMerge_PreservesImageTagWhenTemplateOmits(t *testing.T) {
	// If a future template drops IMAGE_TAG entirely, an explicit pin in the
	// user's .env should still survive (no template intent to clear).
	template := map[string]string{
		"POSTGRES_PASSWORD": "change-me",
	}
	existing := map[string]string{
		"IMAGE_TAG": "v1.2.3",
	}

	out := Merge(template, existing, Options{})
	if got := out["IMAGE_TAG"]; got != "v1.2.3" {
		t.Errorf("IMAGE_TAG = %q, want v1.2.3 preserved", got)
	}
}

func TestEnsureRequired_SetsInternalAPIKeyFileDefault(t *testing.T) {
	values := map[string]string{
		"POSTGRES_PASSWORD":      "abcdef1234567890abcdef1234567890",
		"NEXTAUTH_SECRET":        "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcd",
		"INITIAL_ADMIN_PASSWORD": "SomeStr0ng!Pass",
	}

	result, _, err := EnsureRequired(values, Options{})
	if err != nil {
		t.Fatalf("EnsureRequired() error = %v", err)
	}

	if result["SIRIUS_API_KEY_FILE"] != "/run/secrets/sirius_api_key" {
		t.Fatalf("SIRIUS_API_KEY_FILE = %q", result["SIRIUS_API_KEY_FILE"])
	}
}

func TestBuildRabbitMQURL(t *testing.T) {
	tests := []struct {
		name   string
		values map[string]string
		want   string
	}{
		{
			name: "default user host port",
			values: map[string]string{
				"RABBITMQ_DEFAULT_PASS": "deadbeef1234",
			},
			want: "amqp://sirius:deadbeef1234@sirius-rabbitmq:5672/",
		},
		{
			name: "special characters in password",
			values: map[string]string{
				"RABBITMQ_DEFAULT_USER": "sirius",
				"RABBITMQ_DEFAULT_PASS": "p@ss:w/rd#1",
			},
			want: "amqp://sirius:p%40ss%3Aw%2Frd%231@sirius-rabbitmq:5672/",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := BuildRabbitMQURL(tt.values); got != tt.want {
				t.Errorf("BuildRabbitMQURL() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestEnsureRequired_RabbitMQNonGuestCredentials(t *testing.T) {
	values := map[string]string{
		"POSTGRES_PASSWORD":      "abcdef1234567890abcdef1234567890",
		"NEXTAUTH_SECRET":        "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcd",
		"INITIAL_ADMIN_PASSWORD": "SomeStr0ng!Pass",
		"RABBITMQ_DEFAULT_USER":  "guest",
		"RABBITMQ_DEFAULT_PASS":  "guest",
		"RABBITMQ_URL":           "amqp://guest:guest@sirius-rabbitmq:5672/",
	}

	result, generated, err := EnsureRequired(values, Options{})
	if err != nil {
		t.Fatalf("EnsureRequired() error = %v", err)
	}

	if result["RABBITMQ_DEFAULT_USER"] != "sirius" {
		t.Fatalf("RABBITMQ_DEFAULT_USER = %q, want sirius", result["RABBITMQ_DEFAULT_USER"])
	}
	if len(result["RABBITMQ_DEFAULT_PASS"]) != 32 {
		t.Fatalf("RABBITMQ_DEFAULT_PASS length = %d, want 32 hex chars", len(result["RABBITMQ_DEFAULT_PASS"]))
	}
	if generated["RABBITMQ_DEFAULT_PASS"] != result["RABBITMQ_DEFAULT_PASS"] {
		t.Fatalf("expected RABBITMQ_DEFAULT_PASS in generated map")
	}
	wantURL := "amqp://sirius:" + result["RABBITMQ_DEFAULT_PASS"] + "@sirius-rabbitmq:5672/"
	if result["RABBITMQ_URL"] != wantURL {
		t.Fatalf("RABBITMQ_URL = %q, want %q", result["RABBITMQ_URL"], wantURL)
	}
}

func TestIsPlaceholder_DetectsTestAPIKeyCaseInsensitive(t *testing.T) {
	for _, v := range []string{"test-api-key", "TEST-API-KEY", "  Test-Api-Key ", "guest", ""} {
		if !IsPlaceholder(v) {
			t.Errorf("IsPlaceholder(%q) = false, want true", v)
		}
	}
	for _, v := range []string{"9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "Strong$Pass123"} {
		if IsPlaceholder(v) {
			t.Errorf("IsPlaceholder(%q) = true, want false", v)
		}
	}
}

func TestAlignCORSOrigins(t *testing.T) {
	tests := []struct {
		name        string
		cors        string
		nextAuthURL string
		want        string
	}{
		{
			name:        "empty cors and empty nextauth defaults to localhost",
			cors:        "",
			nextAuthURL: "",
			want:        "http://localhost:3000",
		},
		{
			name:        "matching origin not duplicated",
			cors:        "http://localhost:3000",
			nextAuthURL: "http://localhost:3000/",
			want:        "http://localhost:3000",
		},
		{
			name:        "custom nextauth origin appended",
			cors:        "http://localhost:3000",
			nextAuthURL: "https://sirius.example.com:8443/app",
			want:        "http://localhost:3000,https://sirius.example.com:8443",
		},
		{
			name:        "empty cors keeps localhost default plus nextauth origin",
			cors:        "",
			nextAuthURL: "https://sirius.example.com",
			want:        "http://localhost:3000,https://sirius.example.com",
		},
		{
			name:        "wildcard preserved",
			cors:        "*",
			nextAuthURL: "https://sirius.example.com",
			want:        "*",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := AlignCORSOrigins(tt.cors, tt.nextAuthURL); got != tt.want {
				t.Errorf("AlignCORSOrigins(%q, %q) = %q, want %q", tt.cors, tt.nextAuthURL, got, tt.want)
			}
		})
	}
}

func TestEnvFileDollarEscapingRoundTrip(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")

	base := &EnvFile{
		Lines: []Line{
			{Kind: KindKV, Key: "INITIAL_ADMIN_PASSWORD", Value: "change-me"},
			{Kind: KindKV, Key: "DATABASE_URL", Value: ""},
		},
		Values: map[string]string{
			"INITIAL_ADMIN_PASSWORD": "change-me",
			"DATABASE_URL":           "",
		},
	}

	rawPass := "p@ss$w0rd$$1${HOME}"
	vals := map[string]string{
		"INITIAL_ADMIN_PASSWORD": rawPass,
		"DATABASE_URL":           "postgresql://postgres:a$b@sirius-postgres:5432/sirius",
		"EXTRA_SECRET":           "x$y",
	}

	rendered1 := Render(base, vals)
	if !strings.Contains(rendered1, "INITIAL_ADMIN_PASSWORD=p@ss$$w0rd$$$$1$${HOME}\n") {
		t.Fatalf("expected escaped $ in rendered output, got:\n%s", rendered1)
	}
	if !strings.Contains(rendered1, "DATABASE_URL=postgresql://postgres:a$$b@sirius-postgres:5432/sirius\n") {
		t.Fatalf("expected escaped $ in DATABASE_URL, got:\n%s", rendered1)
	}
	if !strings.Contains(rendered1, "EXTRA_SECRET=x$$y\n") {
		t.Fatalf("expected escaped $ in extra key, got:\n%s", rendered1)
	}

	if err := os.WriteFile(envPath, []byte(rendered1), 0o600); err != nil {
		t.Fatalf("write env: %v", err)
	}

	parsed, err := ParseEnvFile(envPath)
	if err != nil {
		t.Fatalf("ParseEnvFile() error = %v", err)
	}
	if parsed.Values["INITIAL_ADMIN_PASSWORD"] != rawPass {
		t.Fatalf("round-trip password = %q, want %q", parsed.Values["INITIAL_ADMIN_PASSWORD"], rawPass)
	}
	if parsed.Values["EXTRA_SECRET"] != "x$y" {
		t.Fatalf("round-trip extra = %q, want %q", parsed.Values["EXTRA_SECRET"], "x$y")
	}

	// Second render from parsed values must be identical (no double-escaping).
	rendered2 := Render(base, parsed.Values)
	if rendered2 != rendered1 {
		t.Fatalf("second Render drifted:\n--- want ---\n%s\n--- got ---\n%s", rendered1, rendered2)
	}
}

func TestGenerateSelfSignedGRPCServerCert(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	certPEM, keyPEM, err := GenerateSelfSignedGRPCServerCert(now)
	if err != nil {
		t.Fatalf("GenerateSelfSignedGRPCServerCert() error = %v", err)
	}

	certBlock, _ := pem.Decode(certPEM)
	if certBlock == nil || certBlock.Type != "CERTIFICATE" {
		t.Fatalf("expected CERTIFICATE PEM block")
	}
	cert, err := x509.ParseCertificate(certBlock.Bytes)
	if err != nil {
		t.Fatalf("ParseCertificate() error = %v", err)
	}

	keyBlock, _ := pem.Decode(keyPEM)
	if keyBlock == nil || keyBlock.Type != "PRIVATE KEY" {
		t.Fatalf("expected PKCS8 PRIVATE KEY PEM block, got %v", keyBlock)
	}
	keyAny, err := x509.ParsePKCS8PrivateKey(keyBlock.Bytes)
	if err != nil {
		t.Fatalf("ParsePKCS8PrivateKey() error = %v", err)
	}
	ecKey, ok := keyAny.(*ecdsa.PrivateKey)
	if !ok {
		t.Fatalf("expected *ecdsa.PrivateKey, got %T", keyAny)
	}
	if ecKey.Curve != elliptic.P256() {
		t.Fatalf("expected P-256 curve, got %v", ecKey.Curve)
	}

	if cert.Version != 3 {
		t.Errorf("cert.Version = %d, want 3", cert.Version)
	}
	if gotDays := cert.NotAfter.Sub(now) / (24 * time.Hour); gotDays != 825 {
		t.Errorf("validity days = %d, want 825", gotDays)
	}
	wantKU := x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment
	if cert.KeyUsage != wantKU {
		t.Errorf("KeyUsage = %v, want %v", cert.KeyUsage, wantKU)
	}
	if len(cert.ExtKeyUsage) != 1 || cert.ExtKeyUsage[0] != x509.ExtKeyUsageServerAuth {
		t.Errorf("ExtKeyUsage = %v, want [ServerAuth]", cert.ExtKeyUsage)
	}

	wantDNS := map[string]bool{"sirius-engine": true, "engine": true, "localhost": true}
	for _, name := range cert.DNSNames {
		delete(wantDNS, name)
	}
	if len(wantDNS) != 0 {
		t.Errorf("missing DNS SANs: %v (got %v)", wantDNS, cert.DNSNames)
	}

	hasV4, hasV6 := false, false
	for _, ip := range cert.IPAddresses {
		if ip.Equal(net.ParseIP("127.0.0.1")) {
			hasV4 = true
		}
		if ip.Equal(net.ParseIP("::1")) {
			hasV6 = true
		}
	}
	if !hasV4 || !hasV6 {
		t.Errorf("expected IP SANs 127.0.0.1 and ::1, got %v", cert.IPAddresses)
	}

	pool := x509.NewCertPool()
	pool.AddCert(cert)
	for _, host := range []string{"sirius-engine", "engine", "localhost", "127.0.0.1", "::1"} {
		if _, err := cert.Verify(x509.VerifyOptions{
			DNSName:     host,
			Roots:       pool,
			CurrentTime: now,
			KeyUsages:   []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		}); err != nil {
			t.Errorf("cert.Verify(%q) failed: %v", host, err)
		}
	}
}

func TestEnvValueEncoding(t *testing.T) {
	for value, want := range map[string]string{
		"plain":        "plain",
		"a$b":          "a$$b",
		"p#w":          "p#w",
		"p #w$x":       "'p #w$x'",
		"#start":       "'#start'",
		" padded ":     "' padded '",
		`it's #1 "$x"`: `"it's #1 \"$$x\""`,
		`'\ "`:         `"'\\ \""`,
		"":             "",
	} {
		got := encodeEnvValue(value)
		if got != want {
			t.Errorf("encodeEnvValue(%q) = %s, want %s", value, got, want)
		}
		if back := decodeEnvValue(got); back != value {
			t.Errorf("decodeEnvValue(%s) = %q, want %q", got, back, value)
		}
	}
}
