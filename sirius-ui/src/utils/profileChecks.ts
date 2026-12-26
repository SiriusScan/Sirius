/**
 * Pure helpers for the scan profile editor's "Checks" picker, which lists NSE
 * scripts and Scribe modules side by side. Selection state stays in the
 * editor (see nseScriptIds.ts for how it is persisted); this module only
 * turns both catalogs into one row model and filters it.
 */
import { ALL_NSE_SCRIPTS, canonicalizeScriptId } from "./nseScriptIds";

export type CheckEngine = "nse" | "scribe";
export type CheckEngineFilter = CheckEngine | "all";
export type CheckSelectionFilter = "all" | "selected" | "unselected";

export interface CheckItem {
  /** Unique across engines: `<engine>:<id>`. */
  key: string;
  engine: CheckEngine;
  /** Canonical NSE script id, or Scribe module id. */
  id: string;
  title: string;
  /** "" when the catalog has no useful description. */
  description: string;
  /** Service the check targets, or "" when it is not tied to one. */
  protocol: string;
  tags: string[];
  cves: string[];
  /** Scribe severity; null for NSE scripts. */
  severity: string | null;
  /** Scribe module Sirius marks as a default (recommended) check. */
  isDefault: boolean;
}

export interface NseScriptLike {
  id: string;
  name: string;
  description?: string | null;
  tags?: readonly string[] | null;
  protocol?: string | null;
}

export interface ScribeModuleLike {
  id: string;
  title?: string | null;
  description?: string | null;
  cve?: readonly string[] | null;
  severity?: string | null;
  enabledByDefault?: boolean | null;
}

/** Placeholders the store router writes when a script has no metadata. */
const PLACEHOLDER_DESCRIPTIONS = new Set([
  "no description available",
  "error loading script",
]);

function cleanDescription(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  return PLACEHOLDER_DESCRIPTIONS.has(trimmed.toLowerCase()) ? "" : trimmed;
}

function cleanProtocol(value: string | null | undefined): string {
  const trimmed = value?.trim().toLowerCase() ?? "";
  return trimmed === ALL_NSE_SCRIPTS ? "" : trimmed;
}

function nonEmpty(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? fallback : trimmed;
}

const byTitle = (a: CheckItem, b: CheckItem) =>
  a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) ||
  a.id.localeCompare(b.id);

/**
 * One row per canonical NSE script id (catalog duplicates collapse), sorted
 * by name. Protocol `*` ("any service") and placeholder descriptions are
 * dropped so the UI never shows them as data.
 */
export function nseCheckItems(scripts: readonly NseScriptLike[]): CheckItem[] {
  const seen = new Set<string>();
  const items: CheckItem[] = [];
  scripts.forEach((script) => {
    const id = canonicalizeScriptId(script.id);
    if (!id || id === ALL_NSE_SCRIPTS || seen.has(id)) return;
    seen.add(id);
    const protocol = cleanProtocol(script.protocol);
    const tags = (script.tags ?? [])
      .map((tag) => tag.trim())
      .filter(
        (tag) => tag && tag !== ALL_NSE_SCRIPTS && tag.toLowerCase() !== protocol
      );
    items.push({
      key: `nse:${id}`,
      engine: "nse",
      id,
      title: nonEmpty(script.name, id),
      description: cleanDescription(script.description),
      protocol,
      tags,
      cves: [],
      severity: null,
      isDefault: false,
    });
  });
  return items.sort(byTitle);
}

/** One row per Scribe module id, sorted by title. */
export function scribeCheckItems(modules: readonly ScribeModuleLike[]): CheckItem[] {
  const seen = new Set<string>();
  const items: CheckItem[] = [];
  modules.forEach((module) => {
    const id = module.id.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    items.push({
      key: `scribe:${id}`,
      engine: "scribe",
      id,
      title: nonEmpty(module.title, id),
      description: cleanDescription(module.description),
      protocol: "",
      tags: [],
      cves: [...(module.cve ?? [])],
      severity: module.severity ?? null,
      isDefault: module.enabledByDefault === true,
    });
  });
  return items.sort(byTitle);
}

/**
 * Case-insensitive match on id, title, description, protocol, tags and CVE
 * ids. Every whitespace-separated term must match somewhere, so
 * "http cors" finds http-cors and "cve-2026 critical" narrows further.
 */
export function checkMatchesQuery(item: CheckItem, query: string): boolean {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = [
    item.id,
    item.title,
    item.description,
    item.protocol,
    item.severity ?? "",
    ...item.tags,
    ...item.cves,
  ]
    .join("\n")
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function filterCheckItems(
  items: readonly CheckItem[],
  {
    query,
    engine,
    selection,
  }: {
    query: string;
    engine: CheckEngineFilter;
    selection: CheckSelectionFilter;
  },
  isChecked: (item: CheckItem) => boolean
): CheckItem[] {
  return items.filter((item) => {
    if (engine !== "all" && item.engine !== engine) return false;
    if (selection === "selected" && !isChecked(item)) return false;
    if (selection === "unselected" && isChecked(item)) return false;
    return checkMatchesQuery(item, query);
  });
}

/** Tri-state for a group header checkbox over the given rows. */
export function groupCheckState(
  items: readonly CheckItem[],
  isChecked: (item: CheckItem) => boolean
): boolean | "indeterminate" {
  if (items.length === 0) return false;
  const checked = items.filter(isChecked).length;
  if (checked === 0) return false;
  return checked === items.length ? true : "indeterminate";
}
