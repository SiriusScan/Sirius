import assert from "node:assert/strict";
import test from "node:test";
import { deriveFindingStatus, summarizeObservations } from "./findingStatus";

const cases: [string, (string | undefined)[], string][] = [
  ["every observation resolved", ["resolved", "resolved"], "resolved"],
  ["one still active", ["resolved", "active"], "active"],
  ["one unknown status", ["resolved", "closed"], "active"],
  ["one missing status", ["resolved", undefined], "active"],
  ["no observations", [], "active"],
  ["only false positives", ["false_positive"], "false_positive"],
  ["resolved and false positive", ["resolved", "false_positive"], "false_positive"],
  ["active and false positive", ["active", "false_positive"], "active"],
];

for (const [name, statuses, expected] of cases) {
  void test(`status: ${name}`, () => {
    assert.equal(deriveFindingStatus(statuses), expected);
    assert.equal(deriveFindingStatus([...statuses].reverse()), expected);
  });
}

void test("dates span all observations and only a resolved finding has a resolved date", () => {
  const first = {
    status: "resolved",
    firstSeen: "2026-11-02T00:00:00Z",
    lastSeen: "2026-11-20T01:00:00+02:00",
    resolvedAt: "2026-11-21T00:00:00Z",
  };
  const second = {
    status: "resolved",
    firstSeen: "2026-11-01T00:00:00Z",
    lastSeen: "2026-11-20T00:00:00Z",
    resolvedAt: "2026-11-22T00:00:00Z",
  };
  assert.deepEqual(summarizeObservations([first, second]), {
    status: "resolved",
    firstSeen: second.firstSeen,
    lastSeen: second.lastSeen,
    resolvedAt: second.resolvedAt,
  });
  // A reopened observation keeps its old resolved date.
  assert.equal(
    summarizeObservations([first, { ...second, status: "active" }]).resolvedAt,
    undefined,
  );
});
