import assert from "node:assert/strict";
import test from "node:test";

void test("module sync publishes the scan_control contract message", async (t) => {
  delete process.env.SIRIUS_API_KEY_FILE;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-scanner-modules-test";

  const [{ createInnerTRPCContext, createTRPCRouter }, { buildSyncModulesMessage, createSyncModulesProcedure }] =
    await Promise.all([import("../trpc"), import("./scanner-modules")]);

  const fixedNow = new Date("2026-12-01T10:00:00.123Z");
  const presentManifest = JSON.stringify({
    name: "fixture-modules",
    version: "1",
    commit: "abc",
    synced_at: "2026-12-01T09:00:00Z",
    modules: {},
  });

  function fixture(
    publishError?: Error,
    authenticated = true,
    manifest: string | null | Error = presentManifest,
  ) {
    const messages: string[] = [];
    const clock = { now: fixedNow };
    const state = { manifest, manifestReads: 0 };
    const router = createTRPCRouter({
      scanner: createTRPCRouter({
        syncModules: createSyncModulesProcedure({
          publishControl: (message) => {
            messages.push(message);
            return publishError ? Promise.reject(publishError) : Promise.resolve();
          },
          readManifest: () => {
            state.manifestReads += 1;
            return state.manifest instanceof Error
              ? Promise.reject(state.manifest)
              : Promise.resolve(state.manifest);
          },
          now: () => clock.now,
        }),
      }),
    });
    const caller = router.createCaller(createInnerTRPCContext(authenticated
      ? {
          session: { expires: "2099-01-01T00:00:00Z", user: { id: "test-user" } },
          principal: { subjectId: "test-user", displayName: null, capabilities: ["api.scan_control"] },
        }
      : { session: null }));
    return { syncModules: caller.scanner.syncModules, messages, clock, state };
  }

  await t.test("message shape", () => {
    assert.deepEqual(JSON.parse(buildSyncModulesMessage(fixedNow)), {
      action: "sync_modules",
      timestamp: "2026-12-01T10:00:00Z",
    });
  });

  await t.test("a successful publish reports the request", async () => {
    const { syncModules, messages } = fixture();
    const result = await syncModules();
    assert.equal(result.success, true);
    assert.equal(messages.length, 1);
    assert.deepEqual(JSON.parse(messages[0]!), {
      action: "sync_modules",
      timestamp: "2026-12-01T10:00:00Z",
    });
  });

  await t.test("a failed publish is reported without throwing", async () => {
    const { syncModules } = fixture(new Error("queue down"));
    const result = await syncModules();
    assert.equal(result.success, false);
    assert.match(result.message, /No sync was requested/);
  });

  await t.test("an engine without a module manifest is refused", async () => {
    for (const manifest of [null, "", "not json", "[]"]) {
      const { syncModules, messages } = fixture(undefined, true, manifest);
      await assert.rejects(
        () => syncModules(),
        (error: { code?: string; message?: string }) =>
          error.code === "PRECONDITION_FAILED" &&
          /does not report module channel status/.test(error.message ?? ""),
        String(manifest),
      );
      assert.equal(messages.length, 0);
    }
  });

  await t.test("a manifest with no modules still allows a sync", async () => {
    const { syncModules, messages } = fixture(undefined, true, '{"modules":{}}');
    assert.equal((await syncModules()).success, true);
    assert.equal(messages.length, 1);
  });

  await t.test("an unreadable manifest is reported without publishing", async () => {
    const { syncModules, messages } = fixture(undefined, true, new Error("valkey down"));
    const result = await syncModules();
    assert.equal(result.success, false);
    assert.equal(messages.length, 0);
  });

  await t.test("back-to-back requests always re-check the manifest and publish to scan_control", async () => {
    const { syncModules, messages, clock, state } = fixture();
    const first = await syncModules();
    clock.now = new Date(fixedNow.getTime() + 1_000);
    const second = await syncModules();
    assert.equal(first.success, true);
    assert.equal(second.success, true);
    assert.notEqual(second.requestedAt, first.requestedAt);
    assert.equal(state.manifestReads, 2);
    assert.equal(messages.length, 2);

    // If the manifest disappears before a subsequent request, it is refused rather than cached.
    state.manifest = null;
    clock.now = new Date(fixedNow.getTime() + 2_000);
    await assert.rejects(
      () => syncModules(),
      (error: { code?: string }) => error.code === "PRECONDITION_FAILED",
    );
    assert.equal(state.manifestReads, 3);
    assert.equal(messages.length, 2);
  });

  await t.test("an unauthenticated caller cannot request a sync", async () => {
    const { syncModules, messages } = fixture(undefined, false);
    await assert.rejects(() => syncModules(), /UNAUTHORIZED/);
    assert.equal(messages.length, 0);
  });
});
