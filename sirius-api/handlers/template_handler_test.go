package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/SiriusScan/go-api/sirius/store"
	"github.com/gofiber/fiber/v2"
)

func TestNormalizeTemplateEnabledScripts(t *testing.T) {
	t.Parallel()

	longestModuleID := "scribe:" + strings.Repeat("a", 128)
	tests := []struct {
		name     string
		input    []string
		expected []string
	}{
		{
			name:     "keeps plain NSE names",
			input:    []string{"http-title"},
			expected: []string{"http-title"},
		},
		{
			name:     "canonicalizes path-based script refs",
			input:    []string{"scripts/http-title.nse", " vulners ", "custom/ssl-cert.NSE/"},
			expected: []string{"http-title", "vulners", "ssl-cert"},
		},
		{
			name:     "deduplicates canonical collisions",
			input:    []string{"scripts/http-title.nse", "http-title", "scripts/http-title.nse"},
			expected: []string{"http-title"},
		},
		{
			name:     "wildcard replaces NSE names and defaults",
			input:    []string{"scripts/http-title.nse", "*", "vulners", "sirius:defaults", "*"},
			expected: []string{"*"},
		},
		{
			name:     "wildcard retains distinct Scribe references in order",
			input:    []string{"scribe:z", "scripts/foo.nse", "*", "scribe:a", "scribe:z", "sirius:defaults", "*"},
			expected: []string{"*", "scribe:z", "scribe:a"},
		},
		{
			name:     "keeps defaults alongside explicit refs",
			input:    []string{"scripts/foo.nse", " sirius:defaults ", "scribe:x", "sirius:defaults"},
			expected: []string{"foo", "sirius:defaults", "scribe:x"},
		},
		{
			name:     "keeps NSE punctuation and length",
			input:    []string{"A.b_C-d+1", strings.Repeat("a", 128)},
			expected: []string{"A.b_C-d+1", strings.Repeat("a", 128)},
		},
		{
			name: "empty slice",
		},
		{
			name:     "only blank entries",
			input:    []string{"", " \t"},
			expected: []string{},
		},
		{
			name:     "drops empty values",
			input:    []string{"", "   ", "scripts/banner.nse"},
			expected: []string{"banner"},
		},
		{
			name:     "preserves valid Scribe references after trimming",
			input:    []string{" scribe:0.sample_module.nse \t", longestModuleID},
			expected: []string{"scribe:0.sample_module.nse", longestModuleID},
		},
		{
			name:     "deduplicates mixed references in order",
			input:    []string{"scripts/foo.nse", "scribe:foo", "bar", " scribe:foo ", "scribe:bar", "foo"},
			expected: []string{"foo", "scribe:foo", "bar", "scribe:bar"},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			got, err := normalizeTemplateEnabledScripts(tt.input)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, tt.expected) {
				t.Fatalf("normalizeTemplateEnabledScripts(%v) = %v, want %v", tt.input, got, tt.expected)
			}
		})
	}
}

func TestAgentOnlyProfileValidation(t *testing.T) {
	p := &Template{ID: "custom-agent", Name: "Custom agent", ScanOptions: TemplateOptions{ScanTypes: []string{}}}
	for _, agent := range []*AgentScanConfig{nil, {}, {Enabled: true}} {
		p.ScanOptions.AgentScan = agent
		wantValid := agent != nil && agent.Enabled
		if err := validateTemplate(p); (err == nil) != wantValid {
			t.Fatalf("agent=%+v: unexpected validation result: %v", agent, err)
		}
	}
}

func TestScribeOnlyVulnerabilityTemplate(t *testing.T) {
	t.Parallel()

	template := &Template{
		ID:             "scribe-only",
		Name:           "Scribe only",
		EnabledScripts: []string{" scribe:sample-module "},
		ScanOptions:    TemplateOptions{ScanTypes: []string{"vulnerability"}},
	}

	if err := normalizeTemplate(template); err != nil {
		t.Fatal(err)
	}
	if err := validateTemplate(template); err != nil {
		t.Fatal(err)
	}

	expected := []string{"scribe:sample-module"}
	if !reflect.DeepEqual(template.EnabledScripts, expected) {
		t.Fatalf("normalizeTemplate() enabled scripts = %v, want %v", template.EnabledScripts, expected)
	}
}

func TestTemplateWritesWarnAndFailOpenOnInvalidScriptEntries(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		method     string
		path       string
		scripts    []string
		wantStatus int
		wantSaved  []string
	}{
		{"invalid Scribe ID skipped with warning", http.MethodPost, "/templates/", []string{"scribe:Foo", "http-title"}, http.StatusCreated, []string{"http-title"}},
		{"comma expression skipped with warning", http.MethodPost, "/templates/", []string{"a,b"}, http.StatusCreated, []string{}},
		{"boolean expression after wildcard skipped", http.MethodPut, "/templates/test", []string{"*", "default and safe"}, http.StatusOK, []string{"*"}},
		{"unknown namespace skipped", http.MethodPost, "/templates/", []string{"sirius:other", "scribe:valid-mod"}, http.StatusCreated, []string{"scribe:valid-mod"}},
		{"NSE glob preserved", http.MethodPost, "/templates/", []string{"http-vuln-*", "ssl-*"}, http.StatusCreated, []string{"http-vuln-*", "ssl-*"}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			state := &templateStoreFixture{values: make(map[string]string)}
			const key = templateKeyPrefix + "test"
			if tt.method == http.MethodPut {
				state.values[key] = `{"id":"test","type":"custom","enabled_scripts":["scribe:x"]}`
			}
			body, err := json.Marshal(Template{
				ID:             "test",
				Name:           "Test template",
				EnabledScripts: tt.scripts,
				ScanOptions:    TemplateOptions{ScanTypes: []string{"vulnerability"}},
			})
			if err != nil {
				t.Fatal(err)
			}
			var saved Template
			requestTemplate(t, newTemplateTestApp(state), tt.method, tt.path, string(body), tt.wantStatus, &saved)
			if !reflect.DeepEqual(saved.EnabledScripts, tt.wantSaved) && !(len(saved.EnabledScripts) == 0 && len(tt.wantSaved) == 0) {
				t.Errorf("saved scripts = %v, want %v", saved.EnabledScripts, tt.wantSaved)
			}
		})
	}
}

func TestNormalizeTemplateRejectsInvalidScriptEntries(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct{ name, entry string }{
		{"empty Scribe ID", "scribe:"},
		{"uppercase Scribe ID", "scribe:Foo"},
		{"slash in Scribe ID", "scribe:foo/bar"},
		{"space in Scribe ID", "scribe:foo bar"},
		{"punctuation starts Scribe ID", "scribe:.foo"},
		{"overlong Scribe ID", "scribe:" + strings.Repeat("a", 129)},
		{"uppercase namespace", "Scribe:x"},
		{"unknown Sirius entry", "sirius:other"},
		{"uppercase defaults", "sirius:Defaults"},
		{"double NSE suffix", "scripts/http-title.nse.NSE/"},
		{"colon in path", "scripts:old/foo.nse"},
		{"namespaced basename", "scripts/scribe:x"},
		{"comma expression", "a,b"},
		{"boolean expression", "default and safe"},
		{"double dots in NSE name", "http..foo"},
		{"punctuation starts NSE name", "-foo"},
		{"overlong NSE name", strings.Repeat("a", 129)},
		{"invalid path basename", "scripts/a,b.NSE"},
		{"empty NSE basename", "scripts/.nse"},
		{"all slashes", "///"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, err := normalizeTemplateEnabledScripts([]string{"*", tt.entry})
			if err == nil || !strings.Contains(err.Error(), tt.entry) {
				t.Fatalf("error = %v, want it to name %q", err, tt.entry)
			}
		})
	}
}

type templateStoreFixture struct {
	store.KVStore
	values map[string]string
}

func (s *templateStoreFixture) GetValue(_ context.Context, key string) (store.ValkeyResponse, error) {
	value, ok := s.values[key]
	if !ok {
		return store.ValkeyResponse{}, store.ErrKeyNotFound
	}
	return store.ValkeyResponse{Message: store.ValkeyValue{Value: value}}, nil
}

func (s *templateStoreFixture) SetValue(_ context.Context, key, value string) error {
	s.values[key] = value
	return nil
}

func (s *templateStoreFixture) DeleteValue(_ context.Context, key string) error {
	delete(s.values, key)
	return nil
}

func (s *templateStoreFixture) Close() error { return nil }

func newTemplateTestApp(state *templateStoreFixture) *fiber.App {
	openStore := func() (store.KVStore, error) { return state, nil }
	app := fiber.New()
	app.Get("/templates/", func(c *fiber.Ctx) error { return getTemplates(c, openStore) })
	app.Get("/templates/:id", func(c *fiber.Ctx) error { return getTemplate(c, openStore) })
	app.Post("/templates/", func(c *fiber.Ctx) error { return createTemplate(c, openStore) })
	app.Put("/templates/:id", func(c *fiber.Ctx) error { return updateTemplate(c, openStore) })
	app.Delete("/templates/:id", func(c *fiber.Ctx) error { return deleteTemplate(c, openStore) })
	return app
}

func requestTemplate(t *testing.T, app *fiber.App, method, path, body string, wantStatus int, result any) {
	t.Helper()

	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	resp, err := app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != wantStatus {
		t.Fatalf("%s %s status = %d, want %d", method, path, resp.StatusCode, wantStatus)
	}
	if result != nil {
		if err := json.NewDecoder(resp.Body).Decode(result); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTemplateWildcardPreservesExplicitModules(t *testing.T) {
	t.Parallel()

	const key = templateKeyPrefix + "test"
	const body = `{"id":"test","name":"Test template","enabled_scripts":["scribe:z","*","http-title","sirius:defaults","scribe:x","scribe:z"],"scan_options":{"scan_types":["vulnerability"]}}`
	want := []string{"*", "scribe:z", "scribe:x"}

	for _, tt := range []struct {
		name, method, path string
		status             int
	}{
		{"create", http.MethodPost, "/templates/", http.StatusCreated},
		{"update", http.MethodPut, "/templates/test", http.StatusOK},
		{"get", http.MethodGet, "/templates/test", http.StatusOK},
		{"list", http.MethodGet, "/templates/", http.StatusOK},
	} {
		t.Run(tt.name, func(t *testing.T) {
			state := &templateStoreFixture{values: make(map[string]string)}
			if tt.method != http.MethodPost {
				state.values[key] = body
				state.values[templateListKey] = `{"templates":["test"]}`
			}

			var result Template
			if tt.name == "list" {
				var templates []Template
				requestTemplate(t, newTemplateTestApp(state), tt.method, tt.path, "", tt.status, &templates)
				if len(templates) == 0 || templates[0].ID != "test" {
					t.Fatalf("missing test template in %v", templates)
				}
				result = templates[0]
			} else {
				requestTemplate(t, newTemplateTestApp(state), tt.method, tt.path, body, tt.status, &result)
			}
			if !reflect.DeepEqual(result.EnabledScripts, want) {
				t.Fatalf("enabled scripts = %v, want %v", result.EnabledScripts, want)
			}
			if tt.method == http.MethodPost || tt.method == http.MethodPut {
				var stored Template
				if err := json.Unmarshal([]byte(state.values[key]), &stored); err != nil {
					t.Fatal(err)
				}
				if !reflect.DeepEqual(stored.EnabledScripts, want) {
					t.Fatalf("stored scripts = %v, want %v", stored.EnabledScripts, want)
				}
			}
		})
	}
}

func TestLegacyTemplateCanBeReadRepairedOrDeleted(t *testing.T) {
	const key = templateKeyPrefix + "legacy"
	const raw = `{"id":"legacy","name":"Legacy template","type":"custom","enabled_scripts":["scribe:Foo","a,b","scribe:x"],"scan_options":{"scan_types":["vulnerability"]}}`
	const repaired = `{"name":"Repaired template","enabled_scripts":["sirius:defaults","scribe:x"],"scan_options":{"scan_types":["vulnerability"]}}`

	var logs bytes.Buffer
	originalLogger := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(originalLogger) })

	for _, action := range []string{"list", "get", "update", "delete"} {
		t.Run(action, func(t *testing.T) {
			logs.Reset()
			state := &templateStoreFixture{values: map[string]string{
				key:             raw,
				templateListKey: `{"templates":["legacy"]}`,
			}}
			app := newTemplateTestApp(state)
			var result Template
			switch action {
			case "list":
				var templates []Template
				requestTemplate(t, app, http.MethodGet, "/templates/", "", http.StatusOK, &templates)
				if len(templates) == 0 || templates[0].ID != "legacy" {
					t.Fatalf("missing legacy template in %v", templates)
				}
				result = templates[0]
			case "get":
				requestTemplate(t, app, http.MethodGet, "/templates/legacy", "", http.StatusOK, &result)
			case "update":
				requestTemplate(t, app, http.MethodPut, "/templates/legacy", repaired, http.StatusOK, &result)
				if err := json.Unmarshal([]byte(state.values[key]), &result); err != nil {
					t.Fatal(err)
				}
				if want := []string{"sirius:defaults", "scribe:x"}; !reflect.DeepEqual(result.EnabledScripts, want) {
					t.Fatalf("repaired scripts = %v, want %v", result.EnabledScripts, want)
				}
			case "delete":
				requestTemplate(t, app, http.MethodDelete, "/templates/legacy", "", http.StatusNoContent, nil)
				if _, exists := state.values[key]; exists || state.values[templateListKey] != `{"templates":[]}` {
					t.Fatalf("legacy template still present in store: %v", state.values)
				}
			}
			if action == "get" || action == "list" {
				if want := []string{"scribe:x"}; !reflect.DeepEqual(result.EnabledScripts, want) {
					t.Fatalf("enabled scripts = %v, want %v", result.EnabledScripts, want)
				}
				if state.values[key] != raw {
					t.Fatal("read modified the stored profile")
				}
			}
			if log := logs.String(); strings.Count(log, "level=WARN") != 1 || !strings.Contains(log, "template_id=legacy") ||
				!strings.Contains(log, "scribe:Foo") || !strings.Contains(log, "a,b") {
				t.Fatalf("expected one warning for both invalid entries, got %s", log)
			}
		})
	}
}

func TestTemplateScribePolicyArgsRoundTrip(t *testing.T) {
	state := &templateStoreFixture{values: map[string]string{}}
	app := newTemplateTestApp(state)
	const explicit = `{"id":"private-web","name":"Private web","enabled_scripts":["scribe:web-origin-policy"],"scan_options":{"scan_types":["vulnerability"]},"scribe_policy_args":{"web-origin-policy":{"resource_port":8443,"resource_path":"/internal","required":true}}}`
	var got Template
	requestTemplate(t, app, http.MethodPost, "/templates/", explicit, http.StatusCreated, nil)
	requestTemplate(t, app, http.MethodGet, "/templates/private-web", "", http.StatusOK, &got)
	args := got.ScribePolicyArgs["web-origin-policy"]
	if string(args["resource_port"]) != "8443" || string(args["resource_path"]) != `"/internal"` || string(args["required"]) != "true" {
		t.Fatalf("policy arguments lost their JSON types: %v", args)
	}
	const legacyEdit = `{"id":"private-web","name":"Renamed","enabled_scripts":["scribe:web-origin-policy"],"scan_options":{"scan_types":["vulnerability"]}}`
	var renamed Template
	requestTemplate(t, app, http.MethodPut, "/templates/private-web", legacyEdit, http.StatusOK, &renamed)
	if !reflect.DeepEqual(renamed.ScribePolicyArgs, got.ScribePolicyArgs) {
		t.Fatalf("legacy update changed policy settings: %v", renamed.ScribePolicyArgs)
	}

	for _, body := range []string{
		strings.Replace(explicit, "scribe:web-origin-policy", "http-title", 1),
		strings.Replace(explicit, "8443", "null", 1),
		strings.Replace(explicit, "8443", "1.5", 1),
		strings.Replace(explicit, "8443", "2147483648", 1),
		strings.Replace(explicit, "8443", `{"headers":"fixture"}`, 1),
	} {
		requestTemplate(t, app, http.MethodPut, "/templates/private-web", body, http.StatusBadRequest, nil)
	}
	defaults := strings.Replace(explicit, "scribe:web-origin-policy", "sirius:defaults", 1)
	requestTemplate(t, app, http.MethodPut, "/templates/private-web", defaults, http.StatusOK, nil)
	requestTemplate(t, app, http.MethodGet, "/templates/private-web", "", http.StatusOK, &got)
	if !reflect.DeepEqual(got.EnabledScripts, []string{"sirius:defaults"}) {
		t.Fatalf("policy args changed selection: %v", got.EnabledScripts)
	}
	var cleared Template
	clear := strings.TrimSuffix(legacyEdit, "}") + `,"scribe_policy_args":{}}`
	requestTemplate(t, app, http.MethodPut, "/templates/private-web", clear, http.StatusOK, &cleared)
	if len(cleared.ScribePolicyArgs) != 0 {
		t.Fatalf("explicit clear kept policy settings: %v", cleared.ScribePolicyArgs)
	}
	requestTemplate(t, app, http.MethodPut, "/templates/private-web", explicit, http.StatusOK, nil)
	var removed Template
	withoutModule := strings.Replace(legacyEdit, "scribe:web-origin-policy", "http-title", 1)
	requestTemplate(t, app, http.MethodPut, "/templates/private-web", withoutModule, http.StatusOK, &removed)
	if len(removed.ScribePolicyArgs) != 0 {
		t.Fatalf("legacy update kept settings for a deselected module: %v", removed.ScribePolicyArgs)
	}
}

// The profile editor always sends scribe_policy_args. Falsy scalars keep their
// JSON type, and settings for a deselected module are left out of the payload.
func TestTemplateEditorPolicyArgsPayload(t *testing.T) {
	state := &templateStoreFixture{values: map[string]string{}}
	app := newTemplateTestApp(state)
	const created = `{"id":"tls-mail","name":"TLS and mail","type":"custom","enabled_scripts":["sirius:defaults","scribe:tls-negotiation"],"scan_options":{"scan_types":["vulnerability"]},"scribe_policy_args":{"tls-negotiation":{"endpoint_port":443,"sni":"mail.example.test","policy_id":"0"},"mail-capabilities":{"require_starttls":false}}}`
	requestTemplate(t, app, http.MethodPost, "/templates/", created, http.StatusCreated, nil)
	var got Template
	requestTemplate(t, app, http.MethodGet, "/templates/tls-mail", "", http.StatusOK, &got)
	if string(got.ScribePolicyArgs["mail-capabilities"]["require_starttls"]) != "false" ||
		string(got.ScribePolicyArgs["tls-negotiation"]["endpoint_port"]) != "443" ||
		string(got.ScribePolicyArgs["tls-negotiation"]["policy_id"]) != `"0"` {
		t.Fatalf("editor settings lost their JSON types: %v", got.ScribePolicyArgs)
	}

	// Deselecting TLS: the editor sends only the settings still covered.
	const deselected = `{"id":"tls-mail","name":"TLS and mail","type":"custom","enabled_scripts":["sirius:defaults"],"scan_options":{"scan_types":["vulnerability"]},"scribe_policy_args":{"mail-capabilities":{"require_starttls":false}}}`
	var updated Template
	requestTemplate(t, app, http.MethodPut, "/templates/tls-mail", deselected, http.StatusOK, &updated)
	if _, kept := updated.ScribePolicyArgs["tls-negotiation"]; kept || string(updated.ScribePolicyArgs["mail-capabilities"]["require_starttls"]) != "false" {
		t.Fatalf("deselection kept the wrong settings: %v", updated.ScribePolicyArgs)
	}

	// Clearing every setting sends an explicit empty object.
	cleared := strings.Replace(deselected, `{"mail-capabilities":{"require_starttls":false}}`, `{}`, 1)
	requestTemplate(t, app, http.MethodPut, "/templates/tls-mail", cleared, http.StatusOK, nil)
	var reread Template
	requestTemplate(t, app, http.MethodGet, "/templates/tls-mail", "", http.StatusOK, &reread)
	if len(reread.ScribePolicyArgs) != 0 {
		t.Fatalf("explicit clear kept settings: %v", reread.ScribePolicyArgs)
	}
	requestTemplate(t, app, http.MethodPost, "/templates/", strings.Replace(cleared, "tls-mail", "empty-args", 1), http.StatusCreated, nil)
}

func TestGetTemplateCoreProfileFallbacks(t *testing.T) {
	t.Parallel()

	t.Run("full-scan and agent-only return 200 when absent from Valkey", func(t *testing.T) {
		state := &templateStoreFixture{values: map[string]string{
			templateKeyPrefix + "quick": `{"id":"quick","name":"Quick","type":"system","enabled_scripts":["http-title"],"scan_options":{"scan_types":["discovery"],"port_range":"1-1000"}}`,
		}}
		app := newTemplateTestApp(state)

		var full Template
		requestTemplate(t, app, http.MethodGet, "/templates/full-scan", "", http.StatusOK, &full)
		if full.ID != "full-scan" || full.Type != "system" || full.ScanOptions.AgentScan == nil || !full.ScanOptions.AgentScan.Enabled {
			t.Fatalf("unexpected full-scan fallback: %+v", full)
		}
		if full.ScanOptions.PortRange != "1-1000" || !reflect.DeepEqual(full.EnabledScripts, []string{"http-title"}) {
			t.Fatalf("full-scan did not inherit quick baseline: %+v", full)
		}

		var agentOnly Template
		requestTemplate(t, app, http.MethodGet, "/templates/agent-only", "", http.StatusOK, &agentOnly)
		if agentOnly.ID != "agent-only" || agentOnly.Type != "system" || agentOnly.ScanOptions.AgentScan == nil || !agentOnly.ScanOptions.AgentScan.Enabled {
			t.Fatalf("unexpected agent-only fallback: %+v", agentOnly)
		}
		if len(agentOnly.ScanOptions.ScanTypes) != 0 {
			t.Fatalf("agent-only should have no network scan_types, got %v", agentOnly.ScanOptions.ScanTypes)
		}
	})

	t.Run("stored full-scan wins over fallback and unknown ID still 404s", func(t *testing.T) {
		state := &templateStoreFixture{values: map[string]string{
			templateKeyPrefix + "full-scan": `{"id":"full-scan","name":"Custom Stored Full","type":"system","enabled_scripts":["vulners"],"scan_options":{"scan_types":["vulnerability"]}}`,
		}}
		app := newTemplateTestApp(state)

		var stored Template
		requestTemplate(t, app, http.MethodGet, "/templates/full-scan", "", http.StatusOK, &stored)
		if stored.Name != "Custom Stored Full" {
			t.Fatalf("expected stored template to win, got %+v", stored)
		}

		requestTemplate(t, app, http.MethodGet, "/templates/does-not-exist", "", http.StatusNotFound, nil)
	})
}

func TestCreateTemplateRejectsReservedSystemIDs(t *testing.T) {
	t.Parallel()

	reservedIDs := []string{"high-risk", "all", "quick", "full-scan", "agent-only"}
	for _, id := range reservedIDs {
		t.Run(id, func(t *testing.T) {
			state := &templateStoreFixture{values: make(map[string]string)}
			app := newTemplateTestApp(state)

			body, err := json.Marshal(Template{
				ID:             id,
				Name:           "Hijack " + id,
				EnabledScripts: []string{"http-title"},
				ScanOptions:    TemplateOptions{ScanTypes: []string{"vulnerability"}},
			})
			if err != nil {
				t.Fatal(err)
			}
			requestTemplate(t, app, http.MethodPost, "/templates/", string(body), http.StatusBadRequest, nil)
			if _, stored := state.values[templateKeyPrefix+id]; stored {
				t.Fatalf("reserved template ID %q must not be persisted", id)
			}
		})
	}
}
