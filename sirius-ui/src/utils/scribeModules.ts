/**
 * Pure helpers for Scribe scan modules (Lua modules run by the embedded
 * Scribe engine) and the findings they produce.
 *
 * The scanner writes `scribe:manifest` and `scribe:module:<id>` to ValKey.
 * Both keys may be absent on older engines, so every parser here accepts
 * unknown input and returns an empty, well-formed value instead of throwing.
 */
import { isValidScribeModuleId } from "./nseScriptIds";
import { isCveId } from "./vulnerabilityIds";
import {
  applyAdmittedPolicyArgs,
  parsePolicyArgDeclarations,
  type PolicyArgDeclaration,
} from "./scribePolicyArgs";

export const SCRIBE_MANIFEST_KEY = "scribe:manifest";
export const SCRIBE_MODULE_KEY_PREFIX = "scribe:module:";
export const SCRIBE_SOURCE = "scribe";
export const PATCH_REVIEW_TAG = "patch-review";

export const SCRIBE_SEVERITIES = [
  "info",
  "low",
  "medium",
  "high",
  "critical",
] as const;
export type ScribeSeverity = (typeof SCRIBE_SEVERITIES)[number];

export interface ScribeModule {
  id: string;
  path: string;
  sha256: string;
  dialect: string;
  minApiVersion: string;
  title: string;
  description: string;
  cve: string[];
  severity: ScribeSeverity;
  capabilities: string[];
  enabledByDefault: boolean;
  references: string[];
  /** Operator settings the module accepts on a scan profile (manifest `policy_args`). */
  policyArgs: PolicyArgDeclaration[];
}

export interface ScribeModuleCatalog {
  name: string;
  version: string;
  /** Module repository commit, or "" when unknown. */
  commit: string;
  /** RFC3339 time of the last successful sync, or "" when unknown. */
  syncedAt: string;
  /**
   * True when the scanner published `admitted_policy_args`. Otherwise every
   * declared policy setting is read-only (see applyAdmittedPolicyArgs).
   */
  policyArgsReported: boolean;
  modules: ScribeModule[];
}

export interface ScribeModuleSource {
  id: string;
  content: string;
  module: ScribeModule | null;
  /** Unix seconds, or null when unknown. */
  updatedAt: number | null;
}

export const EMPTY_SCRIBE_CATALOG: ScribeModuleCatalog = {
  name: "",
  version: "",
  commit: "",
  syncedAt: "",
  policyArgsReported: false,
  modules: [],
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readVersion(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return readString(value);
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value as unknown[]) {
    const text = readString(item);
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

export function normalizeScribeSeverity(value: unknown): ScribeSeverity {
  const text = readString(value).toLowerCase();
  if (text === "informational") return "info";
  return (SCRIBE_SEVERITIES as readonly string[]).includes(text)
    ? (text as ScribeSeverity)
    : "info";
}

/** Parses one manifest entry. Returns null when the id is missing or invalid. */
export function parseScribeModuleEntry(
  raw: unknown,
  fallbackId = ""
): ScribeModule | null {
  const entry = asRecord(raw) ?? {};
  const id = readString(entry.id) || fallbackId.trim();
  if (!isValidScribeModuleId(id)) return null;
  return {
    id,
    path: readString(entry.path),
    sha256: readString(entry.sha256).toLowerCase(),
    dialect: readString(entry.dialect),
    minApiVersion: readVersion(entry.min_api_version),
    title: readString(entry.title) || id,
    description: readString(entry.description),
    cve: readStringList(entry.cve),
    severity: normalizeScribeSeverity(entry.severity),
    capabilities: readStringList(entry.capabilities),
    enabledByDefault: entry.enabled_by_default === true,
    references: readStringList(entry.references),
    policyArgs: parsePolicyArgDeclarations(entry.policy_args),
  };
}

/**
 * ValKey key of one module's source. Throws for an invalid module id so a
 * caller-supplied id can never address any other key.
 */
export function scribeModuleKey(id: string): string {
  if (!isValidScribeModuleId(id)) throw new Error("Invalid Scribe module id");
  return `${SCRIBE_MODULE_KEY_PREFIX}${id}`;
}

/**
 * Whether the raw `scribe:manifest` value was published. An engine that
 * supports Scribe always writes it (possibly with no modules); an older engine
 * never does.
 */
export function isScribeManifestPresent(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    return asRecord(JSON.parse(raw)) !== null;
  } catch {
    return false;
  }
}

/** Parses the raw `scribe:manifest` value. Absent or malformed input gives an empty catalog. */
export function parseScribeManifest(raw: string | null | undefined): ScribeModuleCatalog {
  if (!raw) return { ...EMPTY_SCRIBE_CATALOG, modules: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_SCRIBE_CATALOG, modules: [] };
  }
  const root = asRecord(parsed);
  if (!root) return { ...EMPTY_SCRIBE_CATALOG, modules: [] };

  const modules = new Map<string, ScribeModule>();
  const add = (value: unknown, key = "") => {
    const entry = parseScribeModuleEntry(value, key);
    if (entry && !modules.has(entry.id)) modules.set(entry.id, entry);
  };
  if (Array.isArray(root.modules)) {
    (root.modules as unknown[]).forEach((value) => add(value));
  } else {
    const byId = asRecord(root.modules);
    if (byId) Object.entries(byId).forEach(([key, value]) => add(value, key));
  }

  // Scanners that predate admitted_policy_args omit it: settings stay read-only.
  const admitted = asRecord(root.admitted_policy_args);
  modules.forEach((module) => {
    const names = admitted ? readStringList(admitted[module.id]) : null;
    module.policyArgs = applyAdmittedPolicyArgs(module.policyArgs, names);
  });

  return {
    name: readString(root.name),
    version: readString(root.version),
    commit: readString(root.commit),
    syncedAt: readString(root.synced_at),
    policyArgsReported: admitted !== null,
    modules: Array.from(modules.values()).sort((a, b) =>
      a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
    ),
  };
}

/** Parses the raw `scribe:module:<id>` value. Returns null when absent or malformed. */
export function parseScribeModuleSource(
  raw: string | null | undefined,
  requestedId: string
): ScribeModuleSource | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (!root || typeof root.content !== "string") return null;
  const id = readString(root.id) || requestedId;
  const updatedAt =
    typeof root.updatedAt === "number" && Number.isFinite(root.updatedAt)
      ? root.updatedAt
      : null;
  return {
    id,
    content: root.content,
    module: root.metadata ? parseScribeModuleEntry(root.metadata, id) : null,
    updatedAt,
  };
}

export function shortSha(sha: string | null | undefined, length = 7): string {
  const text = readString(sha);
  return /^[0-9a-f]+$/i.test(text) ? text.slice(0, length).toLowerCase() : text;
}

// ─── Findings ───────────────────────────────────────────────────────────────

export interface ScribeFindingDetails {
  moduleId?: string;
  moduleSha256?: string;
  verdict?: string;
  needsReview: boolean;
  findingFields?: BoundedEvidence;
  relatedCve?: string;
  relatedCveUrl?: string;
  data: { key: string; value: string }[];
}

/** Canonical public record URL for a CVE id, or undefined when it is not a CVE id. */
export function cveRecordUrl(cve: string | null | undefined): string | undefined {
  const id = readString(cve).toUpperCase();
  return isCveId(id)
    ? `https://www.cve.org/CVERecord?id=${encodeURIComponent(id)}`
    : undefined;
}

// ─── Evidence (run data and per-finding fields) ─────────────────────────────────────────────
//
// `metadata.data` is untrusted module output. It is copied into a bounded,
// plain, acyclic structure before anything formats it, so formatting can
// neither throw nor produce unbounded output.

export const EVIDENCE_MAX_DEPTH = 6;
export const EVIDENCE_MAX_NODES = 200;
export const EVIDENCE_MAX_STRING = 2000;
export const EVIDENCE_MAX_KEY = 128;
/** Shown when evidence cannot be displayed at all. */
export const EVIDENCE_FALLBACK = "[evidence unavailable]";
const TRUNCATED = "…";

export type BoundedEvidence =
  | string
  | number
  | boolean
  | null
  | BoundedEvidence[]
  | { [key: string]: BoundedEvidence };

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}${TRUNCATED}` : text;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function boundScalar(value: unknown): BoundedEvidence {
  switch (typeof value) {
    case "string":
      return cut(value, EVIDENCE_MAX_STRING);
    case "number":
      return Number.isFinite(value) ? value : String(value);
    case "boolean":
      return value;
    case "bigint":
      return cut(value.toString(), EVIDENCE_MAX_STRING);
    case "undefined":
      return null;
    default:
      return value === null ? null : `[${typeof value}]`;
  }
}

/**
 * Copies untrusted evidence into a bounded structure: at most
 * EVIDENCE_MAX_DEPTH levels and EVIDENCE_MAX_NODES keys or items in total,
 * strings and keys cut to EVIDENCE_MAX_STRING / EVIDENCE_MAX_KEY characters.
 * Non-plain objects (dates, maps, class instances) become short labels.
 * Never throws.
 */
export function boundEvidence(value: unknown): BoundedEvidence {
  const budget = { nodes: EVIDENCE_MAX_NODES };
  try {
    return boundNode(value, 0, budget);
  } catch {
    return EVIDENCE_FALLBACK;
  }
}

function boundNode(
  value: unknown,
  depth: number,
  budget: { nodes: number }
): BoundedEvidence {
  if (value === null || typeof value !== "object") return boundScalar(value);
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : "[date]";
  }
  if (Array.isArray(value)) {
    if (depth >= EVIDENCE_MAX_DEPTH) return "[…]";
    const out: BoundedEvidence[] = [];
    const length = value.length;
    for (let i = 0; i < length; i++) {
      if (budget.nodes <= 0) {
        out.push(TRUNCATED);
        break;
      }
      budget.nodes--;
      out.push(boundNode(value[i], depth + 1, budget));
    }
    return out;
  }
  if (!isPlainObject(value)) return "[object]";
  if (depth >= EVIDENCE_MAX_DEPTH) return "{…}";
  const out = Object.create(null) as Record<string, BoundedEvidence>;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (budget.nodes <= 0) {
      out[TRUNCATED] = TRUNCATED;
      break;
    }
    budget.nodes--;
    out[cut(key, EVIDENCE_MAX_KEY)] = boundNode(
      (value as Record<string, unknown>)[key],
      depth + 1,
      budget
    );
  }
  return out;
}

function formatBounded(value: BoundedEvidence): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return EVIDENCE_FALLBACK;
  }
}

const MAX_DATA_ENTRIES = 50;
const MAX_DATA_VALUE_LENGTH = EVIDENCE_MAX_STRING;

/** Flattens a finding's `metadata.data` object into bounded display rows. Never throws. */
export function scribeDataEntries(value: unknown): { key: string; value: string }[] {
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const bounded = boundEvidence(value);
    if (!bounded || typeof bounded !== "object" || Array.isArray(bounded)) {
      return [{ key: "data", value: EVIDENCE_FALLBACK }];
    }
    return Object.entries(bounded)
      .slice(0, MAX_DATA_ENTRIES)
      .map(([key, raw]) => ({
        key,
        value: cut(formatBounded(raw), MAX_DATA_VALUE_LENGTH),
      }));
  } catch {
    return [{ key: "data", value: EVIDENCE_FALLBACK }];
  }
}

/**
 * Extracts Scribe-specific details from a finding snapshot. Returns undefined
 * for findings that did not come from the Scribe engine.
 */
export function readScribeFindingDetails(
  source: string | null | undefined,
  finding: { metadata?: unknown; tags?: unknown } | null | undefined
): ScribeFindingDetails | undefined {
  const metadata = asRecord(finding?.metadata) ?? {};
  const isScribe =
    readString(source).toLowerCase() === SCRIBE_SOURCE ||
    readString(metadata.engine).toLowerCase() === SCRIBE_SOURCE;
  if (!isScribe) return undefined;

  const tags = [
    ...readStringList(finding?.tags),
    ...readStringList(metadata.tags),
  ].map((tag) => tag.toLowerCase());
  const relatedCve = readString(metadata.related_cve) || undefined;
  const findingFields = asRecord(metadata.finding_metadata);

  return {
    moduleId: readString(metadata.module_id) || undefined,
    moduleSha256: readString(metadata.module_sha256) || undefined,
    verdict: readString(metadata.verdict) || undefined,
    needsReview: metadata.review === true || tags.includes(PATCH_REVIEW_TAG),
    relatedCve,
    relatedCveUrl: cveRecordUrl(relatedCve),
    ...(findingFields ? { findingFields: boundEvidence(findingFields) } : {}),
    data: scribeDataEntries(metadata.data),
  };
}

// ─── Module sync polling ────────────────────────────────────────────────────

export const SYNC_POLL_INTERVAL_MS = 5_000;
export const SYNC_POLL_TIMEOUT_MS = 3 * 60_000;

export type SyncPollState = "pending" | "updated" | "timed-out";

/**
 * Outcome of waiting for a requested module sync. The sync is done once the
 * manifest's `synced_at` is newer than it was when the sync was requested; the
 * engine may wait for running scans first, so polling gives up after
 * SYNC_POLL_TIMEOUT_MS.
 */
export function evaluateSyncPoll(
  baselineSyncedAt: string,
  currentSyncedAt: string,
  startedAtMs: number,
  nowMs: number
): SyncPollState {
  const current = Date.parse(currentSyncedAt);
  if (Number.isFinite(current)) {
    const baseline = Date.parse(baselineSyncedAt);
    if (!Number.isFinite(baseline) || current > baseline) return "updated";
  }
  return nowMs - startedAtMs >= SYNC_POLL_TIMEOUT_MS ? "timed-out" : "pending";
}
