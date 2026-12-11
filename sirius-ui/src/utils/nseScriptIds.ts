export const ALL_NSE_SCRIPTS = "*";

/**
 * Reserved profile entry (exact match): "also run the modules Sirius flags as
 * default". Built-in profiles always include the defaults; a custom profile
 * includes them only with `*` or this entry. It is neither an NSE script nor
 * a Scribe module and must never be listed or counted as one.
 */
export const SIRIUS_DEFAULTS_REF = "sirius:defaults";

export type ScriptRefKind = "wildcard" | "defaults" | "scribe" | "nse";

export function isSiriusDefaultsRef(value: string | null | undefined): boolean {
  return (value?.trim() ?? "") === SIRIUS_DEFAULTS_REF;
}

/** Classifies one enabled_scripts entry. */
export function scriptRefKind(value: string | null | undefined): ScriptRefKind {
  const trimmed = value?.trim() ?? "";
  if (trimmed === ALL_NSE_SCRIPTS) return "wildcard";
  if (trimmed === SIRIUS_DEFAULTS_REF) return "defaults";
  if (trimmed.startsWith(SCRIBE_REF_PREFIX)) return "scribe";
  return "nse";
}

/**
 * Profile entries for Scribe modules are stored as `scribe:<id>`. Entries
 * without the prefix are NSE scripts. The prefix must survive every
 * normalisation step: a Scribe ref is never path-stripped or given `.nse`.
 */
export const SCRIBE_REF_PREFIX = "scribe:";

const SCRIBE_MODULE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;

export function isValidScribeModuleId(id: string): boolean {
  return SCRIBE_MODULE_ID_PATTERN.test(id);
}

export function isScribeRef(value: string | null | undefined): boolean {
  return (value?.trim() ?? "").startsWith(SCRIBE_REF_PREFIX);
}

export function toScribeRef(moduleId: string): string {
  const id = moduleId.trim();
  return id.startsWith(SCRIBE_REF_PREFIX) ? id : `${SCRIBE_REF_PREFIX}${id}`;
}

/** Returns the module id of a `scribe:<id>` ref, or "" for anything else. */
export function scribeIdFromRef(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed.startsWith(SCRIBE_REF_PREFIX)) return "";
  return trimmed.slice(SCRIBE_REF_PREFIX.length);
}

/**
 * Splits a profile's enabled_scripts into NSE refs (as stored, including the
 * `*` wildcard), Scribe module ids (prefix removed, de-duplicated, original
 * order kept) and whether the reserved `sirius:defaults` entry is present.
 */
export function partitionScriptRefs(
  values: readonly string[] | null | undefined
): { nse: string[]; scribe: string[]; includesDefaults: boolean } {
  const nse: string[] = [];
  const scribe: string[] = [];
  const seenScribe = new Set<string>();
  let includesDefaults = false;
  (values ?? []).forEach((value) => {
    if (isSiriusDefaultsRef(value)) {
      includesDefaults = true;
      return;
    }
    if (isScribeRef(value)) {
      const id = scribeIdFromRef(value);
      if (id && !seenScribe.has(id)) {
        seenScribe.add(id);
        scribe.push(id);
      }
      return;
    }
    nse.push(value);
  });
  return { nse, scribe, includesDefaults };
}

export function canonicalizeScriptId(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed === ALL_NSE_SCRIPTS) return ALL_NSE_SCRIPTS;
  // The reserved defaults entry is never an NSE script id.
  if (trimmed === SIRIUS_DEFAULTS_REF) return "";
  if (trimmed.startsWith(SCRIBE_REF_PREFIX)) {
    return trimmed.length > SCRIBE_REF_PREFIX.length ? trimmed : "";
  }

  const lastSegment = trimmed.split("/").filter(Boolean).pop() ?? trimmed;
  return lastSegment.replace(/\.nse$/i, "");
}

export function canonicalizeScriptIds(
  values: readonly string[] | null | undefined
): string[] {
  if (!values?.length) return [];

  const seen = new Set<string>();
  const canonicalIds: string[] = [];

  values.forEach((value) => {
    const canonicalId = canonicalizeScriptId(value);
    if (!canonicalId || seen.has(canonicalId)) return;

    seen.add(canonicalId);
    canonicalIds.push(canonicalId);
  });

  return canonicalIds;
}

/**
 * Expands a wildcard (`*`) NSE selection into the explicit canonical script
 * ids minus one or more unchecked scripts (for example a single script or an
 * entire protocol group).
 */
export function expandWildcardExcluding(
  availableCanonicalIds: readonly string[],
  excludedScriptIds: Iterable<string>
): string[] {
  const excluded = new Set(
    Array.from(excludedScriptIds, (id) => canonicalizeScriptId(id)).filter(
      Boolean
    )
  );
  return availableCanonicalIds.filter((id) => !excluded.has(id));
}

/**
 * Summarises the NSE script refs of a profile. Scribe refs are ignored here;
 * use summarizeScribeRefs for those.
 */
export function summarizeScriptRefs(
  selectedScriptIds: readonly string[] | null | undefined,
  availableScriptIds: Iterable<string>
): {
  linkedScriptCount: number;
  totalScriptRefs: number;
  missingScriptRefs: number;
  hasWildcard: boolean;
} {
  const availableCanonicalIds = new Set(
    Array.from(availableScriptIds, (id) => canonicalizeScriptId(id)).filter(
      Boolean
    )
  );
  const canonicalSelectedIds = canonicalizeScriptIds(
    partitionScriptRefs(selectedScriptIds).nse
  );
  const hasWildcard = canonicalSelectedIds.includes(ALL_NSE_SCRIPTS);

  if (hasWildcard) {
    return {
      linkedScriptCount: availableCanonicalIds.size,
      totalScriptRefs: availableCanonicalIds.size,
      missingScriptRefs: 0,
      hasWildcard: true,
    };
  }

  const linkedScriptCount = canonicalSelectedIds.filter((id) =>
    availableCanonicalIds.has(id)
  ).length;
  const totalScriptRefs = canonicalSelectedIds.length;

  return {
    linkedScriptCount,
    totalScriptRefs,
    missingScriptRefs: totalScriptRefs - linkedScriptCount,
    hasWildcard: false,
  };
}

export interface ScribeModuleRefSummary {
  /** Explicitly selected modules that exist in the current manifest. */
  selectedCount: number;
  /** Explicitly selected modules missing from the current manifest. */
  missingCount: number;
  /** Default-enabled modules that run without being explicitly selected. */
  defaultCount: number;
  /** Whether default-enabled modules apply to this profile. */
  defaultsApply: boolean;
}

/**
 * Whether a profile's scan_types enables the vulnerability scan phase (where
 * NSE scripts and Scribe modules execute). When `scanTypes` is omitted
 * (undefined/null), defaults to true for backward compatibility.
 */
export function hasVulnerabilityScanType(
  scanTypes: readonly string[] | null | undefined
): boolean {
  if (scanTypes === undefined || scanTypes === null) return true;
  return scanTypes.some((type) => type.trim().toLowerCase() === "vulnerability");
}

/**
 * Summarises the Scribe refs of a profile. Default-enabled modules run in
 * every system profile and in profiles containing the `*` wildcard or the
 * reserved `sirius:defaults` entry, provided the profile enables the
 * `vulnerability` scan phase. Modules already counted in `selectedCount` are
 * excluded from `defaultCount` so overlap is never double-counted.
 */
export function summarizeScribeRefs(
  selectedRefs: readonly string[] | null | undefined,
  availableModules: Iterable<{ id: string; enabledByDefault: boolean }>,
  profileType: string | undefined,
  scanTypes?: readonly string[] | null
): ScribeModuleRefSummary {
  const modules = Array.from(availableModules);
  const available = new Set(modules.map((m) => m.id));
  const { nse, scribe, includesDefaults } = partitionScriptRefs(selectedRefs);
  const defaultsApply =
    hasVulnerabilityScanType(scanTypes) &&
    (profileType === "system" ||
      includesDefaults ||
      nse.some((ref) => canonicalizeScriptId(ref) === ALL_NSE_SCRIPTS));
  const selectedAvailable = new Set(scribe.filter((id) => available.has(id)));
  const selectedCount = selectedAvailable.size;
  return {
    selectedCount,
    missingCount: scribe.length - selectedCount,
    defaultCount: modules.filter(
      (m) => m.enabledByDefault && !selectedAvailable.has(m.id)
    ).length,
    defaultsApply,
  };
}

// ─── "Include Sirius default modules" ───────────────────────────────────────

/**
 * Initial state of the "Include Sirius default modules" toggle. A brand-new
 * profile, a copy of a built-in profile, and a wildcard (`*`) profile start
 * with it on so they keep the coverage of the built-ins (including when `*` is
 * expanded into explicit scripts); an existing non-wildcard custom profile
 * shows what is stored and is never switched on silently.
 */
export function initialIncludeDefaults({
  isNew,
  profileType,
  storedIncludesDefaults,
  hasWildcard = false,
}: {
  isNew: boolean;
  profileType: string | undefined;
  storedIncludesDefaults: boolean;
  hasWildcard?: boolean;
}): boolean {
  if (isNew || profileType === "system" || hasWildcard) return true;
  return storedIncludesDefaults;
}

/**
 * The enabled_scripts list to save. `nseRefs` is either `["*"]` or the
 * explicit NSE script ids. When `nseRefs` contains `*`, the redundant
 * `sirius:defaults` entry is omitted so wildcard profiles round-trip in the
 * API's canonical `["*", ...scribe]` form. Otherwise, `sirius:defaults` is
 * written from the toggle only when the engine supports it (`defaultsSupported`);
 * if unsupported, an existing entry is kept as it was and none is added.
 */
export function buildEnabledScriptRefs({
  nseRefs,
  scribeIds,
  includeDefaults,
  defaultsSupported,
  storedIncludesDefaults,
}: {
  nseRefs: readonly string[];
  scribeIds: readonly string[];
  includeDefaults: boolean;
  defaultsSupported: boolean;
  storedIncludesDefaults: boolean;
}): string[] {
  const cleanedNseRefs = nseRefs.filter(
    (ref) => scriptRefKind(ref) !== "defaults"
  );
  const hasWildcard = cleanedNseRefs.some(
    (ref) => canonicalizeScriptId(ref) === ALL_NSE_SCRIPTS
  );
  const writeDefaults = hasWildcard
    ? false
    : defaultsSupported
    ? includeDefaults
    : storedIncludesDefaults;
  return [
    ...cleanedNseRefs,
    ...(writeDefaults ? [SIRIUS_DEFAULTS_REF] : []),
    ...scribeIds.map(toScribeRef),
  ];
}
