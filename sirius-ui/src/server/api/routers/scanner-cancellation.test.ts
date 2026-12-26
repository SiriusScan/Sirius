import assert from "node:assert/strict";
import test from "node:test";
import { agentRows, decodeScan, encodeScan, type ValueStore } from "~/server/scanState";
import type { ScanResult, SubScan } from "~/types/scanTypes";

void test("scanner cancellation reports the state the dashboard can confirm", async (t) => {
  delete process.env.SIRIUS_API_KEY_FILE;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-scanner-cancellation-test";
  t.mock.method(console, "error", () => undefined);

  const [{ createInnerTRPCContext, createTRPCRouter }, { createCancelScanProcedure, createForceStopScanProcedure }] =
    await Promise.all([import("../trpc"), import("./scanner-cancellation")]);

  const scanId = "scan-1234-abcd";
  const pendingScan: ScanResult = {
    id: scanId,
    status: "pending",
    targets: [],
    hosts: [],
    hosts_completed: 0,
    vulnerabilities: [],
    start_time: "2026-11-25T00:00:00Z",
  };
  const runningScan: ScanResult = { ...pendingScan, status: "running" };
  const replacement: ScanResult = { ...pendingScan, id: "scan-1235-efgh" };
  const awaitingWorker = {
    success: true,
    message: "Scan cancellation requested. Waiting for scanner confirmation.",
  };
  const network = (status: SubScan["status"]): SubScan => ({
    type: "network", enabled: true, status, progress: { completed: 0, total: 1, label: "hosts" },
  });
  const agent = (status: SubScan["status"] = "running"): SubScan => ({
    type: "agent",
    enabled: true,
    status,
    progress: { completed: 1, total: 4, label: "agents" },
    metadata: {
      dispatched_agents: ["done", "bad", "run", "wait"],
      agent_statuses: [
        { agent_id: "done", status: "completed", hosts_found: 1, vulnerabilities_found: 2 },
        { agent_id: "bad", status: "failed", hosts_found: 0, vulnerabilities_found: 0, error: "refused" },
        { agent_id: "run", status: "running", hosts_found: 0, vulnerabilities_found: 0 },
        { agent_id: "wait", status: "pending", hosts_found: 0, vulnerabilities_found: 0 },
      ],
    },
  });
  const withParts = (status: ScanResult["status"], sub_scans: Record<string, SubScan>): ScanResult =>
    ({ ...runningScan, status, hosts: ["192.0.2.1"], sub_scans });

  interface FixtureOptions {
    loadError?: Error;
    publishError?: Error;
    publishHangs?: boolean;
    writeError?: Error;
    replaceAfterPublish?: ScanResult;
    /** Another writer that gets in before each of the first writes. */
    contention?: (scan: ScanResult, attempt: number) => ScanResult | null;
  }

  function cancellationFixture(initial: ScanResult | null, options: FixtureOptions = {}) {
    const commands: string[] = [];
    let raw = initial && encodeScan(initial);
    let attempts = 0;
    let projection: string | null = null;
    const currentScan: ValueStore = {
      read: () => options.loadError ? Promise.reject(options.loadError) : Promise.resolve(raw),
      create: () => Promise.reject(new Error("a stop must not create a scan")),
      compareAndSet(expected, updated) {
        if (options.writeError) return Promise.reject(options.writeError);
        const other = options.contention?.(decodeScan(raw!)!, ++attempts);
        if (other) raw = encodeScan(other);
        if (raw !== expected) return Promise.resolve(false);
        raw = updated;
        return Promise.resolve(true);
      },
    };
    const deps = {
      currentScan,
      agentScan: (): ValueStore => ({
        read: () => Promise.resolve(projection),
        create: (value) => { projection = value; return Promise.resolve(true); },
        compareAndSet: () => Promise.resolve(false),
      }),
      publishTimeoutMs: 20,
      publishCancel(message: string) {
        commands.push(message);
        if (options.publishHangs) return new Promise<void>(() => undefined);
        if (options.publishError) return Promise.reject(options.publishError);
        if (options.replaceAfterPublish) raw = encodeScan(options.replaceAfterPublish);
        return Promise.resolve();
      },
    };
    const router = createTRPCRouter({
      scanner: createTRPCRouter({
        cancelScan: createCancelScanProcedure(deps),
        forceStopScan: createForceStopScanProcedure(deps),
      }),
    });
    const caller = router.createCaller(createInnerTRPCContext({
      session: { expires: "2099-01-01T00:00:00Z", user: { id: "test-user" } },
      principal: {
        subjectId: "test-user",
        displayName: null,
        capabilities: ["api.scan_control"],
      },
    }));
    return {
      cancelScan: caller.scanner.cancelScan,
      forceStopScan: caller.scanner.forceStopScan,
      commands,
      attempts: () => attempts,
      getScan: () => raw === null ? null : decodeScan(raw),
      projectedStatus: () => projection && (JSON.parse(projection) as { status: string }).status,
    };
  }

  function assertAgentsCancelled(scan: ScanResult | null) {
    const part = scan?.sub_scans?.agent;
    assert.equal(part?.status, "cancelled");
    assert.equal(part?.progress.completed, 4);
    assert.deepEqual(agentRows(part).map((row) => row.status), ["completed", "failed", "cancelled", "cancelled"]);
    assert.equal(agentRows(part)[1]?.error, "refused");
    assert.deepEqual(scan?.hosts, ["192.0.2.1"]);
  }

  await t.test("a pending scan sends an exact-ID request and awaits the worker", async () => {
    const { cancelScan, commands, getScan } = cancellationFixture(pendingScan);
    assert.deepEqual(await cancelScan({ scanId }), awaitingWorker);
    assert.equal(commands.length, 1);
    assert.match(commands[0] ?? "", /"action":"cancel","scan_id":"scan-1234-abcd"/);
    assert.deepEqual(getScan(), pendingScan);
  });

  await t.test("the implicit ID still resolves for a running scan", async () => {
    const { cancelScan, commands, getScan } = cancellationFixture(runningScan);
    const result = await cancelScan();
    assert.equal(result.success, true);
    assert.equal(result.status, "cancelling");
    assert.match(commands[0] ?? "", /"scan_id":"scan-1234-abcd"/);
    assert.deepEqual(getScan(), { ...runningScan, status: "cancelling" });
  });

  await t.test("cancel without unfinished network work settles the scan and needs no broker", async () => {
    const cases: Record<string, SubScan>[] = [
      { agent: agent() },
      { agent: agent("cancelling") },
      { network: network("completed"), agent: agent() },
    ];
    for (const status of ["running", "cancelling"] as const) {
      for (const parts of cases) {
        const f = cancellationFixture(withParts(status, parts), { publishError: new Error("broker down") });
        const result = await f.cancelScan({ scanId });
        assert.equal(result.status, "cancelled");
        assert.deepEqual(f.commands, []);
        assert.equal(f.getScan()?.status, "cancelled");
        assert.ok(f.getScan()?.end_time);
        assertAgentsCancelled(f.getScan());
        assert.equal(f.projectedStatus(), "cancelled");
        if ("network" in parts) assert.equal(f.getScan()?.sub_scans?.network?.status, "completed");
      }
    }
  });

  await t.test("cancel of a combined scan tells the scanner and ends the agent part at once", async () => {
    for (const status of ["running", "cancelling"] as const) {
      const f = cancellationFixture(withParts(status, { network: network("running"), agent: agent() }));
      assert.equal((await f.cancelScan({ scanId })).status, "cancelling");
      assert.equal(f.commands.length, 1);
      assert.equal(f.getScan()?.status, "cancelling");
      assert.equal(f.getScan()?.sub_scans?.network?.status, "running");
      assertAgentsCancelled(f.getScan());
    }
  });

  await t.test("a stop reapplies to progress of the same scan and leaves other outcomes alone", async () => {
    const progressed = { ...runningScan, hosts_completed: 1 };
    const cancel = cancellationFixture(runningScan, { replaceAfterPublish: progressed });
    assert.equal((await cancel.cancelScan({ scanId })).status, "cancelling");
    assert.deepEqual(cancel.getScan(), { ...progressed, status: "cancelling" });

    const force = cancellationFixture(runningScan, { replaceAfterPublish: progressed });
    assert.equal((await force.forceStopScan({ scanId })).status, "cancelled");
    assert.equal(force.getScan()?.hosts_completed, 1);

    for (const status of ["completed", "cancelled", "failed"] as const) {
      const ended = { ...runningScan, status, end_time: "2026-11-25T01:00:00Z" };
      for (const action of ["cancelScan", "forceStopScan"] as const) {
        const f = cancellationFixture(runningScan, { replaceAfterPublish: ended });
        assert.equal((await f[action]({ scanId })).status, status);
        assert.deepEqual(f.getScan(), ended);
      }
    }
  });

  await t.test("a stop never touches a scan that took over the slot", async () => {
    const cancel = cancellationFixture(runningScan, { replaceAfterPublish: replacement });
    assert.deepEqual(await cancel.cancelScan({ scanId }), awaitingWorker);
    assert.deepEqual(cancel.getScan(), replacement);

    for (const action of ["cancelScan", "forceStopScan"] as const) {
      const f = cancellationFixture(withParts("running", { agent: agent() }), {
        contention: (_, attempt) => attempt === 1 ? replacement : null,
      });
      assert.equal((await f[action]({ scanId })).success, false);
      assert.deepEqual(f.getScan(), replacement);
      assert.equal(f.attempts(), 1);
    }

    const stale = cancellationFixture(runningScan);
    assert.equal((await stale.forceStopScan({ scanId: "formerly-current" })).success, false);
    assert.deepEqual(stale.commands, []);
    assert.deepEqual(stale.getScan(), runningScan);
  });

  await t.test("a lost race is retried, endless contention is an error without a write", async () => {
    const start = withParts("running", { agent: agent() });
    const bump = (scan: ScanResult) => ({ ...scan, hosts_completed: scan.hosts_completed + 1 });
    for (const action of ["cancelScan", "forceStopScan"] as const) {
      const f = cancellationFixture(start, { contention: (scan, attempt) => attempt < 8 ? bump(scan) : null });
      assert.equal((await f[action]({ scanId })).status, "cancelled");
      assert.equal(f.getScan()?.hosts_completed, 7);

      const endless = cancellationFixture(start, { contention: bump });
      assert.equal((await endless[action]({ scanId })).success, false);
      assert.equal(endless.attempts(), 8);
      assert.equal(endless.getScan()?.status, "running");
    }
  });

  await t.test("store and broker errors are reported without leaking connection details", async (testContext) => {
    const log = testContext.mock.method(console, "error", () => undefined);
    const secret = "synthetic-private-credential";
    const loadError = new Error(`redis://user:${secret}@store.example.invalid`);
    const publishError = new Error(`amqp://user:${secret}@broker.example.invalid`);

    const before = cancellationFixture(pendingScan, { loadError });
    const notSent = await before.cancelScan({ scanId });
    assert.deepEqual(notSent, {
      success: false,
      message: "Could not read the current scan. No cancellation request was sent.",
    });
    assert.deepEqual(before.commands, []);

    const during = cancellationFixture(pendingScan, { publishError });
    const unconfirmed = await during.cancelScan({ scanId });
    assert.deepEqual(unconfirmed, {
      success: false,
      message: "Could not confirm whether the cancellation request was sent.",
    });
    assert.deepEqual(during.getScan(), pendingScan);

    const after = cancellationFixture(runningScan, { writeError: loadError });
    const requested = await after.cancelScan({ scanId });
    assert.deepEqual(requested, awaitingWorker);
    assert.equal(after.commands.length, 1);

    const unsaved = await cancellationFixture(withParts("running", { agent: agent() }), { writeError: loadError })
      .cancelScan({ scanId });
    assert.equal(unsaved.success, false);

    const loggedValues = log.mock.calls.flatMap((call) => call.arguments.map(String));
    const output = JSON.stringify({ notSent, unconfirmed, requested, unsaved, loggedValues });
    assert.equal(output.includes(secret), false);
  });

  await t.test("a missing ID and missing scan produce no request", async () => {
    const { cancelScan, forceStopScan, commands } = cancellationFixture(null);
    assert.deepEqual(await cancelScan(), { success: false, message: "No scan to stop" });
    assert.equal((await forceStopScan()).status, "idle");
    assert.deepEqual(commands, []);
  });

  await t.test("force stop settles everything as cancelled in every unfinished state", async () => {
    for (const status of ["pending", "running", "cancelling"] as const) {
      for (const networkStatus of ["pending", "running"] as const) {
        const f = cancellationFixture(withParts(status, { network: network(networkStatus), agent: agent() }));
        const result = await f.forceStopScan();
        assert.equal(result.status, "cancelled");
        assert.equal(result.warning, undefined);
        assert.match(f.commands[0] ?? "", /"action":"force_cancel","scan_id":"scan-1234-abcd"/);
        assert.equal(f.getScan()?.status, "cancelled");
        assert.equal(f.getScan()?.sub_scans?.network?.status, "cancelled");
        assertAgentsCancelled(f.getScan());
      }
      const alone = cancellationFixture(withParts(status, { agent: agent() }), { publishError: new Error("down") });
      const result = await alone.forceStopScan({ scanId });
      assert.equal(result.status, "cancelled");
      assert.equal(result.warning, undefined);
      assert.deepEqual(alone.commands, []);
      assertAgentsCancelled(alone.getScan());
    }
  });

  await t.test("force stop frees the dashboard when the broker is down or hangs, and says what is unknown", async () => {
    for (const status of ["pending", "running", "cancelling"] as const) {
      for (const options of [{ publishError: new Error("inert broker failure") }, { publishHangs: true }]) {
        const f = cancellationFixture(withParts(status, { network: network("running"), agent: agent() }), options);
        const result = await f.forceStopScan({ scanId });
        assert.equal(result.status, "cancelled");
        assert.match(result.warning ?? "", /could not be told to stop/);
        assert.equal(result.message, result.warning);
        assert.equal(f.getScan()?.status, "cancelled");
        assertAgentsCancelled(f.getScan());
      }
    }
  });

  await t.test("a finished scan is left alone", async () => {
    const terminal: ScanResult = { ...runningScan, status: "failed", end_time: "2026-11-25T01:00:00Z" };
    for (const action of ["cancelScan", "forceStopScan"] as const) {
      const f = cancellationFixture(terminal);
      assert.equal((await f[action]({ scanId })).status, "failed");
      assert.deepEqual(f.commands, []);
      assert.deepEqual(f.getScan(), terminal);
    }
  });
});
