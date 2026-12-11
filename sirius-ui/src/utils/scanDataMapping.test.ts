import assert from "node:assert/strict";
import test from "node:test";

import { mapVulnerabilitySummaryToTableData } from "./scanDataMapping";
import { vulnerabilityLookupSegment } from "./vulnerabilityIds";

void test("mapVulnerabilitySummaryToTableData preserves SIRIUS-REVIEW id over descriptive title", () => {
  const row = mapVulnerabilitySummaryToTableData({
    id: "SIRIUS-REVIEW-CVE-2099-0001",
    severity: "info",
    title: "Example Framework Exposure: patch review candidate",
    description: "Review framework stack version for exposure remediation.",
    risk_score: 0,
    scan_source: "network",
    host_id: "192.0.2.10",
  });

  assert.equal(row.cve, "SIRIUS-REVIEW-CVE-2099-0001");
  assert.equal(row.cvss, 0);
  assert.equal(row.severity, "info");
  assert.equal(
    vulnerabilityLookupSegment(row.cve),
    "SIRIUS-REVIEW-CVE-2099-0001",
  );
});

void test("mapVulnerabilitySummaryToTableData preserves CVE id when title differs and uses CVSS score", () => {
  const row = mapVulnerabilitySummaryToTableData({
    id: "CVE-2099-0001",
    severity: "high",
    title: "Example Framework Remote Code Execution",
    description: "Vulnerable build detected.",
    cvss_score: 9.5,
    scan_source: "network",
    host_id: "192.0.2.10",
  });

  assert.equal(row.cve, "CVE-2099-0001");
  assert.equal(row.cvss, 9.5);
  assert.equal(row.severity, "critical");
});

void test("mapVulnerabilitySummaryToTableData preserves SCRIBE module finding id", () => {
  const row = mapVulnerabilitySummaryToTableData({
    id: "SCRIBE-EXAMPLE-CHECK",
    severity: "medium",
    title: "Example Module Finding Title",
    description: "",
  });

  assert.equal(row.cve, "SCRIBE-EXAMPLE-CHECK");
  assert.equal(row.description, "Example Module Finding Title");
});

void test("mapVulnerabilitySummaryToTableData falls back to trimmed title then Unknown when id is empty", () => {
  const fromTitle = mapVulnerabilitySummaryToTableData({
    id: "   ",
    severity: "low",
    title: "  Fallback Finding Title  ",
    description: "",
  });
  assert.equal(fromTitle.cve, "Fallback Finding Title");

  const unknown = mapVulnerabilitySummaryToTableData({
    id: "",
    severity: "info",
    title: "   ",
    description: "",
  });
  assert.equal(unknown.cve, "Unknown");
  assert.equal(unknown.description, "No description available");
});
