import assert from "node:assert/strict";
import test from "node:test";
import amqp from "amqplib";
import { FakeBroker, settle } from "./fakeBroker.test-helper";

test("requestAgent uses a private reply queue and always cleans up", async (t) => {
  delete process.env.SIRIUS_API_KEY_FILE;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-agent-rpc-test";
  const { requestAgent } = await import("./agentRpc");

  const connect = t.mock.method(amqp, "connect");
  const useBroker = () => {
    const broker = new FakeBroker();
    connect.mock.mockImplementation((() =>
      Promise.resolve(broker)) as unknown as typeof amqp.connect);
    return broker;
  };

  await t.test("consumes before it publishes and returns only its own reply", async () => {
    const broker = useBroker();
    broker.onPublish = (message) => {
      broker.deliver(JSON.stringify({ correlationId: "other", response: "theirs" }));
      broker.deliver(JSON.stringify(["agent-of-someone-else"]));
      broker.deliver("null");
      broker.replyTo(message, "mine");
    };
    assert.equal(
      await requestAgent({ action: "list_agents", correlationId: "from-caller" }),
      "mine"
    );

    const [message] = broker.published;
    assert.ok(message);
    const id = String(message.body.correlationId);
    const replyQueue = `agent_response.rpc.${id}`;
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal(message.body.responseQueue, replyQueue);
    assert.equal(message.options?.expiration, 20_000);
    assert.deepEqual(broker.calls, [
      `assert ${replyQueue}`,
      `consume ${replyQueue}`,
      "assert agent_commands",
      "publish agent_commands",
    ]);
    assert.deepEqual(broker.declared.get(replyQueue), {
      exclusive: true,
      autoDelete: true,
      durable: false,
    });
    assert.deepEqual(broker.declared.get("agent_commands"), {
      durable: false,
      autoDelete: false,
      exclusive: false,
    });
    assert.equal(broker.closed, true);
  });

  const failures: [string, string, (broker: FakeBroker) => void][] = [
    ["the channel closes", "unavailable", (b) => b.channels[0]?.emit("close")],
    ["the channel fails", "unavailable", (b) => b.channels[0]?.emit("error", new Error("lost"))],
    ["the connection closes", "unavailable", (b) => b.emit("close")],
    ["the connection fails", "unavailable", (b) => b.emit("error", new Error("lost"))],
    ["the consumer is cancelled", "unavailable", (b) => b.deliver(null)],
    ["the reply is not JSON", "invalid_reply", (b) => b.deliver("{")],
    ["the reply has no response", "invalid_reply", (b) =>
      b.deliver(JSON.stringify({ correlationId: b.published[0]?.body.correlationId }))],
  ];
  for (const [name, kind, fail] of failures) {
    await t.test(`rejects at once and closes when ${name}`, async () => {
      const broker = useBroker();
      broker.onPublish = () => fail(broker);
      const started = Date.now();
      await assert.rejects(requestAgent({}), { name: "AgentRequestError", kind });
      assert.ok(Date.now() - started < 5_000);
      assert.equal(broker.closed, true);
      // Late errors still need a listener, or they would end the process.
      broker.emit("error", new Error("late"));
      broker.channels[0]?.emit("error", new Error("late"));
    });
  }

  await t.test("times out and closes", async () => {
    const broker = useBroker();
    await assert.rejects(requestAgent({}, { timeoutMs: 20 }), { kind: "timeout" });
    assert.equal(broker.closed, true);
    assert.equal(broker.published[0]?.options?.expiration, 20);
  });

  await t.test("a refused connection is unavailable and hides its address", async () => {
    connect.mock.mockImplementation(() =>
      Promise.reject(new Error("amqp://user:synthetic-secret@broker"))
    );
    await assert.rejects(requestAgent({}), (error: Error & { kind?: string }) => {
      assert.equal(error.kind, "unavailable");
      assert.equal(error.message.includes("synthetic-secret"), false);
      return true;
    });
  });

  await t.test("a connection that opens after the timeout is closed unused", async () => {
    const broker = new FakeBroker();
    let open: (value: unknown) => void = () => undefined;
    connect.mock.mockImplementation((() =>
      new Promise((resolve) => (open = resolve))) as unknown as typeof amqp.connect);
    await assert.rejects(requestAgent({}, { timeoutMs: 20 }), { kind: "timeout" });
    open(broker);
    await settle();
    assert.equal(broker.closed, true);
    assert.deepEqual(broker.published, []);
  });
});
