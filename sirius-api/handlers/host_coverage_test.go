package handlers

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/SiriusScan/go-api/sirius/host"
	"github.com/gofiber/fiber/v2"
)

func TestAddHostWithSourceCoverage(t *testing.T) {
	const (
		valid     = `{"version":1,"clean_checks":[]}`
		inventory = `,"software_inventory":{"packages":["a"]},"system_fingerprint":{"os":"linux"},"agent_metadata":{"id":"web-01"}`
		// The first decoding fails on this one, so the handler keeps only the basic report.
		badInventory = `,"software_inventory":[]`
	)
	applied := host.CoverageResult{Status: "applied"}
	invalid := host.CoverageResult{Status: "ignored", Reason: "invalid"}
	absent := host.CoverageResult{Status: "absent"}
	for _, tc := range []struct {
		name, extra, coverage string
		enhanced              bool
		result                host.CoverageResult
	}{
		{"valid", "", valid, false, applied},
		{"valid with inventory", inventory, valid, true, applied},
		{"valid with unsupported inventory", badInventory, valid, false, applied},
		{"wrong type", "", `"all"`, false, invalid},
		{"wrong type with inventory", inventory, `[1]`, true, invalid},
		{"null with inventory", inventory, `null`, true, absent},
		{"missing", "", "", false, absent},
		{"missing with inventory", inventory, "", true, absent},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var saved host.Report
			app := fiber.New()
			app.Post("/", func(c *fiber.Ctx) error {
				return addHostWithSource(c, func(r host.Report) (host.ReportResult, error) {
					saved = r
					return host.ReportResult{Coverage: tc.result}, nil
				})
			})
			body := `{"host":{"ip":"192.0.2.1","hostname":"web-1","ports":[{"number":22,"protocol":"tcp"}]},"source":{"name":"nmap"}` + tc.extra
			if tc.coverage != "" {
				body += `,"coverage":` + tc.coverage
			}
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body+"}"))
			req.Header.Set("Content-Type", "application/json")
			resp, err := app.Test(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			var got map[string]any
			if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
				t.Fatal(err)
			}

			if string(saved.Coverage) != tc.coverage {
				t.Errorf("coverage = %s, want %s", saved.Coverage, tc.coverage)
			}
			if saved.Host.Hostname != "web-1" || len(saved.Host.Ports) != 1 || saved.Source.Name != "nmap" {
				t.Errorf("report lost data: %+v", saved)
			}
			if tc.enhanced && (len(saved.SoftwareInventory) != 1 || len(saved.SystemFingerprint) != 1 || len(saved.AgentMetadata) != 1) {
				t.Errorf("report lost inventory: %+v", saved)
			}

			coverage := map[string]any{"status": tc.result.Status}
			if tc.result.Reason != "" {
				coverage["reason"] = tc.result.Reason
			}
			want := map[string]any{"message": "Host added successfully with source attribution",
				"source": "nmap", "host_ip": "192.0.2.1", "coverage": coverage}
			if tc.enhanced {
				want["message"] = "Host added successfully with enhanced SBOM data"
				for _, key := range []string{"enhanced_data_included", "software_inventory", "system_fingerprint", "agent_metadata"} {
					want[key] = true
				}
			}
			if resp.StatusCode != http.StatusOK || !reflect.DeepEqual(got, want) {
				t.Errorf("response %d = %v, want %v", resp.StatusCode, got, want)
			}
		})
	}
}

func TestReportStored(t *testing.T) {
	for _, tc := range []struct {
		name        string
		result      host.ReportResult
		invalidated bool
		log         string
	}{
		{"nothing changed", host.ReportResult{Coverage: host.CoverageResult{Status: "applied"}}, false, ""},
		{"resolved", host.ReportResult{Resolved: 1}, true, ""},
		{"reopened", host.ReportResult{Reopened: 1}, true, ""},
		{"ignored", host.ReportResult{Coverage: host.CoverageResult{Status: "ignored", Reason: "clock"}}, false, "level=WARN msg=\"Ignored report coverage\" source=nmap reason=clock\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var log bytes.Buffer
			previous := slog.Default()
			defer slog.SetDefault(previous)
			slog.SetDefault(slog.New(slog.NewTextHandler(&log, &slog.HandlerOptions{
				ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
					if a.Key == slog.TimeKey {
						return slog.Attr{}
					}
					return a
				},
			})))
			invalidated := false
			reportStored("nmap", tc.result, func() error { invalidated = true; return nil })
			if invalidated != tc.invalidated || log.String() != tc.log {
				t.Errorf("invalidated = %v, log = %q", invalidated, log.String())
			}
		})
	}
}
