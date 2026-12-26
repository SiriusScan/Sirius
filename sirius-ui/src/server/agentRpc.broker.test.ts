import assert from "node:assert/strict";
import test from "node:test";
import amqp, { type Connection } from "amqplib";

const url = process.env.SIRIUS_TEST_RABBITMQ_URL;
const PAIRS = 150;
const QUEUE_OPTIONS = { durable: false, autoDelete: false, exclusive: false };

async function queueExists(connection: Connection, queue: string): Promise<boolean> {
  const channel = await connection.createChannel();
  channel.on("error", () => undefined);
  try {
    await channel.checkQueue(queue);
    await channel.close();
    return true;
  } catch (error) {
    // 404: no such queue. 405: another connection still holds it.
    return (error as { code?: number }).code !== 404;
  }
}

async function assertQueuesDisappear(connection: Connection, queues: string[]) {
  let left = queues;
  for (let attempt = 0; attempt < 50 && left.length > 0; attempt++) {
    const remaining: string[] = [];
    for (const queue of left) {
      if (await queueExists(connection, queue)) remaining.push(queue);
    }
    left = remaining;
    if (left.length > 0) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(left, []);
}

test("two users at once each get their own replies", { skip: !url && "SIRIUS_TEST_RABBITMQ_URL is not set" }, async (t) => {
  assert.ok(url);
  delete process.env.SIRIUS_API_KEY_FILE;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "agent-rpc-broker-test";
  process.env.RABBITMQ_URL = url;
  const [{ requestAgent, requestPrivateReply }, { deleteQueue }] = await Promise.all([
    import("./agentRpc"),
    import("./api/routers/queue"),
  ]);

  const connection = await amqp.connect(url);
  t.after(() => connection.close());

  await t.test("a request nobody takes times out and is not delivered later", async () => {
    await assert.rejects(requestAgent({ command: "stale" }, { timeoutMs: 1_000 }), { kind: "timeout" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const channel = await connection.createChannel();
    assert.equal(await channel.get("agent_commands"), false);
    await channel.close();
  });

  await t.test(`${PAIRS} pairs of agent commands`, async () => {
    const server = await connection.createChannel();
    await server.assertQueue("agent_commands", QUEUE_OPTIONS);
    const replyQueues: string[] = [];
    await server.consume(
      "agent_commands",
      (msg) => {
        if (!msg) return;
        const request = JSON.parse(msg.content.toString()) as Record<string, string>;
        const replyQueue = String(request.responseQueue);
        replyQueues.push(replyQueue);
        setTimeout(() => {
          const reply = { correlationId: request.correlationId, response: { command: request.command } };
          server.sendToQueue(replyQueue, Buffer.from(JSON.stringify(reply)));
        }, Math.random() * 40);
      },
      { noAck: true }
    );

    const swapped: string[] = [];
    const run = async (user: string, index: number) => {
      const command = `${user}-${index}`;
      const reply = await requestAgent<{ command: string }>({ command, userId: user });
      if (reply.command !== command) swapped.push(`${command} got ${reply.command}`);
    };
    for (let index = 0; index < PAIRS; index++) {
      await Promise.all([run("alice", index), run("bob", index)]);
    }
    assert.deepEqual(swapped, []);
    assert.equal(new Set(replyQueues).size, PAIRS * 2);
    await assertQueuesDisappear(connection, replyQueues);
    await server.close();
  });

  await t.test("an engine that declares the reply queue can answer, and a late one is cleaned up", async () => {
    const engine = await connection.createChannel();
    await engine.assertQueue("terminal", QUEUE_OPTIONS);
    let delay = 0;
    let replied: () => void = () => undefined;
    await engine.consume(
      "terminal",
      (msg) => {
        if (!msg) return;
        const { command, responseQueue } = JSON.parse(msg.content.toString()) as Record<string, string>;
        setTimeout(() => {
          void engine.assertQueue(String(responseQueue), QUEUE_OPTIONS).then(() => {
            engine.sendToQueue(String(responseQueue), Buffer.from(`ran ${command}`));
            replied();
          });
        }, delay);
      },
      { noAck: true }
    );
    const ask = (command: string, timeoutMs: number) =>
      requestPrivateReply({
        requestQueue: "terminal",
        message: JSON.stringify({ command, responseQueue: `terminal_response.${command}` }),
        replyQueue: `terminal_response.${command}`,
        replyQueueOptions: QUEUE_OPTIONS,
        timeoutMs,
        readReply: (body) => ({ value: body }),
      });

    assert.equal(await ask("quick", 10_000), "ran quick");
    await assertQueuesDisappear(connection, ["terminal_response.quick"]);

    delay = 2_000;
    const late = new Promise<void>((resolve) => (replied = resolve));
    await assert.rejects(ask("late", 1_000), { kind: "timeout" });
    await late;
    assert.equal(await queueExists(connection, "terminal_response.late"), true);
    await deleteQueue("terminal_response.late");
    assert.equal(await queueExists(connection, "terminal_response.late"), false);
    await engine.close();
  });
});
