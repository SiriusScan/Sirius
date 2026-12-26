import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { TRPCError } from "@trpc/server";
import {
  AgentRequestError,
  requestAgent,
  requestPrivateReply,
} from "~/server/agentRpc";
import { deleteQueue, QUEUE_OPTIONS } from "./queue";
import { valkey } from "~/server/valkey";

// Define target types
const TargetType = z.enum(["engine", "agent"]);
type TargetType = z.infer<typeof TargetType>;

// Define queue names
const ENGINE_COMMAND_QUEUE = "terminal";
const ENGINE_REPLY_TIMEOUT_MS = 30_000;
// app-terminal declares the reply queue again before it replies, so a reply to
// an abandoned request leaves a queue behind. Delete it again at these times.
const LATE_REPLY_CLEANUP_MS = [60_000, 10 * 60_000, 60 * 60_000];

// ── Command History persistence (Valkey) ──────────────────────────────────────
const HISTORY_KEY_PREFIX = "terminal:history:";
const HISTORY_MAX_ENTRIES = 500;

/** Zod schema matching CommandHistoryEntry for validation */
const CommandHistoryEntrySchema = z.object({
  id: z.string(),
  timestamp: z.string(), // ISO string, converted to Date on the client
  command: z.string(),
  target: z.object({
    type: TargetType,
    id: z.string().optional(),
    name: z.string().optional(),
  }),
  output: z.string(),
  success: z.boolean(),
  durationMs: z.number().optional(),
  multiExec: z
    .object({
      agentCount: z.number(),
      succeeded: z.number(),
      failed: z.number(),
      cancelled: z.number(),
      results: z.array(
        z.object({
          agentId: z.string(),
          agentName: z.string().optional(),
          output: z.string(),
          success: z.boolean(),
        })
      ),
    })
    .optional(),
});

async function runEngineCommand(
  command: string,
  userId: string
): Promise<string> {
  const replyQueue = `terminal_response.${randomUUID()}`;
  try {
    return await requestPrivateReply({
      requestQueue: ENGINE_COMMAND_QUEUE,
      message: JSON.stringify({
        command,
        userId,
        timestamp: new Date().toISOString(),
        responseQueue: replyQueue,
      }),
      replyQueue,
      // app-terminal declares the queue with these options too; any
      // difference would make its declaration, and so its reply, fail.
      replyQueueOptions: QUEUE_OPTIONS,
      timeoutMs: ENGINE_REPLY_TIMEOUT_MS,
      readReply: (body) => ({ value: body }),
    });
  } catch (error) {
    for (const delay of LATE_REPLY_CLEANUP_MS) {
      setTimeout(() => {
        deleteQueue(replyQueue).catch(() =>
          console.warn("[Terminal] Could not delete a late reply queue")
        );
      }, delay).unref();
    }
    throw error;
  }
}

/** The agent server's acknowledgement; older servers do not send commandId. */
interface AgentCommandAck {
  success?: boolean;
  error?: string;
  commandId?: string;
}

/** Sends a command to an agent and returns the ID its output is stored under. */
async function sendAgentCommand(
  command: string,
  userId: string,
  agentId: string
): Promise<string> {
  const timestamp = new Date().toISOString();
  const ack = await requestAgent<AgentCommandAck | null>({
    command,
    userId,
    timestamp,
    target: { type: "agent", id: agentId },
  });
  if (!ack?.success || ack.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: ack?.error || "The agent server refused the command",
    });
  }
  // Older servers match results by command text. Concurrent identical
  // commands can therefore return another user's output even on private RPC.
  if (!ack.commandId) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "The command may have run. Upgrade the agent server to retrieve output safely. Check the target before retrying.",
    });
  }
  return ack.commandId;
}

const POLL_INTERVAL = 500; // ms
const POLL_TIMEOUT = 30000; // ms

async function pollCommandResponse(
  agentId: string,
  commandId: string
): Promise<string | null> {
  const startTime = Date.now();
  // Key format of CommandResponse.GenerateKey() in app-agent
  const valkeyKey = `cmd:response:${agentId}:${commandId}`;

  let storeReadFailed = false;

  while (Date.now() - startTime < POLL_TIMEOUT) {
    try {
      const response = await valkey.get(valkeyKey);
      if (response) return response;
    } catch {
      storeReadFailed = true;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL));
  }

  console.warn("[Terminal] Command response polling timed out", {
    storeReadFailed,
  });
  return null;
}

export const terminalRouter = createTRPCRouter({
  executeCommand: protectedProcedure
    .input(
      z.object({
        command: z.string(),
        target: z.object({
          type: TargetType,
          id: z.string().optional(),
        }),
      })
    )
    .mutation(async ({ input, ctx }) => {
      try {
        if (!input.command.trim()) {
          return { success: false, output: "Empty command" };
        }

        if (input.target.type === "engine") {
          const output = await runEngineCommand(
            input.command,
            ctx.session.user.id
          );
          return { success: true, output };
        }

        const agentId = input.target.id;
        if (!agentId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Select an agent, then run the command again",
          });
        }

        const commandId = await sendAgentCommand(
          input.command,
          ctx.session.user.id,
          agentId
        );
        const output = await pollCommandResponse(agentId, commandId);
        if (!output) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "No command output arrived. Check the target before retrying.",
          });
        }
        // Assume output in Valkey is the final, plain text response
        // Parse the JSON response string from Valkey
        try {
          const parsedResponse = JSON.parse(output);

          // Check the status and extract relevant field
          if (parsedResponse.status === "completed") {
            return { success: true, output: parsedResponse.output ?? "" };
          } else if (parsedResponse.status === "failed") {
            // Return the error message as output for the terminal to display
            return {
              success: false, // Indicate failure
              output:
                parsedResponse.error ?? "Command failed with unknown error",
            };
          } else {
            // Handle other statuses (e.g., pending, running) if needed,
            // or treat as unexpected.
            console.warn("[Terminal] Received unexpected command status");
            return {
              success: false,
              output: `Command status: ${parsedResponse.status}`,
            };
          }
        } catch {
          console.error("[Terminal] Failed to parse command response from storage");
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to parse command response from storage",
          });
        }
      } catch (error) {
        console.error("[Terminal] Failed to execute command", {
          targetType: input.target.type,
        });
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: error instanceof AgentRequestError
            ? "The command may have run. Check the target before retrying."
            : "Failed to execute command",
        });
      }
    }),

  // ── Command History CRUD (Valkey-backed) ──────────────────────────────────

  /** Fetch all history entries for the current user */
  getHistory: protectedProcedure.query(async ({ ctx }) => {
    const key = `${HISTORY_KEY_PREFIX}${ctx.session.user.id}`;
    try {
      const raw = await valkey.lrange(key, 0, HISTORY_MAX_ENTRIES - 1);
      return raw.map((json) => {
        const parsed = JSON.parse(json) as z.infer<typeof CommandHistoryEntrySchema>;
        return parsed;
      });
    } catch {
      console.error("[Terminal:getHistory] Failed to load history");
      return [];
    }
  }),

  /** Persist a new history entry (prepend to list, trim to max) */
  addHistoryEntry: protectedProcedure
    .input(CommandHistoryEntrySchema)
    .mutation(async ({ input, ctx }) => {
      const key = `${HISTORY_KEY_PREFIX}${ctx.session.user.id}`;
      try {
        await valkey.lpush(key, JSON.stringify(input));
        await valkey.ltrim(key, 0, HISTORY_MAX_ENTRIES - 1);
        return { success: true };
      } catch {
        console.error("[Terminal:addHistoryEntry] Failed to save");
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to save history entry",
        });
      }
    }),

  /** Delete a single history entry by id */
  deleteHistoryEntry: protectedProcedure
    .input(z.object({ entryId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const key = `${HISTORY_KEY_PREFIX}${ctx.session.user.id}`;
      try {
        // Read all, filter out the target, rewrite.
        // This is acceptable for a capped list of <=500 entries.
        const raw = await valkey.lrange(key, 0, -1);
        const remaining = raw.filter((json) => {
          try {
            const entry = JSON.parse(json) as { id?: string };
            return entry.id !== input.entryId;
          } catch {
            return true;
          }
        });
        // Atomic replace
        const pipeline = valkey.pipeline();
        pipeline.del(key);
        if (remaining.length > 0) {
          pipeline.rpush(key, ...remaining);
        }
        await pipeline.exec();
        return { success: true };
      } catch {
        console.error("[Terminal:deleteHistoryEntry] Failed");
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete history entry",
        });
      }
    }),

  /** Purge all history for the current user */
  clearHistory: protectedProcedure.mutation(async ({ ctx }) => {
    const key = `${HISTORY_KEY_PREFIX}${ctx.session.user.id}`;
    try {
      await valkey.del(key);
      return { success: true };
    } catch {
      console.error("[Terminal:clearHistory] Failed");
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to clear history",
      });
    }
  }),
});
