package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/SiriusScan/go-api/sirius"
	"github.com/SiriusScan/go-api/sirius/host"
	"github.com/gofiber/fiber/v2"
	"gorm.io/gorm"
)

func TestGetAllVulnerabilitiesNilDBGuard(t *testing.T) {
	t.Parallel()

	called := false
	app := fiber.New()
	app.Get("/host/vulnerabilities/all", func(c *fiber.Ctx) error {
		return getAllVulnerabilities(c, func() *gorm.DB { return nil }, func() ([]host.VulnerabilitySummary, error) {
			called = true
			return nil, nil
		})
	})

	resp, err := app.Test(httptest.NewRequest(http.MethodGet, "/host/vulnerabilities/all", nil))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d, want %d", resp.StatusCode, http.StatusInternalServerError)
	}
	if called {
		t.Fatal("fetch should not be invoked when DB is nil")
	}
}

func TestGetAllVulnerabilitiesHandlerWithoutDBDoesNotPanic(t *testing.T) {
	app := fiber.New()
	app.Get("/host/vulnerabilities/all", GetAllVulnerabilities)

	resp, err := app.Test(httptest.NewRequest(http.MethodGet, "/host/vulnerabilities/all", nil))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d, want %d when DB is unavailable", resp.StatusCode, http.StatusInternalServerError)
	}
}

func TestGetAllVulnerabilitiesResponseSchemaAndEmptyArray(t *testing.T) {
	t.Parallel()

	nonNilDB := func() *gorm.DB { return &gorm.DB{} }

	t.Run("nil slice encodes as empty JSON array", func(t *testing.T) {
		app := fiber.New()
		app.Get("/host/vulnerabilities/all", func(c *fiber.Ctx) error {
			return getAllVulnerabilities(c, nonNilDB, func() ([]host.VulnerabilitySummary, error) {
				return nil, nil
			})
		})

		resp, err := app.Test(httptest.NewRequest(http.MethodGet, "/host/vulnerabilities/all", nil))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		var body []host.VulnerabilitySummary
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatalf("decode empty array: %v", err)
		}
		if body == nil || len(body) != 0 {
			t.Fatalf("body = %#v, want non-nil empty slice", body)
		}
	})

	t.Run("returns VulnerabilitySummary schema", func(t *testing.T) {
		app := fiber.New()
		app.Get("/host/vulnerabilities/all", func(c *fiber.Ctx) error {
			return getAllVulnerabilities(c, nonNilDB, func() ([]host.VulnerabilitySummary, error) {
				return []host.VulnerabilitySummary{
					{VID: "CVE-2026-0001", Title: "Test CVE", HostCount: 2, Description: "Desc", RiskScore: 7.5},
				}, nil
			})
		})

		resp, err := app.Test(httptest.NewRequest(http.MethodGet, "/host/vulnerabilities/all", nil))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status = %d, want 200", resp.StatusCode)
		}
		var rows []map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
			t.Fatal(err)
		}
		if len(rows) != 1 || rows[0]["vid"] != "CVE-2026-0001" || rows[0]["hostCount"] != float64(2) || rows[0]["riskScore"] != 7.5 {
			t.Fatalf("unexpected rows: %#v", rows)
		}
	})

	t.Run("propagates query errors as 500", func(t *testing.T) {
		app := fiber.New()
		app.Get("/host/vulnerabilities/all", func(c *fiber.Ctx) error {
			return getAllVulnerabilities(c, nonNilDB, func() ([]host.VulnerabilitySummary, error) {
				return nil, errors.New("query failed")
			})
		})

		resp, err := app.Test(httptest.NewRequest(http.MethodGet, "/host/vulnerabilities/all", nil))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()

		if resp.StatusCode != http.StatusInternalServerError {
			t.Fatalf("status = %d, want 500", resp.StatusCode)
		}
	})
}

func TestAddHostValidatesReportBeforeEnrichment(t *testing.T) {
	t.Parallel()

	app := fiber.New()
	app.Post("/host/", AddHost)

	cases := []struct {
		name string
		body string
	}{
		{"invalid CIDR ip", `{"ip":"192.168.1.0/24"}`},
		{"port out of range high", `{"ip":"192.0.2.10","ports":[{"number":70000,"protocol":"tcp","state":"open"}]}`},
		{"port out of range negative", `{"ip":"192.0.2.10","ports":[{"number":-1,"protocol":"tcp","state":"open"}]}`},
		{"empty vulnerability vid", `{"ip":"192.0.2.10","vulnerabilities":[{"vid":"","title":"bad"}]}`},
		{"confidence above 1", `{"ip":"192.0.2.10","vulnerabilities":[{"vid":"CVE-2026-0001","confidence":1.5}]}`},
		{"confidence negative", `{"ip":"192.0.2.10","vulnerabilities":[{"vid":"CVE-2026-0001","confidence":-0.2}]}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/host/", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			resp, err := app.Test(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", resp.StatusCode)
			}
		})
	}
}

func TestAddHostWithSourceValidatesReportBeforeEnrichment(t *testing.T) {
	t.Parallel()

	app := fiber.New()
	app.Post("/host/with-source", AddHostWithSource)

	cases := []struct {
		name string
		body string
	}{
		{"invalid port number", `{"host":{"ip":"192.0.2.11","ports":[{"number":65536,"protocol":"tcp"}]},"source":{"name":"nmap"}}`},
		{"empty vid", `{"host":{"ip":"192.0.2.11","vulnerabilities":[{"vid":"  "}]},"source":{"name":"nmap"}}`},
		{"invalid confidence", `{"host":{"ip":"192.0.2.11","vulnerabilities":[{"vid":"CVE-2026-0002","confidence":2.0}]},"source":{"name":"nmap"}}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/host/with-source", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			resp, err := app.Test(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", resp.StatusCode)
			}
		})
	}
}

func TestAddHostDecodeReportNumbersPreservesLargeIntegers(t *testing.T) {
	t.Parallel()

	const body = `{"ip":"192.0.2.12","vulnerabilities":[{"vid":"CVE-2026-0003","riskScore":5,"metadata":{"sequence":9007199254740993}}]}`
	var decoded sirius.Host
	if err := decodeReportNumbers([]byte(body), &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Vulnerabilities) != 1 {
		t.Fatalf("got %d vulns, want 1", len(decoded.Vulnerabilities))
	}
	if got := decoded.Vulnerabilities[0].Metadata["sequence"]; got != json.Number("9007199254740993") {
		t.Fatalf("sequence = %#v (%T), want json.Number(9007199254740993)", got, got)
	}
}

func TestUpdateHostValidatesSingleHostIPAndReport(t *testing.T) {
	t.Parallel()

	app := fiber.New()
	app.Put("/host/:id", UpdateHost)

	cases := []struct {
		name string
		path string
		body string
	}{
		{"domain instead of IP", "/host/example.com", `{"hostname":"web-1"}`},
		{"CIDR target", "/host/192.168.1.0%2F24", `{"hostname":"web-1"}`},
		{"IP range target", "/host/10.0.0.1-10.0.0.5", `{"hostname":"web-1"}`},
		{"invalid port number", "/host/192.0.2.15", `{"ports":[{"number":70000,"protocol":"tcp"}]}`},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPut, tc.path, strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			resp, err := app.Test(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400", resp.StatusCode)
			}
		})
	}
}
