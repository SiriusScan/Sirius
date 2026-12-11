import type {
  VulnerabilitySummary,
  VulnerabilityTableData,
} from "~/types/scanTypes";
import {
  normalizeSeverity,
  riskScoreToSeverity,
  severityToRiskScore,
} from "~/utils/riskScoreCalculator";

/**
 * Maps one raw scan-result vulnerability summary into the table row shape used
 * by the live Scanner results table, preserving the canonical finding id in
 * `cve` so row navigation resolves non-CVE review and module ids accurately.
 */
export function mapVulnerabilitySummaryToTableData(
  vuln: VulnerabilitySummary & { count?: number },
): VulnerabilityTableData {
  let cvssScore = 0;
  if (typeof vuln.cvss_score === "number" && vuln.cvss_score > 0) {
    cvssScore = vuln.cvss_score;
  } else if (typeof vuln.risk_score === "number" && vuln.risk_score > 0) {
    cvssScore = vuln.risk_score;
  } else {
    cvssScore = severityToRiskScore(normalizeSeverity(vuln.severity));
  }

  const hostCount = typeof vuln.count === "number" ? vuln.count : 1;

  const derivedSeverity =
    cvssScore > 0
      ? riskScoreToSeverity(cvssScore)
      : normalizeSeverity(vuln.severity);

  return {
    cve: vuln.id?.trim() || vuln.title?.trim() || "Unknown",
    cvss: cvssScore,
    description:
      vuln.description?.trim() ||
      vuln.title?.trim() ||
      "No description available",
    published: "",
    severity: derivedSeverity,
    count: hostCount,
    scan_source: vuln.scan_source,
    agent_id: vuln.agent_id,
    host_id: vuln.host_id,
  } satisfies VulnerabilityTableData;
}
