package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/SiriusScan/go-api/sirius/store"
	"github.com/gofiber/fiber/v2"
)

type scanResetStoreFixture struct {
	store.KVStore
	deleteErr error
	deleted   []string
}

func (s *scanResetStoreFixture) DeleteValue(_ context.Context, key string) error {
	s.deleted = append(s.deleted, key)
	return s.deleteErr
}

func (s *scanResetStoreFixture) Close() error { return nil }

func TestProjectScanStatusExtractsHostEntriesAndTargets(t *testing.T) {
	t.Parallel()

	scan := map[string]any{
		"id":     "scan-123",
		"status": "running",
		"targets": []any{
			"192.0.2.0/24",
			map[string]any{"value": "198.51.100.10", "type": "single_ip"},
			map[string]any{"hostname": "app.example.test"},
		},
		"hosts": []any{
			"192.0.2.1",
			map[string]any{"id": "host-2", "ip": "192.0.2.2", "hostname": "db-1", "sources": []any{"network"}},
			map[string]any{"id": "missing-ip", "hostname": "orphan"},
		},
		"hosts_completed": float64(2),
		"vulnerabilities": []any{map[string]any{"id": "CVE-2026-0001"}},
		"start_time":      "2026-12-12T00:00:00Z",
	}

	got := projectScanStatus(scan)

	wantTargets := []string{"192.0.2.0/24", "198.51.100.10", "app.example.test"}
	if !reflect.DeepEqual(got.Targets, wantTargets) {
		t.Fatalf("Targets = %v, want %v", got.Targets, wantTargets)
	}
	wantHosts := []string{"192.0.2.1", "192.0.2.2"}
	if !reflect.DeepEqual(got.Hosts, wantHosts) {
		t.Fatalf("Hosts = %v, want %v", got.Hosts, wantHosts)
	}
	if got.TotalHosts != 3 || got.HostsCompleted != 2 || got.Vulnerabilities != 1 {
		t.Fatalf("unexpected counts: %+v", got)
	}
}

func TestResetScanStateHandlesDeleteErrors(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name        string
		openErr     error
		deleteErr   error
		wantStatus  int
		wantSuccess bool
	}{
		{"success", nil, nil, http.StatusOK, true},
		{"not found error treated as already idle", nil, store.ErrKeyNotFound, http.StatusOK, true},
		{"string not found error treated as already idle", nil, errors.New("key not found"), http.StatusOK, true},
		{"real valkey delete error returns 500", nil, errors.New("READONLY You can't write against a read only replica"), http.StatusInternalServerError, false},
		{"store connect error returns 500", errors.New("connection refused"), nil, http.StatusInternalServerError, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fixture := &scanResetStoreFixture{deleteErr: tc.deleteErr}
			app := fiber.New()
			app.Post("/api/v1/scans/reset", func(c *fiber.Ctx) error {
				return resetScanState(c, func() (store.KVStore, error) {
					if tc.openErr != nil {
						return nil, tc.openErr
					}
					return fixture, nil
				})
			})

			resp, err := app.Test(httptest.NewRequest(http.MethodPost, "/api/v1/scans/reset", nil))
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()

			if resp.StatusCode != tc.wantStatus {
				t.Fatalf("status = %d, want %d", resp.StatusCode, tc.wantStatus)
			}
			var body map[string]any
			if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if body["success"] != tc.wantSuccess {
				t.Fatalf("body = %#v, want success=%v", body, tc.wantSuccess)
			}
		})
	}
}
