import assert from "node:assert/strict";
import test from "node:test";

import { parseScribeManifest } from "./scribeModules";
import {
  buildPolicyArgsPayload,
  clearModulePolicyArgs,
  integerInputValue,
  parsePolicyArgDeclarations,
  policyArgValueError,
  policyModuleStatus,
  readSavedPolicyArgs,
  reviewPolicyArgs,
  scribePolicyArgsSchema,
  setPolicyArg,
  type PolicyArgDeclaration,
} from "./scribePolicyArgs";

// Declarations as registered by the tls-negotiation, mail-capabilities,
// http-cookie-policy and dns-policy modules (sirius-scripts #33, #23, #15 and
// #36), plus one type no scanner admits.
const manifest = JSON.stringify({
  name: "fixture",
  synced_at: "2026-12-10T00:00:00Z",
  modules: {
    "tls-negotiation": {
      id: "tls-negotiation",
      path: "scribe/tls-negotiation.lua",
      sha256: "a".repeat(64),
      title: "TLS negotiation",
      enabled_by_default: false,
      policy_args: {
        policy_id: { type: "identifier" },
        vantage_class: { type: "enum", values: ["external", "internal", "scanner", "loopback"] },
        min_tls_version: { type: "enum", values: ["tls1.1", "tls1.2", "tls1.3"] },
        endpoint_ip: { type: "host" },
        endpoint_port: { type: "integer", min: 1, max: 65535 },
        sni: { type: "host" },
      },
    },
    "mail-capabilities": {
      id: "mail-capabilities",
      path: "scribe/mail-capabilities.lua",
      sha256: "b".repeat(64),
      title: "Mail capabilities",
      enabled_by_default: true,
      policy_args: {
        require_starttls: { type: "boolean" },
        policy_id: { type: "identifier" },
        service_role: { type: "enum", values: ["submission", "relay", "mx", "imap", "pop3", "unknown"] },
      },
    },
    "http-cookie-policy": {
      id: "http-cookie-policy",
      path: "scribe/http-cookie-policy.lua",
      sha256: "c".repeat(64),
      policy_args: {
        session_cookie_name: { type: "cookie-name" },
        require_httponly: { type: "boolean" },
        cookie_pattern: { type: "regex" },
      },
    },
    "dns-policy": {
      id: "dns-policy",
      path: "scribe/dns-policy.lua",
      sha256: "e".repeat(64),
      title: "DNS policy",
      policy_args: {
        zone_name: { type: "dns-name" },
        rrtype: { type: "enum", values: ["SOA", "NS", "A", "AAAA", "MX", "TXT", "DNSKEY", "CAA"] },
        trust_anchor_ds: { type: "dnssec-ds" },
      },
    },
    "http-title": { id: "http-title", path: "scribe/http-title.lua", sha256: "d".repeat(64) },
  },
  // What a scanner with cookie-name, dns-name and dnssec-ds admission publishes.
  // The regex declaration is absent: admission cannot decode it.
  admitted_policy_args: {
    "tls-negotiation": ["endpoint_ip", "endpoint_port", "min_tls_version", "policy_id", "sni", "vantage_class"],
    "mail-capabilities": ["policy_id", "require_starttls", "service_role"],
    "http-cookie-policy": ["require_httponly", "session_cookie_name"],
    "dns-policy": ["rrtype", "trust_anchor_ds", "zone_name"],
  },
});

const catalog = parseScribeManifest(manifest);
const byId = new Map(catalog.modules.map((m) => [m.id, m]));
const tls = byId.get("tls-negotiation")!;
const mail = byId.get("mail-capabilities")!;
const decl = (moduleId: string, name: string): PolicyArgDeclaration =>
  byId.get(moduleId)!.policyArgs.find((d) => d.name === name)!;

void test("manifest declarations become typed editor fields", () => {
  assert.deepEqual(
    tls.policyArgs.map((d) => [d.name, d.type]),
    [
      ["policy_id", "identifier"],
      ["vantage_class", "enum"],
      ["min_tls_version", "enum"],
      ["endpoint_ip", "host"],
      ["endpoint_port", "integer"],
      ["sni", "host"],
    ]
  );
  assert.deepEqual(decl("tls-negotiation", "endpoint_port"), {
    name: "endpoint_port",
    type: "integer",
    min: 1,
    max: 65535,
  });
  assert.deepEqual(decl("http-cookie-policy", "session_cookie_name"), {
    name: "session_cookie_name",
    type: "cookie-name",
  });
  assert.deepEqual(
    byId.get("dns-policy")!.policyArgs.map((d) => d.type),
    ["dns-name", "enum", "dnssec-ds"]
  );
  assert.deepEqual(decl("http-cookie-policy", "cookie_pattern"), {
    name: "cookie_pattern",
    type: "unsupported",
    declaredType: "regex",
    reason: "editor",
  });
  assert.equal(catalog.policyArgsReported, true);
  assert.deepEqual(byId.get("http-title")!.policyArgs, []);
});

void test("declarations the scanner would not admit are not editable", () => {
  assert.deepEqual(
    parsePolicyArgDeclarations({
      "Bad-Name": { type: "boolean" },
      unbounded: { type: "integer", min: 1 },
      reversed: { type: "integer", min: 5, max: 1 },
      too_wide: { type: "integer", min: 0, max: 2 ** 40 },
      empty_choice: { type: "enum", values: ["has space", 3] },
      trimmed_choice: { type: "enum", values: ["ok", "ok", "not ok"] },
      evidence: { type: "object" },
    }).map((d) => (d.type === "enum" ? [d.name, d.values] : [d.name, d.type])),
    [
      ["unbounded", "unsupported"],
      ["reversed", "unsupported"],
      ["too_wide", "unsupported"],
      ["empty_choice", "unsupported"],
      ["trimmed_choice", ["ok"]],
      ["evidence", "unsupported"],
    ]
  );
  assert.deepEqual(parsePolicyArgDeclarations(null), []);
  assert.deepEqual(parsePolicyArgDeclarations(["boolean"]), []);
});

void test("only settings the installed scanner admits are editable", () => {
  const published = JSON.parse(manifest) as Record<string, unknown> & {
    admitted_policy_args: Record<string, string[]>;
  };
  // A scanner without dnssec-ds admission omits trust_anchor_ds.
  const older = parseScribeManifest(
    JSON.stringify({
      ...published,
      admitted_policy_args: { ...published.admitted_policy_args, "dns-policy": ["rrtype", "zone_name"] },
    })
  );
  const dns = older.modules.find((m) => m.id === "dns-policy")!;
  assert.deepEqual(
    dns.policyArgs.map((d) => (d.type === "unsupported" ? `${d.name}:${d.reason}:${d.declaredType}` : d.name)),
    ["zone_name", "rrtype", "trust_anchor_ds:scanner:dnssec-ds"]
  );
  // A module the scanner lists nothing for (for example, a digest mismatch).
  const none = parseScribeManifest(JSON.stringify({ ...published, admitted_policy_args: {} }));
  assert.ok(
    none.modules.every((m) => m.policyArgs.every((d) => d.type === "unsupported")),
    "nothing should be editable"
  );
  assert.equal(none.policyArgsReported, true);

  // Fallback: an earlier scanner publishes no admitted_policy_args at all.
  const earlier: Record<string, unknown> = { ...published };
  delete earlier.admitted_policy_args;
  const fallback = parseScribeManifest(JSON.stringify(earlier));
  assert.equal(fallback.policyArgsReported, false);
  const tlsFallback = fallback.modules.find((m) => m.id === "tls-negotiation")!;
  assert.deepEqual(
    tlsFallback.policyArgs.map((d) => d.type === "unsupported" && d.reason),
    Array(6).fill("unreported")
  );
  // Saved values for those settings are kept and reported, not dropped.
  const refs = ["scribe:tls-negotiation"];
  const saved = { "tls-negotiation": { endpoint_port: 443, sni: "mail.example.test" } };
  const payload = buildPolicyArgsPayload(readSavedPolicyArgs(saved), refs);
  assert.deepEqual(payload, saved);
  const review = reviewPolicyArgs(payload, refs, new Map(fallback.modules.map((m) => [m.id, m])));
  assert.deepEqual(review.errors, []);
  assert.deepEqual(
    review.warnings.map((w) => w.message),
    Array(2).fill("The installed scanner does not report which settings it accepts; kept unchanged")
  );
});

void test("values are checked as the scanner decodes them", () => {
  const port = decl("tls-negotiation", "endpoint_port");
  assert.equal(policyArgValueError(port, 443), null);
  assert.match(policyArgValueError(port, 0)!, /between 1 and 65535/);
  assert.match(policyArgValueError(port, "443")!, /whole number/);
  assert.match(policyArgValueError(port, 1.5)!, /whole number/);

  const starttls = decl("mail-capabilities", "require_starttls");
  assert.equal(policyArgValueError(starttls, false), null);
  assert.match(policyArgValueError(starttls, "false")!, /true or false/);

  const version = decl("tls-negotiation", "min_tls_version");
  assert.equal(policyArgValueError(version, "tls1.2"), null);
  assert.match(policyArgValueError(version, "ssl3")!, /one of/);

  const sni = decl("tls-negotiation", "sni");
  for (const ok of ["mail.example.test", "10.0.0.1", "::1", "2001:db8::25"]) {
    assert.equal(policyArgValueError(sni, ok), null, ok);
  }
  for (const bad of ["", "bad host", "-x.test", "a".repeat(254), "x\u0007"]) {
    assert.notEqual(policyArgValueError(sni, bad), null, bad);
  }

  const id = decl("tls-negotiation", "policy_id");
  assert.equal(policyArgValueError(id, "pci-dss.v4_0"), null);
  assert.notEqual(policyArgValueError(id, ".hidden"), null);

  const path = { name: "path", type: "path" } as const;
  assert.equal(policyArgValueError(path, "/internal/status"), null);
  for (const bad of ["internal", "//host/x", "/a?b", "/a#b", "/a b", "/a\\b", "/%zz"]) {
    assert.notEqual(policyArgValueError(path, bad), null, bad);
  }
});

void test("cookie, DNS name and DS values follow the scanner's rules", () => {
  const cookie = decl("http-cookie-policy", "session_cookie_name");
  for (const ok of ["SID", "__Host-session", "a!#$%&'*+.^_`|~-z"]) {
    assert.equal(policyArgValueError(cookie, ok), null, ok);
  }
  for (const bad of ["", "SID=1", "a b", "a;b", 'a"b', "a,b", "sé", "a\tb"]) {
    assert.notEqual(policyArgValueError(cookie, bad), null, bad);
  }

  const zone = decl("dns-policy", "zone_name");
  for (const ok of ["Example.TEST", "_dmarc.example.test", "a-b.c1", "localhost", "x.123a"]) {
    assert.equal(policyArgValueError(zone, ok), null, ok);
  }
  for (const bad of [
    "example.test.",
    ".example.test",
    "a..b",
    "-a.test",
    "a-.test",
    "a b.test",
    "example.123",
    "192.0.2.1",
    "2001:db8::1",
    `${"a".repeat(64)}.test`,
    `${"a.".repeat(127)}ab`,
  ]) {
    assert.notEqual(policyArgValueError(zone, bad), null, bad);
  }

  const ds = decl("dns-policy", "trust_anchor_ds");
  const sha256 = "E06D44B80B8F1D39A95C0B0D7C65D08458E880409BBC683457104237C7F8EC8D";
  for (const ok of [
    `20326 8 2 ${sha256}`,
    `0 13 2 ${sha256.toLowerCase()}`,
    `65535 254 4 ${"ab".repeat(48)}`,
  ]) {
    assert.equal(policyArgValueError(ds, ok), null, ok);
  }
  for (const bad of [
    `020326 8 2 ${sha256}`,
    `65536 8 2 ${sha256}`,
    `20326 0 2 ${sha256}`,
    `20326 255 2 ${sha256}`,
    `20326 8 1 ${"a".repeat(40)}`,
    `20326 8 4 ${sha256}`,
    `20326 8 2 ${sha256.slice(1)}g`,
    `20326  8 2 ${sha256}`,
    ` 20326 8 2 ${sha256}`,
    `20326 8 2`,
  ]) {
    assert.notEqual(policyArgValueError(ds, bad), null, bad);
  }
});

void test("integer text keeps zero and does not coerce other text", () => {
  assert.equal(integerInputValue("0"), 0);
  assert.equal(integerInputValue(" 443 "), 443);
  assert.equal(integerInputValue("-1"), -1);
  assert.equal(integerInputValue(""), undefined);
  assert.equal(integerInputValue("1.5"), "1.5");
  assert.equal(integerInputValue("9".repeat(20)), "9".repeat(20));
});

void test("saved profile settings round-trip through edit and save with exact JSON types", () => {
  // What GET /templates/:id returns for a saved profile.
  const saved = JSON.parse(
    JSON.stringify({
      enabled_scripts: ["sirius:defaults", "scribe:tls-negotiation"],
      scribe_policy_args: {
        "tls-negotiation": { endpoint_port: 8443, min_tls_version: "tls1.2" },
        "mail-capabilities": { require_starttls: false },
      },
    })
  ) as { enabled_scripts: string[]; scribe_policy_args: unknown };
  let args = readSavedPolicyArgs(saved.scribe_policy_args);
  assert.deepEqual(args, {
    "tls-negotiation": { endpoint_port: 8443, min_tls_version: "tls1.2" },
    "mail-capabilities": { require_starttls: false },
  });

  args = setPolicyArg(args, "tls-negotiation", "endpoint_port", integerInputValue("443"));
  args = setPolicyArg(args, "tls-negotiation", "sni", "mail.example.test");
  args = setPolicyArg(args, "tls-negotiation", "min_tls_version", undefined);

  const refs = saved.enabled_scripts;
  const payload = buildPolicyArgsPayload(args, refs);
  assert.deepEqual(reviewPolicyArgs(payload, refs, byId), { errors: [], warnings: [] });
  // tRPC input validation must keep the payload unchanged.
  const parsed = scribePolicyArgsSchema.parse(payload);
  const wire = JSON.stringify({ enabled_scripts: refs, scribe_policy_args: parsed });
  assert.equal(
    wire,
    '{"enabled_scripts":["sirius:defaults","scribe:tls-negotiation"],' +
      '"scribe_policy_args":{"tls-negotiation":{"endpoint_port":443,"sni":"mail.example.test"},' +
      '"mail-capabilities":{"require_starttls":false}}}'
  );
});

void test("module selection decides which settings are saved", () => {
  const args = {
    "tls-negotiation": { endpoint_port: 443 },
    "mail-capabilities": { require_starttls: true },
  };
  // Removing the explicit TLS selection and defaults drops both modules' settings.
  assert.deepEqual(buildPolicyArgsPayload(args, ["scribe:http-title"]), {});
  // Selecting TLS again restores what the editor still holds.
  assert.deepEqual(buildPolicyArgsPayload(args, ["scribe:tls-negotiation"]), {
    "tls-negotiation": { endpoint_port: 443 },
  });
  // Mail runs as a Sirius default; the wildcard covers defaults too.
  assert.deepEqual(Object.keys(buildPolicyArgsPayload(args, ["*"])), [
    "tls-negotiation",
    "mail-capabilities",
  ]);
  assert.equal(policyModuleStatus(["sirius:defaults"], "mail-capabilities", mail), "default");
  assert.equal(policyModuleStatus(["sirius:defaults"], "tls-negotiation", tls), "not-admitted");
  assert.equal(policyModuleStatus(["scribe:tls-negotiation"], "tls-negotiation", tls), "selected");
  assert.equal(policyModuleStatus([], "tls-negotiation", tls), "deselected");
  // Clearing everything saves an explicit empty object, which clears stored settings.
  const cleared = clearModulePolicyArgs(clearModulePolicyArgs(args, "tls-negotiation"), "mail-capabilities");
  assert.deepEqual(buildPolicyArgsPayload(cleared, ["scribe:tls-negotiation"]), {});
  assert.deepEqual(setPolicyArg({ m: { a: 1 } }, "m", "a", undefined), {});
});

void test("settings the editor cannot interpret are kept and reported", () => {
  const refs = ["scribe:http-cookie-policy", "scribe:retired-module", "scribe:mail-capabilities"];
  const saved = {
    "http-cookie-policy": { cookie_pattern: "^SID", require_httponly: false },
    "retired-module": { threshold: 3 },
    "mail-capabilities": { legacy_flag: true, require_starttls: true },
  };
  const args = readSavedPolicyArgs(saved);
  const payload = buildPolicyArgsPayload(args, refs);
  assert.deepEqual(payload, saved);
  const review = reviewPolicyArgs(payload, refs, byId);
  assert.deepEqual(review.errors, []);
  assert.deepEqual(
    review.warnings.map((w) => `${w.moduleId}.${w.name ?? ""}`),
    ["http-cookie-policy.cookie_pattern", "retired-module.", "mail-capabilities.legacy_flag"]
  );
  assert.equal(
    review.warnings[0]!.message,
    'This editor cannot check "regex" settings; kept unchanged'
  );
});

void test("invalid edits block save; bounds match the API", () => {
  const refs = ["scribe:tls-negotiation"];
  const review = reviewPolicyArgs(
    { "tls-negotiation": { endpoint_port: 70000, sni: "bad host", vantage_class: "orbit" } },
    refs,
    byId
  );
  assert.deepEqual(
    review.errors.map((e) => e.name),
    ["endpoint_port", "sni", "vantage_class"]
  );
  const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, true]));
  assert.match(
    reviewPolicyArgs({ "tls-negotiation": many }, refs, byId).errors[0]!.message,
    /At most 16/
  );
  assert.throws(() => scribePolicyArgsSchema.parse({ m: { a: null } }));
  assert.throws(() => scribePolicyArgsSchema.parse({ m: { a: 1.5 } }));
  assert.throws(() => scribePolicyArgsSchema.parse({ m: { a: { nested: true } } }));
});
