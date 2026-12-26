import { EventEmitter } from "node:events";

type Consumer = (msg: { content: Buffer } | null) => void;

interface Published {
  queue: string;
  body: Record<string, unknown>;
  options: { expiration?: number } | undefined;
}

/** One in-memory connection that records what a request does to the broker. */
export class FakeBroker extends EventEmitter {
  calls: string[] = [];
  declared = new Map<string, Record<string, unknown>>();
  published: Published[] = [];
  channels: EventEmitter[] = [];
  consumer: Consumer | undefined;
  onPublish: (message: Published) => void = () => undefined;
  closed = false;

  createChannel() {
    const channel = Object.assign(new EventEmitter(), {
      assertQueue: (queue: string, options: Record<string, unknown>) => {
        this.calls.push(`assert ${queue}`);
        this.declared.set(queue, options);
        return Promise.resolve({ queue });
      },
      consume: (queue: string, consumer: Consumer) => {
        this.calls.push(`consume ${queue}`);
        this.consumer = consumer;
        return Promise.resolve({ consumerTag: "tag" });
      },
      sendToQueue: (
        queue: string,
        content: Buffer,
        options: Published["options"]
      ) => {
        this.calls.push(`publish ${queue}`);
        const message = {
          queue,
          body: JSON.parse(content.toString()) as Record<string, unknown>,
          options,
        };
        this.published.push(message);
        setImmediate(() => this.onPublish(message));
        return true;
      },
      deleteQueue: (queue: string) => {
        this.calls.push(`delete ${queue}`);
        return Promise.resolve({ messageCount: 0 });
      },
    });
    this.channels.push(channel);
    return Promise.resolve(channel);
  }

  close() {
    this.closed = true;
    this.emit("close");
    return Promise.resolve();
  }

  deliver(body: string | null) {
    this.consumer?.(body === null ? null : { content: Buffer.from(body) });
  }

  /** Replies to a private agent request the way the agent server does. */
  replyTo(message: Published, response: unknown) {
    this.deliver(
      JSON.stringify({ correlationId: message.body.correlationId, response })
    );
  }
}

export const settle = () => new Promise((resolve) => setImmediate(resolve));
