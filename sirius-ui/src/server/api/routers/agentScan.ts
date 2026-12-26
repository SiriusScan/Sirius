import { z } from "zod";
import { capabilityProcedure, createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { requestAgent } from "~/server/agentRpc";
import { agentScanStore, currentScanStore } from "~/server/currentScan";
import { valkey } from "~/server/valkey";
import { startAgentScan } from "./agent-scan-dispatch";
import { handleSendMsg } from "./queue";

const LIST_AGENTS_TIMEOUT_MS = 10_000;

interface AgentScanStatusResult {
  scanId: string;
  status: "running" | "completed" | "failed" | "cancelled";
  totalAgents: number;
  completedAgents: number;
  failedAgents: number;
  agentStatuses: {
    agentId: string;
    status: string;
    hostsFound: number;
    vulnerabilitiesFound: number;
    error?: string;
  }[];
  message?: string;
}

function agentIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Invalid list of connected agents");
  return value.filter((id): id is string => typeof id === "string" && id !== "");
}

/** Reads the list the agent server keeps in Valkey. It expires, so the server is asked when it is missing. */
async function getConnectedAgents(): Promise<string[]> {
  const stored = await valkey.get("connected_agents");
  if (stored !== null) return agentIds(JSON.parse(stored));
  return agentIds(await requestAgent(
    { action: "list_agents", userId: "system", timestamp: new Date().toISOString() },
    { timeoutMs: LIST_AGENTS_TIMEOUT_MS },
  ));
}

export const agentScanRouter = createTRPCRouter({
  /**
   * Starts an agent-only or combined scan. Answers once the scan is stored and
   * the network request is published; agents are asked in the background and
   * their status shows up in currentScan.
   */
  startAgentScan: capabilityProcedure("api.scan_control")
    .input(
      z.object({
        scanId: z.string().regex(/^scan-\d{1,20}-[a-z0-9]{1,9}$/),
        agentIds: z.array(z.string().min(1)), // empty = all connected agents
        mode: z.enum(["comprehensive", "templates-only", "scripts-only"]),
        timeout: z.number().int().positive().default(300),
        concurrency: z.number().int().positive().default(5),
        // These become one argument of the agent command.
        templateFilter: z.array(z.string().regex(/^[^\s,]+$/)).optional(),
        targets: z.array(z.object({
          value: z.string().trim().min(1),
          type: z.enum(["single_ip", "ip_range", "cidr", "dns_name", "dns_wildcard"]),
        })),
        networkScan: z.boolean(),
        templateId: z.string().regex(/^[A-Za-z0-9._:-]{0,128}$/),
        priority: z.number().int().min(1).max(5),
      }).refine((input) => !input.networkScan || input.targets.length > 0, {
        message: "A network scan needs at least one target",
        path: ["targets"],
      })
    )
    .mutation(async ({ input }) => {
      const { outcome, dispatched } = await startAgentScan({
        currentScan: currentScanStore,
        agentScan: agentScanStore,
        listAgents: getConnectedAgents,
        publishNetworkScan: (message) => handleSendMsg("scan", message),
        requestAgent,
      }, input);
      void dispatched.catch(() => console.error("[AgentScan] Agent dispatch stopped unexpectedly"));
      return { outcome };
    }),

  /**
   * Get the status of an agent scan dispatch.
   * Used for polling agent scan progress.
   */
  getAgentScanStatus: protectedProcedure
    .input(z.object({ scanId: z.string() }))
    .query(async ({ input }): Promise<AgentScanStatusResult | null> => {
      try {
        const status = await agentScanStore(input.scanId).read();
        return status ? (JSON.parse(status) as AgentScanStatusResult) : null;
      } catch {
        console.error("[AgentScan] Failed to get agent scan status");
        return null;
      }
    }),
});
