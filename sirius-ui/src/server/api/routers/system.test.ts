import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import type { Session } from "next-auth";
import { communityPrincipal } from "~/contracts/capabilities";

test("system router handles degraded 503 health, container logs, and admin commands", async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), "sirius-system-test-"));
  const keyFile = join(tempDir, "api-key");
  writeFileSync(keyFile, "offline-test-api-key", "utf8");
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  process.env.SIRIUS_API_KEY_FILE = keyFile;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-system-test";

  const [{ createTRPCRouter }, { systemRouter }, { apiClient }] =
    await Promise.all([
      import("../trpc"),
      import("./system"),
      import("../shared/apiClient"),
    ]);

  const router = createTRPCRouter({ system: systemRouter });
  const session: Session = {
    expires: "2099-01-01T00:00:00Z",
    user: { id: "1" },
  };
  const principal = communityPrincipal;
  const prisma = {} as unknown as PrismaClient;

  const originalGet = apiClient.get.bind(apiClient);
  const originalPost = apiClient.post.bind(apiClient);

  t.after(() => {
    apiClient.get = originalGet;
    apiClient.post = originalPost;
  });

  await t.test("health accepts HTTP 503 degraded payloads via validateStatus", async () => {
    let seenValidateStatus: ((s: number) => boolean) | undefined;
    const degradedPayload = {
      status: "degraded",
      timestamp: "2026-12-12T00:00:00Z",
      service: "sirius-api",
      version: "1.0.0",
      overall: "degraded",
      services: {
        "sirius-api": { status: "up", timestamp: "2026-12-12T00:00:00Z" },
        "sirius-engine": { status: "down", timestamp: "2026-12-12T00:00:00Z" },
      },
    };

    apiClient.get = (async (url: string, config?: { validateStatus?: (s: number) => boolean }) => {
      assert.equal(url, "/api/v1/system/health");
      seenValidateStatus = config?.validateStatus;
      return { status: 503, data: degradedPayload };
    }) as typeof apiClient.get;

    const caller = router.createCaller({ session, principal, prisma });
    const result = await caller.system.health();

    assert.ok(seenValidateStatus, "expected validateStatus option");
    assert.equal(seenValidateStatus(200), true);
    assert.equal(seenValidateStatus(503), true);
    assert.equal(seenValidateStatus(500), false);
    assert.equal(seenValidateStatus(401), false);
    assert.deepEqual(result, degradedPayload);
  });

  await t.test("getContainerLogs proxies container and lines params and validates bounds", async () => {
    let seenUrl = "";
    let seenParams: Record<string, unknown> | undefined;
    const logsPayload = {
      timestamp: "2026-12-12T00:00:00Z",
      container: "sirius-api",
      lines: "10",
      logs: [
        {
          container: "sirius-api",
          timestamp: "2026-12-12T00:00:00Z",
          level: "INFO",
          message: "ready",
        },
      ],
      summary: { total_logs: 1, containers: ["sirius-api"] },
    };

    apiClient.get = (async (url: string, config?: { params?: Record<string, unknown> }) => {
      seenUrl = url;
      seenParams = config?.params;
      return { status: 200, data: logsPayload };
    }) as typeof apiClient.get;

    const caller = router.createCaller({ session, principal, prisma });
    const result = await caller.system.getContainerLogs({
      container: "sirius-api",
      lines: 10,
    });

    assert.equal(seenUrl, "/api/v1/system/logs");
    assert.deepEqual(seenParams, { container: "sirius-api", lines: 10 });
    assert.deepEqual(result, logsPayload);

    await assert.rejects(
      caller.system.getContainerLogs({ container: "", lines: 10 }),
      (err: unknown) => err instanceof TRPCError && err.code === "BAD_REQUEST",
    );
    await assert.rejects(
      caller.system.getContainerLogs({ container: "sirius-api", lines: 501 }),
      (err: unknown) => err instanceof TRPCError && err.code === "BAD_REQUEST",
    );
  });

  await t.test("adminCommand posts restart action through authenticated API client", async () => {
    let seenUrl = "";
    let seenBody: unknown;
    const responsePayload = {
      message: "Admin command sent successfully",
      request_id: "req_123",
      action: "restart",
      container: "sirius-engine",
      timestamp: "2026-12-12T00:00:00Z",
    };

    apiClient.post = (async (url: string, body?: unknown) => {
      seenUrl = url;
      seenBody = body;
      return { status: 200, data: responsePayload };
    }) as typeof apiClient.post;

    const caller = router.createCaller({ session, principal, prisma });
    const result = await caller.system.adminCommand({
      action: "restart",
      container_name: "sirius-engine",
    });

    assert.equal(seenUrl, "/api/v1/admin/command");
    assert.deepEqual(seenBody, {
      action: "restart",
      container_name: "sirius-engine",
    });
    assert.deepEqual(result, responsePayload);

    const unauthCaller = router.createCaller({
      session: null,
      principal: null,
      prisma,
    });
    await assert.rejects(
      unauthCaller.system.adminCommand({
        action: "restart",
        container_name: "sirius-engine",
      }),
      (err: unknown) => err instanceof TRPCError && err.code === "UNAUTHORIZED",
    );
  });
});
