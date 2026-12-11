import assert from "node:assert/strict";
import test from "node:test";

import {
  getHostMaxCvss,
  getRiskLevel,
  matchesSeverityFilter,
  normalizeSeverity,
} from "./riskScoreCalculator";
import { escapeHtml } from "./reportGenerator";

void test("getRiskLevel treats any defined finite maxCvss >= 0 as authoritative", () => {
  // Informational-only hosts (maxCvss === 0) must stay "info" regardless of finding count.
  assert.equal(getRiskLevel(0, 0), "info");
  assert.equal(getRiskLevel(0, 1), "info");
  assert.equal(getRiskLevel(0, 25), "info");
  assert.equal(getRiskLevel(0, 100), "info");

  // Positive CVSS scores map directly to severity tiers.
  assert.equal(getRiskLevel(2.5, 100), "low");
  assert.equal(getRiskLevel(4.0, 1), "medium");
  assert.equal(getRiskLevel(7.0, 1), "high");
  assert.equal(getRiskLevel(9.0, 1), "critical");

  // Count fallback applies only when maxCvss is undefined (or non-finite / negative).
  assert.equal(getRiskLevel(undefined, 0), "info");
  assert.equal(getRiskLevel(undefined, 1), "low");
  assert.equal(getRiskLevel(undefined, 6), "medium");
  assert.equal(getRiskLevel(undefined, 25), "high");
  assert.equal(getRiskLevel(undefined, 51), "critical");
  assert.equal(getRiskLevel(Number.NaN, 25), "high");
  assert.equal(getRiskLevel(-1, 25), "high");
});

void test("getHostMaxCvss extracts finite scores from vulnerabilities or maxCvss", () => {
  assert.equal(
    getHostMaxCvss({
      vulnerabilities: [{ riskScore: 0 }, { riskScore: 0 }],
    }),
    0
  );
  assert.equal(
    getHostMaxCvss({
      vulnerabilities: [{ riskScore: 0 }, { riskScore: 7.5 }, { riskScore: 4.0 }],
    }),
    7.5
  );
  assert.equal(getHostMaxCvss({ vulnerabilities: [] }), undefined);
  assert.equal(getHostMaxCvss({ maxCvss: 0 }), 0);
  assert.equal(getHostMaxCvss({ maxCvss: 8.2 }), 8.2);
  assert.equal(getHostMaxCvss({}), undefined);
});

void test("normalizeSeverity maps info and informational consistently", () => {
  assert.equal(normalizeSeverity("INFORMATIONAL"), "info");
  assert.equal(normalizeSeverity("INFO"), "info");
  assert.equal(normalizeSeverity("info"), "info");
  assert.equal(normalizeSeverity("HIGH"), "high");
  assert.equal(normalizeSeverity("CRITICAL"), "critical");
});

void test("matchesSeverityFilter normalizes both sides for INFO / INFORMATIONAL / info", () => {
  assert.equal(matchesSeverityFilter("INFORMATIONAL", "INFO"), true);
  assert.equal(matchesSeverityFilter("info", "INFO"), true);
  assert.equal(matchesSeverityFilter("INFORMATIONAL", "info"), true);
  assert.equal(matchesSeverityFilter("INFORMATIONAL", ["HIGH", "INFO"]), true);
  assert.equal(matchesSeverityFilter("HIGH", "INFO"), false);
  assert.equal(matchesSeverityFilter("HIGH", undefined), true);
  assert.equal(matchesSeverityFilter("HIGH", []), true);
});

void test("escapeHtml neutralizes HTML special characters", () => {
  assert.equal(
    escapeHtml('<script>alert("x" & \'y\')</script>'),
    "&lt;script&gt;alert(&quot;x&quot; &amp; &#039;y&#039;)&lt;/script&gt;"
  );
});
