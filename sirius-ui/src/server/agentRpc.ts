import { randomUUID } from "node:crypto";
import { createTimeoutMonitor } from "./api/shared/queueTimeouts";
import amqp, { type Channel, type Connection, type Options } from "amqplib";
import { QUEUE_OPTIONS, RABBITMQ_URL } from "~/server/api/routers/queue";

const AGENT_COMMAND_QUEUE = "agent_commands";
const repeatedTimeout = createTimeoutMonitor();
const AGENT_REPLY_TIMEOUT_MS = 35_000;
// A request nobody took must not run after the user was told it failed.
const REQUEST_EXPIRATION_MS = 20_000;

export class AgentRequestError extends Error {
  kind: "timeout" | "unavailable" | "invalid_reply";

  constructor(kind: AgentRequestError["kind"], message: string) {
    super(message);
    this.name = "AgentRequestError";
    this.kind = kind;
  }
}

const unavailable = () =>
  new AgentRequestError(
    "unavailable",
    "Lost or could not open the connection to RabbitMQ. Check that it is running, then try again."
  );

interface PrivateReplyRequest<T> {
  requestQueue: string;
  message: string;
  replyQueue: string;
  replyQueueOptions: Options.AssertQueue;
  timeoutMs: number;
  /** Returns undefined for a message that is not the awaited reply. Throws to reject. */
  readReply: (body: string) => { value: T } | undefined;
}

/** Publishes one request and waits for its reply on a queue only this call reads. */
export async function requestPrivateReply<T>(
  request: PrivateReplyRequest<T>
): Promise<T> {
  let connection: Connection | undefined;
  let finished = false;
  let timer: NodeJS.Timeout | undefined;

  try {
    return await new Promise<T>((resolve, reject) => {
      const onLost = () => reject(unavailable());

      timer = setTimeout(
        () => {
          if (repeatedTimeout(request.requestQueue)) {
            console.error("[Queue] Repeated QueueResponseTimeoutError", {
              queue: request.requestQueue, threshold: 3, windowMs: 60000,
            });
          }
          reject(
            new AgentRequestError(
              "timeout",
              "No reply arrived in time. The command may still be running."
            )
          );
        },
        request.timeoutMs
      );

      const send = async () => {
        const opened = await amqp.connect(RABBITMQ_URL, {
          timeout: request.timeoutMs,
        });
        // These listeners stay attached: an "error" event nobody listens to
        // would end the server process.
        opened.on("error", onLost);
        opened.on("close", onLost);
        if (finished) {
          await closeConnection(opened);
          return;
        }
        connection = opened;

        const channel = await openChannel(opened, onLost);
        await channel.assertQueue(request.replyQueue, request.replyQueueOptions);
        await channel.consume(
          request.replyQueue,
          (msg) => {
            // The broker sends null when it cancels the consumer.
            if (!msg) return onLost();
            try {
              const reply = request.readReply(msg.content.toString());
              if (reply) resolve(reply.value);
            } catch (error) {
              reject(error);
            }
          },
          { noAck: true }
        );
        await channel.assertQueue(request.requestQueue, QUEUE_OPTIONS);
        if (finished) return;
        channel.sendToQueue(request.requestQueue, Buffer.from(request.message), {
          expiration: Math.min(REQUEST_EXPIRATION_MS, request.timeoutMs),
        });
      };

      send().catch(onLost);
    });
  } finally {
    finished = true;
    clearTimeout(timer);
    // Not awaited, so that a broker that stopped answering cannot hold up the caller.
    if (connection) void cleanUp(connection, request);
  }
}

async function openChannel(
  connection: Connection,
  onLost: () => void
): Promise<Channel> {
  const channel = await connection.createChannel();
  channel.on("error", onLost);
  channel.on("close", onLost);
  return channel;
}

async function closeConnection(connection: Connection): Promise<void> {
  try {
    await connection.close();
  } catch {
    /* already closed */
  }
}

async function cleanUp(
  connection: Connection,
  request: Pick<PrivateReplyRequest<unknown>, "replyQueue" | "replyQueueOptions">
): Promise<void> {
  try {
    // The broker deletes an exclusive queue itself when its connection closes.
    if (!request.replyQueueOptions.exclusive) {
      // A new channel, because an error may have closed the first one.
      const channel = await openChannel(connection, () => undefined);
      await channel.deleteQueue(request.replyQueue);
    }
  } catch {
    console.warn("[RPC] Could not delete a reply queue");
  } finally {
    await closeConnection(connection);
  }
}

/** Sends one message to agent_commands and returns the reply addressed to it. */
export async function requestAgent<T = unknown>(
  message: Record<string, unknown>,
  options?: { timeoutMs?: number }
): Promise<T> {
  const correlationId = randomUUID();
  const replyQueue = `agent_response.rpc.${correlationId}`;

  return requestPrivateReply<T>({
    requestQueue: AGENT_COMMAND_QUEUE,
    message: JSON.stringify({
      ...message,
      responseQueue: replyQueue,
      correlationId,
    }),
    replyQueue,
    replyQueueOptions: { exclusive: true, autoDelete: true, durable: false },
    timeoutMs: options?.timeoutMs ?? AGENT_REPLY_TIMEOUT_MS,
    readReply: (body) => {
      let envelope: { correlationId?: unknown; response?: unknown } | null;
      try {
        envelope = JSON.parse(body) as typeof envelope;
      } catch {
        throw invalidReply();
      }
      if (envelope?.correlationId !== correlationId) return undefined;
      if (envelope.response === undefined) throw invalidReply();
      return { value: envelope.response as T };
    },
  });
}

const invalidReply = () =>
  new AgentRequestError(
    "invalid_reply",
    "The agent server sent a reply that could not be read. Check that the UI and the agent server have matching versions."
  );
