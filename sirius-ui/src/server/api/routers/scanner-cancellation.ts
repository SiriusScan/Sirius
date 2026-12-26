import { z } from "zod";
import { protectedProcedure } from "~/server/api/trpc";
import {
  cancelAgentPart,
  cancelWholeScan,
  decodeScan,
  isTerminal,
  needsScanner,
  projectAgentScan,
  updateCurrentScan,
  type ValueStore,
} from "~/server/scanState";
import type { ScanResult } from "~/types/scanTypes";

const PUBLISH_TIMEOUT_MS = 4_000;

export interface CancelScanResponse {
  success: boolean;
  message: string;
  status?: string;
  error?: string;
  /** Something the user must know although the request succeeded. */
  warning?: string;
}

export type ForceStopResponse = CancelScanResponse;

interface ScanStopDependencies {
  currentScan: ValueStore;
  agentScan: (scanId: string) => ValueStore;
  publishCancel: (message: string) => Promise<void>;
  publishTimeoutMs?: number;
}

async function loadScan({ currentScan }: ScanStopDependencies): Promise<ScanResult | null> {
  const raw = await currentScan.read();
  return raw === null ? null : decodeScan(raw);
}

/** Resolves to false when it is not certain that the scanner was told. */
async function tellScanner(
  { publishCancel, publishTimeoutMs = PUBLISH_TIMEOUT_MS }: ScanStopDependencies,
  action: "cancel" | "force_cancel",
  scanId: string,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      publishCancel(JSON.stringify({
        action,
        scan_id: scanId,
        timestamp: new Date().toISOString(),
      })),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), publishTimeoutMs);
      }),
    ]);
    return true;
  } catch {
    // The shared publisher does not expose which phase failed.
    console.error("Could not confirm scan cancellation publication");
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Returns the scan as it is stored now, or null when it is no longer current. */
async function stopInState(
  deps: ScanStopDependencies,
  scanId: string,
  change: (scan: ScanResult) => boolean,
): Promise<{ changed: boolean; scan: ScanResult | null }> {
  const result = await updateCurrentScan(deps.currentScan, scanId, change);
  if (result.changed && result.scan) {
    try {
      await projectAgentScan(deps.agentScan(scanId), result.scan);
    } catch {
      console.warn("Could not update the agent scan status key");
    }
  }
  return result;
}

const notCurrent = { success: false, message: "The requested scan is no longer current." };
const alreadyEnded = (status: string) =>
  ({ success: true, message: `Scan is already ${status}.`, status });

export function createCancelScanProcedure(deps: ScanStopDependencies) {
  return protectedProcedure
    .input(z.object({ scanId: z.string().optional() }).optional())
    .mutation(async ({ input }): Promise<CancelScanResponse> => {
      let current;
      try {
        current = await loadScan(deps);
      } catch {
        console.error("Could not read current scan for cancellation");
        return {
          success: false,
          message: "Could not read the current scan. No cancellation request was sent.",
        };
      }

      const scanId = input?.scanId ?? current?.id;
      if (!scanId) {
        return { success: false, message: "No scan to stop" };
      }
      if (current?.id === scanId && isTerminal(current.status)) return alreadyEnded(current.status);

      // Agents are stopped by the agent server when it sees the new state.
      const scannerInvolved = current?.id !== scanId || needsScanner(current);
      if (scannerInvolved && !(await tellScanner(deps, "cancel", scanId))) {
        return {
          success: false,
          message: "Could not confirm whether the cancellation request was sent.",
        };
      }

      try {
        const { changed, scan } = await stopInState(deps, scanId, (fresh) => {
          if (isTerminal(fresh.status)) return false;
          const now = new Date().toISOString();
          if (!needsScanner(fresh)) {
            cancelWholeScan(fresh, now);
            return true;
          }
          const agentsCancelled = cancelAgentPart(fresh, now);
          // The worker settles pending scans.
          if (fresh.status !== "running") return agentsCancelled;
          fresh.status = "cancelling";
          return true;
        });
        if (!scan && !scannerInvolved) return notCurrent;
        if (scan?.status === "cancelling") {
          return { success: true, message: "Scan cancellation requested", status: "cancelling" };
        }
        if (scan && isTerminal(scan.status)) {
          return changed
            ? { success: true, message: "Scan cancelled", status: scan.status }
            : alreadyEnded(scan.status);
        }
      } catch {
        console.error("Could not record scan cancellation in the current scan");
        if (!scannerInvolved) {
          return { success: false, message: "Could not record the cancellation. Try again." };
        }
      }

      return {
        success: true,
        message: "Scan cancellation requested. Waiting for scanner confirmation.",
      };
    });
}

export function createForceStopScanProcedure(deps: ScanStopDependencies) {
  return protectedProcedure
    .input(z.object({ scanId: z.string().min(1).optional() }).optional())
    .mutation(async ({ input }): Promise<ForceStopResponse> => {
      let current;
      try {
        current = await loadScan(deps);
      } catch {
        return {
          success: false,
          message: "Could not read the current scan. No force-stop request was sent.",
        };
      }

      if (!current?.id) {
        return input?.scanId
          ? notCurrent
          : { success: true, message: "No scan data found.", status: "idle" };
      }
      if (input?.scanId !== undefined && input.scanId !== current.id) return notCurrent;
      if (isTerminal(current.status)) return alreadyEnded(current.status);

      const scannerInvolved = needsScanner(current);
      const scannerTold = scannerInvolved && await tellScanner(deps, "force_cancel", current.id);

      try {
        const { changed, scan } = await stopInState(deps, current.id, (fresh) => {
          if (isTerminal(fresh.status)) return false;
          cancelWholeScan(fresh, new Date().toISOString());
          return true;
        });
        if (!scan) return notCurrent;
        if (!changed) return alreadyEnded(scan.status);
      } catch {
        console.error("Could not record force-stop in the current scan");
        return scannerTold
          ? { success: true, message: "Force-stop request sent. Waiting for scanner confirmation." }
          : { success: false, message: "Could not update the scan. It was not stopped. Try again." };
      }

      if (scannerInvolved && !scannerTold) {
        const warning =
          "The scan is marked as cancelled, but the network scanner could not be told to stop. It may still be scanning. Check that RabbitMQ and the engine are running.";
        return { success: true, message: warning, status: "cancelled", warning };
      }
      return {
        success: true,
        message: scannerInvolved
          ? "Force-stop request sent. Dashboard status is cancelled."
          : "Scan cancelled",
        status: "cancelled",
      };
    });
}
