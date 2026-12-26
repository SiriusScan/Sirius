/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
import amqp, { type Connection, type Channel } from "amqplib";

export const RABBITMQ_URL =
  process.env.RABBITMQ_URL || "amqp://guest:guest@sirius-rabbitmq:5672/";

export const QUEUE_OPTIONS = {
  durable: false,
  autoDelete: false,
  exclusive: false,
} as const;

export async function handleSendMsg(
  queue: string,
  message: string
): Promise<void> {
  const connection: Connection = await amqp.connect(RABBITMQ_URL);
  // Without a listener an "error" event would end the server process. A lost
  // connection or channel also rejects the calls below.
  connection.on("error", () => undefined);
  let channel: Channel | null = null;

  try {
    channel = await connection.createChannel();
    channel.on("error", () => undefined);

    await channel.assertQueue(queue, QUEUE_OPTIONS);
    channel.sendToQueue(queue, Buffer.from(message));
  } finally {
    try {
      if (channel) await channel.close();
    } catch { /* channel may already be closed */ }
    try {
      await connection.close();
    } catch { /* connection may already be closed */ }
  }
}

export async function deleteQueue(queue: string): Promise<void> {
  const connection = await amqp.connect(RABBITMQ_URL);
  connection.on("error", () => undefined);
  try {
    const channel = await connection.createChannel();
    channel.on("error", () => undefined);
    await channel.deleteQueue(queue);
  } finally {
    await connection.close().catch(() => undefined);
  }
}
