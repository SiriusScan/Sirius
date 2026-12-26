package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/SiriusScan/go-api/sirius/store"
	"github.com/SiriusScan/go-api/sirius/store/templates"
	"github.com/gofiber/fiber/v2"
	"gopkg.in/yaml.v3"
)

const fixtureYAML = `id: test-cve-2026-0001
info:
  name: Test CVE 2026-0001
  author: tester
  severity: high
  description: Detects a fictional vulnerability used in unit tests.
  version: 1.0.0
  tags:
    - test
detection:
  steps:
    - type: command
      platforms:
        - linux
        - darwin
      command: "echo vulnerable"
`

func parseFixture(t *testing.T) *AgentTemplateYAML {
	t.Helper()
	var tpl AgentTemplateYAML
	if err := yaml.Unmarshal([]byte(fixtureYAML), &tpl); err != nil {
		t.Fatalf("failed to parse fixture YAML: %v", err)
	}
	return &tpl
}

func TestBuildTemplateRecord_EnvelopeShape(t *testing.T) {
	tpl := parseFixture(t)
	raw := []byte(fixtureYAML)

	rec, checksum, err := buildTemplateRecord(tpl, raw, true, time.Time{})
	if err != nil {
		t.Fatalf("buildTemplateRecord returned error: %v", err)
	}
	if checksum == "" {
		t.Fatal("expected non-empty checksum")
	}

	envBytes, err := templates.EncodeTemplate(rec)
	if err != nil {
		t.Fatalf("EncodeTemplate: %v", err)
	}
	metaBytes, err := templates.EncodeMeta(rec)
	if err != nil {
		t.Fatalf("EncodeMeta: %v", err)
	}

	var envelope templates.TemplateRecord
	if err := json.Unmarshal(envBytes, &envelope); err != nil {
		t.Fatalf("envelope is not valid JSON of TemplateRecord: %v", err)
	}

	if envelope.ID != "test-cve-2026-0001" {
		t.Errorf("envelope ID mismatch: got %q", envelope.ID)
	}
	if envelope.Severity != "high" {
		t.Errorf("envelope Severity mismatch: got %q", envelope.Severity)
	}
	if envelope.DetectionType != "command" {
		t.Errorf("envelope DetectionType mismatch: got %q", envelope.DetectionType)
	}
	if !envelope.IsCustom {
		t.Error("envelope IsCustom should be true for custom uploads")
	}
	if envelope.Checksum != checksum {
		t.Errorf("envelope Checksum %q != returned checksum %q", envelope.Checksum, checksum)
	}
	if envelope.Size != int64(len(raw)) {
		t.Errorf("envelope Size %d != raw len %d", envelope.Size, len(raw))
	}
	if string(envelope.Content) != string(raw) {
		t.Error("envelope Content should round-trip to the original raw YAML bytes")
	}
	if got, want := envelope.Platforms, []string{"linux", "darwin"}; !equalStrings(got, want) {
		t.Errorf("envelope Platforms = %v, want %v", got, want)
	}

	// JSON wire shape: Content must serialize as base64 string under "content".
	var raw1 map[string]any
	if err := json.Unmarshal(envBytes, &raw1); err != nil {
		t.Fatalf("envelope is not generic JSON: %v", err)
	}
	contentStr, ok := raw1["content"].(string)
	if !ok {
		t.Fatalf("envelope.content must be a base64 string on the wire; got %T", raw1["content"])
	}
	decoded, err := base64.StdEncoding.DecodeString(contentStr)
	if err != nil {
		t.Fatalf("envelope.content is not valid base64: %v", err)
	}
	if string(decoded) != fixtureYAML {
		t.Error("base64-decoded content does not match the original raw YAML")
	}

	var meta templates.TemplateRecord
	if err := json.Unmarshal(metaBytes, &meta); err != nil {
		t.Fatalf("meta is not valid JSON: %v", err)
	}
	if len(meta.Content) != 0 {
		t.Error("meta record must omit Content")
	}
	if !meta.IsCustom {
		t.Error("meta IsCustom should be true for custom uploads")
	}
	if meta.ID != envelope.ID || meta.Checksum != envelope.Checksum {
		t.Error("meta record core identity fields must match envelope")
	}
}

func TestBuildTemplateRecord_DetectionTypeFallback(t *testing.T) {
	const noStepsYAML = `id: empty-detect
info:
  name: empty
  author: t
  severity: low
detection: {}
`
	var tpl AgentTemplateYAML
	if err := yaml.Unmarshal([]byte(noStepsYAML), &tpl); err != nil {
		t.Fatal(err)
	}
	rec, _, err := buildTemplateRecord(&tpl, []byte(noStepsYAML), true, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	envBytes, err := templates.EncodeTemplate(rec)
	if err != nil {
		t.Fatalf("EncodeTemplate: %v", err)
	}
	if !strings.Contains(string(envBytes), `"detection_type":""`) {
		t.Errorf("expected empty detection_type when no steps; got: %s", envBytes)
	}
}

// TestBuildTemplateRecord_PreservesCreated covers the update path: when
// UpdateAgentTemplate reads the existing meta and re-builds the record,
// it passes through the original `created` timestamp and the original
// `is_custom` flag (so editing a built-in does not silently flip it to
// custom). The envelope's `updated` field still moves to "now".
func TestBuildTemplateRecord_PreservesCreated(t *testing.T) {
	tpl := parseFixture(t)
	raw := []byte(fixtureYAML)
	original := time.Date(2025, 1, 2, 3, 4, 5, 0, time.UTC)

	rec, _, err := buildTemplateRecord(tpl, raw, false, original)
	if err != nil {
		t.Fatalf("buildTemplateRecord returned error: %v", err)
	}
	envBytes, err := templates.EncodeTemplate(rec)
	if err != nil {
		t.Fatalf("EncodeTemplate: %v", err)
	}

	var envelope templates.TemplateRecord
	if err := json.Unmarshal(envBytes, &envelope); err != nil {
		t.Fatalf("envelope decode: %v", err)
	}
	if !envelope.Created.Equal(original) {
		t.Errorf("Created should be preserved; got %v want %v", envelope.Created, original)
	}
	if envelope.IsCustom {
		t.Error("IsCustom should remain false when caller passes false (built-in edit)")
	}
	if envelope.Updated.Before(original) || envelope.Updated.Equal(original) {
		t.Errorf("Updated should advance past Created; got Updated=%v Created=%v", envelope.Updated, original)
	}
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

const richTemplateYAML = `id: rich-cve-2026-9999
info:
  name: Rich CVE Detection
  author: original-author
  severity: critical
  description: Verifies lossless YAML AST updates.
  version: 2.1.0
  vulnerability_id: CVE-2026-9999
  cve:
    - CVE-2026-9999
  cwe:
    - CWE-78
  references:
    - https://example.test/advisory/9999
  risk_score: 9.8
  remediation: Upgrade package to 2.1.1 or later.
  custom_meta: keep-me
  tags:
    - rce
    - linux
x_custom_section:
  nested_flag: true
detection:
  logic: any
  steps:
    - type: command
      platforms:
        - linux
      command: "echo check"
      weight: 0.9
`

func TestUploadAndUpdateAgentTemplatePreservesYAMLFieldsWithAuthor(t *testing.T) {
	t.Parallel()

	state := &templateStoreFixture{values: make(map[string]string)}
	openStore := func() (store.KVStore, error) { return state, nil }
	var notified []string
	notify := func(id, _ string) error {
		notified = append(notified, id)
		return nil
	}

	app := fiber.New()
	app.Post("/api/agent-templates/", func(c *fiber.Ctx) error {
		return uploadAgentTemplate(c, openStore, notify)
	})
	app.Put("/api/agent-templates/:id", func(c *fiber.Ctx) error {
		return updateAgentTemplate(c, openStore, notify)
	})

	assertStoredYAML := func(t *testing.T, wantAuthor string) {
		t.Helper()
		rec, err := templates.ReadTemplate(context.Background(), state, "rich-cve-2026-9999")
		if err != nil || rec == nil {
			t.Fatalf("ReadTemplate failed: rec=%v err=%v", rec, err)
		}
		if rec.Author != wantAuthor {
			t.Fatalf("record author = %q, want %q", rec.Author, wantAuthor)
		}
		var doc map[string]any
		if err := yaml.Unmarshal(rec.Content, &doc); err != nil {
			t.Fatalf("unmarshal stored yaml: %v", err)
		}
		info, _ := doc["info"].(map[string]any)
		if info["author"] != wantAuthor {
			t.Errorf("info.author = %v, want %q", info["author"], wantAuthor)
		}
		if info["vulnerability_id"] != "CVE-2026-9999" {
			t.Errorf("info.vulnerability_id lost: %v", info["vulnerability_id"])
		}
		if info["risk_score"] != 9.8 {
			t.Errorf("info.risk_score lost: %v", info["risk_score"])
		}
		if info["remediation"] != "Upgrade package to 2.1.1 or later." {
			t.Errorf("info.remediation lost: %v", info["remediation"])
		}
		if info["custom_meta"] != "keep-me" {
			t.Errorf("info.custom_meta lost: %v", info["custom_meta"])
		}
		if cves, ok := info["cve"].([]any); !ok || len(cves) != 1 || cves[0] != "CVE-2026-9999" {
			t.Errorf("info.cve lost: %#v", info["cve"])
		}
		if cwes, ok := info["cwe"].([]any); !ok || len(cwes) != 1 || cwes[0] != "CWE-78" {
			t.Errorf("info.cwe lost: %#v", info["cwe"])
		}
		if refs, ok := info["references"].([]any); !ok || len(refs) != 1 || refs[0] != "https://example.test/advisory/9999" {
			t.Errorf("info.references lost: %#v", info["references"])
		}
		detection, _ := doc["detection"].(map[string]any)
		if detection["logic"] != "any" {
			t.Errorf("detection.logic lost: %#v", detection["logic"])
		}
		customSection, _ := doc["x_custom_section"].(map[string]any)
		if customSection["nested_flag"] != true {
			t.Errorf("unknown top-level field lost: %#v", doc["x_custom_section"])
		}
	}

	uploadBody, _ := json.Marshal(map[string]string{
		"content":  richTemplateYAML,
		"filename": "rich-cve-2026-9999.yaml",
		"author":   "upload-operator",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/agent-templates/", strings.NewReader(string(uploadBody)))
	req.Header.Set("Content-Type", "application/json")
	resp, err := app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("upload status = %d, want 200", resp.StatusCode)
	}
	assertStoredYAML(t, "upload-operator")

	updateBody, _ := json.Marshal(map[string]string{
		"content": richTemplateYAML,
		"author":  "update-operator",
	})
	req = httptest.NewRequest(http.MethodPut, "/api/agent-templates/rich-cve-2026-9999", strings.NewReader(string(updateBody)))
	req.Header.Set("Content-Type", "application/json")
	resp, err = app.Test(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("update status = %d, want 200", resp.StatusCode)
	}
	assertStoredYAML(t, "update-operator")
	if len(notified) != 2 {
		t.Fatalf("expected 2 notify_agents calls, got %d", len(notified))
	}
}

func TestDeleteAgentTemplateValidationAndAuthorization(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	state := &templateStoreFixture{values: make(map[string]string)}
	openStore := func() (store.KVStore, error) { return state, nil }

	standardRec := &templates.TemplateRecord{
		ID:       "builtin-check",
		Version:  "1.0.0",
		Severity: "high",
		IsCustom: false,
		Content:  []byte(fixtureYAML),
	}
	customRec := &templates.TemplateRecord{
		ID:       "custom-check",
		Version:  "1.0.0",
		Severity: "high",
		IsCustom: true,
		Content:  []byte(fixtureYAML),
	}
	if err := templates.WriteTemplate(ctx, state, standardRec); err != nil {
		t.Fatal(err)
	}
	if err := templates.WriteTemplate(ctx, state, customRec); err != nil {
		t.Fatal(err)
	}

	var deletedNotifications []string
	app := fiber.New()
	app.Delete("/api/agent-templates/:id", func(c *fiber.Ctx) error {
		return deleteAgentTemplate(c, openStore, func(id, _ string) error {
			deletedNotifications = append(deletedNotifications, id)
			return nil
		})
	})

	for _, badID := range []string{"..secret", "foo..bar", "-flag", "bad%20id", "%2e%2e"} {
		t.Run("invalid_"+badID, func(t *testing.T) {
			resp, err := app.Test(httptest.NewRequest(http.MethodDelete, "/api/agent-templates/"+badID, nil))
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("id=%q status=%d, want 400", badID, resp.StatusCode)
			}
		})
	}

	t.Run("not found returns 404", func(t *testing.T) {
		resp, err := app.Test(httptest.NewRequest(http.MethodDelete, "/api/agent-templates/does-not-exist", nil))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("status=%d, want 404", resp.StatusCode)
		}
	})

	t.Run("standard template returns 403 and preserves metadata", func(t *testing.T) {
		resp, err := app.Test(httptest.NewRequest(http.MethodDelete, "/api/agent-templates/builtin-check", nil))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("status=%d, want 403", resp.StatusCode)
		}
		if _, ok := state.values[templates.AgentTemplateKey("builtin-check", false)]; !ok {
			t.Fatal("standard template envelope should not be deleted")
		}
		if _, ok := state.values[templates.AgentTemplateMetaKey("builtin-check")]; !ok {
			t.Fatal("standard template metadata should not be deleted")
		}
	})

	t.Run("custom template deletes cleanly", func(t *testing.T) {
		resp, err := app.Test(httptest.NewRequest(http.MethodDelete, "/api/agent-templates/custom-check", nil))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status=%d, want 200", resp.StatusCode)
		}
		if _, ok := state.values[templates.AgentTemplateKey("custom-check", true)]; ok {
			t.Fatal("custom template envelope should be deleted")
		}
		if _, ok := state.values[templates.AgentTemplateMetaKey("custom-check")]; ok {
			t.Fatal("custom template meta should be deleted")
		}
		if len(deletedNotifications) != 1 || deletedNotifications[0] != "custom-check" {
			t.Fatalf("notifications = %v, want [custom-check]", deletedNotifications)
		}
	})
}

func TestTestAgentTemplateValidationAndDispatch(t *testing.T) {
	t.Parallel()

	type sentMsg struct {
		queue string
		body  string
	}

	newApp := func(connectedJSON string, hasKey bool) (*fiber.App, *[]sentMsg) {
		state := &templateStoreFixture{values: make(map[string]string)}
		if hasKey {
			state.values["connected_agents"] = connectedJSON
		}
		var sent []sentMsg
		app := fiber.New()
		app.Post("/api/agent-templates/:id/test", func(c *fiber.Ctx) error {
			return testAgentTemplate(c, func() (store.KVStore, error) { return state, nil }, func(q, msg string) error {
				sent = append(sent, sentMsg{queue: q, body: msg})
				return nil
			})
		})
		return app, &sent
	}

	t.Run("rejects unsafe template IDs to prevent flag injection", func(t *testing.T) {
		app, sent := newApp(`["agent-1"]`, true)
		for _, badID := range []string{"--all", "foo%20--all", "bad..id", "foo;id"} {
			req := httptest.NewRequest(http.MethodPost, "/api/agent-templates/"+badID+"/test", strings.NewReader(`{"agentId":"agent-1"}`))
			req.Header.Set("Content-Type", "application/json")
			resp, err := app.Test(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("id=%q status=%d, want 400", badID, resp.StatusCode)
			}
		}
		if len(*sent) != 0 {
			t.Fatalf("expected zero messages sent on invalid IDs, got %d", len(*sent))
		}
	})

	t.Run("accepts camelCase agentId and snake_case agent_id and dispatches to agent_commands", func(t *testing.T) {
		for _, tc := range []struct {
			name    string
			payload string
			wantID  string
		}{
			{"camelCase", `{"agentId":"agent-1"}`, "agent-1"},
			{"snake_case", `{"agent_id":"agent-2"}`, "agent-2"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				app, sent := newApp(`["agent-1","agent-2"]`, true)
				req := httptest.NewRequest(http.MethodPost, "/api/agent-templates/test-cve-2026-0001/test", strings.NewReader(tc.payload))
				req.Header.Set("Content-Type", "application/json")
				resp, err := app.Test(req)
				if err != nil {
					t.Fatal(err)
				}
				resp.Body.Close()
				if resp.StatusCode != http.StatusOK {
					t.Fatalf("status=%d, want 200", resp.StatusCode)
				}
				if len(*sent) != 1 {
					t.Fatalf("sent=%d, want 1", len(*sent))
				}
				if (*sent)[0].queue != "agent_commands" {
					t.Fatalf("queue=%q, want agent_commands", (*sent)[0].queue)
				}
				var msg agentCommandMessage
				if err := json.Unmarshal([]byte((*sent)[0].body), &msg); err != nil {
					t.Fatalf("unmarshal command message: %v", err)
				}
				if msg.Command != "internal:template-scan --template-id test-cve-2026-0001" {
					t.Errorf("command=%q", msg.Command)
				}
				if msg.Target.Type != "agent" || msg.Target.ID != tc.wantID {
					t.Errorf("target=%+v, want agent/%s", msg.Target, tc.wantID)
				}
				if msg.UserID != "system" || !msg.NoReply || msg.Timestamp == "" {
					t.Errorf("unexpected envelope fields: %+v", msg)
				}
			})
		}
	})

	t.Run("agentId=all dispatches to every connected agent", func(t *testing.T) {
		app, sent := newApp(`["agent-1","agent-2","agent-1"]`, true)
		req := httptest.NewRequest(http.MethodPost, "/api/agent-templates/test-cve-2026-0001/test", strings.NewReader(`{"agent_id":"all"}`))
		req.Header.Set("Content-Type", "application/json")
		resp, err := app.Test(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status=%d, want 200", resp.StatusCode)
		}
		if len(*sent) != 2 {
			t.Fatalf("sent=%d, want 2 deduplicated agents", len(*sent))
		}
		var targets []string
		for _, item := range *sent {
			if item.queue != "agent_commands" {
				t.Fatalf("queue=%q, want agent_commands", item.queue)
			}
			var msg agentCommandMessage
			if err := json.Unmarshal([]byte(item.body), &msg); err != nil {
				t.Fatal(err)
			}
			targets = append(targets, msg.Target.ID)
		}
		if !equalStrings(targets, []string{"agent-1", "agent-2"}) {
			t.Fatalf("dispatched targets = %v, want [agent-1 agent-2]", targets)
		}
	})

	t.Run("agentId=all returns 400 when no agents are connected", func(t *testing.T) {
		for _, tc := range []struct {
			name   string
			val    string
			hasKey bool
		}{
			{"empty array", `[]`, true},
			{"missing key", "", false},
		} {
			t.Run(tc.name, func(t *testing.T) {
				app, sent := newApp(tc.val, tc.hasKey)
				req := httptest.NewRequest(http.MethodPost, "/api/agent-templates/test-cve-2026-0001/test", strings.NewReader(`{"agentId":"all"}`))
				req.Header.Set("Content-Type", "application/json")
				resp, err := app.Test(req)
				if err != nil {
					t.Fatal(err)
				}
				resp.Body.Close()
				if resp.StatusCode != http.StatusBadRequest {
					t.Fatalf("status=%d, want 400", resp.StatusCode)
				}
				if len(*sent) != 0 {
					t.Fatalf("sent=%d, want 0", len(*sent))
				}
			})
		}
	})
}

func TestDeleteAgentTemplateAllowsStoredCustomIDsOutsidePattern(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	state := &templateStoreFixture{values: make(map[string]string)}
	for id, custom := range map[string]bool{"-telnet-check": true, "acme:telnet": true, "old name": true, "-builtin": false} {
		if err := templates.WriteTemplate(ctx, state, &templates.TemplateRecord{ID: id, IsCustom: custom, Content: []byte(fixtureYAML)}); err != nil {
			t.Fatal(err)
		}
	}
	app := fiber.New()
	app.Delete("/api/agent-templates/:id", func(c *fiber.Ctx) error {
		return deleteAgentTemplate(c, func() (store.KVStore, error) { return state, nil }, nil)
	})

	for _, tc := range []struct {
		path   string
		status int
	}{
		{"-telnet-check", http.StatusOK},
		{"acme:telnet", http.StatusOK},
		{"old%20name", http.StatusOK},
		{"-builtin", http.StatusBadRequest},
		{"-telnet-check", http.StatusBadRequest},
	} {
		resp, err := app.Test(httptest.NewRequest(http.MethodDelete, "/api/agent-templates/"+tc.path, nil))
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != tc.status {
			t.Fatalf("DELETE %s status = %d, want %d", tc.path, resp.StatusCode, tc.status)
		}
	}
	if len(state.values) != 2 {
		t.Fatalf("stored keys = %v, want only the built-in template", state.values)
	}
}

func TestValidateAgentTemplateChecksID(t *testing.T) {
	t.Parallel()

	app := fiber.New()
	app.Post("/validate", ValidateAgentTemplate)
	for id, want := range map[string]bool{"telnet-check": true, "-telnet-check": false, "acme:telnet": false, "a..b": false} {
		body, _ := json.Marshal(map[string]string{
			"content": "id: \"" + id + "\"\ninfo:\n  name: n\n  severity: low\n  description: d\n",
		})
		req := httptest.NewRequest(http.MethodPost, "/validate", strings.NewReader(string(body)))
		req.Header.Set("Content-Type", "application/json")
		resp, err := app.Test(req)
		if err != nil {
			t.Fatal(err)
		}
		var result struct {
			Valid  bool     `json:"valid"`
			Errors []string `json:"errors"`
		}
		err = json.NewDecoder(resp.Body).Decode(&result)
		resp.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		if result.Valid != want || (len(result.Errors) == 0) != want {
			t.Errorf("id %q: valid = %v, errors = %v, want valid %v", id, result.Valid, result.Errors, want)
		}
	}
}
