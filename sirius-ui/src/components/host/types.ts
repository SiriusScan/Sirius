/**
 * types.ts — Centralized type definitions for the host detail page module.
 *
 * All shared interfaces live here to prevent circular imports and make it
 * trivial to extend the data model. Follows the same pattern as console/types.ts.
 */

import type { VulnerabilityWithSource as SourceRow } from "~/server/api/routers/host";
import type { FindingSummary } from "~/utils/findingStatus";
import type { ScribeFindingDetails } from "~/utils/scribeModules";

// Re-export upstream types consumers may need
export type {
  HostWithSources,
  PortWithSource,
  EnvironmentTableData,
  SiriusHost,
  SoftwareStatistics,
  EnhancedHostData,
} from "~/server/api/routers/host";

// ─── Tab Navigation ─────────────────────────────────────────────────────────

export type TabType =
  | "overview"
  | "vulnerabilities"
  | "system"
  | "network"
  | "history";

export type SystemSubTab = "overview" | "software" | "fingerprint" | "users";

// ─── Severity ───────────────────────────────────────────────────────────────

export type SeverityLevel = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFORMATIONAL";

// ─── Deduplicated Data ──────────────────────────────────────────────────────

/** A vulnerability deduplicated across sources, ready for table display. */
export interface DeduplicatedVulnerability extends FindingSummary {
  cve: string;
  severity: SeverityLevel;
  description: string;
  title?: string;
  references: string[];
  affectedHosts: string[];
  riskScore: number;
  sources: string[];
  observations: HostFindingObservation[];
}

/** The deployed SDK sends a source finding snapshot on newer observations. */
export type VulnerabilityWithSource = SourceRow & {
  finding?: {
    title?: string;
    description?: string;
    severity?: string;
    remediation?: string;
    tags?: unknown;
    metadata?: {
      evidence?: unknown;
      references?: unknown;
      /** Scribe engine fields (engine, module_id, verdict, review, data, ...). */
      [key: string]: unknown;
    } | null;
  } | null;
};

export interface HostFindingSnapshot {
  title?: string;
  description?: string;
  severity?: string;
  remediation?: string;
  evidence: { label: string; text: string }[];
  references: string[];
  /** Present only for findings produced by the Scribe engine. */
  scribe?: ScribeFindingDetails;
}

export interface HostFindingEndpoint {
  /** tcp, udp or sctp; undefined when the scanner did not report one. */
  protocol?: string;
  port: number;
  /** Display label such as "tcp/443", or "port 443" without a protocol. */
  label: string;
}

export interface HostFindingObservation {
  key: string;
  source?: string;
  version?: string;
  firstSeen?: string;
  lastSeen?: string;
  resolvedAt?: string;
  reopenedAt?: string;
  status?: string;
  confidence?: number;
  /** Reported endpoint; absent for host-level and legacy observations. */
  endpoint?: HostFindingEndpoint;
  port?: number;
  serviceInfo?: string;
  notes?: string;
  snapshot?: HostFindingSnapshot;
}

/** A port deduplicated across sources with service info. */
export interface DeduplicatedPort {
  number: number;
  protocol: string;
  state: string;
  sources: string[];
  service?: {
    name?: string;
    version?: string;
  };
}

// ─── Severity Counts ────────────────────────────────────────────────────────

export interface SeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  informational: number;
}

// ─── Host Page Data (clean shape for components) ────────────────────────────

/**
 * The primary data contract between useHostData and all host page components.
 * Replaces the ad-hoc EnvironmentTableData compatibility shim.
 */
export interface HostPageData {
  /** Database ID */
  hid: string;
  hostname: string;
  ip: string;
  os: string;
  osversion: string;
  /** Agent database ID — 0 means no agent */
  agentId: number;
  /** Timestamps from the API */
  createdAt?: string;
  updatedAt?: string;
  /** Discovery sources (e.g., "nmap", "agent", "rustscan") */
  sources: string[];
  /** Active vulnerabilities, deduplicated across all sources */
  vulnerabilities: DeduplicatedVulnerability[];
  /** Ports deduplicated by number + protocol across sources, every recorded state */
  ports: DeduplicatedPort[];
  /** Active vulnerability counts by severity */
  severityCounts: SeverityCounts;
  /** Active vulnerability count */
  vulnerabilityCount: number;
  /** Count of ports recorded as open by at least one source */
  portCount: number;
  /** Raw notes from the API */
  notes?: string | null;
}

// ─── Edit Form Data ─────────────────────────────────────────────────────────

export interface HostEditFormData {
  ip: string;
  hostname?: string;
  os?: string;
  osversion?: string;
  ports?: Array<{
    number: number;
    protocol: string;
    state: string;
  }>;
  notes?: string;
}

// ─── Host History ───────────────────────────────────────────────────────────

export interface HostHistoryEvent {
  event_type: string;
  timestamp: string;
  source: string;
  details: string;
}

export interface HostHistoryTimeline {
  host_ip: string;
  timeline: HostHistoryEvent[];
  sources: string[];
}

// ─── Persistence Schema ─────────────────────────────────────────────────────

export interface HostPersistenceState {
  version: number;
  activeTab: TabType;
  systemSubTab: SystemSubTab;
  collapsedSections: Record<string, boolean>;
  /** Filter state for the vulnerability tab */
  vulnSourceFilter: string[];
  /** Filter state for the software inventory */
  softwareFilter: string;
  /** Whether the user has toggled system users on */
  showSystemUsers: boolean;
}
