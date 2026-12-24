package integration_tests

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/SiriusScan/sirius-api/routes"
	"github.com/gofiber/fiber/v2"
)

func TestMissingHost(t *testing.T) {
	if testing.Short() {
		t.Skip("requires PostgreSQL")
	}
	app := fiber.New()
	(&routes.HostRouteSetter{}).SetupRoutes(app)
	for _, suffix := range []string{
		"", "?enhanced=true", "?include=agent_metadata",
		"/sources", "/history", "/packages", "/fingerprint", "/software-stats",
	} {
		req := httptest.NewRequest(http.MethodGet, "/host/192.0.2.254"+suffix, nil)
		res, err := app.Test(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusNotFound {
			t.Errorf("GET %s returned %d, want 404", req.URL, res.StatusCode)
		}
	}
}
