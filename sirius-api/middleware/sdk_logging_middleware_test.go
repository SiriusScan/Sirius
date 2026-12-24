package middleware

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/SiriusScan/go-api/sirius/logging"
	"github.com/gofiber/fiber/v2"
	"github.com/gofiber/fiber/v2/middleware/requestid"
)

func TestSDKLoggingMiddlewareDoesNotRecordRequestBody(t *testing.T) {
	var mu sync.Mutex
	var capturedBodies []string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		capturedBodies = append(capturedBodies, string(body))
		mu.Unlock()
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"message":"ok"}`))
	}))
	t.Cleanup(srv.Close)

	logging.InitWithConfig(&logging.LogConfig{
		APIBaseURL:           srv.URL + "/api/v1/logs",
		Timeout:              500 * time.Millisecond,
		MaxRetries:           0,
		RetryDelay:           0,
		Async:                false,
		BufferSize:           1,
		FlushInterval:        time.Second,
		EnablePostgresEvents: false,
	})
	t.Cleanup(func() { logging.Close() })

	app := fiber.New()
	app.Use(requestid.New())
	app.Use(SDKLoggingMiddleware())
	app.Post("/api/v1/secret-endpoint", func(c *fiber.Ctx) error {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{"error": "bad input"})
	})

	secretPayload := `{"api_key":"super-secret-value-12345","password":"do-not-log-me"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/secret-endpoint", strings.NewReader(secretPayload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(fiber.HeaderXRequestID, "req-redact-1")
	resp, err := app.Test(req, 2000)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", resp.StatusCode)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(capturedBodies) == 0 {
		t.Fatal("expected SDKLoggingMiddleware to submit a log entry on 400 response")
	}

	raw := capturedBodies[0]
	if strings.Contains(raw, "super-secret-value-12345") || strings.Contains(raw, "do-not-log-me") {
		t.Fatalf("raw request body leaked into SDK log payload: %s", raw)
	}

	var submission map[string]any
	if err := json.Unmarshal([]byte(raw), &submission); err != nil {
		t.Fatalf("decode log submission: %v", err)
	}
	meta, ok := submission["metadata"].(map[string]any)
	if !ok {
		t.Fatalf("missing metadata in log payload: %s", raw)
	}
	if _, leaked := meta["request_body"]; leaked {
		t.Fatalf("metadata must not include request_body: %#v", meta)
	}
	if meta["method"] != http.MethodPost || meta["path"] != "/api/v1/secret-endpoint" ||
		meta["status_code"] != float64(http.StatusBadRequest) || meta["request_id"] != "req-redact-1" {
		t.Fatalf("missing expected metadata fields: %#v", meta)
	}
	if _, hasDuration := meta["duration_ms"]; !hasDuration {
		t.Fatalf("missing duration_ms in metadata: %#v", meta)
	}
	if _, hasContentLen := meta["content_length"]; !hasContentLen {
		t.Fatalf("missing content_length in metadata: %#v", meta)
	}
}
