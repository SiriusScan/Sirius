/**
 * portInventory.ts — display helpers for stored port inventory.
 *
 * The API stores one row per (host, port, protocol, source) observation, each
 * with its own state. These helpers only reshape that stored data for display:
 * they deduplicate by port + protocol, count a port as open only when a source
 * recorded it as open, and attach service names already recorded on findings.
 */

export interface PortService {
  service_name?: string;
  service_product?: string;
  service_version?: string;
}

export interface StoredPort extends PortService {
  number: number;
  protocol?: string | null;
  state?: string | null;
}

export interface StoredPortSource extends PortService {
  Number: number;
  Protocol?: string | null;
  State?: string | null;
  source?: string | null;
  last_seen?: string | null;
}

export interface StoredServiceHint {
  port?: number | null;
  service_info?: string | null;
  last_seen?: string | null;
}

export interface InventoryPort {
  number: number;
  protocol: string;
  state: string;
  sources: string[];
  service?: { name?: string; version?: string };
}

function validPortNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 65535
  );
}

function normalizeProtocol(protocol?: string | null): string {
  return protocol?.trim().toLowerCase() || "tcp";
}

function normalizeState(state?: string | null): string {
  return state?.trim().toLowerCase() || "unknown";
}

export function isOpenPortState(state?: string | null): boolean {
  return normalizeState(state) === "open";
}

function comparePorts(
  a: { number: number; protocol: string },
  b: { number: number; protocol: string },
): number {
  return a.number - b.number || a.protocol.localeCompare(b.protocol);
}

// A port seen by several sources keeps its most decisive recorded state.
const statePriority = ["open", "filtered", "open|filtered", "closed"];
function stateRank(state: string): number {
  const rank = statePriority.indexOf(state);
  return rank === -1 ? statePriority.length : rank;
}

/** Unique open ports (number + protocol), sorted, from the host list API. */
export function openPorts(ports?: readonly StoredPort[] | null) {
  const unique = new Map<string, PortService & { number: number; protocol: string; state: "open" }>();
  for (const port of ports ?? []) {
    if (!port || !validPortNumber(port.number) || !isOpenPortState(port.state)) {
      continue;
    }
    const protocol = normalizeProtocol(port.protocol);
    const key = `${port.number}/${protocol}`;
    const previous = unique.get(key);
    const name = port.service_name?.trim() || port.service_product?.trim();
    if (previous && !name) continue;
    unique.set(key, {
      ...(name && { service_name: name, service_version: port.service_version }),
      number: port.number,
      protocol,
      state: "open",
    });
  }
  return [...unique.values()].sort(comparePorts);
}

/** Service name recorded on findings for each port, newest observation first. */
export function serviceNamesByPort(
  hints?: readonly StoredServiceHint[] | null,
): Map<number, string> {
  const newest = new Map<number, { name: string; seen: number }>();
  for (const hint of hints ?? []) {
    const name = hint?.service_info?.trim();
    if (!name || !validPortNumber(hint.port)) continue;
    const parsed = hint.last_seen ? Date.parse(hint.last_seen) : NaN;
    const seen = Number.isFinite(parsed) ? parsed : 0;
    const current = newest.get(hint.port);
    if (!current || seen > current.seen) {
      newest.set(hint.port, { name, seen });
    }
  }
  return new Map([...newest].map(([port, { name }]) => [port, name]));
}

/** Deduplicate source-attributed ports for the host page. Keeps every state. */
export function mergePortSources(
  portSources?: readonly StoredPortSource[] | null,
  serviceHints?: readonly StoredServiceHint[] | null,
): InventoryPort[] {
  const services = serviceNamesByPort(serviceHints);
  const merged = new Map<string, InventoryPort>();
  const serviceTimes = new Map<string, number>();
  const protocolCounts = new Map<number, number>();

  for (const row of portSources ?? []) {
    if (!row || !validPortNumber(row.Number)) continue;
    const protocol = normalizeProtocol(row.Protocol);
    const state = normalizeState(row.State);
    const source = row.source?.trim() || "unknown";
    const key = `${row.Number}/${protocol}`;
    let port = merged.get(key);
    if (!port) {
      port = { number: row.Number, protocol, state, sources: [], service: undefined };
      merged.set(key, port);
      protocolCounts.set(row.Number, (protocolCounts.get(row.Number) ?? 0) + 1);
    }
    if (!port.sources.includes(source)) port.sources.push(source);
    if (stateRank(state) < stateRank(port.state)) port.state = state;

    const name = row.service_name?.trim() || row.service_product?.trim();
    const seen = Date.parse(row.last_seen ?? "") || 0;
    if (name && seen > (serviceTimes.get(key) ?? -Infinity)) {
      const version = row.service_version?.trim();
      port.service = version ? { name, version } : { name };
      serviceTimes.set(key, seen);
    }
  }

  // Older findings carry a number but no protocol. Avoid ambiguous matches.
  for (const port of merged.values()) {
    if (port.service || protocolCounts.get(port.number) !== 1) continue;
    const name = services.get(port.number);
    if (name) port.service = { name };
  }

  return [...merged.values()].sort(comparePorts);
}

/** The ports a display should count and list as open. */
export function onlyOpen<T extends { state?: string | null }>(
  ports: readonly T[],
): T[] {
  return ports.filter((port) => isOpenPortState(port.state));
}
