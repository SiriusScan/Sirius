import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ScanCoverage } from "~/components/scanner/ScanCoverage";
import { ScanStatus } from "~/components/scanner/ScanStatusPanel";
import type { ScanResult, ScanStatus as Status, SubScan } from "~/types/scanTypes";
import {
  COVERAGE_OUTCOMES,
  describeCoverageHeadline,
  describeHostsNotReached,
  describeReason,
  emptyCounts,
  moduleResult,
  parseScribeCoverage,
  summarizeScribeCoverage,
} from "~/utils/scribeCoverage";

type Raw = Record<string, unknown>;

/** Builds a wire row whose counts and reasons follow from its checks. */
function row(id: string, checks: Raw[]): Raw {
  const counts: Record<string, number> = {};
  const reasons: { outcome: string; code: string; count: number }[] = [];
  for (const { outcome, reason } of checks as { outcome: string; reason?: string }[]) {
    counts[outcome] = (counts[outcome] ?? 0) + 1;
    if (!reason) continue;
    const same = reasons.find((entry) => entry.outcome === outcome && entry.code === reason);
    if (same) same.count += 1;
    else reasons.push({ outcome, code: reason, count: 1 });
  }
  return { id, digest: "b6f15b3c22f7", counts, reasons, checks };
}

function wire(modules: Raw[], extra: Raw = {}): Raw {
  const totals: Record<string, number> = {};
  for (const { counts } of modules) {
    for (const [outcome, count] of Object.entries(counts as Record<string, number>)) {
      totals[outcome] = (totals[outcome] ?? 0) + count;
    }
  }
  return { version: 1, selected: modules.length, hosts: 2, totals, modules, ...extra };
}

function scan(coverage?: unknown, status: Status = "completed", hosts = 2): ScanResult {
  const network: SubScan = {
    type: "network",
    enabled: true,
    status: status === "completed" ? "completed" : "running",
    progress: { completed: 2, total: hosts, label: "hosts" },
    metadata: coverage === undefined ? {} : { scribe_coverage: coverage },
  };
  return {
    id: "fixture", status, targets: ["10.0.0.0/30"], hosts: ["10.0.0.5"], hosts_completed: 2,
    vulnerabilities: [], start_time: "2026-01-01T00:00:00Z", sub_scans: { network },
  };
}

const passed = { host: "10.0.0.5", port: 443, protocol: "tcp", outcome: "not_matched" };
const silent = {
  host: "10.0.0.6", port: 123, protocol: "udp", outcome: "inconclusive", reason: "no_reply",
  operator_selected: true,
};
const everyOutcome = wire([
  row("found", [{ ...passed, outcome: "finding" }, passed]),
  row("clean", [passed]),
  row("undecided", [passed, silent]),
  row("broken", [{ ...passed, outcome: "failed", reason: "timed_out" }]),
  row("stopped", [{ ...passed, outcome: "cancelled", reason: "scan_cancelled" }]),
  row("nowhere", [{ host: "10.0.0.5", outcome: "no_endpoint", reason: "port_not_set" }]),
], { selected: 7, unavailable: ["retired-module"] });

function parse(value: ScanResult) {
  const coverage = parseScribeCoverage(value);
  assert.ok(coverage);
  return coverage;
}

function headline(value: ScanResult) {
  const coverage = parse(value);
  const summary = summarizeScribeCoverage(coverage);
  assert.equal(
    Object.values(summary.counts).reduce((sum, count) => sum + count, 0), coverage.selected,
  );
  return describeCoverageHeadline(summary);
}

function details(value: ScanResult, titles?: Map<string, string>) {
  return renderToStaticMarkup(
    <ScanCoverage coverage={parse(value)} titles={titles} initiallyOpen />,
  );
}

test("every outcome is counted once per check and adds up to the selection", () => {
  assert.equal(
    headline(scan(everyOutcome)),
    "1 with findings · 1 passed · 1 could not decide · 2 did not finish · 2 did not run",
  );
});

test("details lead with findings, end with passes and explain each reason", () => {
  const html = details(scan(everyOutcome), new Map([["undecided", "NTP control queries"]]));
  const order = ["With findings (1)", "Could not decide (1)", "Did not finish (2)",
    "Did not run (2)", "Passed (1)"].map((label) => html.replace(/<!-- -->/g, "").indexOf(label));
  assert.ok(order.every((at) => at >= 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(html, /NTP control queries/);
  assert.match(html, /Could not decide on 1 endpoint: No reply\. UDP gives no way to tell a closed port from a silent service\./);
  assert.match(html, /10\.0\.0\.6 UDP 123 \(port from the profile\)/);
  assert.match(html, /Failed on 1 endpoint: The check ran out of time\./);
  assert.match(html, /Did not run on 1 host: This UDP check needs a port\./);
  assert.match(html, /This scanner does not have this check\./);
});

test("a pass never hides a less certain answer", () => {
  const counts = { ...emptyCounts(), not_matched: 9, no_endpoint: 4 };
  assert.equal(moduleResult(counts, true), "passed");
  assert.equal(moduleResult({ ...counts, cancelled: 1 }, true), "unfinished");
  assert.equal(moduleResult({ ...counts, failed: 1 }, true), "unfinished");
  assert.equal(moduleResult({ ...counts, failed: 1, inconclusive: 1 }, true), "undecided");
  assert.equal(moduleResult({ ...counts, inconclusive: 1, finding: 1 }, true), "finding");
  assert.equal(moduleResult({ ...emptyCounts(), no_endpoint: 4 }, true), "not_run");
});

test("checks without data wait while the scan runs and did not run once it ends", () => {
  const partial = wire([row("clean", [passed]), row("later", [])], { selected: 4 });
  assert.equal(headline(scan(partial, "running")), "1 passed · 3 waiting");
  assert.match(details(scan(partial, "running")), /Selected checks so far/);
  assert.equal(headline(scan(partial, "completed")), "1 passed · 3 did not run");
  assert.equal(headline(scan(partial, "cancelled")), "1 passed · 3 did not run");
  const html = details(scan(partial, "cancelled"));
  assert.match(html, /Not reached before the scan stopped\./);
  assert.match(html, /2 selected checks not reached before the scan stopped\./);
});

test("a scan that ended early says how many hosts were checked", () => {
  const coverage = wire([row("clean", [passed])]);
  assert.equal(describeHostsNotReached(parse(scan(coverage, "running", 5))), null);
  assert.equal(describeHostsNotReached(parse(scan(coverage, "completed", 2))), null);
  assert.equal(
    describeHostsNotReached(parse(scan(coverage, "completed", 5))),
    "2 of 5 hosts were checked before the scan ended.",
  );
  assert.match(
    renderToStaticMarkup(<ScanStatus results={scan(coverage, "cancelled", 5)} />),
    /2 of 5 hosts were checked before the scan stopped\./,
  );
});

test("a stopped scan never reads as passed", () => {
  const passes = row("clean", Array.from({ length: 10 }, (_, i) => ({ ...passed, host: `10.0.0.${i}` })));
  const nowhere = row("nowhere", [{ host: "10.0.0.1", outcome: "no_endpoint", reason: "ports_not_scanned" }]);
  const undecided = row("undecided", [passed, silent]);
  const stopped = scan(wire([passes], { hosts: 10 }), "cancelled", 254);
  assert.equal(headline(stopped), "1 did not finish");
  assert.match(details(stopped), /Not reached on 244 hosts before the scan stopped\./);
  assert.match(details(stopped), /10 of 254 hosts were checked before the scan stopped\./);
  const ended = scan(wire([passes, nowhere, undecided], { hosts: 10 }), "completed", 254);
  assert.equal(headline(ended), "1 could not decide · 2 did not finish");
  assert.match(details(ended), /Not reached on 244 hosts before the scan ended\./);
  assert.equal(headline(scan(wire([passes], { hosts: 10 }), "running", 254)), "1 passed");
});

test("cut endpoint rows are disclosed and the counts still cover them", () => {
  const cut = wire([{ ...row("clean", [passed]), counts: { not_matched: 30 } }], { checks_omitted: 29 });
  assert.equal(headline(scan(cut)), "1 passed");
  assert.match(
    details(scan(cut)).replace(/<!-- -->/g, ""),
    /Showing 1 of 30 endpoint results\. The totals above cover all of them\./,
  );
  const reasonless = wire(
    [{ id: "quiet", counts: { inconclusive: 3 } }], { checks_omitted: 3 },
  );
  assert.match(details(scan(reasonless)), /Could not decide on 3 endpoints\./);
});

test("cut check rows never read as passed", () => {
  const cut = wire([row("clean", [passed])], {
    selected: 3, modules_omitted: 2, checks_omitted: 8, totals: { not_matched: 8, finding: 1 },
  });
  assert.equal(headline(scan(cut)), "1 passed · 2 without details");
  const html = details(scan(cut)).replace(/<!-- -->/g, "");
  assert.match(html, /Details for 2 checks did not fit in the scan record/);
  assert.match(html, /They include 1 endpoint with findings\./);
});

test("an unknown outcome is undecided, and extra or missing fields are fine", () => {
  const future = wire([row("new", [passed, { ...passed, outcome: "skipped", reason: "too_new" }])], {
    note: "extra", hosts: 1,
  });
  assert.equal(headline(scan(future)), "1 could not decide");
  assert.equal(headline(scan({ version: 1, selected: 6 }, "running")), "6 waiting");
});

test("reason codes read as words, known or not", () => {
  assert.equal(describeReason("zone_name_missing_or_invalid"), "The check reported: zone name missing or invalid.");
  assert.equal(describeReason("constructor"), "The check reported: constructor.");
  assert.equal(describeReason("no_reply", "tcp"), "No reply.");
  assert.equal(
    describeReason("partly_checked"),
    "The check reported no problem, but part of it could not be decided.",
  );
  assert.equal(describeReason("dispatch_disabled"), "The check is turned off in its settings.");
  assert.equal(describeReason("truncated_xml"), describeReason("incomplete_response"));
  const unscanned = wire([
    row("tls", [{ host: "10.0.0.5", outcome: "failed", reason: "port_scan_failed" }]),
  ]);
  assert.match(details(scan(unscanned)), /Failed on 1 host: The port scan failed, so the open ports are not known\./);
  const folded = wire([{
    ...row("many", [silent]), reasons: [{ outcome: "inconclusive", code: "other", count: 1 }],
  }]);
  assert.match(details(scan(folded)), /Other reasons\..*10\.0\.0\.6 UDP 123/);
});

test("a named host that no target matched is said to be outside the scan", () => {
  const elsewhere = ["10.0.0.5", "10.0.0.6"]
    .map((host) => ({ host, outcome: "no_endpoint", reason: "other_address" }));
  assert.match(details(scan(wire([row("ntp", elsewhere)]))), /name a host that was not in this scan/);
  const early = scan(wire([row("ntp", elsewhere)]), "cancelled", 5);
  assert.match(details(early), /name a different host/);
});

test("text from the scan is escaped and an invalid reason code is not shown", () => {
  const evil = "<img src=x onerror=alert(1)>";
  const html = details(scan(wire([
    row(evil, [{ host: evil, port: 1, protocol: evil, outcome: "inconclusive", reason: evil }]),
  ])), new Map([[evil, `${evil} title`]]));
  assert.doesNotMatch(html, /<img/i);
  assert.match(html, /&lt;img/);
  assert.match(html, /The check gave no reason\./);
});

const good = wire([row("clean", [passed])]);
const malformed: [string, unknown][] = [
  ["null", null],
  ["a list", []],
  ["a string", "coverage"],
  ["another version", { ...good, version: 2 }],
  ["no selection", { ...good, selected: 0, modules: [], totals: {} }],
  ["a negative count", { ...good, hosts: -1 }],
  ["a fractional count", { ...good, selected: 1.5 }],
  ["an unsafe count", { ...good, selected: Number.MAX_SAFE_INTEGER + 1 }],
  ["a count as text", { ...good, totals: { not_matched: "1" } }],
  ["totals that miss a check", { ...good, totals: {} }],
  ["totals that disagree with the rows", { ...good, totals: { finding: 1 } }],
  ["more checks than omitted rows explain", { ...good, checks_omitted: 1 }],
  ["more rows than selected", wire([row("a", [passed]), row("b", [passed])], { selected: 1 })],
  ["a repeated check", wire([row("a", [passed]), row("a", [passed])])],
  ["a check both present and unavailable", { ...good, selected: 2, unavailable: ["clean"] }],
  ["a row without an id", wire([{ ...row("a", [passed]), id: 7 }])],
  ["reasons beyond the counts", wire([{
    ...row("a", [silent]), reasons: [{ outcome: "inconclusive", code: "no_reply", count: 2 }],
  }])],
  ["an impossible port", wire([row("a", [{ ...passed, port: 70000 }])])],
  ["a check without a host", wire([row("a", [{ ...passed, host: undefined }])])],
];

test("without usable coverage the page is exactly as before", () => {
  const before = renderToStaticMarkup(<ScanStatus results={scan()} />);
  assert.doesNotMatch(before, /Selected checks/);
  for (const [name, coverage] of malformed) {
    assert.equal(parseScribeCoverage(scan(coverage)), null, name);
    assert.equal(renderToStaticMarkup(<ScanStatus results={scan(coverage)} />), before, name);
  }
  for (const value of [null, undefined, "scan", {}, { sub_scans: null }, { sub_scans: { network: 1 } }]) {
    assert.equal(parseScribeCoverage(value), null);
  }
});

test("the panel shows one closed, labelled disclosure and keeps the rest", () => {
  const html = renderToStaticMarkup(<ScanStatus results={scan(good)} />);
  assert.match(html, /<button type="button" aria-expanded="false" aria-controls="([^"]+)"/);
  const id = /aria-controls="([^"]+)"/.exec(html)?.[1];
  assert.ok(html.includes(`id="${id}" role="region"`));
  assert.match(html, /Network Scan/);
  assert.doesNotMatch(html, /10\.0\.0\.5 TCP 443/);
  const [start, rest] = html.split('<div class="mt-3 border-t border-violet-500/10 px-4 pt-3 text-xs">');
  const end = rest?.slice(rest.indexOf("</div></div>") + "</div></div>".length);
  assert.equal(`${start}${end}`, renderToStaticMarkup(<ScanStatus results={scan()} />));
});

test("the largest record the scanner may write still renders", () => {
  const checks = COVERAGE_OUTCOMES.map((outcome) => ({ ...passed, outcome }));
  const many = wire(Array.from({ length: 45 }, (_, index) => row(`module-${index}`, checks)));
  assert.equal(headline(scan(many)), "45 with findings");
  assert.equal(details(scan(many)).match(/10\.0\.0\.5/g)?.length, 270);
});
