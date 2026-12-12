import assert from "node:assert/strict";
import test from "node:test";
import { isSecurityEvent } from "./RecentActivityTimeline";

void test("isSecurityEvent filters internal telemetry noise while keeping real security events", () => {
  // Noise filtered out
  assert.equal(
    isSecurityEvent({
      title: "Business event: API server initialized",
      event_type: "system",
      service: "sirius-api",
    }),
    false,
  );
  assert.equal(
    isSecurityEvent({
      title: "Performance metric: GET /host/ 1420ms",
      event_type: "performance_metric",
      service: "sirius-api",
      subcomponent: "performance-monitor",
    }),
    false,
  );
  assert.equal(
    isSecurityEvent({
      title: "GET /api/v1/system/health - 503",
      event_type: "http",
      service: "sirius-api",
      subcomponent: "http-middleware",
    }),
    false,
  );
  assert.equal(
    isSecurityEvent({
      title: "Container stats published",
      event_type: "telemetry",
      service: "system-monitor",
    }),
    false,
  );

  // Real security/scan events kept
  assert.equal(
    isSecurityEvent({
      title: "Scan completed for 192.168.1.0/24",
      description: "Discovered 4 hosts and 12 vulnerabilities",
      event_type: "scan_completed",
      service: "sirius-engine",
    }),
    true,
  );
  assert.equal(
    isSecurityEvent({
      title: "Critical vulnerability CVE-2024-6387 detected",
      event_type: "vulnerability_discovered",
      service: "sirius-engine",
    }),
    true,
  );
  assert.equal(
    isSecurityEvent({
      title: "Agent prod-web-01 connected",
      event_type: "agent_connected",
      service: "sirius-agent",
    }),
    true,
  );
});
