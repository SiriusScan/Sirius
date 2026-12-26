package integration_tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/SiriusScan/go-api/sirius/host"
	"github.com/SiriusScan/go-api/sirius/migrate"
	"github.com/SiriusScan/go-api/sirius/postgres"
	"github.com/SiriusScan/go-api/sirius/postgres/models"
	"github.com/SiriusScan/sirius-api/routes"
	"github.com/gofiber/fiber/v2"
)

// SIRIUS_API_TEST_DSN must point to a disposable PostgreSQL database: the test
// migrates it and leaves its rows there.
func TestFindingResolutionRoutes(t *testing.T) {
	dsn := os.Getenv("SIRIUS_API_TEST_DSN")
	if dsn == "" {
		t.Skip("set SIRIUS_API_TEST_DSN to a disposable PostgreSQL database")
	}
	if postgres.IsConnected() {
		t.Fatal("the SDK is already connected to another database")
	}
	target, err := url.Parse(dsn)
	if err != nil {
		t.Fatal("SIRIUS_API_TEST_DSN is not a URL")
	}
	password, _ := target.User.Password()
	for name, value := range map[string]string{
		"DB_HOST": target.Hostname(), "DB_PORT": target.Port(), "DB_NAME": strings.TrimPrefix(target.Path, "/"),
		"DB_USER": target.User.Username(), "DB_PASSWORD": password, "DB_SSLMODE": target.Query().Get("sslmode"),
		"VALKEY_ADDR": "127.0.0.1:1", // Never touch a real cache.
	} {
		t.Setenv(name, value)
	}
	db := postgres.GetDB()
	if db == nil {
		t.Fatal(postgres.GetConnectionError())
	}
	if err := migrate.Up(db); err != nil {
		t.Fatal(err)
	}

	app := fiber.New()
	(&routes.HostRouteSetter{}).SetupRoutes(app)
	send := func(method, path, body string, out any) {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		resp, err := app.Test(req, -1)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s %s: status %d", method, path, resp.StatusCode)
		}
		if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
			t.Fatal(err)
		}
	}

	now := time.Now().UTC()
	vid := fmt.Sprintf("TEST-%d", now.UnixNano())
	var list struct {
		ID    string                   `json:"vulnerability_id"`
		Hosts []host.VulnerabilityHost `json:"hosts"`
	}
	send(http.MethodGet, "/vulnerability/"+vid+"/hosts", "", &list)
	if list.ID != vid || list.Hosts == nil || len(list.Hosts) != 0 {
		t.Fatalf("unknown vulnerability: %+v", list)
	}

	// A described catalog entry keeps enrichment off the network.
	if err := db.Create(&models.Vulnerability{VID: vid, Title: "test", Description: "test finding"}).Error; err != nil {
		t.Fatal(err)
	}
	check := `"id":"template:TEST","revision":"sha256:` + strings.Repeat("a", 64) + `","context":"agent:web-01;uid:0;env:1"`
	finding := `{"vid":"` + vid + `","title":"test","description":"test finding","metadata":{"check":{` + check + `}}}`
	report := func(start time.Time, finding, clean, extra string) {
		t.Helper()
		at := func(d time.Duration) string { return start.Add(d).Format(time.RFC3339Nano) }
		body := fmt.Sprintf(`{"host":{"ip":"192.0.2.77","hid":"web-01","vulnerabilities":[%s]},"source":{"name":"test"}%s,
			"coverage":{"version":1,"started_at":%q,"completed_at":%q,"sent_at":%q,"clean_checks":[%s]}}`,
			finding, extra, at(0), at(time.Second), time.Now().UTC().Format(time.RFC3339Nano), clean)
		var stored struct {
			Coverage host.CoverageResult `json:"coverage"`
		}
		send(http.MethodPost, "/host/with-source", body, &stored)
		if stored.Coverage.Status != "applied" {
			t.Fatalf("coverage = %+v", stored.Coverage)
		}
	}
	expect := func(status string) {
		t.Helper()
		send(http.MethodGet, "/vulnerability/"+vid+"/hosts", "", &list)
		if len(list.Hosts) != 1 || list.Hosts[0].IP != "192.0.2.77" || list.Hosts[0].Source != "test" || list.Hosts[0].Status != status {
			t.Fatalf("hosts = %+v, want one %s", list.Hosts, status)
		}
	}
	clean := "{" + check + `,"port":0,"protocol":""}`

	report(now.Add(-time.Minute), finding, "", "")
	expect("active")
	// Once through the basic and once through the enhanced branch.
	report(now.Add(-50*time.Second), "", clean, "")
	expect("resolved")
	report(now.Add(-40*time.Second), finding, "", "")
	expect("active")
	report(now.Add(-30*time.Second), "", clean, `,"agent_metadata":{"id":"web-01"}`)
	expect("resolved")
}
