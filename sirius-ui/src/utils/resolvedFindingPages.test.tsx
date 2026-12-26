import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { QueryClient, dehydrate } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { SessionProvider } from "next-auth/react";
import { RouterContext } from "next/dist/shared/lib/router-context";
import type { NextRouter } from "next/router";
import { renderToStaticMarkup } from "react-dom/server";
import superjson from "superjson";
import { HostFindingsPanel, type FindingFilter } from "~/components/host/HostFindingsPanel";
import { normalizeHostFindings } from "~/components/host/hostFindings";
import type { HostWithSources, VulnerabilityWithSource } from "~/components/host/types";
import { groupAffectedHosts } from "~/components/vulnerability/affectedHosts";
import { HostEvidence } from "~/components/vulnerability/HostEvidence";
import type { CveItem, VulnerabilityHostObservation } from "~/server/api/routers/vulnerability";
import { api } from "~/utils/api";

// Next compiles pages without a React import; the test runner needs the global.
(globalThis as { React?: typeof React }).React = React;

const ip = "192.0.2.1";
const firstSeen = "2026-11-01T10:00:00Z";
const lastSeen = "2026-11-20T10:00:00Z";
const resolvedAt = "2026-12-01T10:00:00Z";
const reopenedAt = "2026-12-10T10:00:00Z";

function row(VID: string, fields: Partial<VulnerabilityWithSource> = {}): VulnerabilityWithSource {
  return {
    ID: 1, CreatedAt: "", UpdatedAt: "", DeletedAt: null,
    VID, Title: VID, Description: `${VID} description`, RiskScore: 9.5,
    Hosts: null, HostVulnerabilities: null,
    source: "agent", source_version: "1", first_seen: firstSeen, last_seen: lastSeen,
    status: "active", confidence: 1,
    ...fields,
  };
}

const rows = [
  row("FIXTURE-ACTIVE", { RiskScore: 5 }),
  row("FIXTURE-RESOLVED", { status: "resolved", resolved_at: resolvedAt }),
  row("FIXTURE-REOPENED", { RiskScore: 5, resolved_at: resolvedAt, reopened_at: reopenedAt }),
  row("FIXTURE-FALSE", { status: "false_positive" }),
  // One endpoint is resolved, and its row is newer and more severe.
  row("FIXTURE-MIXED", {
    status: "resolved", resolved_at: resolvedAt, last_seen: resolvedAt,
    endpoint_port: 443, endpoint_protocol: "tcp",
  }),
  row("FIXTURE-MIXED", {
    RiskScore: 5, Description: "active endpoint", endpoint_port: 8443, endpoint_protocol: "tcp",
  }),
];

function render(
  element: React.ReactElement,
  query: Record<string, string>,
  data: [unknown[], unknown][],
  failedKey?: unknown[],
) {
  const client = new QueryClient();
  for (const [key, value] of data) client.setQueryData(key, value);
  // A failed refetch keeps the old data beside the error.
  if (failedKey) {
    client.getQueryCache().find(failedKey)?.setState({ status: "error", error: new Error("failed") });
  }
  const trpcState = superjson.serialize(dehydrate(client, { shouldDehydrateQuery: () => true }));
  const App = api.withTRPC(() => (
    <SessionProvider session={{ user: { id: "1" }, expires: "2099-01-01T00:00:00Z" }}>
      <RouterContext.Provider
        value={{ isReady: true, pathname: "/test", asPath: "/test", query, prefetch: () => Promise.resolve() } as unknown as NextRouter}
      >
        {element}
      </RouterContext.Provider>
    </SessionProvider>
  )) as React.ComponentType<{ pageProps: { trpcState: unknown } }>;
  return renderToStaticMarkup(<App pageProps={{ trpcState }} />);
}

const hostKey = getQueryKey(api.host.getHostWithSources, { ip }, "query");
const host = {
  ID: 1, IP: ip, Hostname: "one", OS: "Linux", OSVersion: "6", AgentID: 0,
  sources: ["agent"], port_sources: [], vulnerability_sources: rows,
} as unknown as HostWithSources;

function table(filter: FindingFilter, findings = normalizeHostFindings(rows, ip)) {
  return render(
    <HostFindingsPanel findings={findings} filter={filter} onFilterChange={() => undefined} onOpen={() => undefined} />,
    {},
    [],
  );
}

void test("host overview counts and ranks active findings only", async () => {
  const { default: HostDetailsPage } = await import("~/pages/host/[ip]");
  const html = render(<HostDetailsPage />, { ip }, [[hostKey, host]]);
  assert.match(html, /3 active findings/);
  assert.match(html, /0 critical, 0 high/);
  for (const id of ["FIXTURE-ACTIVE", "FIXTURE-REOPENED", "FIXTURE-MIXED"]) assert.ok(html.includes(id), id);
  assert.doesNotMatch(html, /FIXTURE-RESOLVED|FIXTURE-FALSE/);
  const single = { ...host, vulnerability_sources: rows.slice(0, 1) };
  assert.match(
    render(<HostDetailsPage />, { ip }, [[hostKey, single]]),
    />1 active finding</,
  );
});

void test("host findings filter shows each status and its count", () => {
  const active = table("active");
  assert.match(active, /aria-pressed="true"[^>]*>Active \(3\)<.*>Resolved \(1\)<.*>All \(5\)</s);
  assert.match(active, /active endpoint/);
  assert.match(active, /Reopened <time dateTime="2026-12-10T10:00:00Z"/);
  assert.match(active, /Previously resolved/);
  assert.doesNotMatch(active, /FIXTURE-RESOLVED|FIXTURE-FALSE/);

  const resolved = table("resolved");
  assert.match(resolved, /FIXTURE-RESOLVED.*>Resolved<\/span>.*2026-12-01T10:00:00Z.*2026-11-01T10:00:00Z.*2026-11-20T10:00:00Z/s);
  assert.match(resolved, /found the safe setting/);
  assert.doesNotMatch(resolved, /FIXTURE-(ACTIVE|REOPENED|MIXED|FALSE)/);

  const all = table("all");
  assert.match(all, />False positive</);
  assert.match(all, /FIXTURE-RESOLVED/);
});

void test("host findings say what is recorded when nothing is active", () => {
  const inactive = normalizeHostFindings(rows.filter(({ status }) => status !== "active").slice(0, 2), ip);
  assert.match(table("active", inactive), /No active findings\..*1 resolved, 1 marked as false positive\./s);
  assert.match(table("active", []), /No findings recorded for this host/);
});

const observation = (host: string, fields: Partial<VulnerabilityHostObservation>): VulnerabilityHostObservation => ({
  ip: host, hostname: "", os: "Linux", source: "agent", status: "active", first_seen: firstSeen, last_seen: lastSeen, ...fields,
});
const observations = [
  observation("192.0.2.2", { status: "resolved", resolved_at: resolvedAt }),
  observation("192.0.2.3", { status: "false_positive" }),
  observation(ip, { status: "resolved", resolved_at: resolvedAt, endpoint_port: 443, endpoint_protocol: "tcp" }),
  observation(ip, { endpoint_port: 8443, endpoint_protocol: "tcp" }),
];

void test("vulnerability page counts hosts with an active observation only", async () => {
  const { default: VulnerabilityPage } = await import("~/pages/vulnerability");
  const cve: CveItem = {
    id: "FIXTURE-MIXED", sourceIdentifier: "", vulnStatus: "", published: "", lastModified: "",
    descriptions: [], references: [],
  };
  const cveData: [unknown[], unknown] = [
    getQueryKey(api.vulnerability.getVulnerability, { id: cve.id }, "query"), cve,
  ];
  const hostsKey = getQueryKey(api.vulnerability.getAffectedHosts, { cveId: cve.id }, "query");
  const html = render(<VulnerabilityPage />, { id: cve.id }, [cveData, [hostsKey, observations]]);
  assert.match(html, /Active affected hosts: <strong[^>]*>1</);
  assert.doesNotMatch(html, /Affected hosts are unavailable/);

  const failed = render(<VulnerabilityPage />, { id: cve.id }, [cveData, [hostsKey, []]], hostsKey);
  assert.match(failed, /Active affected hosts: <strong[^>]*>Unknown</);
  assert.match(failed, /role="alert".*Affected hosts are unavailable.*>Retry<\/button>.*Host evidence/s);

  // A lookup still in progress holds up neither the page nor claims a count.
  const loading = render(<VulnerabilityPage />, { id: cve.id }, [cveData]);
  assert.match(loading, /Active affected hosts: <strong[^>]*>Unknown</);
  assert.doesNotMatch(loading, /Affected hosts are unavailable/);
});

void test("vulnerability page lists hosts once, active first, with status and dates", () => {
  const hosts = groupAffectedHosts(observations);
  assert.deepEqual(hosts.map(({ ip: address, status }) => [address, status]), [
    [ip, "active"], ["192.0.2.3", "false_positive"], ["192.0.2.2", "resolved"],
  ]);
  const html = render(<HostEvidence vid="FIXTURE-MIXED" hosts={hosts} />, {}, [[hostKey, host]]);
  assert.match(
    html,
    />192\.0\.2\.1<.*>Active<.*>192\.0\.2\.3<.*>False positive<.*>192\.0\.2\.2<.*>Resolved<.*2026-11-01T10:00:00Z.*2026-11-20T10:00:00Z.*2026-12-01T10:00:00Z/s,
  );
  assert.match(html, /found the safe setting/);
  // Evidence of the selected host keeps the two endpoints apart.
  assert.match(html, /tcp\/443.*>Resolved<.*tcp\/8443.*>Active</s);
  // An API without the hosts route sends no dates; none may be made up.
  assert.doesNotMatch(
    render(<HostEvidence vid="FIXTURE-1" hosts={groupAffectedHosts([{ ip, status: "active" }])} />, {}, []),
    /<time/,
  );
});
