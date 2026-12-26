import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { Session } from "next-auth";
import { communityPrincipal } from "~/contracts/capabilities";

test("agentTemplates.testTemplate posts camelCase agentId payload", async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), "sirius-agent-tpl-test-"));
  const keyFile = join(tempDir, "api-key");
  writeFileSync(keyFile, "offline-test-api-key", "utf8");
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  process.env.SIRIUS_API_KEY_FILE = keyFile;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-agent-templates-test";

  const [{ createTRPCRouter }, { agentTemplatesRouter }] = await Promise.all([
    import("../trpc"),
    import("./agent-templates"),
  ]);

  const router = createTRPCRouter({ agentTemplates: agentTemplatesRouter });
  const session: Session = {
    expires: "2099-01-01T00:00:00Z",
    user: { id: "1" },
  };
  const principal = communityPrincipal;
  const prisma = {} as unknown as PrismaClient;

  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  let seenUrl = "";
  let seenBody = "";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seenUrl = typeof input === "string" ? input : input.toString();
    seenBody = typeof init?.body === "string" ? init.body : "";
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const caller = router.createCaller({ session, principal, prisma });
  await caller.agentTemplates.testTemplate({
    templateId: "tpl-1",
    agentId: "agent-42",
  });

  assert.match(seenUrl, /\/api\/agent-templates\/tpl-1\/test$/);
  assert.deepEqual(JSON.parse(seenBody), { agentId: "agent-42" });
});
