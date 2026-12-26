import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import amqp from "amqplib";
import { communityPrincipal } from "~/contracts/capabilities";
import { FakeBroker, settle } from "~/server/fakeBroker.test-helper";

test("terminal and agent requests read only their own replies", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sirius-agent-commands-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const keyFile = join(directory, "api-key");
  writeFileSync(keyFile, "synthetic-test-key");
  process.env.SIRIUS_API_KEY_FILE = keyFile;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-agent-commands-test";
  process.env.VALKEY_HOST = "127.0.0.1";

  const [{ createInnerTRPCContext, createTRPCRouter }, { terminalRouter }, { agentRouter }, { valkey }, { apiClient }] =
    await Promise.all([
      import("../trpc"),
      import("./terminal"),
      import("./agent"),
      import("~/server/valkey"),
      import("../shared/apiClient"),
    ]);
  valkey.disconnect();

  t.mock.method(console, "error", () => undefined);
  t.mock.method(apiClient, "get", () => Promise.resolve({ data: [] }));
  const stored = new Map<string, string>();
  t.mock.method(valkey, "get", (key: string) => Promise.resolve(stored.get(key) ?? null));
  const connect = t.mock.method(amqp, "connect");
  const useBroker = () => {
    const broker = new FakeBroker();
    connect.mock.mockImplementation((() =>
      Promise.resolve(broker)) as unknown as typeof amqp.connect);
    return broker;
  };

  const caller = createTRPCRouter({ terminal: terminalRouter, agent: agentRouter }).createCaller(
    createInnerTRPCContext({
      session: { expires: "2099-01-01T00:00:00Z", user: { id: "test-user" } },
      principal: communityPrincipal,
    })
  );
  const completed = (output: string) => JSON.stringify({ status: "completed", output });
  const agentId = "host:with:colons";

  await t.test("agent output is read under the command ID the server returned", async () => {
    const broker = useBroker();
    broker.onPublish = (message) => {
      stored.set(`cmd:response:${agentId}:${agentId}:from-server`, completed("mine"));
      broker.replyTo(message, { success: true, commandId: `${agentId}:from-server` });
    };
    const result = await caller.terminal.executeCommand({
      command: "whoami",
      target: { type: "agent", id: agentId },
    });
    assert.deepEqual(result, { success: true, output: "mine" });
  });

  await t.test("without a command ID it falls back to agent and timestamp", async () => {
    const broker = useBroker();
    broker.onPublish = (message) => {
      const timestamp = String(message.body.timestamp);
      stored.set(`cmd:response:${agentId}:${agentId}:${timestamp}`, completed("older server"));
      broker.replyTo(message, { success: true });
    };
    const result = await caller.terminal.executeCommand({
      command: "whoami",
      target: { type: "agent", id: agentId },
    });
    assert.deepEqual(result, { success: true, output: "older server" });
  });

  await t.test("an agent target needs an ID and a refusal gives its reason", async () => {
    const broker = useBroker();
    await assert.rejects(
      caller.terminal.executeCommand({ command: "whoami", target: { type: "agent" } }),
      { code: "BAD_REQUEST" }
    );
    assert.deepEqual(broker.published, []);

    broker.onPublish = (message) =>
      broker.replyTo(message, { success: false, error: "Agent a1 not connected" });
    await assert.rejects(
      caller.terminal.executeCommand({ command: "whoami", target: { type: "agent", id: "a1" } }),
      { message: "The command was not run: Agent a1 not connected" }
    );
  });

  await t.test("engine commands use their own queue and delete it", async () => {
    const broker = useBroker();
    broker.onPublish = () => broker.deliver("engine output");
    const result = await caller.terminal.executeCommand({
      command: "Get-Date",
      target: { type: "engine" },
    });
    assert.deepEqual(result, { success: true, output: "engine output" });
    const queue = String(broker.published[0]?.body.responseQueue);
    assert.match(queue, /^terminal_response\.[0-9a-f-]{36}$/);
    assert.deepEqual(broker.declared.get(queue), {
      durable: false,
      autoDelete: false,
      exclusive: false,
    });
    await settle();
    assert.ok(broker.calls.includes(`delete ${queue}`));
    assert.equal(broker.closed, true);
  });

  await t.test("a reply queue re-created after the caller gave up is deleted again", async (t) => {
    const broker = useBroker();
    const published = new Promise<void>((resolve) => (broker.onPublish = () => resolve()));
    // The installed Node 18 types do not know mock.timers.
    const { timers } = t.mock as unknown as {
      timers: { enable(options: { apis: string[] }): void; tick(ms: number): void };
    };
    timers.enable({ apis: ["setTimeout"] });
    const pending = assert.rejects(
      caller.terminal.executeCommand({ command: "Start-Sleep 60", target: { type: "engine" } }),
      { message: "Command timed out" }
    );
    await published;
    timers.tick(30_000);
    await pending;
    await settle();
    const deletion = `delete ${String(broker.published[0]?.body.responseQueue)}`;
    const count = () => broker.calls.filter((call) => call === deletion).length;
    assert.equal(count(), 1);
    timers.tick(60_000);
    await settle();
    assert.equal(count(), 2);
  });

  await t.test("agent queries never show a refusal as data", async () => {
    const broker = useBroker();
    broker.onPublish = (message) =>
      broker.replyTo(message, { success: false, error: "Unknown or empty command" });
    assert.deepEqual(await caller.agent.listAgentsWithHosts(), []);
    assert.deepEqual(await caller.agent.getTemplates(), []);
    const discovered = (await caller.agent.discoverTemplates()) as { templates: unknown[] };
    assert.deepEqual(discovered.templates, []);
  });

  await t.test("the agent list falls back to the agent server", async () => {
    stored.set("connected_agents", "{}");
    const broker = useBroker();
    broker.onPublish = (message) => broker.replyTo(message, ["a1", "a2"]);
    const agents = await caller.agent.listAgentsWithHosts();
    assert.deepEqual(agents.map((agent) => agent.id), ["a1", "a2"]);
  });
});
