import assert from "node:assert/strict";
import test from "node:test";

import {
  cveRecordUrl,
  normalizeScribeSeverity,
  parseScribeManifest,
  parseScribeModuleEntry,
  parseScribeModuleSource,
  readScribeFindingDetails,
  scribeDataEntries,
  shortSha,
  boundEvidence,
  evaluateSyncPoll,
  isScribeManifestPresent,
  scribeModuleKey,
  EVIDENCE_FALLBACK,
  SYNC_POLL_TIMEOUT_MS,
} from "./scribeModules";

const manifest = JSON.stringify({
  name: "fixture-modules",
  version: "1",
  commit: "0123456789abcdef0123456789abcdef01234567",
  synced_at: "2026-12-01T10:00:00Z",
  modules: {
    "zeta-check": {
      id: "zeta-check",
      path: "modules/zeta-check.lua",
      sha256: "AABBCC",
      dialect: "scribe/1",
      min_api_version: "1.0",
      title: "Zeta fixture check",
      description: "Neutral fixture",
      cve: ["CVE-2099-0001", "CVE-2099-0001", 7],
      severity: "HIGH",
      capabilities: ["tcp"],
      enabled_by_default: true,
      references: ["https://example.invalid/ref"],
    },
    "alpha-check": { title: "Alpha fixture check", severity: "bogus" },
    "Bad Id": { title: "rejected" },
  },
});

void test("parseScribeManifest returns an empty catalog for absent or malformed input", () => {
  for (const raw of [null, undefined, "", "not json", "[]", "42"]) {
    const catalog = parseScribeManifest(raw);
    assert.deepEqual(catalog.modules, []);
    assert.equal(catalog.commit, "");
    assert.equal(catalog.syncedAt, "");
  }
});

void test("parseScribeManifest normalises entries and drops invalid ids", () => {
  const catalog = parseScribeManifest(manifest);
  assert.equal(catalog.commit, "0123456789abcdef0123456789abcdef01234567");
  assert.equal(catalog.syncedAt, "2026-12-01T10:00:00Z");
  assert.deepEqual(
    catalog.modules.map((m) => m.id),
    ["alpha-check", "zeta-check"]
  );
  const zeta = catalog.modules[1]!;
  assert.equal(zeta.severity, "high");
  assert.deepEqual(zeta.cve, ["CVE-2099-0001"]);
  assert.equal(zeta.sha256, "aabbcc");
  assert.equal(zeta.enabledByDefault, true);
  assert.equal(zeta.minApiVersion, "1.0");
  const alpha = catalog.modules[0]!;
  assert.equal(alpha.severity, "info");
  assert.equal(alpha.enabledByDefault, false);
  assert.deepEqual(alpha.cve, []);
});

void test("parseScribeManifest accepts an array of modules", () => {
  const catalog = parseScribeManifest(
    JSON.stringify({ modules: [{ id: "one", title: "One" }, { title: "no id" }] })
  );
  assert.deepEqual(catalog.modules.map((m) => m.id), ["one"]);
});

void test("parseScribeModuleSource reads content and metadata", () => {
  const source = parseScribeModuleSource(
    JSON.stringify({
      id: "alpha-check",
      content: "return {}",
      metadata: { id: "alpha-check", title: "Alpha" },
      updatedAt: 1733000000,
    }),
    "alpha-check"
  );
  assert.equal(source?.content, "return {}");
  assert.equal(source?.module?.title, "Alpha");
  assert.equal(source?.updatedAt, 1733000000);
  assert.equal(parseScribeModuleSource(null, "x"), null);
  assert.equal(parseScribeModuleSource("{}", "x"), null);
  assert.equal(parseScribeModuleSource("nope", "x"), null);
});

void test("severity, sha and CVE helpers", () => {
  assert.equal(normalizeScribeSeverity("Informational"), "info");
  assert.equal(normalizeScribeSeverity("critical"), "critical");
  assert.equal(shortSha("0123456789ABCDEF"), "0123456");
  assert.equal(shortSha(""), "");
  assert.equal(
    cveRecordUrl("cve-2099-0001"),
    "https://www.cve.org/CVERecord?id=CVE-2099-0001"
  );
  assert.equal(cveRecordUrl("not-a-cve"), undefined);
});

void test("scribeDataEntries flattens objects and bounds output", () => {
  assert.deepEqual(scribeDataEntries({ a: "x", b: 2, c: true, d: { e: 1 }, f: null }), [
    { key: "a", value: "x" },
    { key: "b", value: "2" },
    { key: "c", value: "true" },
    { key: "d", value: '{"e":1}' },
    { key: "f", value: "" },
  ]);
  assert.deepEqual(scribeDataEntries(["x"]), []);
  assert.equal(scribeDataEntries({ long: "y".repeat(2600) })[0]!.value.length, 2001);
});

void test("evidence: deep objects are cut at depth 6", () => {
  let deep: Record<string, unknown> = { leaf: "x" };
  for (let i = 0; i < 50; i++) deep = { next: deep };
  const bounded = boundEvidence(deep);
  let level: unknown = bounded;
  let depth = 0;
  while (level && typeof level === "object" && !Array.isArray(level)) {
    level = (level as Record<string, unknown>).next;
    depth++;
  }
  assert.equal(depth, 6);
  assert.equal(level, "{…}");
  const rows = scribeDataEntries(deep);
  assert.equal(rows.length, 1);
  assert.match(rows[0]!.value, /\{…\}/);
});

void test("evidence: huge arrays are cut to 200 items in total", () => {
  const huge = Array.from({ length: 100_000 }, (_, i) => i);
  const bounded = boundEvidence({ a: huge, b: huge }) as Record<string, unknown[]>;
  const a = bounded.a!;
  // 1 node for key "a", 199 items, then a truncation marker; "b" gets nothing.
  assert.equal(a.length, 200);
  assert.equal(a[a.length - 1], "…");
  assert.equal(bounded["…"], "…");
  assert.equal("b" in bounded, false);
  const rows = scribeDataEntries({ a: huge });
  assert.ok(rows[0]!.value.length <= 2001);
});

void test("evidence: nested arrays that look cyclic never throw", () => {
  const ring: unknown[] = [];
  ring.push(ring, [ring, [ring]]);
  assert.doesNotThrow(() => boundEvidence({ ring }));
  const rows = scribeDataEntries({ ring });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.key, "ring");
  assert.match(rows[0]!.value, /\[…\]/);

  const self: Record<string, unknown> = {};
  self.me = self;
  assert.doesNotThrow(() => scribeDataEntries(self));
});

void test("evidence: strings, keys and non-plain values are bounded", () => {
  class Custom {
    value = 1;
  }
  const rows = scribeDataEntries({
    ["k".repeat(300)]: "v".repeat(5000),
    when: new Date("2099-01-01T00:00:00Z"),
    bad: new Date(Number.NaN),
    map: new Map([["a", 1]]),
    custom: new Custom(),
    fn: () => 1,
    sym: Symbol("x"),
    big: BigInt(12345),
    nan: Number.NaN,
    undef: undefined,
    nested: { s: "x".repeat(5000) },
  });
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  const longKey = rows[0]!.key;
  assert.equal(longKey.length, 129);
  assert.equal(byKey.get(longKey)!.length, 2001);
  assert.equal(byKey.get("when"), "2099-01-01T00:00:00.000Z");
  assert.equal(byKey.get("bad"), "[date]");
  assert.equal(byKey.get("map"), "[object]");
  assert.equal(byKey.get("custom"), "[object]");
  assert.equal(byKey.get("fn"), "[function]");
  assert.equal(byKey.get("sym"), "[symbol]");
  assert.equal(byKey.get("big"), "12345");
  assert.equal(byKey.get("nan"), "NaN");
  assert.equal(byKey.get("undef"), "");
  const nested = boundEvidence({ s: "x".repeat(5000) }) as { s: string };
  assert.equal(nested.s.length, 2001);
  assert.match(byKey.get("nested")!, /^\{"s":"x+/);
  assert.equal(byKey.get("nested")!.length, 2001);
});

void test("evidence: hostile getters fall back to a fixed string", () => {
  const hostile = {};
  Object.defineProperty(hostile, "boom", {
    enumerable: true,
    get() {
      throw new Error("no");
    },
  });
  assert.equal(boundEvidence(hostile), EVIDENCE_FALLBACK);
  assert.deepEqual(scribeDataEntries(hostile), [
    { key: "data", value: EVIDENCE_FALLBACK },
  ]);
  const proxy = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("no");
      },
    },
  );
  assert.doesNotThrow(() => scribeDataEntries(proxy));
});

void test("isScribeManifestPresent tells an old engine from an empty catalog", () => {
  assert.equal(isScribeManifestPresent(null), false);
  assert.equal(isScribeManifestPresent(""), false);
  assert.equal(isScribeManifestPresent("not json"), false);
  assert.equal(isScribeManifestPresent("[]"), false);
  assert.equal(isScribeManifestPresent('{"modules":{}}'), true);
});

void test("scribeModuleKey only builds keys for valid module ids", () => {
  assert.equal(scribeModuleKey("example-check"), "scribe:module:example-check");
  for (const id of ["", "../manifest", "Bad", "a:b", "a/b", "x".repeat(129)]) {
    assert.throws(() => scribeModuleKey(id), /Invalid/, id);
  }
});

void test("evaluateSyncPoll waits for a newer synced_at or times out", () => {
  const base = "2099-01-01T00:00:00Z";
  const start = 1_000;
  assert.equal(evaluateSyncPoll(base, base, start, start + 5_000), "pending");
  assert.equal(
    evaluateSyncPoll(base, "2099-01-01T00:00:01Z", start, start + 5_000),
    "updated",
  );
  assert.equal(
    evaluateSyncPoll(base, "2098-12-31T00:00:00Z", start, start + 5_000),
    "pending",
  );
  assert.equal(evaluateSyncPoll("", base, start, start), "updated");
  assert.equal(evaluateSyncPoll(base, "", start, start), "pending");
  assert.equal(
    evaluateSyncPoll(base, base, start, start + SYNC_POLL_TIMEOUT_MS),
    "timed-out",
  );
});

void test("readScribeFindingDetails only applies to scribe findings", () => {
  assert.equal(readScribeFindingDetails("nmap", { metadata: { evidence: "x" } }), undefined);
  assert.equal(readScribeFindingDetails(undefined, null), undefined);

  const details = readScribeFindingDetails("scribe", {
    metadata: {
      engine: "scribe",
      module_id: "alpha-check",
      module_sha256: "abc123",
      verdict: "unknown",
      review: true,
      related_cve: "CVE-2099-0001",
      data: { banner: "fixture" },
    },
  });
  assert.deepEqual(details, {
    moduleId: "alpha-check",
    moduleSha256: "abc123",
    verdict: "unknown",
    needsReview: true,
    relatedCve: "CVE-2099-0001",
    relatedCveUrl: "https://www.cve.org/CVERecord?id=CVE-2099-0001",
    data: [{ key: "banner", value: "fixture" }],
  });
});

void test("readScribeFindingDetails detects review from tags and engine metadata", () => {
  const fromTag = readScribeFindingDetails("network-scan", {
    metadata: { engine: "scribe", verdict: "vulnerable" },
    tags: ["patch-review"],
  });
  assert.equal(fromTag?.needsReview, true);
  assert.equal(fromTag?.relatedCveUrl, undefined);

  const notReview = readScribeFindingDetails("scribe", {
    metadata: { review: "true", tags: ["other"] },
  });
  assert.equal(notReview?.needsReview, false);
});

void test("parseScribeModuleEntry accepts finite numbers and strings for min_api_version", () => {
  assert.equal(
    parseScribeModuleEntry({ id: "num-ver", min_api_version: 1 })?.minApiVersion,
    "1"
  );
  assert.equal(
    parseScribeModuleEntry({ id: "float-ver", min_api_version: 1.5 })?.minApiVersion,
    "1.5"
  );
  assert.equal(
    parseScribeModuleEntry({ id: "str-ver", min_api_version: " 2.0 " })?.minApiVersion,
    "2.0"
  );
  assert.equal(
    parseScribeModuleEntry({ id: "nan-ver", min_api_version: Number.NaN })?.minApiVersion,
    ""
  );
  assert.equal(
    parseScribeModuleEntry({ id: "inf-ver", min_api_version: Number.POSITIVE_INFINITY })?.minApiVersion,
    ""
  );
});

void test("evidence: own __proto__ key from JSON.parse is preserved safely without prototype mutation", () => {
  const parsed = JSON.parse('{"__proto__":{"polluted":true},"safe":"ok"}') as unknown;
  const bounded = boundEvidence(parsed) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(bounded), null);
  assert.equal(Object.prototype.hasOwnProperty.call(bounded, "__proto__"), true);
  assert.equal(({} as { polluted?: unknown }).polluted, undefined);
  assert.deepEqual(
    Object.entries(bounded).map(([k]) => k),
    ["__proto__", "safe"]
  );
  assert.deepEqual(scribeDataEntries(parsed), [
    { key: "__proto__", value: '{"polluted":true}' },
    { key: "safe", value: "ok" },
  ]);
});
