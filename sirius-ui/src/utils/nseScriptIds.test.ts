import assert from "node:assert/strict";
import test from "node:test";

import {
  ALL_NSE_SCRIPTS,
  canonicalizeScriptId,
  canonicalizeScriptIds,
  isScribeRef,
  isValidScribeModuleId,
  partitionScriptRefs,
  SCRIBE_REF_PREFIX,
  scribeIdFromRef,
  summarizeScribeRefs,
  summarizeScriptRefs,
  toScribeRef,
  buildEnabledScriptRefs,
  expandWildcardExcluding,
  hasVulnerabilityScanType,
  initialIncludeDefaults,
  isSiriusDefaultsRef,
  scriptRefKind,
  SIRIUS_DEFAULTS_REF,
} from "./nseScriptIds";

void test("canonicalizeScriptId strips paths and extensions", () => {
  assert.equal(canonicalizeScriptId("scripts/http-title.nse"), "http-title");
  assert.equal(canonicalizeScriptId(" vulners "), "vulners");
  assert.equal(canonicalizeScriptId(ALL_NSE_SCRIPTS), ALL_NSE_SCRIPTS);
});

void test("canonicalizeScriptIds deduplicates equivalent script refs", () => {
  assert.deepEqual(
    canonicalizeScriptIds([
      "scripts/http-title.nse",
      "http-title",
      "custom/http-title.nse",
      "vulners",
    ]),
    ["http-title", "vulners"]
  );
});

void test("summarizeScriptRefs resolves canonical matches", () => {
  assert.deepEqual(
    summarizeScriptRefs(
      ["scripts/http-title.nse", "custom/vulners.nse", "missing-script.nse"],
      ["http-title", "vulners", "ssl-cert"]
    ),
    {
      linkedScriptCount: 2,
      totalScriptRefs: 3,
      missingScriptRefs: 1,
      hasWildcard: false,
    }
  );
});

void test("summarizeScriptRefs expands wildcard to all available scripts", () => {
  assert.deepEqual(
    summarizeScriptRefs([ALL_NSE_SCRIPTS], ["http-title", "vulners", "ssl-cert"]),
    {
      linkedScriptCount: 3,
      totalScriptRefs: 3,
      missingScriptRefs: 0,
      hasWildcard: true,
    }
  );
});

void test("canonicalizeScriptId keeps scribe refs intact", () => {
  assert.equal(canonicalizeScriptId("scribe:example-check"), "scribe:example-check");
  assert.equal(canonicalizeScriptId(" scribe:demo.v2 "), "scribe:demo.v2");
  assert.equal(canonicalizeScriptId("scribe:"), "");
  assert.notEqual(canonicalizeScriptId("scribe:example.nse"), "scribe:example");
});

void test("canonicalizeScriptIds round-trips mixed NSE and scribe refs", () => {
  assert.deepEqual(
    canonicalizeScriptIds([
      "scripts/http-title.nse",
      "scribe:example-check",
      "http-title",
      "scribe:example-check",
      "*",
    ]),
    ["http-title", "scribe:example-check", "*"]
  );
});

void test("scribe ref helpers add and remove the prefix exactly once", () => {
  assert.equal(SCRIBE_REF_PREFIX, "scribe:");
  assert.equal(toScribeRef("example-check"), "scribe:example-check");
  assert.equal(toScribeRef("scribe:example-check"), "scribe:example-check");
  assert.equal(scribeIdFromRef("scribe:example-check"), "example-check");
  assert.equal(scribeIdFromRef("http-title"), "");
  assert.equal(isScribeRef("scribe:x"), true);
  assert.equal(isScribeRef("http-title"), false);
});

void test("isValidScribeModuleId follows the module id charset", () => {
  assert.equal(isValidScribeModuleId("example-check"), true);
  assert.equal(isValidScribeModuleId("a.b_c-1"), true);
  assert.equal(isValidScribeModuleId("-leading"), false);
  assert.equal(isValidScribeModuleId("Upper"), false);
  assert.equal(isValidScribeModuleId("a".repeat(129)), false);
  assert.equal(isValidScribeModuleId(""), false);
});

void test("partitionScriptRefs separates NSE refs from scribe module ids", () => {
  assert.deepEqual(
    partitionScriptRefs(["vulners", "scribe:mod-a", "*", "scribe:mod-b", "scribe:mod-a"]),
    { nse: ["vulners", "*"], scribe: ["mod-a", "mod-b"], includesDefaults: false }
  );
  assert.deepEqual(partitionScriptRefs(undefined), {
    nse: [],
    scribe: [],
    includesDefaults: false,
  });
});

void test("summarizeScriptRefs ignores scribe refs", () => {
  assert.deepEqual(
    summarizeScriptRefs(["http-title", "scribe:mod-a"], ["http-title"]),
    {
      linkedScriptCount: 1,
      totalScriptRefs: 1,
      missingScriptRefs: 0,
      hasWildcard: false,
    }
  );
});

void test("summarizeScribeRefs counts selected, missing and default modules", () => {
  const modules = [
    { id: "mod-a", enabledByDefault: true },
    { id: "mod-b", enabledByDefault: false },
  ];
  assert.deepEqual(
    summarizeScribeRefs(["http-title", "scribe:mod-b", "scribe:gone"], modules, "custom"),
    { selectedCount: 1, missingCount: 1, defaultCount: 1, defaultsApply: false }
  );
  assert.equal(summarizeScribeRefs(["*"], modules, "custom").defaultsApply, true);
  assert.equal(summarizeScribeRefs([], modules, "system").defaultsApply, true);
  assert.deepEqual(
    summarizeScribeRefs(["sirius:defaults", "scribe:mod-b"], modules, "custom"),
    { selectedCount: 1, missingCount: 0, defaultCount: 1, defaultsApply: true }
  );
  assert.deepEqual(summarizeScribeRefs(["scribe:mod-a"], [], "custom"), {
    selectedCount: 0,
    missingCount: 1,
    defaultCount: 0,
    defaultsApply: false,
  });
});

void test("sirius:defaults is its own kind of entry", () => {
  assert.equal(SIRIUS_DEFAULTS_REF, "sirius:defaults");
  assert.equal(scriptRefKind("sirius:defaults"), "defaults");
  assert.equal(scriptRefKind(" sirius:defaults "), "defaults");
  assert.equal(scriptRefKind("*"), "wildcard");
  assert.equal(scriptRefKind("scribe:mod-a"), "scribe");
  assert.equal(scriptRefKind("vulners"), "nse");
  // Exact match only.
  assert.equal(isSiriusDefaultsRef("sirius:defaults2"), false);
  assert.equal(isSiriusDefaultsRef("SIRIUS:DEFAULTS"), false);
  assert.equal(isScribeRef("sirius:defaults"), false);
  assert.equal(scribeIdFromRef("sirius:defaults"), "");
  assert.equal(canonicalizeScriptId("sirius:defaults"), "");
  assert.deepEqual(canonicalizeScriptIds(["sirius:defaults", "vulners"]), ["vulners"]);
});

void test("sirius:defaults is never listed or counted as an NSE script or Scribe module", () => {
  const refs = ["vulners", "sirius:defaults", "scribe:mod-a"];
  assert.deepEqual(partitionScriptRefs(refs), {
    nse: ["vulners"],
    scribe: ["mod-a"],
    includesDefaults: true,
  });
  assert.deepEqual(summarizeScriptRefs(refs, ["vulners"]), {
    linkedScriptCount: 1,
    totalScriptRefs: 1,
    missingScriptRefs: 0,
    hasWildcard: false,
  });
  const scribe = summarizeScribeRefs(refs, [{ id: "mod-a", enabledByDefault: false }], "custom");
  assert.equal(scribe.selectedCount, 1);
  assert.equal(scribe.missingCount, 0);
});

void test("initialIncludeDefaults: on for new profiles, copies of built-ins, and wildcard profiles", () => {
  assert.equal(
    initialIncludeDefaults({ isNew: true, profileType: undefined, storedIncludesDefaults: false }),
    true
  );
  assert.equal(
    initialIncludeDefaults({ isNew: false, profileType: "system", storedIncludesDefaults: false }),
    true
  );
  assert.equal(
    initialIncludeDefaults({ isNew: false, profileType: "custom", storedIncludesDefaults: false }),
    false
  );
  assert.equal(
    initialIncludeDefaults({ isNew: false, profileType: "custom", storedIncludesDefaults: true }),
    true
  );
  assert.equal(
    initialIncludeDefaults({
      isNew: false,
      profileType: "custom",
      storedIncludesDefaults: false,
      hasWildcard: true,
    }),
    true
  );
});

void test("buildEnabledScriptRefs writes the defaults entry from the toggle when supported", () => {
  const base = { scribeIds: ["mod-a"], storedIncludesDefaults: false, defaultsSupported: true };
  assert.deepEqual(
    buildEnabledScriptRefs({ ...base, nseRefs: ["vulners"], includeDefaults: true }),
    ["vulners", "sirius:defaults", "scribe:mod-a"]
  );
  assert.deepEqual(
    buildEnabledScriptRefs({ ...base, nseRefs: ["vulners"], includeDefaults: false }),
    ["vulners", "scribe:mod-a"]
  );
  assert.deepEqual(
    buildEnabledScriptRefs({
      ...base,
      storedIncludesDefaults: true,
      nseRefs: ["vulners", "sirius:defaults"],
      includeDefaults: false,
    }),
    ["vulners", "scribe:mod-a"]
  );
  assert.deepEqual(
    buildEnabledScriptRefs({ ...base, nseRefs: ["*"], includeDefaults: false }),
    ["*", "scribe:mod-a"]
  );
  // Wildcard already implies defaults: omit redundant sirius:defaults so it round-trips cleanly.
  assert.deepEqual(
    buildEnabledScriptRefs({ ...base, nseRefs: ["*"], includeDefaults: true }),
    ["*", "scribe:mod-a"]
  );
  assert.deepEqual(
    buildEnabledScriptRefs({
      ...base,
      defaultsSupported: false,
      storedIncludesDefaults: true,
      nseRefs: ["*"],
      includeDefaults: true,
    }),
    ["*", "scribe:mod-a"]
  );
});

void test("buildEnabledScriptRefs leaves the entry untouched when the engine lacks support", () => {
  const base = { nseRefs: ["vulners"], scribeIds: [], defaultsSupported: false };
  assert.deepEqual(
    buildEnabledScriptRefs({ ...base, includeDefaults: true, storedIncludesDefaults: false }),
    ["vulners"]
  );
  assert.deepEqual(
    buildEnabledScriptRefs({ ...base, includeDefaults: false, storedIncludesDefaults: true }),
    ["vulners", "sirius:defaults"]
  );
});

void test("summarizeScribeRefs respects scan_types and deduplicates overlapping defaults", () => {
  const modules = [
    { id: "mod-a", enabledByDefault: true },
    { id: "mod-c", enabledByDefault: true },
    { id: "mod-b", enabledByDefault: false },
  ];

  // agent-only (scan_types: []) and profiles without "vulnerability" do not run defaults
  assert.equal(hasVulnerabilityScanType([]), false);
  assert.equal(hasVulnerabilityScanType(["fingerprint", "enumeration"]), false);
  assert.equal(hasVulnerabilityScanType(["discovery", "vulnerability"]), true);
  assert.equal(hasVulnerabilityScanType(undefined), true);

  assert.deepEqual(
    summarizeScribeRefs(["*"], modules, "system", []),
    { selectedCount: 0, missingCount: 0, defaultCount: 2, defaultsApply: false }
  );
  assert.deepEqual(
    summarizeScribeRefs(["sirius:defaults"], modules, "custom", ["fingerprint", "enumeration"]),
    { selectedCount: 0, missingCount: 0, defaultCount: 2, defaultsApply: false }
  );
  assert.deepEqual(
    summarizeScribeRefs(["sirius:defaults"], modules, "custom", ["vulnerability"]),
    { selectedCount: 0, missingCount: 0, defaultCount: 2, defaultsApply: true }
  );

  // Explicitly selecting a default-enabled module does not double-count it in defaultCount
  assert.deepEqual(
    summarizeScribeRefs(["sirius:defaults", "scribe:mod-a"], modules, "custom", ["vulnerability"]),
    { selectedCount: 1, missingCount: 0, defaultCount: 1, defaultsApply: true }
  );
  assert.deepEqual(
    summarizeScribeRefs(["*", "scribe:mod-a", "scribe:mod-c"], modules, "custom", ["vulnerability"]),
    { selectedCount: 2, missingCount: 0, defaultCount: 0, defaultsApply: true }
  );
});

void test("expandWildcardExcluding expands * minus unchecked scripts or protocols while preserving defaults", () => {
  const available = ["http-title", "http-headers", "ssh-hostkey", "vulners"];
  const afterUncheckOne = expandWildcardExcluding(available, ["scripts/http-title.nse"]);
  assert.deepEqual(afterUncheckOne, ["http-headers", "ssh-hostkey", "vulners"]);

  const afterUncheckProtocol = expandWildcardExcluding(available, [
    "http-title",
    "http-headers",
  ]);
  assert.deepEqual(afterUncheckProtocol, ["ssh-hostkey", "vulners"]);

  // Carrying includeDefaults=true forward writes sirius:defaults once * is expanded.
  assert.deepEqual(
    buildEnabledScriptRefs({
      nseRefs: afterUncheckProtocol,
      scribeIds: ["mod-a"],
      includeDefaults: true,
      defaultsSupported: true,
      storedIncludesDefaults: false,
    }),
    ["ssh-hostkey", "vulners", "sirius:defaults", "scribe:mod-a"]
  );
});
