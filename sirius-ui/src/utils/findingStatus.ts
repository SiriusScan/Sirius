export type FindingStatus = "active" | "resolved" | "false_positive";

interface StatusObservation {
  status?: string;
  firstSeen?: string;
  lastSeen?: string;
  resolvedAt?: string;
}

export interface FindingSummary {
  status: FindingStatus;
  firstSeen: string | undefined;
  lastSeen: string | undefined;
  /** When the last observation was resolved. Set only for a resolved finding. */
  resolvedAt: string | undefined;
}

/** A missing or unknown status counts as active, so doubt never hides a finding. */
export function readFindingStatus(status?: string): FindingStatus {
  return status === "resolved" || status === "false_positive" ? status : "active";
}

export function deriveFindingStatus(
  statuses: readonly (string | undefined)[],
): FindingStatus {
  const known = statuses.map(readFindingStatus);
  if (known.length === 0 || known.includes("active")) return "active";
  return known.includes("false_positive") ? "false_positive" : "resolved";
}

function byTime(times: readonly (string | undefined)[]): string[] {
  return times
    .filter((time): time is string => time !== undefined)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
}

/** Combines every observation of one finding on one host. Times must be valid or undefined. */
export function summarizeObservations(
  observations: readonly StatusObservation[],
): FindingSummary {
  const status = deriveFindingStatus(observations.map((item) => item.status));
  return {
    status,
    firstSeen: byTime(observations.map((item) => item.firstSeen))[0],
    lastSeen: byTime(observations.map((item) => item.lastSeen)).at(-1),
    resolvedAt:
      status === "resolved"
        ? byTime(observations.map((item) => item.resolvedAt)).at(-1)
        : undefined,
  };
}
