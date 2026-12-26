package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/SiriusScan/go-api/sirius/store"
	"github.com/gofiber/fiber/v2"
)

var templateIDPattern = regexp.MustCompile("^[A-Za-z0-9._:-]{1,128}$")
var nseScriptNamePattern = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9._+*-]{0,127}$")
var scribeModuleIDPattern = regexp.MustCompile("^[a-z0-9][a-z0-9._-]{0,127}$")

// Template represents a scan configuration template
type Template struct {
	ID               string                                `json:"id"`
	Name             string                                `json:"name"`
	Description      string                                `json:"description"`
	Type             string                                `json:"type"` // "system" or "custom"
	EnabledScripts   []string                              `json:"enabled_scripts"`
	ScribePolicyArgs map[string]map[string]json.RawMessage `json:"scribe_policy_args,omitempty"`
	ScanOptions      TemplateOptions                       `json:"scan_options"`
	CreatedAt        time.Time                             `json:"created_at"`
	UpdatedAt        time.Time                             `json:"updated_at"`
}

// AgentScanConfig matches sirius-ui scan_options.agent_scan (template scans via connected agents).
type AgentScanConfig struct {
	Enabled        bool     `json:"enabled"`
	Mode           string   `json:"mode"` // comprehensive | templates-only | scripts-only
	AgentIDs       []string `json:"agent_ids"`
	Timeout        int      `json:"timeout"`
	Concurrency    int      `json:"concurrency"`
	TemplateFilter []string `json:"template_filter,omitempty"`
}

// TemplateOptions defines the scan configuration for a template
type TemplateOptions struct {
	ScanTypes    []string         `json:"scan_types"`
	PortRange    string           `json:"port_range"`
	Aggressive   bool             `json:"aggressive"`
	MaxRetries   int              `json:"max_retries"`
	Parallel     bool             `json:"parallel"`
	ExcludePorts []string         `json:"exclude_ports,omitempty"`
	AgentScan    *AgentScanConfig `json:"agent_scan,omitempty"`
}

// TemplateList represents a list of template IDs
type TemplateList struct {
	Templates []string `json:"templates"`
}

const (
	templateKeyPrefix      = "scan:template:"
	templateListKey        = "scan:template:list"
	systemTemplatesListKey = "scan:system-templates"
	allScriptsMarker       = "*"
	defaultModulesMarker   = "sirius:defaults"
	scribeScriptPrefix     = "scribe:"
)

func canonicalizeEnabledScriptRef(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || trimmed == allScriptsMarker || trimmed == defaultModulesMarker {
		return trimmed, nil
	}
	if id, ok := strings.CutPrefix(trimmed, scribeScriptPrefix); ok {
		if !scribeModuleIDPattern.MatchString(id) {
			return "", fmt.Errorf("invalid Scribe script entry %q", value)
		}
		return trimmed, nil
	}

	if strings.Contains(trimmed, ":") {
		return "", fmt.Errorf("invalid namespaced script entry %q", value)
	}

	name := strings.TrimRight(trimmed, "/")
	name = name[strings.LastIndexByte(name, '/')+1:]
	if strings.HasSuffix(strings.ToLower(name), ".nse") {
		name = name[:len(name)-len(".nse")]
	}
	if strings.HasSuffix(strings.ToLower(name), ".nse") {
		return "", fmt.Errorf("invalid NSE script entry %q", value)
	}
	if !nseScriptNamePattern.MatchString(name) || strings.Contains(name, "..") {
		return "", fmt.Errorf("invalid NSE script entry %q", value)
	}
	return name, nil
}

func normalizeTemplateEnabledScripts(values []string) ([]string, error) {
	return normalizeEnabledScriptRefs(values, nil)
}

// A nil onInvalid rejects the first invalid entry. Stored templates provide a
// callback so invalid entries can be skipped and reported together.
func normalizeEnabledScriptRefs(values []string, onInvalid func(error)) ([]string, error) {
	if len(values) == 0 {
		return nil, nil
	}

	normalized := make([]string, 0, len(values))
	seen := make(map[string]struct{}, len(values))
	wildcard := false
	for _, value := range values {
		canonical, err := canonicalizeEnabledScriptRef(value)
		if err != nil {
			if onInvalid == nil {
				return nil, err
			}
			onInvalid(err)
			continue
		}
		if canonical == "" {
			continue
		}
		if canonical == allScriptsMarker {
			wildcard = true
			continue
		}
		if _, exists := seen[canonical]; exists {
			continue
		}
		seen[canonical] = struct{}{}
		normalized = append(normalized, canonical)
	}

	if wildcard {
		normalized = slices.DeleteFunc(normalized, func(ref string) bool {
			return !strings.HasPrefix(ref, scribeScriptPrefix)
		})
		normalized = slices.Insert(normalized, 0, allScriptsMarker)
	}
	return normalized, nil
}

func normalizeTemplate(template *Template) error {
	var invalidEntries []string
	template.EnabledScripts, _ = normalizeEnabledScriptRefs(template.EnabledScripts, func(err error) {
		invalidEntries = append(invalidEntries, err.Error())
	})
	if len(invalidEntries) > 0 {
		slog.Warn("Skipped invalid enabled scripts while saving template (fail-open)",
			"template_id", template.ID, "errors", invalidEntries)
	}
	return nil
}

// GetTemplates returns all templates
func GetTemplates(c *fiber.Ctx) error {
	return getTemplates(c, store.NewValkeyStore)
}

func getTemplates(c *fiber.Ctx, openStore func() (store.KVStore, error)) error {
	ctx := context.Background()

	// Get ValKey store
	kvStore, err := openStore()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to connect to store",
		})
	}
	defer kvStore.Close()

	// Get template list
	resp, err := kvStore.GetValue(ctx, templateListKey)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			slog.Warn("Template list is missing in store", "key", templateListKey)
			c.Set("X-Sirius-Template-State", "missing")
			now := time.Now()
			return c.JSON(mergeMissingCoreScanProfiles(nil, now))
		}
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to get template list",
		})
	}

	var templateList TemplateList
	if err := json.Unmarshal([]byte(resp.Message.Value), &templateList); err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to parse template list",
		})
	}

	// Retrieve each template
	templates := make([]Template, 0, len(templateList.Templates))
	for _, id := range templateList.Templates {
		template, err := getTemplateByID(ctx, kvStore, id)
		if err != nil {
			slog.Warn("Failed to get template", "template_id", id, "error", err)
			continue
		}
		templates = append(templates, *template)
	}

	if len(templates) == 0 {
		slog.Warn("Template list resolved to empty set", "template_ids", len(templateList.Templates))
		c.Set("X-Sirius-Template-State", "empty")
	}

	templates = mergeMissingCoreScanProfiles(templates, time.Now())

	return c.JSON(templates)
}

// GetTemplate returns a single template by ID
func GetTemplate(c *fiber.Ctx) error {
	return getTemplate(c, store.NewValkeyStore)
}

func getTemplate(c *fiber.Ctx, openStore func() (store.KVStore, error)) error {
	ctx := context.Background()
	templateID := c.Params("id")
	if !templateIDPattern.MatchString(templateID) {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "invalid template id format",
		})
	}

	// Get ValKey store
	kvStore, err := openStore()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to connect to store",
		})
	}
	defer kvStore.Close()

	template, err := getTemplateByID(ctx, kvStore, templateID)
	if err != nil {
		if errors.Is(err, store.ErrKeyNotFound) || strings.Contains(err.Error(), "not found") {
			if fallback := lookupCoreScanProfileFallback(ctx, kvStore, templateID, time.Now()); fallback != nil {
				return c.JSON(fallback)
			}
			return c.Status(fiber.StatusNotFound).JSON(fiber.Map{
				"error": fmt.Sprintf("Template '%s' not found", templateID),
			})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to get template",
		})
	}

	return c.JSON(template)
}

func lookupCoreScanProfileFallback(ctx context.Context, kvStore store.KVStore, templateID string, now time.Time) *Template {
	if !isCoreScanProfileID(templateID) {
		return nil
	}
	var baselines []Template
	for _, id := range []string{"quick", "high-risk", "all"} {
		if base, err := getTemplateByID(ctx, kvStore, id); err == nil && base != nil {
			baselines = append(baselines, *base)
			break
		}
	}
	for _, candidate := range mergeMissingCoreScanProfiles(baselines, now) {
		if candidate.ID == templateID {
			match := candidate
			return &match
		}
	}
	return nil
}

// CreateTemplate creates a new custom template
func CreateTemplate(c *fiber.Ctx) error {
	return createTemplate(c, store.NewValkeyStore)
}

func createTemplate(c *fiber.Ctx, openStore func() (store.KVStore, error)) error {
	ctx := context.Background()

	var template Template
	if err := c.BodyParser(&template); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Invalid request body",
		})
	}
	if err := normalizeTemplate(&template); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": err.Error(),
		})
	}

	// Validate template
	if err := validateTemplate(&template); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": err.Error(),
		})
	}
	if isReservedSystemTemplateID(template.ID) {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": fmt.Sprintf("Template ID '%s' is reserved for system templates", template.ID),
		})
	}

	// Force type to custom for user-created templates
	template.Type = "custom"

	// Set timestamps
	now := time.Now()
	template.CreatedAt = now
	template.UpdatedAt = now

	// Get ValKey store
	kvStore, err := openStore()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to connect to store",
		})
	}
	defer kvStore.Close()

	// Check if template already exists
	existingTemplate, err := getTemplateByID(ctx, kvStore, template.ID)
	if err == nil && existingTemplate != nil {
		return c.Status(fiber.StatusConflict).JSON(fiber.Map{
			"error": fmt.Sprintf("Template '%s' already exists", template.ID),
		})
	}

	// Store template
	if err := storeTemplate(ctx, kvStore, &template); err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to create template",
		})
	}

	// Add to template list
	if err := addToTemplateList(ctx, kvStore, template.ID); err != nil {
		slog.Warn("Failed to add template to list", "error", err)
	}

	slog.Info("Created template", "name", template.Name, "template_id", template.ID)

	return c.Status(fiber.StatusCreated).JSON(template)
}

// UpdateTemplate updates an existing template
func UpdateTemplate(c *fiber.Ctx) error {
	return updateTemplate(c, store.NewValkeyStore)
}

func updateTemplate(c *fiber.Ctx, openStore func() (store.KVStore, error)) error {
	ctx := context.Background()
	templateID := c.Params("id")
	if !templateIDPattern.MatchString(templateID) {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "invalid template id format",
		})
	}

	var template Template
	if err := c.BodyParser(&template); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Invalid request body",
		})
	}

	// Ensure ID matches
	template.ID = templateID
	if err := normalizeTemplate(&template); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": err.Error(),
		})
	}

	// Validate template
	if err := validateTemplate(&template); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": err.Error(),
		})
	}

	// Get ValKey store
	kvStore, err := openStore()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to connect to store",
		})
	}
	defer kvStore.Close()

	// Check if template exists
	existing, err := getTemplateByID(ctx, kvStore, templateID)
	if err != nil {
		return c.Status(fiber.StatusNotFound).JSON(fiber.Map{
			"error": fmt.Sprintf("Template '%s' not found", templateID),
		})
	}

	// Cannot modify system templates
	if existing.Type == "system" {
		return c.Status(fiber.StatusForbidden).JSON(fiber.Map{
			"error": "Cannot modify system template",
		})
	}

	// Editors that predate the policy field omit it. Keep settings for
	// still-selected modules. An explicit empty object clears the settings.
	if template.ScribePolicyArgs == nil && len(existing.ScribePolicyArgs) > 0 {
		template.ScribePolicyArgs = make(map[string]map[string]json.RawMessage)
		for id, args := range existing.ScribePolicyArgs {
			if templateSelectsScribePolicyModule(&template, id) {
				template.ScribePolicyArgs[id] = args
			}
		}
	}

	// Preserve creation time, update modification time
	template.CreatedAt = existing.CreatedAt
	template.UpdatedAt = time.Now()
	template.Type = "custom" // Ensure it stays custom

	// Store updated template
	if err := storeTemplate(ctx, kvStore, &template); err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to update template",
		})
	}

	slog.Info("Updated template", "name", template.Name, "template_id", template.ID)

	return c.JSON(template)
}

// DeleteTemplate deletes a template
func DeleteTemplate(c *fiber.Ctx) error {
	return deleteTemplate(c, store.NewValkeyStore)
}

func deleteTemplate(c *fiber.Ctx, openStore func() (store.KVStore, error)) error {
	ctx := context.Background()
	templateID := c.Params("id")
	if !templateIDPattern.MatchString(templateID) {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "invalid template id format",
		})
	}

	// Get ValKey store
	kvStore, err := openStore()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to connect to store",
		})
	}
	defer kvStore.Close()

	// Check if template exists
	template, err := getTemplateByID(ctx, kvStore, templateID)
	if err != nil {
		return c.Status(fiber.StatusNotFound).JSON(fiber.Map{
			"error": fmt.Sprintf("Template '%s' not found", templateID),
		})
	}

	// Cannot delete system templates
	if template.Type == "system" {
		return c.Status(fiber.StatusForbidden).JSON(fiber.Map{
			"error": "Cannot delete system template",
		})
	}

	// Delete template
	key := templateKeyPrefix + templateID
	if err := kvStore.DeleteValue(ctx, key); err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to delete template",
		})
	}

	// Remove from template list
	if err := removeFromTemplateList(ctx, kvStore, templateID); err != nil {
		slog.Warn("Failed to remove template from list", "error", err)
	}

	slog.Info("Deleted template", "name", template.Name, "template_id", templateID)

	return c.SendStatus(fiber.StatusNoContent)
}

// Helper functions

func getTemplateByID(ctx context.Context, kvStore store.KVStore, id string) (*Template, error) {
	key := templateKeyPrefix + id
	resp, err := kvStore.GetValue(ctx, key)
	if err != nil {
		return nil, err
	}

	var template Template
	if err := json.Unmarshal([]byte(resp.Message.Value), &template); err != nil {
		return nil, fmt.Errorf("failed to unmarshal template: %w", err)
	}
	var invalidEntries []string
	template.EnabledScripts, _ = normalizeEnabledScriptRefs(template.EnabledScripts, func(err error) {
		invalidEntries = append(invalidEntries, err.Error())
	})
	if len(invalidEntries) > 0 {
		slog.Warn("Skipped invalid enabled scripts in stored template", "template_id", id, "errors", invalidEntries)
	}

	return &template, nil
}

func storeTemplate(ctx context.Context, kvStore store.KVStore, template *Template) error {
	templateJSON, err := json.Marshal(template)
	if err != nil {
		return fmt.Errorf("failed to marshal template: %w", err)
	}

	key := templateKeyPrefix + template.ID
	if err := kvStore.SetValue(ctx, key, string(templateJSON)); err != nil {
		return fmt.Errorf("failed to store template: %w", err)
	}

	return nil
}

func validateTemplate(template *Template) error {
	if template.ID == "" {
		return fmt.Errorf("template ID is required")
	}
	if !templateIDPattern.MatchString(template.ID) {
		return fmt.Errorf("template ID format is invalid")
	}
	if template.Name == "" {
		return fmt.Errorf("template name is required")
	}
	agent := template.ScanOptions.AgentScan
	if len(template.ScanOptions.ScanTypes) == 0 && (agent == nil || !agent.Enabled) {
		return fmt.Errorf("enable an agent scan or at least one network phase")
	}
	return validateTemplateScribePolicyArgs(template)
}

func addToTemplateList(ctx context.Context, kvStore store.KVStore, id string) error {
	var templateList TemplateList
	resp, err := kvStore.GetValue(ctx, templateListKey)
	if err != nil {
		if !strings.Contains(err.Error(), "not found") {
			return fmt.Errorf("failed to get template list: %w", err)
		}
		// List doesn't exist yet, create new
		templateList = TemplateList{Templates: []string{}}
	} else {
		if err := json.Unmarshal([]byte(resp.Message.Value), &templateList); err != nil {
			return fmt.Errorf("failed to unmarshal template list: %w", err)
		}
	}

	// Check if already in list
	for _, tid := range templateList.Templates {
		if tid == id {
			return nil // Already in list
		}
	}

	// Add to list
	templateList.Templates = append(templateList.Templates, id)

	// Save updated list
	listJSON, err := json.Marshal(templateList)
	if err != nil {
		return fmt.Errorf("failed to marshal template list: %w", err)
	}

	if err := kvStore.SetValue(ctx, templateListKey, string(listJSON)); err != nil {
		return fmt.Errorf("failed to update template list: %w", err)
	}

	return nil
}

func removeFromTemplateList(ctx context.Context, kvStore store.KVStore, id string) error {
	resp, err := kvStore.GetValue(ctx, templateListKey)
	if err != nil {
		return fmt.Errorf("failed to get template list: %w", err)
	}

	var templateList TemplateList
	if err := json.Unmarshal([]byte(resp.Message.Value), &templateList); err != nil {
		return fmt.Errorf("failed to unmarshal template list: %w", err)
	}

	// Remove from list
	newList := make([]string, 0, len(templateList.Templates))
	for _, tid := range templateList.Templates {
		if tid != id {
			newList = append(newList, tid)
		}
	}
	templateList.Templates = newList

	// Save updated list
	listJSON, err := json.Marshal(templateList)
	if err != nil {
		return fmt.Errorf("failed to marshal template list: %w", err)
	}

	if err := kvStore.SetValue(ctx, templateListKey, string(listJSON)); err != nil {
		return fmt.Errorf("failed to update template list: %w", err)
	}

	return nil
}
