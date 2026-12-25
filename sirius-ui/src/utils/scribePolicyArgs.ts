/**
 * Per-module Scribe policy settings saved on a scan profile as
 * `scribe_policy_args[bare_module_id][name] = scalar`.
 *
 * A module opts in through its manifest entry's `policy_args` declarations.
 * The scanner is authoritative: at scan admission it accepts settings only for
 * modules in the resolved selection and only values that match the installed
 * catalog's declaration (see app-scanner `internal/scribe/policy_args.go`).
 * These helpers mirror those rules so the editor can offer the right control
 * and catch mistakes before save. They never decide what a module observes.
 *
 * Text types follow the scanner's admission rules: `identifier`, `host` and
 * `path` (app-scanner#33), `cookie-name` (#35), `dns-name` and `dnssec-ds`
 * (#49). Strings are saved exactly as typed; nothing is trimmed or re-cased.
 *
 * Saved values the editor cannot interpret (an undeclared name, a declaration
 * type this UI does not know, a module missing from the catalog) are kept
 * exactly as stored until the operator removes them.
 */
import { z } from "zod";
import {
  ALL_NSE_SCRIPTS,
  SIRIUS_DEFAULTS_REF,
  isValidScribeModuleId,
  toScribeRef,
} from "./nseScriptIds";

export type PolicyArgScalar = string | number | boolean;
export type ScribePolicyArgs = Record<string, Record<string, PolicyArgScalar>>;

/**
 * Envelope accepted by the templates router. The API bounds it further and
 * the scanner checks each value against the installed catalog. Scalars keep
 * their JSON type, including false and 0.
 */
export const scribePolicyArgsSchema = z.record(
  z.string(),
  z.record(z.string(), z.union([z.boolean(), z.number().int(), z.string()]))
);

export const MAX_POLICY_ARG_MODULES = 32;
export const MAX_POLICY_ARGS_PER_MODULE = 16;
export const MAX_POLICY_TEXT_BYTES = 1024;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

const POLICY_ARG_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const POLICY_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
const POLICY_HOST =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
// RFC 6265 cookie-name token characters, as admitted by the scanner.
const POLICY_COOKIE_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
// Go's unicode.IsControl: C0, DEL and C1.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export const TEXT_POLICY_ARG_TYPES = [
  "identifier",
  "host",
  "path",
  "cookie-name",
  "dns-name",
  "dnssec-ds",
] as const;
export type TextPolicyArgType = (typeof TEXT_POLICY_ARG_TYPES)[number];

function isTextPolicyArgType(type: string): type is TextPolicyArgType {
  return (TEXT_POLICY_ARG_TYPES as readonly string[]).includes(type);
}

export type PolicyArgDeclaration =
  | { name: string; type: "boolean" }
  | { name: string; type: "integer"; min: number; max: number }
  | { name: string; type: "enum"; values: string[] }
  | { name: string; type: TextPolicyArgType }
  /** Declared, but read-only here. `reason` says why. */
  | { name: string; type: "unsupported"; declaredType: string; reason: UnsupportedReason };

/**
 * Why a declared setting is read-only:
 * - `editor`: this editor has no control for the declaration (unknown type,
 *   integer without bounds, enum without admissible values);
 * - `scanner`: the installed scanner reports that admission cannot decode it;
 * - `unreported`: the scanner does not report what it admits (it predates
 *   `admitted_policy_args`), so nothing is editable.
 */
export type UnsupportedReason = "editor" | "scanner" | "unreported";

export function isPolicyArgName(name: string): boolean {
  return POLICY_ARG_NAME.test(name);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function int32Bound(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= INT32_MIN &&
    value <= INT32_MAX
    ? value
    : null;
}

/**
 * Reads a manifest entry's `policy_args` object, in manifest order. Entries
 * with names the scanner would never accept are skipped; declarations of an
 * unknown type, an enum without admissible values or an integer without both
 * bounds become `unsupported` so their saved values stay read-only.
 */
export function parsePolicyArgDeclarations(raw: unknown): PolicyArgDeclaration[] {
  const record = asRecord(raw);
  if (!record) return [];
  const out: PolicyArgDeclaration[] = [];
  for (const [name, value] of Object.entries(record)) {
    if (!isPolicyArgName(name)) continue;
    const rule = asRecord(value) ?? {};
    const declaredType = typeof rule.type === "string" ? rule.type : "";
    const unsupported = { name, type: "unsupported" as const, declaredType, reason: "editor" as const };
    switch (declaredType) {
      case "boolean":
        out.push({ name, type: "boolean" });
        break;
      case "integer": {
        const min = int32Bound(rule.min);
        const max = int32Bound(rule.max);
        out.push(
          min !== null && max !== null && min <= max
            ? { name, type: "integer", min, max }
            : unsupported
        );
        break;
      }
      case "enum": {
        const values = Array.isArray(rule.values)
          ? (rule.values as unknown[]).filter(
              (v, i, all): v is string =>
                typeof v === "string" &&
                POLICY_IDENTIFIER.test(v) &&
                all.indexOf(v) === i
            )
          : [];
        out.push(values.length > 0 ? { name, type: "enum", values } : unsupported);
        break;
      }
      default:
        out.push(isTextPolicyArgType(declaredType) ? { name, type: declaredType } : unsupported);
    }
  }
  return out;
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function isIpLiteral(value: string): boolean {
  if (IPV4.test(value)) return true;
  if (!value.includes(":") || /[^0-9A-Fa-f:.]/.test(value)) return false;
  try {
    return new URL(`http://[${value}]/`).hostname.length > 2;
  } catch {
    return false;
  }
}

function isRequestPath(value: string): boolean {
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  if (/[?#\\\s]/.test(value)) return false;
  // Reject malformed percent escapes, which Go's ParseRequestURI refuses.
  return !/%(?![0-9A-Fa-f]{2})/.test(value);
}

/** A DNS owner name: LDH or underscore labels, no IP literal, no root dot. */
function isPolicyDnsName(value: string): boolean {
  if (value.length > 253 || value.startsWith(".") || value.endsWith(".")) return false;
  if (isIpLiteral(value)) return false;
  const labels = value.split(".");
  return labels.every((label, i) => {
    if (label.length === 0 || label.length > 63) return false;
    if (label.startsWith("-") || label.endsWith("-")) return false;
    if (!/^[A-Za-z0-9_-]+$/.test(label)) return false;
    return !(i === labels.length - 1 && /^\d+$/.test(label));
  });
}

function isCanonicalUint(text: string, min: number, max: number): boolean {
  if (!/^\d+$/.test(text) || (text.length > 1 && text.startsWith("0"))) return false;
  const value = Number(text);
  return value >= min && value <= max;
}

/** A DS record's presentation form: "<key tag> <algorithm> <2|4> <hex digest>". */
function isPolicyDnssecDs(value: string): boolean {
  if (value.length > 256 || value.trim() !== value) return false;
  const parts = value.split(" ");
  if (parts.length !== 4) return false;
  const [keyTag = "", algorithm = "", digestType = "", digest = ""] = parts;
  const digestLength = digestType === "2" ? 64 : digestType === "4" ? 96 : 0;
  return (
    isCanonicalUint(keyTag, 0, 65535) &&
    isCanonicalUint(algorithm, 1, 254) &&
    digestLength > 0 &&
    digest.length === digestLength &&
    /^[0-9A-Fa-f]+$/.test(digest)
  );
}

/**
 * Restricts declarations to what the installed scanner admits.
 *
 * `admitted` is this module's entry in the published `admitted_policy_args`,
 * which the scanner derives from its own admission code. `null` means the
 * scanner did not publish the field (an earlier scanner): every declaration
 * then becomes read-only, because such a scanner may not apply or may refuse
 * any setting. Declarations this editor cannot edit stay as they are.
 */
export function applyAdmittedPolicyArgs(
  declarations: PolicyArgDeclaration[],
  admitted: readonly string[] | null
): PolicyArgDeclaration[] {
  return declarations.map((declaration) => {
    if (declaration.type === "unsupported") return declaration;
    if (admitted !== null && admitted.includes(declaration.name)) return declaration;
    return {
      name: declaration.name,
      type: "unsupported",
      declaredType: declaration.type,
      reason: admitted === null ? "unreported" : "scanner",
    };
  });
}

/** Explains why a declared setting is read-only. */
export function unsupportedPolicyArgReason(
  declaration: Extract<PolicyArgDeclaration, { type: "unsupported" }>
): string {
  const type = declaration.declaredType || "unknown type";
  switch (declaration.reason) {
    case "scanner":
      return `The installed scanner does not accept "${type}" settings`;
    case "unreported":
      return "The installed scanner does not report which settings it accepts";
    default:
      return `This editor cannot check "${type}" settings`;
  }
}

/**
 * Checks a value against its declaration the way the scanner decodes it.
 * Returns a short reason when the scanner would refuse it, otherwise null.
 */
export function policyArgValueError(
  declaration: PolicyArgDeclaration,
  value: PolicyArgScalar
): string | null {
  switch (declaration.type) {
    case "boolean":
      return typeof value === "boolean" ? null : "Must be true or false";
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        return "Must be a whole number";
      }
      return value >= declaration.min && value <= declaration.max
        ? null
        : `Must be between ${declaration.min} and ${declaration.max}`;
    case "unsupported":
      return "This setting type is not supported by the editor";
  }
  if (typeof value !== "string" || value === "") return "Must be text";
  if (utf8Length(value) > MAX_POLICY_TEXT_BYTES) return "Too long";
  if (CONTROL.test(value)) return "Must not contain control characters";
  switch (declaration.type) {
    case "enum":
      return declaration.values.includes(value)
        ? null
        : `Must be one of ${declaration.values.join(", ")}`;
    case "identifier":
      return POLICY_IDENTIFIER.test(value)
        ? null
        : "Letters, digits, '.', '_' or '-', starting with a letter or digit";
    case "host":
      return isIpLiteral(value) || (value.length <= 253 && POLICY_HOST.test(value))
        ? null
        : "Must be a hostname or IP address";
    case "path":
      return isRequestPath(value)
        ? null
        : "Must be an absolute path without query, fragment or spaces";
    case "cookie-name":
      return POLICY_COOKIE_NAME.test(value)
        ? null
        : "Must be a cookie name (letters, digits and !#$%&'*+.^_`|~-)";
    case "dns-name":
      return isPolicyDnsName(value)
        ? null
        : "Must be a DNS name without a trailing dot, not an IP address";
    case "dnssec-ds":
      return isPolicyDnssecDs(value)
        ? null
        : "Must be a DS record: key tag, algorithm, digest type 2 or 4, hex digest";
  }
}

/**
 * Converts integer field text to a value. A whole number becomes a JSON
 * number, so 0 is kept; any other text is kept as typed so validation can
 * report it. Empty text means "not set".
 */
export function integerInputValue(text: string): PolicyArgScalar | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  if (/^-?\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return text;
}

/**
 * The value an editor control produces from its raw input: the selected
 * option of a boolean or enum select, or the text of an input. Empty input
 * means "not set". Text is kept exactly as typed.
 */
export function policyArgInputValue(
  declaration: PolicyArgDeclaration,
  input: string
): PolicyArgScalar | undefined {
  if (input === "") return undefined;
  switch (declaration.type) {
    case "boolean":
      return input === "true" ? true : input === "false" ? false : undefined;
    case "integer":
      return integerInputValue(input);
    default:
      return input;
  }
}

/** Copies the saved field, keeping only modules and values the API can store. */
export function readSavedPolicyArgs(raw: unknown): ScribePolicyArgs {
  const out: ScribePolicyArgs = {};
  const byModule = asRecord(raw);
  if (!byModule) return out;
  for (const [id, args] of Object.entries(byModule)) {
    const record = asRecord(args);
    if (!record) continue;
    const values: Record<string, PolicyArgScalar> = {};
    for (const [key, value] of Object.entries(record)) {
      if (
        typeof value === "boolean" ||
        typeof value === "string" ||
        (typeof value === "number" && Number.isFinite(value))
      ) {
        values[key] = value;
      }
    }
    if (Object.keys(values).length > 0) out[id] = values;
  }
  return out;
}

/** Returns a copy with one setting set, or removed when `value` is undefined. */
export function setPolicyArg(
  args: ScribePolicyArgs,
  moduleId: string,
  name: string,
  value: PolicyArgScalar | undefined
): ScribePolicyArgs {
  const moduleArgs = { ...(args[moduleId] ?? {}) };
  if (value === undefined) delete moduleArgs[name];
  else moduleArgs[name] = value;
  const next = { ...args };
  if (Object.keys(moduleArgs).length > 0) next[moduleId] = moduleArgs;
  else delete next[moduleId];
  return next;
}

export function clearModulePolicyArgs(
  args: ScribePolicyArgs,
  moduleId: string
): ScribePolicyArgs {
  const next = { ...args };
  delete next[moduleId];
  return next;
}

/**
 * Whether the saved selection lets the API store settings for this module:
 * an explicit `scribe:<id>` entry, `*` or `sirius:defaults` (mirrors the API).
 */
export function selectionAcceptsPolicyArgs(
  enabledScripts: readonly string[],
  moduleId: string
): boolean {
  return (
    enabledScripts.includes(ALL_NSE_SCRIPTS) ||
    enabledScripts.includes(SIRIUS_DEFAULTS_REF) ||
    enabledScripts.includes(toScribeRef(moduleId))
  );
}

export type PolicyModuleStatus =
  /** Explicitly selected; the scanner runs it if the catalog has it. */
  | "selected"
  /** Included through Sirius default modules. */
  | "default"
  /** The selection covers it only through defaults, but the catalog does not
   *  run it by default (or does not have it): the scanner would refuse. */
  | "not-admitted"
  /** Not selected; its settings are not saved. */
  | "deselected";

export function policyModuleStatus(
  enabledScripts: readonly string[],
  moduleId: string,
  catalogModule: { enabledByDefault: boolean } | undefined
): PolicyModuleStatus {
  if (enabledScripts.includes(toScribeRef(moduleId))) return "selected";
  if (!selectionAcceptsPolicyArgs(enabledScripts, moduleId)) return "deselected";
  return catalogModule?.enabledByDefault ? "default" : "not-admitted";
}

/**
 * The `scribe_policy_args` value to save: settings for every module the saved
 * selection still covers, each value exactly as held (including false and 0).
 * Settings for deselected modules are left out, so the API does not refuse the
 * profile. Always an object: `{}` clears stored settings.
 */
export function buildPolicyArgsPayload(
  args: ScribePolicyArgs,
  enabledScripts: readonly string[]
): ScribePolicyArgs {
  const out: ScribePolicyArgs = {};
  for (const [id, values] of Object.entries(args)) {
    if (Object.keys(values).length === 0) continue;
    if (!selectionAcceptsPolicyArgs(enabledScripts, id)) continue;
    out[id] = { ...values };
  }
  return out;
}

export interface PolicyArgIssue {
  moduleId: string;
  name?: string;
  message: string;
}

export interface PolicyArgsReview {
  /** Problems the scanner or API would refuse and the operator can fix here. */
  errors: PolicyArgIssue[];
  /** Saved settings kept as they are that the editor cannot check. */
  warnings: PolicyArgIssue[];
}

/**
 * Reviews the payload before save. Edits that do not match their declaration
 * are errors. Saved settings this editor cannot interpret are warnings: they
 * are kept unchanged and the scanner decides at admission.
 */
export function reviewPolicyArgs(
  payload: ScribePolicyArgs,
  enabledScripts: readonly string[],
  catalog: ReadonlyMap<string, { enabledByDefault: boolean; policyArgs: PolicyArgDeclaration[] }>
): PolicyArgsReview {
  const errors: PolicyArgIssue[] = [];
  const warnings: PolicyArgIssue[] = [];
  const ids = Object.keys(payload);
  if (ids.length > MAX_POLICY_ARG_MODULES) {
    errors.push({
      moduleId: "",
      message: `Settings are supported for at most ${MAX_POLICY_ARG_MODULES} modules`,
    });
  }
  for (const id of ids) {
    const values = payload[id] ?? {};
    if (!isValidScribeModuleId(id)) {
      errors.push({ moduleId: id, message: "Not a valid Scribe module id" });
      continue;
    }
    if (Object.keys(values).length > MAX_POLICY_ARGS_PER_MODULE) {
      errors.push({
        moduleId: id,
        message: `At most ${MAX_POLICY_ARGS_PER_MODULE} settings per module`,
      });
    }
    const entry = catalog.get(id);
    if (!entry) {
      warnings.push({
        moduleId: id,
        message: 
          "Module is not in the current catalog; settings are kept, but scans with this profile will not start until it is available",
      });
      continue;
    }
    if (policyModuleStatus(enabledScripts, id, entry) === "not-admitted") {
      warnings.push({
        moduleId: id,
        message:
          "Module is not a Sirius default module; select it explicitly or the scanner will refuse these settings",
      });
    }
    const declared = new Map(entry.policyArgs.map((d) => [d.name, d]));
    for (const [name, value] of Object.entries(values)) {
      const declaration = declared.get(name);
      if (!declaration) {
        warnings.push({
          moduleId: id,
          name,
          message: "Not declared by the installed module; kept unchanged",
        });
      } else if (declaration.type === "unsupported") {
        warnings.push({
          moduleId: id,
          name,
          message: `${unsupportedPolicyArgReason(declaration)}; kept unchanged`,
        });
      } else {
        const problem = policyArgValueError(declaration, value);
        if (problem) errors.push({ moduleId: id, name, message: problem });
      }
    }
  }
  return { errors, warnings };
}

export function formatPolicyArgIssue(issue: PolicyArgIssue): string {
  const target = issue.name ? `${issue.moduleId}.${issue.name}` : issue.moduleId;
  return target ? `${target}: ${issue.message}` : issue.message;
}
