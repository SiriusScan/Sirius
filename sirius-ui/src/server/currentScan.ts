import { createValueStore, type ValueStore } from "~/server/scanState";
import { valkey } from "~/server/valkey";

export const CURRENT_SCAN_KEY = "currentScan";
const AGENT_SCAN_KEY_PREFIX = "agent_scan:";
const AGENT_SCAN_TTL_SECONDS = 3600;

export const currentScanStore = createValueStore(valkey, CURRENT_SCAN_KEY);

export function agentScanStore(scanId: string): ValueStore {
  return createValueStore(valkey, AGENT_SCAN_KEY_PREFIX + scanId, AGENT_SCAN_TTL_SECONDS);
}
