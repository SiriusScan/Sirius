import type Valkey from "iovalkey";
import type { AgentScanStatus, ScanResult, SubScan } from "~/types/scanTypes";

const maxUpdateAttempts = 8;
const CANCELLED_AGENT_REASON = "The scan was cancelled before this agent finished.";

const COMPARE_AND_SET = `
  if redis.call("GET", KEYS[1]) ~= ARGV[1] then
    return 0
  end
  redis.call("SET", KEYS[1], ARGV[2], "KEEPTTL")
  return 1
`;

/** One Valkey key that is only ever written conditionally. */
export interface ValueStore {
  read(): Promise<string | null>;
  create(value: string): Promise<boolean>;
  compareAndSet(expected: string, updated: string): Promise<boolean>;
}

export function createValueStore(
  client: Pick<Valkey, "get" | "set" | "eval">,
  key: string,
  ttlSeconds?: number,
): ValueStore {
  return {
    read: () => client.get(key),
    async create(value) {
      const result = ttlSeconds === undefined
        ? await client.set(key, value, "NX")
        : await client.set(key, value, "EX", ttlSeconds, "NX");
      return result === "OK";
    },
    async compareAndSet(expected, updated) {
      return (await client.eval(COMPARE_AND_SET, 1, key, expected, updated)) === 1;
    },
  };
}

export function decodeScan(raw: string): ScanResult | null {
  return JSON.parse(Buffer.from(raw, "base64").toString("utf-8")) as ScanResult | null;
}

export function encodeScan(scan: ScanResult): string {
  return Buffer.from(JSON.stringify(scan)).toString("base64");
}

/**
 * The only way to change a stored value. `next` runs again on the fresh value
 * after a lost race and returns null when there is nothing to change.
 */
export async function updateValue(
  store: ValueStore,
  next: (raw: string | null) => string | null,
): Promise<boolean> {
  for (let attempt = 0; attempt < maxUpdateAttempts; attempt++) {
    const raw = await store.read();
    const updated = next(raw);
    if (updated === null || updated === raw) return false;
    if (raw === null ? await store.create(updated) : await store.compareAndSet(raw, updated)) {
      return true;
    }
  }
  throw new Error("The scan state kept changing during an update");
}

/**
 * Applies `change` to the scan with this ID. Returns the scan as it is stored
 * now, or null when it is no longer the current scan.
 */
export async function updateCurrentScan(
  store: ValueStore,
  scanId: string,
  change: (scan: ScanResult) => boolean,
): Promise<{ changed: boolean; scan: ScanResult | null }> {
  let scan: ScanResult | null = null;
  const changed = await updateValue(store, (raw) => {
    scan = raw === null ? null : decodeScan(raw);
    if (scan?.id !== scanId) {
      scan = null;
      return null;
    }
    return change(scan) ? encodeScan(scan) : null;
  });
  return { changed, scan };
}

export function isTerminal(status: string): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

/** Same rules as aggregateScanStatuses in app-agent. */
export function aggregateStatuses(
  statuses: readonly string[],
): "running" | "completed" | "failed" | "cancelled" {
  if (statuses.length === 0 || !statuses.every(isTerminal)) return "running";
  if (statuses.includes("failed")) return "failed";
  return statuses.includes("cancelled") ? "cancelled" : "completed";
}

export function agentRows(agent: SubScan | undefined): AgentScanStatus[] {
  const rows = agent?.metadata?.agent_statuses;
  return Array.isArray(rows) ? (rows as AgentScanStatus[]) : [];
}

function roster(agent: SubScan): string[] {
  const ids = agent.metadata?.dispatched_agents;
  return [...new Set([
    ...(Array.isArray(ids) ? (ids as string[]) : []),
    ...agentRows(agent).map((row) => row.agent_id),
  ])];
}

/** Ends the scan once every enabled part of it has ended. */
export function settleScan(scan: ScanResult, now: string): void {
  const status = aggregateStatuses(
    Object.values(scan.sub_scans ?? {}).filter((sub) => sub.enabled).map((sub) => sub.status),
  );
  if (status === "running") return;
  scan.status = status;
  scan.end_time ??= now;
}

function countFinishedAgents(agent: SubScan): void {
  agent.progress = {
    ...agent.progress,
    completed: agentRows(agent).filter((row) => isTerminal(row.status)).length,
    total: Math.max(agent.progress?.total ?? 0, roster(agent).length),
  };
}

/** Records the answer to a dispatched command. Only a row still waiting for it changes. */
export function recordAgentAnswer(
  scan: ScanResult,
  agentId: string,
  failure: string | null,
  now: string,
): boolean {
  if (!awaitsDispatch(scan, agentId)) return false;
  const agent = scan.sub_scans?.agent;
  const row = agentRows(agent).find((entry) => entry.agent_id === agentId);
  if (!agent || !row) return false;

  if (failure === null) {
    row.status = "running";
    row.started_at = now;
    return true;
  }
  row.status = "failed";
  row.error = failure;
  row.completed_at = now;
  countFinishedAgents(agent);
  agent.status = aggregateStatuses(
    roster(agent).map((id) => agentRows(agent).find((entry) => entry.agent_id === id)?.status ?? "pending"),
  );
  settleScan(scan, now);
  return true;
}

export function awaitsDispatch(scan: ScanResult, agentId: string): boolean {
  const agent = scan.sub_scans?.agent;
  return !isTerminal(scan.status) && scan.status !== "cancelling" &&
    !!agent?.enabled && !isTerminal(agent.status) && agent.status !== "cancelling" &&
    agentRows(agent).some((row) => row.agent_id === agentId && row.status === "pending");
}

/** Cancels the unfinished agents and the agent sub-scan. Finished rows stay as they are. */
export function cancelAgentPart(scan: ScanResult, now: string): boolean {
  const agent = scan.sub_scans?.agent;
  if (!agent?.enabled || isTerminal(agent.status)) return false;
  const rows = agentRows(agent);
  agent.metadata = {
    ...agent.metadata,
    agent_statuses: roster(agent).map((id) => {
      const row = rows.find((entry) => entry.agent_id === id) ??
        { agent_id: id, hosts_found: 0, vulnerabilities_found: 0, status: "pending" };
      return isTerminal(row.status)
        ? row
        : { ...row, status: "cancelled", error: CANCELLED_AGENT_REASON, completed_at: now };
    }),
  };
  agent.status = "cancelled";
  countFinishedAgents(agent);
  return true;
}

/** Ends the scan and every unfinished part of it as cancelled. */
export function cancelWholeScan(scan: ScanResult, now: string): void {
  cancelAgentPart(scan, now);
  for (const sub of Object.values(scan.sub_scans ?? {})) {
    if (sub.enabled && !isTerminal(sub.status)) sub.status = "cancelled";
  }
  scan.status = "cancelled";
  scan.end_time ??= now;
}

/**
 * Whether the network scanner may still work on this scan. A scan without
 * sub-scans was created by the scanner itself.
 */
export function needsScanner(scan: ScanResult): boolean {
  const subScans = Object.entries(scan.sub_scans ?? {});
  return subScans.length === 0 ||
    subScans.some(([key, sub]) => key !== "agent" && sub.enabled && !isTerminal(sub.status));
}

interface AgentScanRow {
  agentId: string;
  status: string;
  [field: string]: unknown;
}

/** Brings agent_scan:<id> in step with a stored scan. Finished rows are never replaced. */
export async function projectAgentScan(store: ValueStore, scan: ScanResult): Promise<void> {
  const agent = scan.sub_scans?.agent;
  if (!agent?.enabled) return;
  await updateValue(store, (raw) => {
    const current = (raw === null ? {} : JSON.parse(raw)) as Record<string, unknown>;
    if (typeof current.status === "string" && isTerminal(current.status)) return null;
    const existing = Array.isArray(current.agentStatuses)
      ? (current.agentStatuses as AgentScanRow[])
      : [];
    const rows = agentRows(agent).map((row): AgentScanRow => {
      const known = existing.find((entry) => entry.agentId === row.agent_id);
      // A snapshot read earlier must not undo a newer status.
      if (known && (isTerminal(known.status) || row.status === "pending")) return known;
      return {
        ...known,
        agentId: row.agent_id,
        status: row.status,
        hostsFound: row.hosts_found ?? 0,
        vulnerabilitiesFound: row.vulnerabilities_found ?? 0,
        ...(row.error ? { error: row.error } : {}),
        ...(row.completed_at ? { completedAt: row.completed_at } : {}),
      };
    });
    return JSON.stringify({
      ...current,
      scanId: scan.id,
      status: isTerminal(agent.status) ? agent.status : "running",
      mode: agent.metadata?.mode,
      totalAgents: rows.length,
      completedAgents: rows.filter((row) => isTerminal(row.status)).length,
      failedAgents: rows.filter((row) => row.status === "failed").length,
      agentStatuses: rows,
      message: agent.metadata?.message,
      dispatchedAt: scan.start_time,
    });
  });
}
