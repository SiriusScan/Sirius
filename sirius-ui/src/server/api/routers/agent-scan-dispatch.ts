import {
  awaitsDispatch,
  cancelWholeScan,
  decodeScan,
  encodeScan,
  isTerminal,
  projectAgentScan,
  recordAgentAnswer,
  settleScan,
  updateCurrentScan,
  type ValueStore,
} from "~/server/scanState";
import type { AgentScanMode, ScanResult, TargetType } from "~/types/scanTypes";

const maxReserveAttempts = 8;
const maxParallelDispatches = 10;
const maxRecordAttempts = 3;

export interface AgentScanRequest {
  scanId: string;
  /** Empty means every connected agent. */
  agentIds: string[];
  mode: AgentScanMode;
  timeout: number;
  concurrency: number;
  templateFilter?: string[];
  targets: { value: string; type: TargetType }[];
  networkScan: boolean;
  templateId: string;
  priority: number;
}

export interface AgentScanDependencies {
  currentScan: ValueStore;
  agentScan: (scanId: string) => ValueStore;
  listAgents: () => Promise<string[]>;
  /** Rejects only when the message was definitely not sent. */
  publishNetworkScan: (message: string) => Promise<void>;
  requestAgent: (message: Record<string, unknown>) => Promise<unknown>;
  now?: () => string;
  publishTimeoutMs?: number;
  /** Waits between attempts while an agent is not connected. */
  reconnectDelaysMs?: number[];
  recordRetryDelayMs?: number;
}

export interface AgentScanStart {
  outcome: "started" | "busy" | "not_recorded";
  /** Settles when every agent has been asked. Never rejects. */
  dispatched: Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Starts an agent-only or combined scan. The complete roster is stored before
 * anything is published, so an early result always finds its row.
 */
export async function startAgentScan(
  deps: AgentScanDependencies,
  request: AgentScanRequest,
): Promise<AgentScanStart> {
  const now = deps.now ?? (() => new Date().toISOString());
  const done = Promise.resolve();

  let agentIds: string[] = [];
  let rosterFailed = false;
  try {
    agentIds = [...new Set(request.agentIds.length > 0 ? request.agentIds : await deps.listAgents())];
  } catch {
    console.error("[AgentScan] Could not read the list of connected agents");
    rosterFailed = true;
  }

  const scan = initialScan(request, agentIds, rosterFailed, now());
  try {
    if (!(await reserve(deps.currentScan, scan))) return { outcome: "busy", dispatched: done };
  } catch {
    console.error("[AgentScan] Could not store the new scan");
    return { outcome: "not_recorded", dispatched: done };
  }

  await project(deps, scan);

  if (request.networkScan) {
    const published = publishNetworkPart(deps, request, now);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      published,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, deps.publishTimeoutMs ?? 8_000);
      }),
    ]);
    clearTimeout(timer);
  }

  return { outcome: "started", dispatched: dispatchAll(deps, request, agentIds, now) };
}

function initialScan(
  request: AgentScanRequest,
  agentIds: string[],
  rosterFailed: boolean,
  now: string,
): ScanResult {
  let message: string | undefined;
  if (rosterFailed) {
    message = "Could not get the list of connected agents. Check that the agent server is running, then scan again.";
  } else if (agentIds.length === 0) {
    message = "No agents connected";
  }

  const scan: ScanResult = {
    id: request.scanId,
    // The scanner takes over a pending scan. Agents start straight away.
    status: agentIds.length > 0 ? "running" : "pending",
    targets: request.targets.map((target) => target.value),
    hosts: [],
    hosts_completed: 0,
    vulnerabilities: [],
    start_time: now,
    sub_scans: {
      ...(request.networkScan && {
        network: {
          type: "network",
          enabled: true,
          status: "pending" as const,
          progress: { completed: 0, total: 0, label: "hosts" },
        },
      }),
      agent: {
        type: "agent",
        enabled: true,
        status: rosterFailed ? "failed" : agentIds.length > 0 ? "running" : "completed",
        progress: { completed: 0, total: agentIds.length, label: "agents" },
        metadata: {
          mode: request.mode,
          dispatched_agents: agentIds,
          agent_statuses: agentIds.map((id) => ({
            agent_id: id,
            status: "pending",
            hosts_found: 0,
            vulnerabilities_found: 0,
          })),
          ...(message && { message }),
        },
      },
    },
  };
  settleScan(scan, now);
  return scan;
}

/** Same rule as replaceableScan in sirius-api: only a finished scan gives up the slot. */
function replaceable(raw: string, scanId: string): boolean {
  try {
    const current = decodeScan(raw);
    return !!current && current.id !== scanId &&
      (isTerminal(current.status) || (current.status as string) === "idle");
  } catch {
    return false;
  }
}

async function reserve(store: ValueStore, scan: ScanResult): Promise<boolean> {
  const initial = encodeScan(scan);
  for (let attempt = 0; attempt < maxReserveAttempts; attempt++) {
    const raw = await store.read();
    // The client repeats a write whose reply was lost, so it may already be there.
    if (raw === initial) return true;
    if (raw !== null && !replaceable(raw, scan.id)) return false;
    if (raw === null ? await store.create(initial) : await store.compareAndSet(raw, initial)) {
      return true;
    }
  }
  return false;
}

/** agent_scan:<id> is a copy of currentScan, so a failure here must not stop the scan. */
async function project(deps: AgentScanDependencies, scan: ScanResult): Promise<void> {
  try {
    await projectAgentScan(deps.agentScan(scan.id), scan);
  } catch {
    console.warn("[AgentScan] Could not update the agent scan status key");
  }
}

async function record(
  deps: AgentScanDependencies,
  scanId: string,
  change: (scan: ScanResult) => boolean,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { changed, scan } = await updateCurrentScan(deps.currentScan, scanId, change);
      if (changed && scan) await project(deps, scan);
      return;
    } catch {
      if (attempt === maxRecordAttempts) {
        console.error("[AgentScan] Could not update the current scan");
        return;
      }
      await wait(deps.recordRetryDelayMs ?? 1_000);
    }
  }
}

async function publishNetworkPart(
  deps: AgentScanDependencies,
  request: AgentScanRequest,
  now: () => string,
): Promise<void> {
  try {
    await deps.publishNetworkScan(JSON.stringify({
      id: request.scanId,
      targets: request.targets,
      options: { template_id: request.templateId },
      priority: request.priority,
    }));
  } catch {
    console.error("[AgentScan] The network scan request was not sent");
    await record(deps, request.scanId, (scan) => {
      const network = scan.sub_scans?.network;
      if (isTerminal(scan.status) || network?.status !== "pending") return false;
      if (scan.status === "cancelling") {
        cancelWholeScan(scan, now());
        return true;
      }
      network.status = "failed";
      network.metadata = { ...network.metadata, submission_error: "not_published" };
      settleScan(scan, now());
      return true;
    });
  }
}

async function dispatchAll(
  deps: AgentScanDependencies,
  request: AgentScanRequest,
  agentIds: readonly string[],
  now: () => string,
): Promise<void> {
  const waiting = [...agentIds];
  // Answers arrive together. Writing them one by one keeps them from racing each other.
  let writes = Promise.resolve();

  const worker = async () => {
    for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
      const agentId = id;
      let failure: string | null | undefined;
      try {
        failure = await dispatchToAgent(deps, request, agentId, now);
      } catch {
        console.error("[AgentScan] Unexpected error while starting the scan on an agent");
        failure = "The scan could not be sent to this agent. Start a new scan.";
      }
      if (failure === undefined) continue;
      const answer = failure;
      writes = writes.then(() =>
        record(deps, request.scanId, (scan) => recordAgentAnswer(scan, agentId, answer, now())));
      await writes;
    }
  };
  await Promise.all(Array.from({ length: maxParallelDispatches }, worker));
}

function scanCommand(request: AgentScanRequest): string {
  const parts = [
    "internal:template-scan --all",
    `--scan-id=${request.scanId}`,
    `--workers=${request.concurrency}`,
    `--timeout=${request.timeout}`,
  ];
  if (request.templateFilter?.length) parts.push(`--templates=${request.templateFilter.join(",")}`);
  return parts.join(" ");
}

/** Returns null when accepted, a reason when not, undefined when the agent is no longer wanted. */
async function dispatchToAgent(
  deps: AgentScanDependencies,
  request: AgentScanRequest,
  agentId: string,
  now: () => string,
): Promise<string | null | undefined> {
  const delays = deps.reconnectDelaysMs ?? [1_000, 2_000];
  for (let attempt = 0; ; attempt++) {
    const raw = await deps.currentScan.read();
    const scan = raw === null ? null : decodeScan(raw);
    if (scan?.id !== request.scanId || !awaitsDispatch(scan, agentId)) return undefined;

    let reply: { success?: unknown; error?: unknown } | null;
    try {
      reply = (await deps.requestAgent({
        command: scanCommand(request),
        userId: "system",
        timestamp: now(),
        target: { type: "agent", id: agentId },
      })) as typeof reply;
    } catch (error) {
      return requestFailure(error);
    }
    if (reply?.success === true) return null;

    const reason = typeof reply?.error === "string" ? reply.error : "";
    if (!reason.includes("not connected")) {
      return reason || "The agent server refused the scan without a reason.";
    }
    const delay = delays[attempt];
    if (delay === undefined) {
      return `Agent ${agentId} is not connected. Start the agent on that host, then scan again.`;
    }
    await wait(delay);
  }
}

function requestFailure(error: unknown): string {
  const kind = error instanceof Error && "kind" in error ? error.kind : undefined;
  switch (kind) {
    case "timeout":
      return "The agent server did not answer in time. Check that it is running, then scan again.";
    case "invalid_reply":
      return "The agent server sent an answer that could not be read. Check that the UI and engine versions match.";
    default:
      return "The message queue could not be reached. Check that RabbitMQ is running, then scan again.";
  }
}
