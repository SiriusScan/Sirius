import assert from "node:assert/strict";
import test from "node:test";
import { readAgentList } from "./agentList";
import { createTimeoutMonitor } from "./queueTimeouts";
import { QueueNameSchema } from "./browserQueues";

test("browser queue messages cannot bypass agent or scan controls", () => {
  for (const queue of ["scan", "scan_control", "agent_commands", "agent_response", "agent_response.rpc.example"]) {
    assert.equal(QueueNameSchema.safeParse(queue).success, false, queue);
  }
});

test("zero agents skip the legacy queue", { timeout: 2000 }, async () => {
  const fail = () => assert.fail("unexpected queue call");
  assert.deepEqual(await readAgentList(null, fail), []);
  assert.deepEqual(await readAgentList("[]", fail), []);
  assert.deepEqual(await readAgentList('["a"]', fail), ["a"]);
});

test("legacy responses have a two-second wait and errors remain visible", async () => {
  assert.deepEqual(await readAgentList("{}", async (timeoutMs) => {
    assert.equal(timeoutMs, 2000);
    return ["b"];
  }), ["b"]);
  await assert.rejects(readAgentList("malformed", async () => [null]));
});

test("alert once at three timeouts per queue in a rolling minute", () => {
  const repeated = createTimeoutMonitor();
  assert.equal(repeated("a", 0), false);
  assert.equal(repeated("a", 1), false);
  assert.equal(repeated("b", 2), false);
  assert.equal(repeated("a", 3), true);
  assert.equal(repeated("a", 4), false);
  assert.equal(repeated("a", 60004), false);
});
