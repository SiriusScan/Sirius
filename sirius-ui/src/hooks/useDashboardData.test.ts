import assert from "node:assert/strict";
import test from "node:test";
import { createTRPCProxyClient } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "~/server/api/root";
import { createHttpTransport } from "~/utils/api";
import { metricOptions } from "./useDashboardData";

test("dashboard hosts load independently of slow counts", { timeout: 2000 }, async () => {
  const paths: string[] = [];
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const client = createTRPCProxyClient<AppRouter>({
    transformer: superjson,
    links: [createHttpTransport(async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      const hosts = path === "/api/trpc/host.getAllHosts";
      if (!hosts) await pending;
      const data = hosts ? [{ hid: "fixture" }] : { counts: { total: 1 } };
      return new Response(JSON.stringify({ result: { data: superjson.serialize(data) } }));
    })],
  });

  const counts = client.vulnerability.getAllVulnerabilities.query(undefined, metricOptions.trpc);
  try {
    const hosts = await client.host.getAllHosts.query(undefined, metricOptions.trpc);
    assert.equal(hosts.length, 1);
    assert.deepEqual(paths.sort(), [
      "/api/trpc/host.getAllHosts",
      "/api/trpc/vulnerability.getAllVulnerabilities",
    ]);
  } finally {
    release();
  }
  assert.equal((await counts).counts.total, 1);
});
