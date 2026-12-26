package config

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

type Options struct {
	Force             bool
	NonInteractive    bool
	AdminPassword     string
	NextAuthURL       string
	SiriusAPIURL      string
	NextPublicAPIURL  string
	CORSAllowedOrigin string
}

// MinImageTag is the oldest release whose images work with the Compose files in
// this repository. Older images lack the broker login handling and the
// persistent UI login database that these files rely on.
const MinImageTag = "v1.3.1"

// IsOutdatedImageTag reports whether tag pins a release older than MinImageTag.
// Templates up to v1.0.0 wrote such a pin themselves, and keeping it would leave
// an upgraded checkout on old images. Newer releases and tags that are not
// release numbers (latest, sha-..., local builds) are deliberate choices.
func IsOutdatedImageTag(tag string) bool {
	have, ok := parseRelease(tag)
	if !ok {
		return false
	}
	oldest, _ := parseRelease(MinImageTag)
	for i := range have {
		if have[i] != oldest[i] {
			return have[i] < oldest[i]
		}
	}
	return false
}

func parseRelease(tag string) (out [3]int, ok bool) {
	core, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimSpace(tag), "v"), "-")
	parts := strings.Split(core, ".")
	if len(parts) != len(out) {
		return out, false
	}
	for i, part := range parts {
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

func Merge(templateVals, existingVals map[string]string, opts Options) map[string]string {
	out := make(map[string]string, len(templateVals)+len(existingVals)+8)
	for k, v := range templateVals {
		out[k] = v
	}
	for k, v := range existingVals {
		if _, inTemplate := templateVals[k]; k == "IMAGE_TAG" && inTemplate && IsOutdatedImageTag(v) {
			continue
		}
		if strings.TrimSpace(v) != "" {
			out[k] = v
		}
	}

	applyOpt(out, "INITIAL_ADMIN_PASSWORD", opts.AdminPassword)
	applyOpt(out, "NEXTAUTH_URL", opts.NextAuthURL)
	applyOpt(out, "SIRIUS_API_URL", opts.SiriusAPIURL)
	applyOpt(out, "NEXT_PUBLIC_SIRIUS_API_URL", opts.NextPublicAPIURL)
	applyOpt(out, "CORS_ALLOWED_ORIGINS", opts.CORSAllowedOrigin)

	return out
}

func EnsureRequired(values map[string]string, opts Options) (map[string]string, map[string]string, error) {
	generated := map[string]string{}

	if shouldGenerate(values["POSTGRES_PASSWORD"], opts.Force) {
		s, err := randomHex(16)
		if err != nil {
			return nil, nil, err
		}
		values["POSTGRES_PASSWORD"] = s
		generated["POSTGRES_PASSWORD"] = s
	}

	if err := ensureRabbitMQ(values, generated, opts); err != nil {
		return nil, nil, err
	}

	if shouldGenerate(values["NEXTAUTH_SECRET"], opts.Force) {
		s, err := randomHex(32)
		if err != nil {
			return nil, nil, err
		}
		values["NEXTAUTH_SECRET"] = s
		generated["NEXTAUTH_SECRET"] = s
	}

	if shouldGenerate(values["INITIAL_ADMIN_PASSWORD"], opts.Force) {
		if strings.TrimSpace(opts.AdminPassword) != "" {
			values["INITIAL_ADMIN_PASSWORD"] = opts.AdminPassword
		} else {
			s, err := randomBase64(12)
			if err != nil {
				return nil, nil, err
			}
			values["INITIAL_ADMIN_PASSWORD"] = s
			generated["INITIAL_ADMIN_PASSWORD"] = s
		}
	}

	if strings.TrimSpace(values["INITIAL_ADMIN_PASSWORD"]) == "" {
		return nil, nil, fmt.Errorf("INITIAL_ADMIN_PASSWORD is required")
	}

	// Rebuild DATABASE_URL when it is missing/placeholder or when the
	// password was just generated (so the URL always matches the password).
	dbURL := strings.TrimSpace(values["DATABASE_URL"])
	_, pwRegenerated := generated["POSTGRES_PASSWORD"]
	if dbURL == "" || pwRegenerated {
		values["DATABASE_URL"] = BuildDatabaseURL(values)
	}

	// Default UI SQLite path in persistent named volume (see docker-compose.yaml).
	if strings.TrimSpace(values["UI_DATABASE_URL"]) == "" {
		values["UI_DATABASE_URL"] = "file:/app/prisma-data/dev.db"
	}

	// Default in-container path for Docker Compose secret mount (see docker-compose.yaml).
	if strings.TrimSpace(values["SIRIUS_API_KEY_FILE"]) == "" {
		values["SIRIUS_API_KEY_FILE"] = "/run/secrets/sirius_api_key"
	}

	// Default host paths for auto-generated agent gRPC TLS certificate and key.
	if strings.TrimSpace(values["GRPC_TLS_CERT_HOST_PATH"]) == "" {
		values["GRPC_TLS_CERT_HOST_PATH"] = "./secrets/grpc-server.crt"
	}
	if strings.TrimSpace(values["GRPC_TLS_KEY_HOST_PATH"]) == "" {
		values["GRPC_TLS_KEY_HOST_PATH"] = "./secrets/grpc-server.key"
	}

	// Default infrastructure bind address to loopback so Postgres/Valkey/RabbitMQ
	// are not exposed on 0.0.0.0 unless explicitly requested.
	if strings.TrimSpace(values["SIRIUS_INFRA_BIND_ADDR"]) == "" {
		values["SIRIUS_INFRA_BIND_ADDR"] = "127.0.0.1"
	}

	// Keep CORS_ALLOWED_ORIGINS aligned with NEXTAUTH_URL while preserving default.
	values["CORS_ALLOWED_ORIGINS"] = AlignCORSOrigins(values["CORS_ALLOWED_ORIGINS"], values["NEXTAUTH_URL"])

	return values, generated, nil
}

// BuildDatabaseURL assembles a PostgreSQL connection URL from individual
// POSTGRES_* values. It uses net/url to properly encode the userinfo so
// passwords containing @, :, /, spaces, etc. are safe.
func BuildDatabaseURL(values map[string]string) string {
	user := valueOr(values, "POSTGRES_USER", "postgres")
	pass := values["POSTGRES_PASSWORD"]
	host := valueOr(values, "POSTGRES_HOST", "sirius-postgres")
	port := valueOr(values, "POSTGRES_PORT", "5432")
	db := valueOr(values, "POSTGRES_DB", "sirius")

	u := &url.URL{
		Scheme: "postgresql",
		User:   url.UserPassword(user, pass),
		Host:   fmt.Sprintf("%s:%s", host, port),
		Path:   "/" + db,
	}
	return u.String()
}

// BuildRabbitMQURL assembles an AMQP connection URL from RABBITMQ_* values,
// using net/url to properly encode the username and password.
func BuildRabbitMQURL(values map[string]string) string {
	user := valueOr(values, "RABBITMQ_DEFAULT_USER", "sirius")
	pass := values["RABBITMQ_DEFAULT_PASS"]
	host := valueOr(values, "RABBITMQ_HOST", "sirius-rabbitmq")
	port := valueOr(values, "RABBITMQ_PORT", "5672")

	u := &url.URL{
		Scheme: "amqp",
		User:   url.UserPassword(user, pass),
		Host:   fmt.Sprintf("%s:%s", host, port),
		Path:   "/",
	}
	return u.String()
}

// ensureRabbitMQ sets the login of the bundled broker and makes RABBITMQ_URL
// match it. A RABBITMQ_URL that points to another broker is never changed.
func ensureRabbitMQ(values, generated map[string]string, opts Options) error {
	rawURL := strings.TrimSpace(values["RABBITMQ_URL"])
	brokerURL, err := url.Parse(rawURL)
	if err != nil {
		brokerURL = nil
	}
	bundled := brokerURL != nil && strings.EqualFold(brokerURL.Hostname(), "sirius-rabbitmq")

	user := strings.TrimSpace(values["RABBITMQ_DEFAULT_USER"])
	if user == "" || strings.EqualFold(user, "guest") {
		user = "sirius"
	}

	if !opts.Force && IsPlaceholder(values["RABBITMQ_DEFAULT_PASS"]) && bundled && brokerURL.User != nil {
		// The installation already uses its own broker account. Keep it.
		urlPass, _ := brokerURL.User.Password()
		if urlUser := brokerURL.User.Username(); urlUser != "" &&
			!strings.EqualFold(urlUser, "guest") && !IsPlaceholder(urlPass) {
			user = urlUser
			values["RABBITMQ_DEFAULT_PASS"] = urlPass
		}
	}
	values["RABBITMQ_DEFAULT_USER"] = user

	if shouldGenerate(values["RABBITMQ_DEFAULT_PASS"], opts.Force) {
		s, err := randomHex(16)
		if err != nil {
			return err
		}
		values["RABBITMQ_DEFAULT_PASS"] = s
		generated["RABBITMQ_DEFAULT_PASS"] = s
	}

	if rawURL == "" {
		values["RABBITMQ_URL"] = BuildRabbitMQURL(values)
		return nil
	}
	if !bundled {
		return nil
	}

	// The broker removes guest and sets the password of the configured user, so
	// a URL that uses either must follow. Other accounts are left alone. Host,
	// port, virtual host and options of the URL stay as they are.
	urlUser := brokerURL.User.Username()
	if urlUser != "" && !strings.EqualFold(urlUser, "guest") && urlUser != user {
		return nil
	}
	if urlPass, _ := brokerURL.User.Password(); urlUser != user || urlPass != values["RABBITMQ_DEFAULT_PASS"] {
		brokerURL.User = url.UserPassword(user, values["RABBITMQ_DEFAULT_PASS"])
		values["RABBITMQ_URL"] = brokerURL.String()
	}
	return nil
}

// AlignCORSOrigins ensures the origin of nextAuthURL (scheme://host) is present
// in corsOrigins, defaulting corsOrigins to http://localhost:3000 when empty.
func AlignCORSOrigins(corsOrigins, nextAuthURL string) string {
	trimmed := strings.TrimSpace(corsOrigins)
	if trimmed == "" {
		trimmed = "http://localhost:3000"
	}
	if trimmed == "*" {
		return "*"
	}

	origin := extractOrigin(nextAuthURL)
	if origin == "" {
		return trimmed
	}

	parts := strings.Split(trimmed, ",")
	cleaned := make([]string, 0, len(parts)+1)
	for _, p := range parts {
		item := strings.TrimSpace(p)
		if item == "" {
			continue
		}
		if strings.EqualFold(strings.TrimRight(item, "/"), origin) {
			return trimmed
		}
		cleaned = append(cleaned, item)
	}
	if len(cleaned) == 0 {
		cleaned = append(cleaned, "http://localhost:3000")
		if strings.EqualFold("http://localhost:3000", origin) {
			return "http://localhost:3000"
		}
	}
	cleaned = append(cleaned, origin)
	return strings.Join(cleaned, ",")
}

func extractOrigin(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	return strings.ToLower(u.Scheme) + "://" + u.Host
}

func valueOr(m map[string]string, key, fallback string) string {
	if v := strings.TrimSpace(m[key]); v != "" {
		return v
	}
	return fallback
}

func IsPlaceholder(v string) bool {
	s := strings.ToLower(strings.TrimSpace(v))
	if s == "" || s == "guest" {
		return true
	}

	placeholders := []string{
		"password",
		"postgres",
		"change-me",
		"change_this",
		"dummy",
		"placeholder",
		"your_",
		"your-",
		"test-secret",
		"test-api-key",
		"ci-placeholder-api-key",
	}
	for _, p := range placeholders {
		if strings.Contains(s, p) {
			return true
		}
	}
	return false
}

func shouldGenerate(v string, force bool) bool {
	return force || IsPlaceholder(v)
}

func applyOpt(values map[string]string, key, val string) {
	if strings.TrimSpace(val) != "" {
		values[key] = val
	}
}

func randomHex(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("failed to read random bytes: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

func randomBase64(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("failed to read random bytes: %w", err)
	}
	return base64.RawStdEncoding.EncodeToString(buf), nil
}
