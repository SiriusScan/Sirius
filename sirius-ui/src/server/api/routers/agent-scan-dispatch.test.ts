import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { beforeEach, mock, test } from "node:test";
import Valkey from "iovalkey";
import {
  agentRows,
  cancelAgentPart,
  cancelWholeScan,
  createValueStore,
  decodeScan,
  encodeScan,
  settleScan,
  updateCurrentScan,
  type ValueStore,
} from "~/server/scanState";
import type { AgentScanStatus, ScanResult } from "~/types/scanTypes";
import {
  startAgentScan,
  type AgentScanDependencies,
  type AgentScanRequest,
} from "./agent-scan-dispatch";

const scanId = "scan-1-new";
const now = "2026-12-24T12:00:00.000Z";
const accepted = { success: true };

interface MemoryStore extends ValueStore {
  raw: string | null;
  lostRaces: number;
}

function memoryStore(raw: string | null = null): MemoryStore {
  return {
    raw,
    lostRaces: 0,
    read() {
      return Promise.resolve(this.raw);
    },
    create(value) {
      if (this.raw !== null) return Promise.resolve(false);
      this.raw = value;
      return Promise.resolve(true);
    },
    compareAndSet(expected, updated) {
      if (this.raw !== expected) {
        this.lostRaces++;
        return Promise.resolve(false);
      }
      this.raw = updated;
      return Promise.resolve(true);
    },
  };
}

function oldScan(status: string): ScanResult {
  return {
    id: "scan-0-old",
    status: status as ScanResult["status"],
    targets: [],
    hosts: [],
    hosts_completed: 0,
    vulnerabilities: [],
    start_time: now,
  };
}

function request(changes: Partial<AgentScanRequest> = {}): AgentScanRequest {
  return {
    scanId,
    agentIds: [],
    mode: "comprehensive",
    timeout: 300,
    concurrency: 5,
    targets: [{ value: "192.0.2.1", type: "single_ip" }],
    networkScan: false,
    templateId: "full-scan",
    priority: 3,
    ...changes,
  };
}

function fixture(overrides: Partial<AgentScanDependencies> = {}, raw: string | null = null) {
  const currentScan = memoryStore(raw);
  const agentScan = memoryStore();
  const commands: string[] = [];
  const published: string[] = [];
  const requestAgent = overrides.requestAgent ?? (() => Promise.resolve(accepted));
  const publishNetworkScan = overrides.publishNetworkScan ?? (() => Promise.resolve());
  const deps: AgentScanDependencies = {
    currentScan,
    agentScan: () => agentScan,
    listAgents: () => Promise.resolve(["a", "b"]),
    now: () => now,
    reconnectDelaysMs: [0, 0],
    recordRetryDelayMs: 0,
    ...overrides,
    publishNetworkScan(message) {
      published.push(message);
      return publishNetworkScan(message);
    },
    requestAgent(message) {
      commands.push((message.target as { id: string }).id);
      return requestAgent(message);
    },
  };
  return {
    deps,
    currentScan,
    agentScan,
    commands,
    published,
    scan: () => decodeScan(currentScan.raw ?? "")!,
    row: (id: string) => rowOf(decodeScan(currentScan.raw ?? "")!, id),
    projection: () => JSON.parse(agentScan.raw ?? "null") as {
      status: string;
      message?: string;
      failedAgents: number;
      agentStatuses: { agentId: string; status: string; error?: string }[];
    },
  };
}

function rowOf(scan: ScanResult, id: string): AgentScanStatus {
  const row = agentRows(scan.sub_scans?.agent).find((entry) => entry.agent_id === id);
  assert.ok(row, `no row for ${id}`);
  return row;
}

async function run(deps: AgentScanDependencies, changes: Partial<AgentScanRequest> = {}) {
  const { outcome, dispatched } = await startAgentScan(deps, request(changes));
  await dispatched;
  return outcome;
}

/** What the agent server does with a result. */
function storeResult(store: ValueStore, id: string) {
  return updateCurrentScan(store, scanId, (scan) => {
    const agent = scan.sub_scans!.agent!;
    const row = rowOf(scan, id);
    Object.assign(row, { status: "completed", hosts_found: 1, completed_at: now });
    scan.hosts.push("192.0.2.9");
    const rows = agentRows(agent);
    agent.progress.completed = rows.filter((entry) => entry.status === "completed").length;
    if (agent.progress.completed === rows.length) agent.status = "completed";
    settleScan(scan, now);
    return true;
  });
}

beforeEach(() => {
  mock.method(console, "error", () => undefined);
  mock.method(console, "warn", () => undefined);
});

void test("the complete roster is stored before anything is published", async () => {
  const seen: ScanResult[] = [];
  const f = fixture({
    publishNetworkScan: () => {
      seen.push(f.scan());
      assert.equal(f.projection().agentStatuses.length, 2);
      return Promise.resolve();
    },
  });
  assert.equal(await run(f.deps, { networkScan: true, agentIds: ["b", "a", "b"] }), "started");

  const [stored] = seen;
  assert.equal(stored?.status, "running");
  assert.equal(stored?.sub_scans?.network?.status, "pending");
  assert.equal(stored?.sub_scans?.agent?.status, "running");
  assert.deepEqual(stored?.sub_scans?.agent?.progress, { completed: 0, total: 2, label: "agents" });
  assert.deepEqual(stored?.sub_scans?.agent?.metadata?.dispatched_agents, ["b", "a"]);
  assert.deepEqual(agentRows(stored?.sub_scans?.agent).map((row) => row.status), ["pending", "pending"]);
  assert.deepEqual(JSON.parse(f.published[0] ?? ""), {
    id: scanId,
    targets: [{ value: "192.0.2.1", type: "single_ip" }],
    options: { template_id: "full-scan" },
    priority: 3,
  });
  assert.deepEqual(f.commands, ["b", "a"]);
  assert.equal(f.row("a").status, "running");
  assert.equal(f.row("a").started_at, now);
  assert.equal(f.projection().status, "running");
});

void test("the start answers while agents are still being asked", async () => {
  let answer: (value: unknown) => void = () => undefined;
  const f = fixture({
    requestAgent: () => new Promise((resolve) => { answer = resolve; }),
  });
  const { outcome, dispatched } = await startAgentScan(f.deps, request({ agentIds: ["a"] }));
  assert.equal(outcome, "started");
  assert.equal(f.row("a").status, "pending");
  await new Promise((resolve) => setImmediate(resolve));
  answer(accepted);
  await dispatched;
  assert.equal(f.row("a").status, "running");
});

void test("a result that arrives before the reply is kept", async () => {
  const f = fixture({
    requestAgent: async (message) => {
      const { id } = message.target as { id: string };
      if (id === "a") await storeResult(f.currentScan, "a");
      return accepted;
    },
  });
  await run(f.deps);
  assert.equal(f.row("a").status, "completed");
  assert.equal(f.row("a").hosts_found, 1);
  assert.equal(f.row("b").status, "running");
  assert.deepEqual(f.scan().hosts, ["192.0.2.9"]);
  assert.equal(f.scan().status, "running");

  await storeResult(f.currentScan, "b");
  assert.equal(f.scan().status, "completed");
});

void test("the last failed reply settles the scan after an earlier result", async () => {
  const f = fixture({
    requestAgent: async (message) => {
      if ((message.target as { id: string }).id === "b") {
        return { success: false, error: "Failed to forward command to agent" };
      }
      await storeResult(f.currentScan, "a");
      return accepted;
    },
  });
  await run(f.deps);
  assert.equal(f.row("a").status, "completed");
  assert.equal(f.row("b").error, "Failed to forward command to agent");
  assert.equal(f.scan().sub_scans?.agent?.status, "failed");
  assert.equal(f.scan().sub_scans?.agent?.progress.completed, 2);
  assert.equal(f.scan().status, "failed");
  assert.equal(f.scan().end_time, now);
});

void test("replies that never came, could not be read or could not be asked for end the row with a reason", async () => {
  for (const [kind, reason] of [
    ["timeout", /did not answer in time/],
    ["invalid_reply", /could not be read/],
    ["unavailable", /RabbitMQ/],
  ] as const) {
    const f = fixture({
      requestAgent: () => Promise.reject(Object.assign(new Error("amqp://user:secret@host"), { kind })),
    });
    await run(f.deps, { agentIds: ["a"] });
    assert.equal(f.row("a").status, "failed");
    assert.match(f.row("a").error ?? "", reason);
    assert.equal(f.scan().status, "failed");
    assert.equal(f.projection().status, "failed");
    assert.equal(f.projection().failedAgents, 1);
    assert.equal(f.currentScan.raw?.includes("secret"), false);
  }
});

void test("an agent that is reconnecting gets another try, one that stays away fails", async () => {
  let tries = 0;
  const f = fixture({
    requestAgent: (message) => Promise.resolve(
      (message.target as { id: string }).id === "gone" || ++tries === 1
        ? { success: false, error: "Agent x not connected" }
        : accepted,
    ),
  });
  await run(f.deps, { agentIds: ["a", "gone"] });
  assert.equal(f.row("a").status, "running");
  assert.equal(f.row("gone").status, "failed");
  assert.match(f.row("gone").error ?? "", /Agent gone is not connected/);
  assert.equal(f.commands.filter((id) => id === "gone").length, 3);
  assert.equal(f.scan().status, "running");
});

void test("a scan that was replaced or cancelled during dispatch is not touched and gets no more commands", async () => {
  const agentIds = Array.from({ length: 12 }, (_, i) => `agent-${i}`);
  for (const change of [
    // The next scan waits for the same agents.
    (raw: string) => encodeScan({ ...decodeScan(raw)!, id: "scan-2-next" }),
    (raw: string) => {
      const scan = decodeScan(raw)!;
      cancelWholeScan(scan, now);
      return encodeScan(scan);
    },
    (raw: string) => {
      const scan = decodeScan(raw)!;
      cancelAgentPart(scan, now);
      scan.status = "cancelling";
      return encodeScan(scan);
    },
  ]) {
    let after = "";
    const f = fixture({
      requestAgent: () => {
        if (!after) f.currentScan.raw = after = change(f.currentScan.raw!);
        return Promise.resolve(accepted);
      },
    });
    await run(f.deps, { agentIds });
    assert.equal(f.currentScan.raw, after);
    assert.ok(f.commands.length <= 10, `${f.commands.length} commands`);
  }
});

void test("only a finished scan is replaced", async () => {
  for (const status of ["completed", "failed", "cancelled", "idle"]) {
    const f = fixture({}, encodeScan(oldScan(status)));
    assert.equal(await run(f.deps), "started", status);
    assert.equal(f.scan().id, scanId);
  }
  for (const raw of [
    ...["pending", "running", "cancelling"].map((status) => encodeScan(oldScan(status))),
    encodeScan({ ...oldScan("completed"), id: scanId }),
    "not a scan",
  ]) {
    const f = fixture({}, raw);
    assert.equal(await run(f.deps, { networkScan: true }), "busy");
    assert.equal(f.currentScan.raw, raw);
    assert.equal(f.agentScan.raw, null);
    assert.deepEqual([...f.commands, ...f.published], []);
  }
});

void test("a scan that wins the slot first makes this one busy", async () => {
  const other = encodeScan(oldScan("running"));
  const f = fixture();
  f.currentScan.create = () => {
    f.currentScan.raw = other;
    return Promise.resolve(false);
  };
  assert.equal(await run(f.deps), "busy");
  assert.equal(f.currentScan.raw, other);
  assert.deepEqual(f.commands, []);
});

void test("nothing is published when the scan cannot be stored", async () => {
  const f = fixture();
  f.currentScan.create = () => Promise.reject(new Error("store down"));
  assert.equal(await run(f.deps, { networkScan: true }), "not_recorded");
  assert.deepEqual([...f.commands, ...f.published], []);
});

void test("without connected agents the agent part completes with a message", async () => {
  const listAgents = () => Promise.resolve([]);
  const alone = fixture({ listAgents });
  await run(alone.deps);
  assert.equal(alone.scan().status, "completed");
  assert.equal(alone.scan().end_time, now);
  assert.equal(alone.scan().sub_scans?.agent?.metadata?.message, "No agents connected");
  assert.equal(alone.projection().status, "completed");
  assert.equal(alone.projection().message, "No agents connected");

  const combined = fixture({ listAgents });
  await run(combined.deps, { networkScan: true });
  assert.equal(combined.scan().status, "pending");
  assert.equal(combined.scan().sub_scans?.agent?.status, "completed");
  assert.equal(combined.published.length, 1);
});

void test("an unreadable agent list is a failure, not an empty list, and the network part still runs", async () => {
  const listAgents = () => Promise.reject(new Error("no answer"));
  const alone = fixture({ listAgents });
  await run(alone.deps);
  assert.equal(alone.scan().status, "failed");
  assert.match(String(alone.scan().sub_scans?.agent?.metadata?.message), /Could not get the list/);

  const combined = fixture({ listAgents });
  await run(combined.deps, { networkScan: true });
  assert.equal(combined.scan().status, "pending");
  assert.equal(combined.published.length, 1);
});

void test("a network request that was not sent fails the network part only", async () => {
  const publishNetworkScan = () => Promise.reject(new Error("broker down"));
  const f = fixture({ publishNetworkScan });
  await run(f.deps, { networkScan: true });
  assert.equal(f.scan().sub_scans?.network?.status, "failed");
  assert.equal(f.scan().sub_scans?.network?.metadata?.submission_error, "not_published");
  assert.equal(f.row("a").status, "running");
  assert.equal(f.scan().status, "running");
  await storeResult(f.currentScan, "a");
  await storeResult(f.currentScan, "b");
  assert.equal(f.scan().status, "failed");

  const broken = fixture({
    publishNetworkScan,
    requestAgent: () => Promise.reject(new Error("broker down")),
  });
  await run(broken.deps, { networkScan: true });
  assert.equal(broken.scan().status, "failed");
});

void test("a broker that hangs does not hold up the answer or claim a failure", async () => {
  const f = fixture({ publishTimeoutMs: 5, publishNetworkScan: () => new Promise(() => undefined) });
  assert.equal(await run(f.deps, { networkScan: true }), "started");
  assert.equal(f.scan().sub_scans?.network?.status, "pending");
  assert.equal(f.row("a").status, "running");
});

void test("at most 10 agents are asked at a time and every answer is recorded", async () => {
  const agentIds = Array.from({ length: 45 }, (_, i) => `agent-${i}`);
  let open = 0;
  let most = 0;
  // Everyone asked in the same turn answers at the same moment.
  let answers: Promise<void> | undefined;
  const f = fixture({
    requestAgent: async () => {
      most = Math.max(most, ++open);
      answers ??= new Promise((resolve) => setImmediate(() => {
        answers = undefined;
        resolve();
      }));
      await answers;
      open--;
      return accepted;
    },
  });
  await run(f.deps, { agentIds });
  assert.equal(most, 10);
  assert.equal(f.commands.length, 45);
  assert.deepEqual([...new Set(agentIds.map((id) => f.row(id).status))], ["running"]);
  assert.equal(f.currentScan.lostRaces, 0, "answers of one scan must not race each other");
});

void test("a store that fails during dispatch does not throw and other agents go on", async () => {
  const f = fixture();
  const read = f.currentScan.read.bind(f.currentScan);
  let reads = 0;
  f.currentScan.read = () => ++reads === 2 ? Promise.reject(new Error("store down")) : read();
  await run(f.deps);
  assert.deepEqual(["a", "b"].map((id) => f.row(id).status).sort(), ["failed", "running"]);

  const down = fixture({ agentScan: () => { throw new Error("store down"); } });
  down.currentScan.compareAndSet = () => Promise.reject(new Error("store down"));
  assert.equal(await run(down.deps), "started");
});

void test("an update stops after 8 lost races and never writes unconditionally", async () => {
  const store = memoryStore(encodeScan({ ...oldScan("running"), id: scanId }));
  const before = store.raw;
  let attempts = 0;
  store.compareAndSet = () => {
    attempts++;
    return Promise.resolve(false);
  };
  await assert.rejects(updateCurrentScan(store, scanId, (scan) => {
    scan.status = "cancelled";
    return true;
  }), /kept changing/);
  assert.equal(attempts, 8);
  assert.equal(store.raw, before);
});

const valkeyUrl = process.env.SIRIUS_TEST_VALKEY_URL;

void test("real Valkey: conditional writes, expiry and a full dispatch", { skip: !valkeyUrl }, async (t) => {
  const client = new Valkey(valkeyUrl!);
  const prefix = `test:${randomUUID()}:`;
  t.after(async () => {
    await client.del(`${prefix}current`, `${prefix}agent`);
    client.disconnect();
  });
  const currentScan = createValueStore(client, `${prefix}current`);
  const agentScan = createValueStore(client, `${prefix}agent`, 3600);
  const agentIds = Array.from({ length: 30 }, (_, i) => `agent-é-${i}`);
  const deps: AgentScanDependencies = {
    ...fixture().deps,
    currentScan,
    agentScan: () => agentScan,
    requestAgent: async (message) => {
      const { id } = message.target as { id: string };
      if (id.endsWith("7")) return { success: false, error: "refused" };
      if (id.endsWith("3")) {
        // The agent server retries a lost race, as this helper does.
        for (;;) {
          try { await storeResult(currentScan, id); break; } catch { /* contention */ }
        }
      }
      return accepted;
    },
  };

  const starts = await Promise.all([run(deps, { agentIds }), run(deps, { agentIds, scanId: "scan-2-other" })]);
  assert.deepEqual([...starts].sort(), ["busy", "started"]);
  if (starts[0] === "busy") {
    await client.del(`${prefix}current`, `${prefix}agent`);
    assert.equal(await run(deps, { agentIds }), "started");
  }

  const scan = decodeScan((await currentScan.read())!)!;
  for (const id of agentIds) {
    const expected = id.endsWith("7") ? "failed" : id.endsWith("3") ? "completed" : "running";
    assert.equal(rowOf(scan, id).status, expected, id);
  }
  const ttl = await client.ttl(`${prefix}agent`);
  assert.ok(ttl > 3500 && ttl <= 3600, String(ttl));
  assert.equal(await client.ttl(`${prefix}current`), -1);
  assert.equal(await currentScan.create("x"), false);
  assert.equal(await currentScan.compareAndSet("x", "y"), false);
});

void test("settleScan derives the final status from every enabled sub-scan", () => {
  const progress = { completed: 1, total: 1 };
  for (const [network, agent, expected] of [
    ["failed", "completed", "failed"],
    ["cancelled", "completed", "cancelled"],
    ["completed", "failed", "failed"],
    ["cancelled", "failed", "failed"],
    ["completed", "completed", "completed"],
  ] as const) {
    const after = oldScan("running");
    after.sub_scans = {
      network: { type: "network", enabled: true, status: network, progress },
      agent: { type: "agent", enabled: true, status: agent, progress },
    };
    settleScan(after, now);
    assert.equal(after.status, expected, `network=${network} agent=${agent}`);
    assert.ok(after.end_time);
  }

  const disabled = oldScan("running");
  disabled.sub_scans = {
    network: { type: "network", enabled: false, status: "failed", progress },
    agent: { type: "agent", enabled: true, status: "completed", progress },
  };
  settleScan(disabled, now);
  assert.equal(disabled.status, "completed");
});
