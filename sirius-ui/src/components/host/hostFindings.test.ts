import assert from "node:assert/strict";
import test from "node:test";
import { normalizeHostFindings, observedTimestamp, readEndpoint } from "./hostFindings";
import type { VulnerabilityWithSource } from "./types";

const earlier = "2026-11-14T17:00:00Z";
const later = "2026-11-24T17:30:00Z";
const zeroTime = "0001-01-01T00:00:00Z";

function row(fields: Partial<VulnerabilityWithSource> = {}): VulnerabilityWithSource {
  return {
    ID: 1,
    CreatedAt: earlier,
    UpdatedAt: earlier,
    DeletedAt: null,
    VID: "FIXTURE-1",
    Description: "Recorded description",
    Title: "Fixture finding",
    Hosts: null,
    HostVulnerabilities: null,
    RiskScore: 6,
    source: "network-fixture",
    source_version: "1",
    first_seen: earlier,
    last_seen: earlier,
    status: "active",
    confidence: 0.9,
    ...fields,
  };
}

test("keeps the newest observation and independent status for each source", () => {
  const input = [
    row({
      last_seen: later,
      source_version: "2",
      confidence: 0.4,
      status: "resolved",
      port: 443,
      service_info: "https",
    }),
    row({ source: "agent-fixture", status: "active", confidence: 0 }),
    // Among copies with the same status the latest wins. Conflicting copies
    // have a separate regression test below: an active observation wins.
    row({ status: "resolved", confidence: 1, port: 80 }),
    row({ status: "resolved", source_version: "undated", last_seen: zeroTime }),
    row({ VID: "FIXTURE-2" }),
  ];
  const findings = normalizeHostFindings(input, "192.0.2.1");
  assert.equal(findings.length, 2);
  const [finding] = findings;
  assert.ok(finding);
  assert.deepEqual(finding.sources, ["network-fixture", "agent-fixture"]);
  assert.deepEqual(finding.affectedHosts, ["192.0.2.1"]);
  assert.deepEqual(
    finding.observations.map(({ source, version, firstSeen, lastSeen, status, confidence, port, serviceInfo }) =>
      ({ source, version, firstSeen, lastSeen, status, confidence, port, serviceInfo })),
    [
      {
        source: "network-fixture",
        version: "2",
        firstSeen: earlier,
        lastSeen: later,
        status: "resolved",
        confidence: 0.4,
        port: 443,
        serviceInfo: "https",
      },
      {
        source: "agent-fixture",
        version: "1",
        firstSeen: earlier,
        lastSeen: earlier,
        status: "active",
        confidence: 0,
        port: undefined,
        serviceInfo: undefined,
      },
    ],
  );
  assert.deepEqual(normalizeHostFindings([...input].reverse(), "192.0.2.1").find(
    ({ cve }) => cve === "FIXTURE-1",
  ), finding);
});

test("preserves unknown times and unattributed observations", () => {
  const [finding] = normalizeHostFindings([
    row({ source: "", first_seen: zeroTime, last_seen: "invalid timestamp" }),
    row({ source: "", first_seen: "", last_seen: "", port: 0 }),
  ]);
  assert.ok(finding);
  assert.deepEqual(finding.sources, []);
  assert.equal(finding.observations.length, 2);
  for (const observation of finding.observations) {
    assert.equal(observation.source, undefined);
    assert.equal(observation.firstSeen, undefined);
    assert.equal(observation.lastSeen, undefined);
    assert.equal(observation.port, undefined);
  }
  assert.equal(observedTimestamp("2026-11-24T17:30:00.123456+00:00"), "2026-11-24T17:30:00.123456+00:00");
  assert.equal(observedTimestamp(null), undefined);
  assert.deepEqual(normalizeHostFindings(null), []);
});

test("keeps independent source snapshots and allowlists evidence and web references", () => {
  const [finding] = normalizeHostFindings([
    row({
      source: "network-fixture",
      last_seen: later,
      finding: {
        title: "Network source title",
        description: "<b>Stored as text</b>",
        remediation: "Upgrade network component",
        severity: "high",
        metadata: {
          evidence: {
            path: "/fixture",
            summary: "Network observation",
            internal: "ignore this field",
          },
          references: [
            "https://fixture.invalid/advisory",
            "http://fixture.invalid/legacy",
            "https://fixture.invalid/advisory",
            "ftp://fixture.invalid/file",
            "https://account@fixture.invalid/ignored",
            "/relative",
            { url: "https://fixture.invalid/untyped" },
          ],
        },
      },
    }),
    row({
      source: "agent-fixture",
      finding: {
        title: "Agent source title",
        remediation: "Upgrade agent component",
        metadata: { evidence: "Agent text evidence" },
      },
    }),
    row({ source: "legacy-fixture" }),
  ]);
  assert.ok(finding);
  const [network, agent, legacy] = finding.observations;
  assert.deepEqual(network?.snapshot, {
    title: "Network source title",
    description: "<b>Stored as text</b>",
    remediation: "Upgrade network component",
    severity: "high",
    evidence: [
      { label: "Evidence summary", text: "Network observation" },
      { label: "Evidence path", text: "/fixture" },
    ],
    references: ["https://fixture.invalid/advisory", "http://fixture.invalid/legacy"],
  });
  assert.equal(agent?.snapshot?.title, "Agent source title");
  assert.equal(agent?.snapshot?.remediation, "Upgrade agent component");
  assert.deepEqual(agent?.snapshot?.evidence, [
    { label: "Evidence", text: "Agent text evidence" },
  ]);
  assert.equal(legacy?.snapshot, undefined);
});

void test("attaches Scribe details to scribe snapshots and keeps informational findings", () => {
  const findings = normalizeHostFindings([
    row({
      VID: "SCRIBE-FIXTURE-MODULE-INFO-CHECK",
      source: "scribe",
      RiskScore: 0,
      finding: {
        title: "Fixture informational finding",
        severity: "info",
        tags: ["scribe"],
        metadata: {
          evidence: "fixture banner",
          engine: "scribe",
          module_id: "fixture-module",
          module_sha256: "abcdef0123456789",
          verdict: "vulnerable",
          related_cve: "CVE-2099-0001",
          data: { version: "1.2.3" },
        },
      },
    }),
    row({ VID: "FIXTURE-2", finding: { title: "Plain", metadata: { evidence: "x" } } }),
  ]);
  assert.equal(findings.length, 2);
  const candidate = findings.find((f) => f.cve === "SCRIBE-FIXTURE-MODULE-INFO-CHECK");
  assert.ok(candidate);
  assert.equal(candidate.severity, "INFORMATIONAL");
  assert.deepEqual(candidate.sources, ["scribe"]);
  const snapshot = candidate.observations[0]?.snapshot;
  assert.deepEqual(snapshot?.evidence, [{ label: "Evidence", text: "fixture banner" }]);
  assert.deepEqual(snapshot?.scribe, {
    moduleId: "fixture-module",
    moduleSha256: "abcdef0123456789",
    verdict: "vulnerable",
    relatedCve: "CVE-2099-0001",
    relatedCveUrl: "https://www.cve.org/CVERecord?id=CVE-2099-0001",
    data: [{ key: "version", value: "1.2.3" }],
  });
  const plain = findings.find((f) => f.cve === "FIXTURE-2");
  assert.equal(plain?.observations[0]?.snapshot?.scribe, undefined);
});

void test("keeps one observation per source endpoint for the same VID", () => {
  const cert = (port: number, evidence: string, fields: Partial<VulnerabilityWithSource> = {}) =>
    row({
      VID: "SCRIBE-TLS-CERT-FIXTURE",
      source: "scribe",
      port,
      endpoint_protocol: "tcp",
      endpoint_port: port,
      finding: { title: "Certificate", metadata: { evidence, engine: "scribe" } },
      ...fields,
    });
  const findings = normalizeHostFindings(
    [
      cert(443, "443 old"),
      cert(8443, "8443 evidence"),
      // A rescan of 443 is the same endpoint: the newest snapshot wins.
      cert(443, "443 rescan", { last_seen: later }),
      // Other host-level and legacy rows of the same VID stay separate.
      row({ VID: "SCRIBE-TLS-CERT-FIXTURE", source: "scribe", endpoint_protocol: "", endpoint_port: 0 }),
      row({ VID: "SCRIBE-TLS-CERT-FIXTURE", source: "nmap", port: 443 }),
    ],
    "192.0.2.1",
  );
  assert.equal(findings.length, 1);
  const [finding] = findings;
  assert.ok(finding);
  assert.deepEqual(finding.sources, ["scribe", "nmap"]);
  assert.deepEqual(
    finding.observations.map(({ key, source, endpoint, port, snapshot }) => ({
      key,
      source,
      endpoint: endpoint?.label,
      port,
      evidence: snapshot?.evidence[0]?.text,
    })),
    [
      { key: "source:scribe|tcp/443", source: "scribe", endpoint: "tcp/443", port: 443, evidence: "443 rescan" },
      { key: "source:nmap|host", source: "nmap", endpoint: undefined, port: 443, evidence: undefined },
      { key: "source:scribe|host", source: "scribe", endpoint: undefined, port: undefined, evidence: undefined },
      { key: "source:scribe|tcp/8443", source: "scribe", endpoint: "tcp/8443", port: 8443, evidence: "8443 evidence" },
    ],
  );
  assert.equal(new Set(finding.observations.map(({ key }) => key)).size, finding.observations.length);
});

void test("older APIs without endpoint fields keep one observation per source", () => {
  const [finding] = normalizeHostFindings([
    row({ source: "scribe", port: 443 }),
    row({ source: "scribe", port: 8443, last_seen: later }),
  ]);
  assert.ok(finding);
  assert.equal(finding.observations.length, 1);
  assert.equal(finding.observations[0]?.port, 8443);
  assert.equal(finding.observations[0]?.endpoint, undefined);
});

void test("reads only valid endpoints and never guesses a protocol", () => {
  assert.deepEqual(readEndpoint({ endpoint_protocol: " UDP ", endpoint_port: 161 }), {
    protocol: "udp",
    port: 161,
    label: "udp/161",
  });
  assert.deepEqual(readEndpoint({ endpoint_protocol: "", endpoint_port: 443 }), {
    protocol: undefined,
    port: 443,
    label: "port 443",
  });
  assert.equal(readEndpoint({ endpoint_protocol: "quic", endpoint_port: 443 })?.label, "port 443");
  for (const endpoint_port of [0, -1, 65536, 1.5, Number.NaN, undefined]) {
    assert.equal(readEndpoint({ endpoint_protocol: "tcp", endpoint_port }), undefined);
  }
});

void test("a newer resolved copy of an observation does not hide an active one", () => {
  const resolved = row({ status: "resolved", last_seen: later, Description: "resolved copy" });
  const active = row({ status: "active", last_seen: earlier, Description: "active copy" });
  for (const rows of [[resolved, active], [active, resolved]]) {
    const [finding] = normalizeHostFindings(rows);
    assert.equal(finding?.observations.length, 1);
    assert.equal(finding?.status, "active");
    assert.equal(finding?.description, "active copy");
    assert.equal(finding?.observations[0]?.status, "active");
  }
});

test("long Scribe text appears once in source evidence with bounded previews", () => {
  const text = "Summary\n" + "recorded observation ".repeat(50);
  const [item] = normalizeHostFindings([row({
    source: "scribe", Title: text, Description: text,
    finding: { title: text, description: text, metadata: { evidence: text.trim() } },
  })]);
  assert.equal(item?.title, "Summary…");
  assert.equal(item?.description, "Summary…");
  assert.deepEqual(item?.observations[0]?.snapshot?.evidence, [
    { label: "Evidence", text: text.trim() },
  ]);
});

test("older Scribe records keep full evidence without a source snapshot", () => {
  const text = "legacy observation ".repeat(30).trim();
  const [item] = normalizeHostFindings([
    row({ VID: "SCRIBE-LEGACY-FIXTURE", Title: text, Description: text }),
  ]);
  assert.ok(item && item.description.length <= 180);
  assert.deepEqual(item.observations[0]?.snapshot?.evidence, [
    { label: "Recorded text", text },
  ]);
});
