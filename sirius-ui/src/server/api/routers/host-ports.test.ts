import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { Session } from "next-auth";
import { communityPrincipal } from "~/contracts/capabilities";

test("host router includes ports and service metadata in getEnvironmentSummary and getAllHosts", async (t) => {
  const tempDir = mkdtempSync(join(tmpdir(), "sirius-host-test-"));
  const keyFile = join(tempDir, "api-key");
  writeFileSync(keyFile, "offline-test-api-key", "utf8");
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  process.env.SIRIUS_API_KEY_FILE = keyFile;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-host-test";

  const [{ createTRPCRouter }, { hostRouter, mapHostPorts }, { apiClient }] =
    await Promise.all([
      import("../trpc"),
      import("./host"),
      import("../shared/apiClient"),
    ]);

  const router = createTRPCRouter({ host: hostRouter });
  const session: Session = {
    expires: "2099-01-01T00:00:00Z",
    user: { id: "1" },
  };
  const principal = communityPrincipal;
  const prisma = {} as unknown as PrismaClient;

  const originalGet = apiClient.get.bind(apiClient);
  t.after(() => {
    apiClient.get = originalGet;
  });

  const samplePort = {
    number: 443,
    protocol: "tcp",
    state: "open",
    service_name: "https",
    service_product: "nginx",
    service_version: "1.24.0",
    service_extrainfo: "Ubuntu",
  };

  const dnsPorts = [
    { number: 53, protocol: "tcp", state: "open" },
    { number: 53, protocol: "udp", state: "open" },
  ];

  assert.deepEqual(mapHostPorts([samplePort]), [samplePort]);
  assert.deepEqual(mapHostPorts(undefined), []);

  apiClient.get = (async (url: string) => {
    if (url === "host/") {
      return {
        status: 200,
        data: [
          {
            hid: "host-1",
            ip: "10.0.0.10",
            hostname: "web-01",
            os: "Linux",
            osversion: "22.04",
            asset_type: "server",
            tags: ["prod"],
            vulnerabilities: [],
            ports: [samplePort],
            services: [],
          },
          {
            hid: "host-2",
            ip: "10.0.0.11",
            hostname: "db-01",
            os: "Linux",
            osversion: "22.04",
            asset_type: "server",
            tags: [],
            vulnerabilities: [],
            ports: undefined,
            services: [],
          },
          {
            hid: "host-3",
            ip: "2001:db8::10",
            hostname: "dns-01",
            os: "Linux",
            osversion: "22.04",
            asset_type: "server",
            tags: [],
            vulnerabilities: [],
            ports: dnsPorts,
            services: [],
          },
          // Not concrete addresses, so not listed as hosts.
          { hid: "network", ip: "10.0.0.0/24", vulnerabilities: [], ports: [] },
          { hid: "network-6", ip: "2001:db8::/64", vulnerabilities: [], ports: [] },
        ],
      };
    }
    return {
      status: 200,
      data: {
        vulnerabilityCount: 0,
        totalRiskScore: 0,
        averageRiskScore: 0,
        hostSeverityCounts: {
          critical: 0,
          high: 0,
          medium: 0,
          low: 0,
          informational: 0,
        },
      },
    };
  }) as typeof apiClient.get;

  const caller = router.createCaller({ session, principal, prisma });

  const summary = await caller.host.getEnvironmentSummary();
  assert.equal(summary.length, 3);
  assert.deepEqual(summary[0]?.ports, [samplePort]);
  assert.deepEqual(summary[1]?.ports, []);
  assert.equal(summary[2]?.ip, "2001:db8::10");
  assert.deepEqual(summary[2]?.ports, dnsPorts);

  const allHosts = await caller.host.getAllHosts();
  assert.equal(allHosts.length, 3);
  assert.deepEqual(allHosts[0]?.ports, [samplePort]);
  assert.deepEqual(allHosts[1]?.ports, []);
  assert.equal(allHosts[2]?.ip, "2001:db8::10");
  assert.deepEqual(allHosts[2]?.ports, dnsPorts);

  const hostList = await caller.host.getHostList();
  assert.deepEqual(hostList.map(({ ip }) => ip), ["10.0.0.10", "10.0.0.11", "2001:db8::10"]);

  // A failed request is an error, not an environment with zero hosts.
  apiClient.get = (async () => {
    throw new Error("offline");
  }) as typeof apiClient.get;
  await assert.rejects(caller.host.getAllHosts(), /Unable to load hosts/);
});
