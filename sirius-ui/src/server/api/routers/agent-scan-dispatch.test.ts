import assert from "node:assert/strict";
import { test } from "node:test";
import {
  recordAgentDispatch,
  recordAgentDispatchTerminal,
} from "./agent-scan-dispatch";

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64");
}

function scan(id = "scan-a") {
  return {
    id,
    status: "running",
    hosts: [] as string[],
    vulnerabilities: [] as Array<{ id: string }>,
    sub_scans: {
      network: {
        enabled: true,
        status: "running",
        metadata: { inventory_outcome: { rejected: 0 } },
      },
      agent: {
        enabled: true,
        status: "dispatching",
        progress: { completed: 0, total: 0, label: "agents" },
        metadata: {
          dispatched_agents: [] as string[],
          agent_statuses: [] as Array<Record<string, unknown>>,
          extension: "Résultats",
        },
      },
    },
  };
}

// A competing writer may replace the stored bytes after the reader sees them.
function fixture(initial: string | null, onFirstCompare?: () => string) {
  let raw = initial;
  let attempts = 0;
  return {
    read: async () => raw,
    async compareAndSet(expected: string, updated: string) {
      if (++attempts === 1 && onFirstCompare) raw = onFirstCompare();
      if (expected !== raw) return false;
      raw = updated;
      return true;
    },
    attempts: () => attempts,
  };
}

test("dispatch bookkeeping retries against network progress and preserves early agent results", async () => {
  const progressed = scan();
  progressed.hosts = ["192.0.2.1"];
  progressed.vulnerabilities = [{ id: "TEST-FINDING" }];
  const { network, agent } = progressed.sub_scans;
  network.status = "completed";
  network.metadata.inventory_outcome.rejected = 2;
  const completed = {
    agent_id: "agent-a",
    status: "completed",
    hosts_found: 1,
    vulnerabilities_found: 3,
    completed_at: "2026-11-24T12:00:00Z",
  };
  agent.metadata.dispatched_agents = ["agent-a"];
  agent.metadata.agent_statuses = [completed];
  agent.progress = { ...agent.progress, completed: 1, total: 1 };

  const stored = fixture(encode(scan()), () => encode(progressed));
  await recordAgentDispatch(stored, progressed.id, ["agent-a", "agent-b", "agent-b"]);

  const observed = await stored.read();
  assert.equal(stored.attempts(), 2);
  assert.equal(observed, encode({
    ...progressed,
    sub_scans: {
      network,
      agent: {
        ...agent,
        status: "running",
        progress: { ...agent.progress, total: 2 },
        metadata: {
          ...agent.metadata,
          dispatched_agents: ["agent-a", "agent-b"],
          agent_statuses: [
            completed,
            { agent_id: "agent-b", status: "running", hosts_found: 0, vulnerabilities_found: 0 },
          ],
        },
      },
    },
  }));
  await recordAgentDispatch(stored, progressed.id, ["agent-a", "agent-b"]);
  assert.equal(stored.attempts(), 2);
});

test("replacement and terminal snapshots are kept byte-for-byte when a stale compare fails", async () => {
  for (const replacement of [
    scan("scan-b"),
    { ...scan(), status: "cancelled", end_time: "2026-11-24T12:00:00Z" },
    { ...scan(), status: "completed", end_time: "2026-11-24T12:00:00Z" },
    { ...scan(), status: "cancelling" },
  ]) {
    const raw = encode(replacement);
    const stored = fixture(encode(scan()), () => raw);
    await recordAgentDispatch(stored, "scan-a", ["agent-a"]);
    assert.equal(await stored.read(), raw);
    assert.equal(stored.attempts(), 1);
  }
});

test("bookkeeping skips missing, disabled or terminal agent sub-scans and empty dispatches", async () => {
  const current = scan();
  const terminalAgent = { ...current.sub_scans.agent, status: "completed" };
  const disabledAgent = { ...current.sub_scans.agent, enabled: false };
  for (const snapshot of [
    null,
    { ...current, sub_scans: { network: current.sub_scans.network } },
    { ...current, sub_scans: { ...current.sub_scans, agent: terminalAgent } },
    { ...current, sub_scans: { ...current.sub_scans, agent: disabledAgent } },
  ]) {
    const raw = snapshot === null ? null : encode(snapshot);
    const stored = fixture(raw);
    await recordAgentDispatch(stored, current.id, ["agent-a"]);
    assert.equal(await stored.read(), raw);
    assert.equal(stored.attempts(), 0);
  }

  const raw = encode(current);
  const stored = fixture(raw);
  await recordAgentDispatch(stored, current.id, []);
  assert.equal(await stored.read(), raw);
  assert.equal(stored.attempts(), 0);
});

test("contention is bounded without falling back to an unconditional write", async () => {
  const raw = encode(scan());
  let attempts = 0;
  await assert.rejects(recordAgentDispatch({
    read: async () => raw,
    compareAndSet: async () => {
      attempts++;
      return false;
    },
  }, "scan-a", ["agent-a"]), /Current scan kept changing/);
  assert.equal(attempts, 8);
});

test("recordAgentDispatchTerminal finalizes agent sub-scan when 0 agents connected and completes scan once network finishes", async () => {
  // Case 1: network still running -> only agent transitions to completed
  const activeBoth = scan();
  const s1 = fixture(encode(activeBoth));
  await recordAgentDispatchTerminal(s1, "scan-a", "completed", () => "2026-12-12T02:35:00Z");
  const after1 = JSON.parse(Buffer.from((await s1.read())!, "base64").toString("utf-8"));
  assert.equal(after1.status, "running");
  assert.equal(after1.sub_scans.agent.status, "completed");

  // Case 2: network already completed -> top-level scan transitions to completed with end_time
  const netDone = scan();
  netDone.sub_scans.network.status = "completed";
  const s2 = fixture(encode(netDone));
  await recordAgentDispatchTerminal(s2, "scan-a", "completed", () => "2026-12-12T02:35:00Z");
  const after2 = JSON.parse(Buffer.from((await s2.read())!, "base64").toString("utf-8"));
  assert.equal(after2.status, "completed");
  assert.equal(after2.end_time, "2026-12-12T02:35:00Z");
  assert.equal(after2.sub_scans.agent.status, "completed");

  // Case 3: agent-only failed -> top-level scan transitions to failed
  const agentOnly = scan();
  agentOnly.sub_scans.network.enabled = false;
  const s3 = fixture(encode(agentOnly));
  await recordAgentDispatchTerminal(s3, "scan-a", "failed", () => "2026-12-12T02:35:00Z");
  const after3 = JSON.parse(Buffer.from((await s3.read())!, "base64").toString("utf-8"));
  assert.equal(after3.status, "failed");
  assert.equal(after3.sub_scans.agent.status, "failed");
});

test("recordAgentDispatchTerminal derives the final status from every enabled sub-scan", async () => {
  for (const [network, agent, expected] of [
    ["failed", "completed", "failed"],
    ["cancelled", "completed", "cancelled"],
    ["completed", "failed", "failed"],
    ["cancelled", "failed", "failed"],
    ["completed", "completed", "completed"],
  ] as const) {
    const current = scan();
    current.sub_scans.network.status = network;
    const store = fixture(encode(current));
    await recordAgentDispatchTerminal(store, "scan-a", agent);
    const after = JSON.parse(Buffer.from((await store.read())!, "base64").toString("utf-8"));
    assert.equal(after.status, expected, `network=${network} agent=${agent}`);
    assert.ok(after.end_time);
  }

  const disabled = scan();
  disabled.sub_scans.network.enabled = false;
  disabled.sub_scans.network.status = "failed";
  const store = fixture(encode(disabled));
  await recordAgentDispatchTerminal(store, "scan-a", "completed");
  const after = JSON.parse(Buffer.from((await store.read())!, "base64").toString("utf-8"));
  assert.equal(after.status, "completed");
});
