package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/SiriusScan/go-api/sirius/store"
	"github.com/gofiber/fiber/v2"
)

// ScanStatusResponse represents the current scan status
type ScanStatusResponse struct {
	ID               string                  `json:"id,omitempty"`
	Status           string                  `json:"status"`
	Targets          []string                `json:"targets,omitempty"`
	Hosts            []string                `json:"hosts,omitempty"`
	HostsCompleted   int                     `json:"hosts_completed"`
	TotalHosts       int                     `json:"total_hosts"`
	Vulnerabilities  int                     `json:"vulnerabilities"`
	StartTime        string                  `json:"start_time,omitempty"`
	EndTime          string                  `json:"end_time,omitempty"`
	NetworkInventory *NetworkInventoryStatus `json:"network_inventory,omitempty"`
}

const currentScanKey = "currentScan"

// GetScanStatus handles the GET /api/v1/scans/status endpoint.
// It returns the current scan status from ValKey.
func GetScanStatus(c *fiber.Ctx) error {
	ctx := context.Background()

	kvStore, err := store.NewValkeyStore()
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to connect to store",
		})
	}
	defer kvStore.Close()

	resp, err := kvStore.GetValue(ctx, currentScanKey)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			return c.JSON(ScanStatusResponse{
				Status: "idle",
			})
		}
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to get scan status",
		})
	}

	// Decode base64-encoded scan result (UI stores it with btoa)
	decodedBytes, err := base64.StdEncoding.DecodeString(resp.Message.Value)
	if err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to decode scan status",
		})
	}

	// Parse and return the scan status
	var scanResult map[string]interface{}
	if err := json.Unmarshal(decodedBytes, &scanResult); err != nil {
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"error": "Failed to parse scan status",
		})
	}

	return c.JSON(projectScanStatus(scanResult))
}

func projectScanStatus(scanResult map[string]any) ScanStatusResponse {
	response := ScanStatusResponse{
		Status:           getStringField(scanResult, "status"),
		NetworkInventory: projectNetworkInventory(scanResult),
	}
	if response.Status == "pending" {
		subScans, _ := scanResult["sub_scans"].(map[string]interface{})
		network, _ := subScans["network"].(map[string]interface{})
		if network["enabled"] == true && network["status"] == "running" {
			response.Status = "running"
		}
	}

	// Add optional fields if present
	if id, ok := scanResult["id"].(string); ok {
		response.ID = id
	}
	if targets, ok := scanResult["targets"].([]interface{}); ok {
		for _, t := range targets {
			switch v := t.(type) {
			case string:
				if s := strings.TrimSpace(v); s != "" {
					response.Targets = append(response.Targets, s)
				}
			case map[string]interface{}:
				for _, key := range []string{"value", "ip", "hostname"} {
					if s, ok := v[key].(string); ok && strings.TrimSpace(s) != "" {
						response.Targets = append(response.Targets, strings.TrimSpace(s))
						break
					}
				}
			}
		}
	}
	if hosts, ok := scanResult["hosts"].([]interface{}); ok {
		response.TotalHosts = len(hosts)
		for _, h := range hosts {
			switch v := h.(type) {
			case string:
				if s := strings.TrimSpace(v); s != "" {
					response.Hosts = append(response.Hosts, s)
				}
			case map[string]interface{}:
				if ip, ok := v["ip"].(string); ok && strings.TrimSpace(ip) != "" {
					response.Hosts = append(response.Hosts, strings.TrimSpace(ip))
				}
			}
		}
	}
	if completed, ok := scanResult["hosts_completed"].(float64); ok {
		response.HostsCompleted = int(completed)
	}
	if vulns, ok := scanResult["vulnerabilities"].([]interface{}); ok {
		response.Vulnerabilities = len(vulns)
	}
	if startTime, ok := scanResult["start_time"].(string); ok {
		response.StartTime = startTime
	}
	if endTime, ok := scanResult["end_time"].(string); ok {
		response.EndTime = endTime
	}

	return response
}

// ResetScanState handles the POST /api/v1/scans/reset endpoint.
// This is the Tier 3 last-resort: it deletes the currentScan key from ValKey
// entirely, resetting the dashboard to an idle state. No RabbitMQ interaction.
func ResetScanState(c *fiber.Ctx) error {
	return resetScanState(c, store.NewValkeyStore)
}

func resetScanState(c *fiber.Ctx, openStore func() (store.KVStore, error)) error {
	ctx := context.Background()

	slog.Warn("Received scan state RESET request")

	kvStore, err := openStore()
	if err != nil {
		slog.Error("Failed to connect to ValKey", "error", err)
		return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
			"success": false,
			"error":   "Failed to connect to store",
		})
	}
	defer kvStore.Close()

	// Delete the currentScan key entirely
	if err := kvStore.DeleteValue(ctx, currentScanKey); err != nil {
		// If key doesn't exist, that's fine (already idle)
		if !errors.Is(err, store.ErrKeyNotFound) && !strings.Contains(strings.ToLower(err.Error()), "not found") {
			slog.Error("Failed to delete currentScan key", "error", err)
			return c.Status(fiber.StatusInternalServerError).JSON(fiber.Map{
				"success": false,
				"error":   "Failed to reset scan state",
			})
		}
	}

	slog.Info("Scan state reset - dashboard cleared")

	return c.Status(fiber.StatusOK).JSON(fiber.Map{
		"success": true,
		"message": "Scan state reset",
		"status":  "idle",
	})
}

// getStringField safely extracts a string field from a map
func getStringField(m map[string]interface{}, key string) string {
	if v, ok := m[key].(string); ok {
		return v
	}
	return ""
}
