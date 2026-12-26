package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/SiriusScan/go-api/nvd"
	"github.com/SiriusScan/go-api/sirius"
	"github.com/SiriusScan/go-api/sirius/host"
	"github.com/SiriusScan/go-api/sirius/postgres"
	"github.com/SiriusScan/go-api/sirius/postgres/models"
	"github.com/SiriusScan/go-api/sirius/vulnerability"
	"github.com/gofiber/fiber/v2"
	"gorm.io/gorm"
)

const (
	hostVulnEnrichWorkers = 12
	hostVulnEnrichTimeout = 25 * time.Second
)

// enrichHostVulnerabilities ensures every vulnerability on an ingested host
// exists in the catalog with a real CVE description (via local catalog, shared
// Valkey cache, NVD, or CVE.org fallback) instead of raw scanner boilerplate.
func enrichHostVulnerabilities(ctx context.Context, vulns []sirius.Vulnerability) error {
	if len(vulns) == 0 {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}

	type vidState struct {
		vid      string
		sample   sirius.Vulnerability
		exists   bool
		existing *localCatalogRecord
		resolved *nvd.CveItem
	}

	uniqueOrder := make([]string, 0, len(vulns))
	states := make(map[string]*vidState, len(vulns))
	for _, v := range vulns {
		vid := normalizeVulnerabilityID(v.VID)
		if vid == "" {
			continue
		}
		if _, ok := states[vid]; !ok {
			uniqueOrder = append(uniqueOrder, vid)
			states[vid] = &vidState{vid: vid, sample: v}
		}
	}

	needsFetch := make([]*vidState, 0, len(uniqueOrder))
	for _, vid := range uniqueOrder {
		st := states[vid]
		if rec, err := defaultLookupLocalCatalog(ctx, vid); err == nil && rec != nil {
			st.exists = true
			st.existing = rec
			if !isScannerBoilerplateDescription(rec.Description) {
				continue
			}
		} else if vulnerability.CheckVulnerabilityExists(vid) {
			st.exists = true
		}
		needsFetch = append(needsFetch, st)
	}

	if len(needsFetch) > 0 {
		enrichCtx, cancel := context.WithTimeout(ctx, hostVulnEnrichTimeout)
		defer cancel()

		workers := hostVulnEnrichWorkers
		if len(needsFetch) < workers {
			workers = len(needsFetch)
		}
		jobs := make(chan *vidState, len(needsFetch))
		for _, st := range needsFetch {
			jobs <- st
		}
		close(jobs)

		var wg sync.WaitGroup
		for w := 0; w < workers; w++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for st := range jobs {
					if enrichCtx.Err() != nil {
						return
					}
					if item, ok := ResolveVulnerabilityForIngest(enrichCtx, st.vid); ok {
						itemCopy := item
						st.resolved = &itemCopy
					}
				}
			}()
		}
		wg.Wait()
	}

	for _, vid := range uniqueOrder {
		st := states[vid]
		if st.resolved != nil {
			desc := extractEnglishDescription(*st.resolved)
			title := st.sample.Title
			if strings.TrimSpace(st.resolved.ID) != "" {
				title = st.resolved.ID
			}
			riskScore := st.sample.RiskScore
			if score := extractCVSSScore(*st.resolved); score > 0 {
				riskScore = score
			}
			if !st.exists {
				if desc == "" {
					desc = st.sample.Description
				}
				if err := vulnerability.AddVulnerability(sirius.Vulnerability{
					VID:         st.sample.VID,
					Description: desc,
					Title:       title,
					RiskScore:   riskScore,
				}); err != nil {
					return err
				}
			} else if desc != "" {
				defaultBackfillLocalCatalog(ctx, vid, *st.resolved)
			}
			continue
		}
		if !st.exists {
			if err := vulnerability.AddVulnerability(sirius.Vulnerability{
				VID:         st.sample.VID,
				Description: st.sample.Description,
				Title:       st.sample.Title,
				RiskScore:   st.sample.RiskScore,
			}); err != nil {
				return err
			}
		}
	}

	for i := range vulns {
		vid := normalizeVulnerabilityID(vulns[i].VID)
		st, ok := states[vid]
		if !ok || !isScannerBoilerplateDescription(vulns[i].Description) {
			continue
		}
		if st.resolved != nil {
			if desc := extractEnglishDescription(*st.resolved); desc != "" {
				vulns[i].Description = desc
			}
			if score := extractCVSSScore(*st.resolved); score > 0 && vulns[i].RiskScore == 0 {
				vulns[i].RiskScore = score
			}
		} else if st.existing != nil && !isScannerBoilerplateDescription(st.existing.Description) {
			vulns[i].Description = st.existing.Description
		}
	}

	return nil
}

func isValidSingleHostIP(ip string) bool {
	candidate := strings.TrimSpace(ip)
	if candidate == "" {
		return false
	}
	// Host records must be concrete IPs, not CIDR/range/domain targets.
	if strings.Contains(candidate, "/") || strings.Contains(candidate, "-") {
		return false
	}
	return net.ParseIP(candidate) != nil
}

// hostIPParam returns the host address from the path. Clients may percent-encode
// the colons of an IPv6 address, and Fiber leaves path parameters escaped.
func hostIPParam(c *fiber.Ctx) string {
	raw := c.Params("id")
	if ip, err := url.PathUnescape(raw); err == nil {
		return strings.TrimSpace(ip)
	}
	return raw
}

// hostLookupError answers 404 when no host matches and 500 for any other failure.
func hostLookupError(c *fiber.Ctx, err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return c.Status(fiber.StatusNotFound).JSON(fiber.Map{"error": "host not found"})
	}
	slog.Error("Host lookup failed", "error", err)
	return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{"error": "host lookup failed"})
}

// GetHost handles the GET /host/{id} route with optional enhanced data
func GetHost(c *fiber.Ctx) error {
	hostID := hostIPParam(c)

	// Check for enhanced data query parameters
	includeParam := c.Query("include", "")
	includeEnhanced := c.Query("enhanced", "false")

	// Parse include fields
	var includeFields []string
	if includeParam != "" {
		includeFields = strings.Split(includeParam, ",")
		// Trim whitespace from each field
		for i, field := range includeFields {
			includeFields[i] = strings.TrimSpace(field)
		}
	}

	// Check if client wants enhanced response
	if includeEnhanced == "true" || len(includeFields) > 0 {
		// Enhanced response with JSONB fields
		enhancedData, err := host.GetHostWithEnhancedData(hostID, includeFields)
		if err != nil {
			// Fallback to basic response if enhanced data unavailable
			hostData, fallbackErr := host.GetHost(hostID)
			if fallbackErr != nil {
				return hostLookupError(c, fallbackErr)
			}
			return c.JSON(hostData)
		}

		// Check if client also wants source information
		includeSource := c.Query("include_source", "false")
		if includeSource == "true" {
			hostWithSources, err := host.GetHostWithSources(hostID)
			if err == nil {
				// Add source information to enhanced response
				enhancedResponse := fiber.Map{
					"host":               enhancedData.Host,
					"software_inventory": enhancedData.SoftwareInventory,
					"system_fingerprint": enhancedData.SystemFingerprint,
					"agent_metadata":     enhancedData.AgentMetadata,
					"sources":            hostWithSources.Sources,
				}
				return c.JSON(enhancedResponse)
			}
		}

		return c.JSON(enhancedData)
	}

	// Use basic GetHost function for backward compatibility
	hostData, err := host.GetHost(hostID)
	if err != nil {
		return hostLookupError(c, err)
	}

	// Check if client wants source information (legacy support)
	includeSource := c.Query("include_source", "false")
	if includeSource == "true" {
		hostWithSources, err := host.GetHostWithSources(hostID)
		if err != nil {
			// Fallback to basic response if source data unavailable
			return c.JSON(hostData)
		}

		// Add source information to the response
		enhancedResponse := fiber.Map{
			"host":    hostData,
			"sources": hostWithSources.Sources,
		}

		return c.JSON(enhancedResponse)
	}

	// Legacy response format (unchanged for backward compatibility)
	return c.JSON(hostData)
}

// GetAllHosts handles the GET /host route
func GetAllHosts(c *fiber.Ctx) error {
	hosts, err := host.GetAllHosts()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": err.Error(),
		})
	}

	return c.JSON(hosts)
}

// GetHostStatistics handles the GET /host/statistics route
func GetHostStatistics(c *fiber.Ctx) error {
	hostID := c.Params("id")
	slog.Debug("GetHostStatistics", "host_id", hostID)
	stats, err := host.GetHostRiskStatistics(hostID)
	if err != nil {
		slog.Error("GetHostStatistics failed", "host_id", hostID, "error", err)
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error getting vulnerabilities: " + err.Error(),
		})
	}
	return c.JSON(stats)
}

// GetHostVulnerabilitySeverityCounts handles the GET /host/severity-counts route
func GetHostVulnerabilitySeverityCounts(c *fiber.Ctx) error {
	hostID := c.Params("id")
	slog.Debug("GetHostVulnerabilitySeverityCounts", "host_id", hostID)
	stats, err := host.GetHostVulnerabilitySeverityCounts(hostID)
	if err != nil {
		slog.Error("GetHostVulnerabilitySeverityCounts failed", "host_id", hostID, "error", err)
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error getting vulnerabilities: " + err.Error(),
		})
	}
	return c.JSON(stats)
}

// GetAllVulnerabilities handles GET /host/vulnerabilities/all.
// Delegates to go-api's host.GetAllVulnerabilities, which deduplicates findings
// across multiple sources and endpoints per host (COUNT(DISTINCT hosts.id) over
// active host_vulnerabilities joined to non-deleted, global-scope hosts and
// non-deleted vulnerabilities).
func GetAllVulnerabilities(c *fiber.Ctx) error {
	return getAllVulnerabilities(c, postgres.GetDB, host.GetAllVulnerabilities)
}

func getAllVulnerabilities(
	c *fiber.Ctx,
	getDB func() *gorm.DB,
	fetch func() ([]host.VulnerabilitySummary, error),
) error {
	if getDB == nil || getDB() == nil {
		slog.Error("GetAllVulnerabilities failed: database connection not available")
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error getting vulnerabilities: database connection not available",
		})
	}

	rows, err := fetch()
	if err != nil {
		slog.Error("GetAllVulnerabilities failed", "error", err)
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error getting vulnerabilities: " + err.Error(),
		})
	}

	// Avoid JSON `null` when there are no rows (nil slice); clients expect an array.
	if rows == nil {
		rows = []host.VulnerabilitySummary{}
	}

	return c.JSON(rows)
}

// AddHost handles the POST /host route
// AddHost Chain: Handle the REST Request (API) (Here) -> SDK go-api sirius/host -> sirius/postgres/host-operations postgres
func AddHost(c *fiber.Ctx) error {
	// Define a local struct that matches the expected JSON structure
	var newHost sirius.Host

	// Decode with UseNumber so open-ended finding metadata keeps exact integers above 2^53.
	if err := decodeReportNumbers(c.Body(), &newHost); err != nil {
		slog.Error("Error parsing request body", "error", err)
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Error parsing request body: " + err.Error(),
		})
	}
	slog.Info("Adding host", "ip", newHost.IP)
	if !isValidSingleHostIP(newHost.IP) {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Host IP must be a single IP address (CIDR/range/domain targets are not allowed)",
		})
	}

	// Detect source information from request metadata
	source := detectSourceFromRequest(c)
	slog.Info("Detected source", "name", source.Name, "version", source.Version)

	// Validate report structure before external enrichment or persistence.
	if err := host.ValidateReport(host.Report{Host: newHost, Source: source}); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": err.Error(),
		})
	}

	// Ensure all host vulnerabilities exist in the catalog with real CVE descriptions.
	if err := enrichHostVulnerabilities(c.UserContext(), newHost.Vulnerabilities); err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error adding vulnerability: " + err.Error(),
		})
	}

	// Route to source-aware function if source detected, otherwise use legacy function
	if source.Name != "unknown" {
		result, err := host.AddReportWithResult(host.Report{Host: newHost, Source: source})
		if err != nil {
			if errors.Is(err, host.ErrInvalidReport) {
				return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
					"error": err.Error(),
				})
			}
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
				"error": "Error adding host with source: " + err.Error(),
			})
		}

		reportStored(source.Name, result, host.InvalidateMostVulnerableHostsCache)
		// Enhanced response with optional source information
		response := fiber.Map{
			"message": "Host added successfully with source attribution",
			"host_ip": newHost.IP,
		}

		// Add source information only if it was successfully detected
		if source.Name != "unknown" {
			response["source"] = fiber.Map{
				"name":    source.Name,
				"version": source.Version,
				"config":  source.Config,
			}
		}

		return c.JSON(response)
	} else {
		// Fallback to legacy function for backward compatibility
		err := host.AddHost(newHost)
		if err != nil {
			if errors.Is(err, host.ErrInvalidReport) {
				return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
					"error": err.Error(),
				})
			}
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
				"error": "Error adding host: " + err.Error(),
			})
		}

		// Legacy response format (unchanged for backward compatibility)
		return c.JSON(fiber.Map{
			"message": "Host added successfully",
		})
	}
}

// detectSourceFromRequest analyzes the HTTP request to determine the source of the scan data
func detectSourceFromRequest(c *fiber.Ctx) models.ScanSource {
	// Check User-Agent header for scanner identification
	userAgent := c.Get("User-Agent")

	// Check custom headers that scanners might set
	scannerName := c.Get("X-Scanner-Name")
	scannerVersion := c.Get("X-Scanner-Version")
	scannerConfig := c.Get("X-Scanner-Config")

	// Check for source information in query parameters
	if scannerName == "" {
		scannerName = c.Query("source")
	}
	if scannerVersion == "" {
		scannerVersion = c.Query("version")
	}

	// Analyze User-Agent string for known patterns
	if scannerName == "" {
		scannerName, scannerVersion = parseUserAgentForScanner(userAgent)
	}

	// Check client IP for known scanner hosts (if configured)
	clientIP := c.IP()
	if scannerName == "" {
		scannerName = detectSourceFromIP(clientIP)
	}

	// Default values if nothing detected
	if scannerName == "" {
		scannerName = "unknown"
	}
	if scannerVersion == "" {
		scannerVersion = "unknown"
	}
	if scannerConfig == "" {
		scannerConfig = "default"
	}

	// Validate and sanitize source information
	source := models.ScanSource{
		Name:    validateSourceName(scannerName),
		Version: validateSourceVersion(scannerVersion),
		Config:  validateSourceConfig(scannerConfig),
	}

	// Log source detection for debugging
	slog.Debug("Source detection", "user_agent", userAgent, "name", source.Name, "version", source.Version)

	return source
}

// validateSourceName ensures the source name is valid and safe
func validateSourceName(name string) string {
	// Remove any potentially dangerous characters
	name = strings.TrimSpace(name)
	if len(name) == 0 || len(name) > 50 {
		return "unknown"
	}

	// Allow only alphanumeric, dash, underscore, and dot
	for _, char := range name {
		if !((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') ||
			(char >= '0' && char <= '9') || char == '-' || char == '_' || char == '.') {
			return "unknown"
		}
	}

	return name
}

// validateSourceVersion ensures the version string is valid and safe
func validateSourceVersion(version string) string {
	version = strings.TrimSpace(version)
	if len(version) == 0 || len(version) > 20 {
		return "unknown"
	}

	// Allow only alphanumeric, dot, dash, and underscore for versions
	for _, char := range version {
		if !((char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') ||
			(char >= '0' && char <= '9') || char == '.' || char == '-' || char == '_') {
			return "unknown"
		}
	}

	return version
}

// validateSourceConfig ensures the config string is valid and safe
func validateSourceConfig(config string) string {
	config = strings.TrimSpace(config)
	if len(config) > 200 {
		config = config[:200] // Truncate if too long
	}
	if len(config) == 0 {
		return "default"
	}

	return config
}

// parseUserAgentForScanner extracts scanner information from User-Agent string
func parseUserAgentForScanner(userAgent string) (name, version string) {
	// Common patterns for scanner identification
	patterns := map[string]string{
		"sirius-agent":   "agent",
		"sirius-scanner": "network-scanner",
		"nmap":           "nmap",
		"rustscan":       "rustscan",
		"naabu":          "naabu",
		"curl":           "manual-curl",
		"wget":           "manual-wget",
		"python":         "python-script",
		"go-http":        "go-client",
	}

	userAgentLower := strings.ToLower(userAgent)

	for pattern, scannerType := range patterns {
		if strings.Contains(userAgentLower, pattern) {
			// Try to extract version if present
			version = extractVersionFromUserAgent(userAgent, pattern)
			return scannerType, version
		}
	}

	return "", ""
}

// extractVersionFromUserAgent attempts to extract version information from User-Agent
func extractVersionFromUserAgent(userAgent, toolName string) string {
	// Simple regex-like extraction for version patterns
	// Look for patterns like "tool/1.2.3" or "tool-1.2.3"
	userAgentLower := strings.ToLower(userAgent)
	toolLower := strings.ToLower(toolName)

	// Find the tool name in the user agent
	index := strings.Index(userAgentLower, toolLower)
	if index == -1 {
		return "unknown"
	}

	// Look for version after the tool name
	remaining := userAgent[index+len(toolName):]

	// Common version separators
	separators := []string{"/", "-", " ", "_"}

	for _, sep := range separators {
		if strings.HasPrefix(remaining, sep) {
			versionPart := remaining[1:]
			// Extract version until next space or special character
			for i, char := range versionPart {
				if !((char >= '0' && char <= '9') || char == '.' || char == '-') {
					return versionPart[:i]
				}
			}
			return versionPart
		}
	}

	return "unknown"
}

// detectSourceFromIP determines scanner type based on client IP (if configured)
func detectSourceFromIP(clientIP string) string {
	// This could be enhanced with configuration for known scanner IPs
	// For now, return empty to indicate no detection
	return ""
}

// UpdateHostRequest represents the request body for updating a host
type UpdateHostRequest struct {
	Hostname  *string       `json:"hostname,omitempty"`
	OS        *string       `json:"os,omitempty"`
	OSVersion *string       `json:"osversion,omitempty"`
	Ports     []sirius.Port `json:"ports,omitempty"`
	Notes     []string      `json:"notes,omitempty"`
}

// UpdateHost handles the PUT /host/:id route for updating host information
func UpdateHost(c *fiber.Ctx) error {
	hostIP, err := url.PathUnescape(c.Params("id"))
	if err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Invalid host IP parameter",
		})
	}
	hostIP = strings.TrimSpace(hostIP)
	if hostIP == "" {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Host IP is required",
		})
	}
	if !isValidSingleHostIP(hostIP) {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Host IP must be a single IP address (CIDR/range/domain targets are not allowed)",
		})
	}

	slog.Info("UpdateHost", "ip", hostIP)

	// Parse update request
	var updateReq UpdateHostRequest
	if err := c.BodyParser(&updateReq); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Error parsing request body: " + err.Error(),
		})
	}

	// Build host object with updates
	hostUpdate := sirius.Host{
		IP: hostIP,
	}

	if updateReq.Hostname != nil {
		hostUpdate.Hostname = *updateReq.Hostname
	}
	if updateReq.OS != nil {
		hostUpdate.OS = *updateReq.OS
	}
	if updateReq.OSVersion != nil {
		hostUpdate.OSVersion = *updateReq.OSVersion
	}
	if updateReq.Ports != nil {
		hostUpdate.Ports = updateReq.Ports
	}
	if updateReq.Notes != nil {
		hostUpdate.Notes = updateReq.Notes
	}

	// Use source-aware update with "manual" source for UI-driven updates
	source := models.ScanSource{
		Name:    "manual",
		Version: "1.0",
		Config:  "ui-update",
	}

	if err := host.ValidateReport(host.Report{Host: hostUpdate, Source: source}); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": err.Error(),
		})
	}

	result, err := host.AddReportWithResult(host.Report{Host: hostUpdate, Source: source})
	if err != nil {
		if errors.Is(err, host.ErrInvalidReport) {
			return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
				"error": err.Error(),
			})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error updating host: " + err.Error(),
		})
	}

	reportStored(source.Name, result, host.InvalidateMostVulnerableHostsCache)
	return c.JSON(fiber.Map{
		"message": "Host updated successfully",
		"host_ip": hostIP,
	})
}

// DeleteHost handles the POST /host/delete route
func DeleteHost(c *fiber.Ctx) error {
	// Read the raw request body
	requestBody := string(c.Body())
	slog.Debug("DeleteHost request body", "body", requestBody)

	// Define a local struct that matches the expected JSON structure
	var newHost sirius.Host

	// Manually unmarshal JSON into the struct
	err := json.Unmarshal([]byte(requestBody), &newHost)
	if err != nil {
		slog.Error("Error parsing request body", "error", err)
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Error parsing request body: " + err.Error(),
		})
	}

	slog.Info("Deleting host", "ip", newHost.IP)

	err = host.DeleteHost(newHost.IP)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error deleting host: " + err.Error(),
		})
	}

	return c.JSON(fiber.Map{
		"message": "Host deleted successfully",
	})
}

// ===== SOURCE-AWARE HANDLERS FOR PHASE 1 TESTING =====

// AddHostWithSourceRequest represents the request body for source-aware host addition
type AddHostWithSourceRequest struct {
	Host     sirius.Host       `json:"host"`
	Source   models.ScanSource `json:"source"`
	Coverage json.RawMessage   `json:"coverage,omitempty"`
}

// EnhancedHostRequest represents the request body for enhanced host data with JSONB fields
type EnhancedHostRequest struct {
	Host              sirius.Host            `json:"host"`
	Source            models.ScanSource      `json:"source"`
	SoftwareInventory map[string]interface{} `json:"software_inventory,omitempty"`
	SystemFingerprint map[string]interface{} `json:"system_fingerprint,omitempty"`
	AgentMetadata     map[string]interface{} `json:"agent_metadata,omitempty"`
	// Raw, so that coverage of a wrong type cannot fail the decoding of the report.
	Coverage json.RawMessage `json:"coverage,omitempty"`
}

// The source-report DTOs carry open-ended JSON metadata. Keep numbers exact
// until PostgreSQL writes the finding snapshot, including integers above 2^53.
func (r *AddHostWithSourceRequest) UnmarshalJSON(data []byte) error {
	type wire AddHostWithSourceRequest
	return decodeReportNumbers(data, (*wire)(r))
}

func (r *EnhancedHostRequest) UnmarshalJSON(data []byte) error {
	type wire EnhancedHostRequest
	return decodeReportNumbers(data, (*wire)(r))
}

func decodeReportNumbers(data []byte, report any) error {
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	return d.Decode(report)
}

func (r *EnhancedHostRequest) report() host.Report {
	return host.Report{
		Host:              r.Host,
		Source:            r.Source,
		SoftwareInventory: r.SoftwareInventory,
		SystemFingerprint: r.SystemFingerprint,
		AgentMetadata:     r.AgentMetadata,
		Coverage:          r.Coverage,
	}
}

// reportStored logs unusable coverage and drops the cached ranking of hosts
// when the report resolved or reopened a finding.
func reportStored(source string, result host.ReportResult, invalidate func() error) {
	if result.Coverage.Status == "ignored" {
		slog.Warn("Ignored report coverage", "source", source, "reason", result.Coverage.Reason)
	}
	if result.Resolved > 0 || result.Reopened > 0 {
		if err := invalidate(); err != nil {
			slog.Warn("Failed to invalidate the most vulnerable hosts cache", "error", err)
		}
	}
}

// AddHostWithSource handles the POST /host/with-source route
func AddHostWithSource(c *fiber.Ctx) error {
	return addHostWithSource(c, host.AddReportWithResult)
}

func addHostWithSource(c *fiber.Ctx, save func(host.Report) (host.ReportResult, error)) error {
	var request EnhancedHostRequest
	if err := c.BodyParser(&request); err != nil {
		// Older clients can send optional inventory in an unsupported shape.
		// Preserve their basic host/source report when those two fields decode.
		var basic AddHostWithSourceRequest
		if err := c.BodyParser(&basic); err != nil {
			slog.Error("Error parsing request body", "error", err)
			return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
				"error": "Error parsing request body: " + err.Error(),
			})
		}
		request = EnhancedHostRequest{Host: basic.Host, Source: basic.Source, Coverage: basic.Coverage}
	}
	hasEnhancedData := len(request.SoftwareInventory) > 0 ||
		len(request.SystemFingerprint) > 0 || len(request.AgentMetadata) > 0

	slog.Info("Adding host with source", "ip", request.Host.IP, "source", request.Source.Name)
	if !isValidSingleHostIP(request.Host.IP) {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Host IP must be a single IP address (CIDR/range/domain targets are not allowed)",
		})
	}

	// Validate report structure before external enrichment or persistence.
	if err := host.ValidateReport(request.report()); err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": err.Error(),
		})
	}

	// Ensure vulnerabilities exist in the catalog with real CVE descriptions.
	if err := enrichHostVulnerabilities(c.UserContext(), request.Host.Vulnerabilities); err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error adding vulnerability: " + err.Error(),
		})
	}

	// Use enhanced source-aware function if we have enhanced data
	if hasEnhancedData {
		result, err := save(request.report())
		if err != nil {
			if errors.Is(err, host.ErrInvalidReport) {
				return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
					"error": err.Error(),
				})
			}
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
				"error": "Error adding host with enhanced data: " + err.Error(),
			})
		}

		reportStored(request.Source.Name, result, host.InvalidateMostVulnerableHostsCache)
		return c.JSON(fiber.Map{
			"message":                "Host added successfully with enhanced SBOM data",
			"source":                 request.Source.Name,
			"host_ip":                request.Host.IP,
			"enhanced_data_included": true,
			"software_inventory":     len(request.SoftwareInventory) > 0,
			"system_fingerprint":     len(request.SystemFingerprint) > 0,
			"agent_metadata":         len(request.AgentMetadata) > 0,
			"coverage":               result.Coverage,
		})
	} else {
		// Use standard source-aware function
		result, err := save(request.report())
		if err != nil {
			if errors.Is(err, host.ErrInvalidReport) {
				return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
					"error": err.Error(),
				})
			}
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
				"error": "Error adding host with source: " + err.Error(),
			})
		}

		reportStored(request.Source.Name, result, host.InvalidateMostVulnerableHostsCache)
		return c.JSON(fiber.Map{
			"message":  "Host added successfully with source attribution",
			"source":   request.Source.Name,
			"host_ip":  request.Host.IP,
			"coverage": result.Coverage,
		})
	}
}

// GetHostWithSources handles the GET /host/{id}/sources route
func GetHostWithSources(c *fiber.Ctx) error {
	hostIP := hostIPParam(c)

	hostWithSources, err := host.GetHostWithSources(hostIP)
	if err != nil {
		return hostLookupError(c, err)
	}

	return c.JSON(hostWithSources)
}

// GetVulnerabilityHistory handles the GET /host/{id}/vulnerability/{vulnId}/history route
func GetVulnerabilityHistory(c *fiber.Ctx) error {
	hostIDStr := c.Params("id")
	vulnIDStr := c.Params("vulnId")

	// Convert string IDs to uint
	hostID, err := strconv.ParseUint(hostIDStr, 10, 32)
	if err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Invalid host ID: " + err.Error(),
		})
	}

	vulnID, err := strconv.ParseUint(vulnIDStr, 10, 32)
	if err != nil {
		return c.Status(fiber.StatusBadRequest).JSON(fiber.Map{
			"error": "Invalid vulnerability ID: " + err.Error(),
		})
	}

	history, err := host.GetVulnerabilityHistory(uint(hostID), uint(vulnID))
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error retrieving vulnerability history: " + err.Error(),
		})
	}

	return c.JSON(fiber.Map{
		"host_id":          hostID,
		"vulnerability_id": vulnID,
		"source_history":   history,
	})
}

// GetSourceCoverageStats handles the GET /host/source-coverage route
func GetSourceCoverageStats(c *fiber.Ctx) error {
	stats, err := host.GetSourceCoverageStats()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error retrieving source coverage statistics: " + err.Error(),
		})
	}

	return c.JSON(fiber.Map{
		"source_coverage_stats": stats,
		"total_sources":         len(stats),
	})
}

// GetVulnerabilitySources handles the GET /vulnerability/{id}/sources route
func GetVulnerabilitySources(c *fiber.Ctx) error {
	vulnID := c.Params("id")

	// Get all sources that have reported this vulnerability
	sources, err := host.GetVulnerabilitySources(vulnID)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error retrieving vulnerability sources: " + err.Error(),
		})
	}

	return c.JSON(fiber.Map{
		"vulnerability_id": vulnID,
		"sources":          sources,
		"total_sources":    len(sources),
	})
}

// GetVulnerabilityHosts handles the GET /vulnerability/{id}/hosts route
func GetVulnerabilityHosts(c *fiber.Ctx) error {
	vulnID := c.Params("id")

	hosts, err := host.GetVulnerabilityHosts(vulnID)
	if err != nil {
		slog.Error("Vulnerability host lookup failed", "error", err)
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Error retrieving vulnerability hosts",
		})
	}

	return c.JSON(fiber.Map{
		"vulnerability_id": vulnID,
		"hosts":            hosts,
	})
}

// GetHostHistory handles GET /host/{id}/history. The accepted_reports view
// adds the paginated acceptance journal while preserving the default timeline.
func GetHostHistory(c *fiber.Ctx) error {
	if c.Query("view") == acceptedReportHistoryView {
		return communityAcceptedReportHistory(c)
	}

	hostIP := hostIPParam(c)

	// This would get a comprehensive history of all scan activities for the host
	// For now, we'll return the sources information as a basic history
	hostWithSources, err := host.GetHostWithSources(hostIP)
	if err != nil {
		return hostLookupError(c, err)
	}

	// Transform the data into a timeline format
	timeline := make([]fiber.Map, 0)

	// Add scan events to timeline (this is a simplified version)
	// In a full implementation, this would query scan_history table
	timeline = append(timeline, fiber.Map{
		"event_type": "host_discovery",
		"timestamp":  hostWithSources.Host.CreatedAt,
		"source":     "initial",
		"details":    "Host first discovered",
	})

	return c.JSON(fiber.Map{
		"host_ip":  hostIP,
		"timeline": timeline,
		"sources":  hostWithSources.Sources,
	})
}

// ===== BACKWARD COMPATIBILITY UTILITIES =====

// isLegacyClient determines if the client expects legacy API responses
func isLegacyClient(c *fiber.Ctx) bool {
	// Check for API version header
	apiVersion := c.Get("X-API-Version")
	if apiVersion != "" && apiVersion < "2.0" {
		return true
	}

	// Check for legacy User-Agent patterns
	userAgent := c.Get("User-Agent")
	legacyPatterns := []string{
		"legacy",
		"v1.",
		"old-client",
	}

	userAgentLower := strings.ToLower(userAgent)
	for _, pattern := range legacyPatterns {
		if strings.Contains(userAgentLower, pattern) {
			return true
		}
	}

	return false
}

// wrapLegacyResponse wraps responses for legacy clients
func wrapLegacyResponse(data interface{}) fiber.Map {
	return fiber.Map{
		"data":    data,
		"version": "1.0",
		"format":  "legacy",
	}
}

// wrapEnhancedResponse wraps responses for modern clients with source information
func wrapEnhancedResponse(data interface{}, sources interface{}) fiber.Map {
	response := fiber.Map{
		"data":    data,
		"version": "2.0",
		"format":  "enhanced",
	}

	if sources != nil {
		response["sources"] = sources
	}

	return response
}

// assignLegacySource creates a default source for legacy submissions
func assignLegacySource() models.ScanSource {
	return models.ScanSource{
		Name:    "legacy",
		Version: "unknown",
		Config:  "legacy-submission",
	}
}

// GetHostPackages handles the GET /host/{id}/packages route
func GetHostPackages(c *fiber.Ctx) error {
	hostID := hostIPParam(c)

	inventory, err := host.GetHostSoftwareInventory(hostID)
	if err != nil {
		return hostLookupError(c, err)
	}

	// Support filtering by package name, architecture, publisher
	packageFilter := c.Query("filter", "")
	architecture := c.Query("architecture", "")
	publisher := c.Query("publisher", "")

	filteredPackages := inventory.Packages

	// Apply filters if specified
	if packageFilter != "" || architecture != "" || publisher != "" {
		filteredPackages = []map[string]interface{}{}
		for _, pkg := range inventory.Packages {
			match := true

			if packageFilter != "" {
				if name, ok := pkg["name"].(string); !ok || !strings.Contains(strings.ToLower(name), strings.ToLower(packageFilter)) {
					match = false
				}
			}

			if architecture != "" && match {
				if arch, ok := pkg["architecture"].(string); !ok || arch != architecture {
					match = false
				}
			}

			if publisher != "" && match {
				if pub, ok := pkg["publisher"].(string); !ok || !strings.Contains(strings.ToLower(pub), strings.ToLower(publisher)) {
					match = false
				}
			}

			if match {
				filteredPackages = append(filteredPackages, pkg)
			}
		}
	}

	response := fiber.Map{
		"host_ip":       hostID,
		"packages":      filteredPackages,
		"package_count": len(filteredPackages),
		"total_count":   inventory.PackageCount,
		"collected_at":  inventory.CollectedAt,
		"source":        inventory.Source,
	}

	if inventory.Statistics != nil {
		response["statistics"] = inventory.Statistics
	}

	return c.JSON(response)
}

// GetHostFingerprint handles the GET /host/{id}/fingerprint route
func GetHostFingerprint(c *fiber.Ctx) error {
	hostID := hostIPParam(c)

	fingerprint, err := host.GetHostSystemFingerprint(hostID)
	if err != nil {
		return hostLookupError(c, err)
	}

	response := fiber.Map{
		"host_ip":                hostID,
		"fingerprint":            fingerprint.Fingerprint,
		"collected_at":           fingerprint.CollectedAt,
		"source":                 fingerprint.Source,
		"platform":               fingerprint.Platform,
		"collection_duration_ms": fingerprint.CollectionDurationMs,
	}

	if fingerprint.Summary != nil {
		response["summary"] = fingerprint.Summary
	}

	return c.JSON(response)
}

// GetHostSoftwareStats handles the GET /host/{id}/software-stats route
func GetHostSoftwareStats(c *fiber.Ctx) error {
	hostID := hostIPParam(c)

	stats, err := host.GetHostSoftwareStatistics(hostID)
	if err != nil {
		return hostLookupError(c, err)
	}

	response := fiber.Map{
		"host_ip":            hostID,
		"total_packages":     stats.TotalPackages,
		"architectures":      stats.Architectures,
		"publishers":         stats.Publishers,
		"packages_by_source": stats.PackagesBySource,
		"last_updated":       stats.LastUpdated,
	}

	return c.JSON(response)
}
