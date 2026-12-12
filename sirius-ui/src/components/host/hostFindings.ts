import { findingPreview, isScribeRecord } from "~/utils/findingText";
import { riskScoreToSeverity } from "~/utils/riskScoreCalculator";
import { readScribeFindingDetails } from "~/utils/scribeModules";
import type {
  DeduplicatedVulnerability,
  HostFindingEndpoint,
  HostFindingObservation,
  HostFindingSnapshot,
  SeverityLevel,
  VulnerabilityWithSource,
} from "./types";

const severityLabels: Record<string, SeverityLevel> = {
  critical: "CRITICAL",
  high: "HIGH",
  medium: "MEDIUM",
  low: "LOW",
  info: "INFORMATIONAL",
};

export function observedTimestamp(value?: string | null): string | undefined {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    value.startsWith("0001-01-01") ||
    !Number.isFinite(Date.parse(value))
  ) {
    return undefined;
  }
  return value;
}

function compareNewest(a?: string, b?: string): number {
  const aTime = a ? Date.parse(a) : Number.NEGATIVE_INFINITY;
  const bTime = b ? Date.parse(b) : Number.NEGATIVE_INFINITY;
  if (aTime === bTime) return 0;
  return aTime > bTime ? -1 : 1;
}

function newestFirst(
  a: HostFindingObservation,
  b: HostFindingObservation,
): number {
  return (
    compareNewest(a.lastSeen, b.lastSeen) ||
    compareNewest(a.firstSeen, b.firstSeen) ||
    (a.source ?? "").localeCompare(b.source ?? "") ||
    (a.endpoint?.port ?? 0) - (b.endpoint?.port ?? 0) ||
    (a.endpoint?.protocol ?? "").localeCompare(b.endpoint?.protocol ?? "")
  );
}

const endpointProtocols = new Set(["tcp", "udp", "sctp"]);

/**
 * Reads the endpoint that keys an observation within its source. Only the
 * explicit endpoint fields count: older APIs without them return one row per
 * source, so the legacy display `port` must not split observations.
 */
export function readEndpoint(
  row: Pick<VulnerabilityWithSource, "endpoint_port" | "endpoint_protocol">,
): HostFindingEndpoint | undefined {
  const port = row.endpoint_port;
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535) {
    return undefined;
  }
  const raw = row.endpoint_protocol?.trim().toLowerCase();
  const protocol = raw && endpointProtocols.has(raw) ? raw : undefined;
  return { protocol, port, label: protocol ? `${protocol}/${port}` : `port ${port}` };
}

function readText(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function readSnapshotEvidence(value: unknown): HostFindingSnapshot["evidence"] {
  const text = readText(value);
  if (text) return [{ label: "Evidence", text }];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }

  const evidence: HostFindingSnapshot["evidence"] = [];
  const summary = "summary" in value ? readText(value.summary) : undefined;
  const path = "path" in value ? readText(value.path) : undefined;
  if (summary) evidence.push({ label: "Evidence summary", text: summary });
  if (path) evidence.push({ label: "Evidence path", text: path });
  return evidence;
}

function readSnapshotReferences(value: unknown): string[] {
  if (!Array.isArray(value)) return [];

  const references = new Set<string>();
  for (const item of value as unknown[]) {
    const text = readText(item);
    if (!text) continue;
    try {
      const url = new URL(text);
      if (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password
      ) {
        references.add(url.href);
      }
    } catch {
      // Legacy references may contain arbitrary text instead of URLs.
    }
  }
  return Array.from(references);
}

function readSnapshot(
  row: VulnerabilityWithSource,
  source?: string,
): HostFindingSnapshot | undefined {
  const { finding } = row;
  const scribe = readScribeFindingDetails(source, finding);
  const compact = !!scribe || isScribeRecord(row.VID);
  const evidence = readSnapshotEvidence(finding?.metadata?.evidence);

  // Older Scribe records may repeat the same transcript in several fields.
  function preview(raw: unknown, limit: number) {
    const text = readText(raw);
    if (!compact || !text || text.length <= limit) return text;
    if (!evidence.some((item) => item.text === text)) {
      evidence.push({ label: "Recorded text", text });
    }
    return findingPreview(text, limit);
  }

  const title = preview(finding?.title, 120);
  const description = preview(finding?.description, 180);
  if (compact) {
    preview(row.Title, 120);
    preview(row.Description, 180);
  }
  if (!finding && !evidence.length) return undefined;
  return {
    ...(scribe ? { scribe } : {}),
    title,
    description,
    severity: readText(finding?.severity),
    remediation: readText(finding?.remediation),
    evidence,
    references: readSnapshotReferences(finding?.metadata?.references),
  };
}

export function normalizeHostFindings(
  rows?: readonly VulnerabilityWithSource[] | null,
  ip?: string,
): DeduplicatedVulnerability[] {
  type Observation = {
    evidence: HostFindingObservation;
    row: VulnerabilityWithSource;
  };
  const findings = new Map<string, Map<string, Observation>>();

  for (const [index, row] of (rows ?? []).entries()) {
    const id = row.VID?.trim();
    if (!id) continue;

    const source = row.source?.trim() || undefined;
    const endpoint = readEndpoint(row);
    const endpointKey = endpoint ? `${endpoint.protocol ?? ""}/${endpoint.port}` : "host";
    const key = source ? `source:${source}|${endpointKey}` : `unattributed:${index}`;
    const { confidence, port } = row;
    const evidence: HostFindingObservation = {
      key,
      source,
      version: row.source_version?.trim() || undefined,
      firstSeen: observedTimestamp(row.first_seen),
      lastSeen: observedTimestamp(row.last_seen),
      status: row.status?.trim() || undefined,
      confidence:
        Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
          ? confidence
          : undefined,
      ...(endpoint ? { endpoint } : {}),
      port:
        typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535
          ? port
          : undefined,
      serviceInfo: row.service_info?.trim() || undefined,
      notes: row.notes?.trim() || undefined,
      snapshot: readSnapshot(row, source),
    };

    const byObservation = findings.get(id) ?? new Map<string, Observation>();
    const existing = byObservation.get(key);
    if (!existing || newestFirst(evidence, existing.evidence) < 0) {
      byObservation.set(key, { evidence, row });
    }
    findings.set(id, byObservation);
  }

  const normalized: DeduplicatedVulnerability[] = [];
  for (const [cve, byObservation] of findings) {
    const ordered = Array.from(byObservation.values()).sort((a, b) =>
      newestFirst(a.evidence, b.evidence),
    );
    const latest = ordered[0]?.row;
    if (!latest) continue;

    const observations = ordered.map(({ evidence }) => evidence);
    const riskScore = latest.RiskScore;
    const compact = observations[0]?.snapshot?.scribe || isScribeRecord(cve);
    const title = readText(latest.Title);
    const description = readText(latest.Description) ?? "No description available";
    normalized.push({
      cve,
      severity: severityLabels[riskScoreToSeverity(riskScore)] ?? "INFORMATIONAL",
      description: compact ? findingPreview(description) : description,
      title: compact && title ? findingPreview(title, 120) : title,
      references: [],
      affectedHosts: ip ? [ip] : [],
      riskScore,
      // One badge per source, even when it reported several endpoints.
      sources: Array.from(
        new Set(observations.flatMap(({ source }) => (source ? [source] : []))),
      ),
      observations,
    });
  }
  return normalized;
}
