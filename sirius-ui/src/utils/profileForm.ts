/**
 * State of the scan profile editor and its conversion from and to a stored
 * profile. Kept free of React so that loading, editing and saving can be
 * tested as one round trip. Fields the editor does not show are carried
 * through unchanged.
 */
import type { AgentScanConfig } from "~/types/scanTypes";
import {
  ALL_NSE_SCRIPTS,
  buildEnabledScriptRefs,
  canonicalizeScriptId,
  canonicalizeScriptIds,
  initialIncludeDefaults,
  partitionScriptRefs,
} from "./nseScriptIds";
import {
  buildPolicyArgsPayload,
  clearModulePolicyArgs,
  readSavedPolicyArgs,
  type ScribePolicyArgs,
} from "./scribePolicyArgs";

export const DEFAULT_SCAN_TYPES = ["fingerprint", "enumeration", "vulnerability"];

/** The parts of a stored profile the editor reads. */
export interface StoredProfile {
  name: string;
  description?: string | null;
  type: "system" | "custom";
  enabled_scripts?: string[] | null;
  scribe_policy_args?: unknown;
  scan_options?: {
    scan_types?: string[] | null;
    port_range?: string | null;
    aggressive?: boolean | null;
    max_retries?: number | null;
    parallel?: boolean | null;
    exclude_ports?: string[] | null;
    agent_scan?: Partial<AgentScanConfig> | null;
  } | null;
}

export interface ProfileForm {
  name: string;
  description: string;
  /** NSE refs as stored, or `["*"]` for the default NSE catalog. */
  nseRefs: string[];
  /** Scribe module ids, without the `scribe:` prefix. */
  scribeIds: string[];
  /**
   * Per-module Scribe settings. Settings of a deselected module stay here, so
   * selecting it again restores them, but they are not saved.
   */
  policyArgs: ScribePolicyArgs;
  /**
   * Modules deselected since the profile was loaded. `sirius:defaults` and `*`
   * would still cover their settings, but the scanner refuses to start a scan
   * with settings for a module it does not run.
   */
  deselectedScribeIds: string[];
  /** The `sirius:defaults` switch. */
  includeDefaults: boolean;
  storedIncludesDefaults: boolean;
  scanTypes: string[];
  portRange: string;
  /** Comma-separated. */
  excludePorts: string;
  maxRetries: number;
  aggressive: boolean;
  parallel: boolean;
  agentScan: AgentScanConfig;
  /** The stored profile has agent settings; keep them while the scan is off. */
  hasStoredAgentScan: boolean;
}

export function newProfileForm(): ProfileForm {
  return {
    name: "",
    description: "",
    nseRefs: [],
    scribeIds: [],
    policyArgs: {},
    deselectedScribeIds: [],
    includeDefaults: true,
    storedIncludesDefaults: false,
    scanTypes: DEFAULT_SCAN_TYPES,
    portRange: "",
    excludePorts: "",
    maxRetries: 2,
    aggressive: false,
    parallel: true,
    agentScan: {
      enabled: false,
      mode: "comprehensive",
      agent_ids: [],
      timeout: 300,
      concurrency: 5,
    },
    hasStoredAgentScan: false,
  };
}

export function usesDefaultNseCatalog(nseRefs: readonly string[]): boolean {
  return nseRefs.some((ref) => canonicalizeScriptId(ref) === ALL_NSE_SCRIPTS);
}

/** Built-in profiles open as a copy: the original is never changed. */
export function profileToForm(profile: StoredProfile): ProfileForm {
  const form = newProfileForm();
  const refs = partitionScriptRefs(profile.enabled_scripts);
  const options = profile.scan_options ?? {};
  const agent = options.agent_scan;
  return {
    ...form,
    name: profile.type === "system" ? `${profile.name} (Copy)` : profile.name,
    description: profile.description ?? "",
    nseRefs: refs.nse,
    scribeIds: refs.scribe,
    policyArgs: readSavedPolicyArgs(profile.scribe_policy_args),
    includeDefaults: initialIncludeDefaults({
      isNew: false,
      profileType: profile.type,
      storedIncludesDefaults: refs.includesDefaults,
      hasWildcard: usesDefaultNseCatalog(refs.nse),
    }),
    storedIncludesDefaults: refs.includesDefaults,
    scanTypes: options.scan_types ?? form.scanTypes,
    portRange: options.port_range ?? "",
    excludePorts: options.exclude_ports?.join(", ") ?? "",
    // The scanner reads 0 as "use the default".
    maxRetries: options.max_retries ? options.max_retries : form.maxRetries,
    aggressive: options.aggressive ?? false,
    parallel: options.parallel ?? true,
    agentScan: agent
      ? {
          ...agent,
          enabled: agent.enabled ?? false,
          mode: agent.mode || form.agentScan.mode,
          agent_ids: agent.agent_ids ?? [],
          timeout: agent.timeout || form.agentScan.timeout,
          concurrency: agent.concurrency || form.agentScan.concurrency,
        }
      : form.agentScan,
    hasStoredAgentScan: !!agent,
  };
}

/**
 * The enabled_scripts list to save. The `*` entry is kept rather than
 * expanded, and scripts the local catalog does not have yet are preserved.
 */
export function formScriptRefs(form: ProfileForm, defaultsSupported: boolean): string[] {
  return buildEnabledScriptRefs({
    nseRefs: usesDefaultNseCatalog(form.nseRefs)
      ? [ALL_NSE_SCRIPTS]
      : canonicalizeScriptIds(form.nseRefs),
    scribeIds: form.scribeIds,
    includeDefaults: form.includeDefaults,
    defaultsSupported,
    storedIncludesDefaults: form.storedIncludesDefaults,
  });
}

/** Deselected modules that Sirius defaults do not run either. */
export function droppedScribeIds(
  form: ProfileForm,
  defaultModuleIds: ReadonlySet<string>
): string[] {
  return form.deselectedScribeIds.filter((id) => !defaultModuleIds.has(id));
}

/** The createTemplate / updateTemplate input, without the profile id. */
export function formToPayload(
  form: ProfileForm,
  defaultsSupported: boolean,
  defaultModuleIds: ReadonlySet<string> = new Set()
) {
  const enabledScripts = formScriptRefs(form, defaultsSupported);
  const excludePorts = form.excludePorts
    .split(",")
    .map((port) => port.trim())
    .filter(Boolean);
  return {
    name: form.name.trim(),
    description: form.description.trim(),
    type: "custom" as const,
    enabled_scripts: enabledScripts,
    // Always explicit: the editor owns these settings, and {} clears them.
    scribe_policy_args: droppedScribeIds(form, defaultModuleIds).reduce(
      clearModulePolicyArgs,
      buildPolicyArgsPayload(form.policyArgs, enabledScripts)
    ),
    scan_options: {
      scan_types: form.scanTypes,
      port_range: form.portRange,
      aggressive: form.aggressive,
      max_retries: form.maxRetries,
      parallel: form.parallel,
      exclude_ports: excludePorts.length > 0 ? excludePorts : undefined,
      agent_scan:
        form.agentScan.enabled || form.hasStoredAgentScan ? form.agentScan : undefined,
    },
  };
}

/**
 * Selects or clears NSE scripts. The API stores no other script next to `*`,
 * so selecting one replaces the default NSE catalog with an explicit list and
 * keeps the Sirius defaults the catalog implied through `sirius:defaults`.
 */
export function setNseSelected(
  form: ProfileForm,
  ids: readonly string[],
  selected: boolean
): ProfileForm {
  const targets = canonicalizeScriptIds(ids).filter((id) => id !== ALL_NSE_SCRIPTS);
  if (targets.length === 0) return form;
  const wildcard = usesDefaultNseCatalog(form.nseRefs);
  if (!selected) {
    if (wildcard) return form;
    const drop = new Set(targets);
    return {
      ...form,
      nseRefs: form.nseRefs.filter((id) => !drop.has(canonicalizeScriptId(id))),
    };
  }
  const base = wildcard ? [] : form.nseRefs;
  const have = new Set(base.map((id) => canonicalizeScriptId(id)));
  return {
    ...form,
    nseRefs: [...base, ...targets.filter((id) => !have.has(id))],
    includeDefaults: wildcard ? true : form.includeDefaults,
  };
}

/** Turns the default NSE catalog (`*`) on, or off back to the earlier choice. */
export function setDefaultNseCatalog(
  form: ProfileForm,
  on: boolean,
  earlier: Pick<ProfileForm, "nseRefs" | "includeDefaults"> = {
    nseRefs: [],
    includeDefaults: true,
  }
): ProfileForm {
  return on
    ? { ...form, nseRefs: [ALL_NSE_SCRIPTS] }
    : {
        ...form,
        nseRefs: [...earlier.nseRefs],
        includeDefaults: earlier.includeDefaults,
      };
}

export function setScribeSelected(
  form: ProfileForm,
  ids: readonly string[],
  selected: boolean
): ProfileForm {
  if (!selected) {
    const drop = new Set(ids);
    const removed = form.scribeIds.filter((id) => drop.has(id));
    return {
      ...form,
      scribeIds: form.scribeIds.filter((id) => !drop.has(id)),
      deselectedScribeIds: Array.from(new Set([...form.deselectedScribeIds, ...removed])),
    };
  }
  const have = new Set(form.scribeIds);
  const added = new Set(ids);
  return {
    ...form,
    scribeIds: [...form.scribeIds, ...ids.filter((id) => !have.has(id))],
    deselectedScribeIds: form.deselectedScribeIds.filter((id) => !added.has(id)),
  };
}
