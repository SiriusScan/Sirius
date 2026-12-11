import { TRPCError } from "@trpc/server";
import { protectedProcedure } from "~/server/api/trpc";
import { isScribeManifestPresent } from "~/utils/scribeModules";

export interface SyncModulesResponse {
  success: boolean;
  message: string;
  requestedAt?: string;
}

export const ENGINE_TOO_OLD_MESSAGE =
  "This engine does not report module channel status, so it cannot sync modules. Update the engine image to enable module sync.";

interface SyncModulesDependencies {
  /** Publishes a control message to the scanner's `scan_control` queue. */
  publishControl: (message: string) => Promise<void>;
  /** Reads the raw `scribe:manifest` value (null when absent). */
  readManifest: () => Promise<string | null>;
  now?: () => Date;
}

/** Control message asking the scanner to pull scan modules from the module repo now. */
export function buildSyncModulesMessage(now: Date): string {
  return JSON.stringify({
    action: "sync_modules",
    timestamp: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
  });
}

export function createSyncModulesProcedure({
  publishControl,
  readManifest,
  now = () => new Date(),
}: SyncModulesDependencies) {
  return protectedProcedure.mutation(async (): Promise<SyncModulesResponse> => {
    const requestedAt = now();

    let manifest: string | null;
    try {
      manifest = await readManifest();
    } catch {
      console.error("Could not read module channel status");
      return {
        success: false,
        message: "Could not read the module channel status. No sync was requested.",
      };
    }
    if (!isScribeManifestPresent(manifest)) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: ENGINE_TOO_OLD_MESSAGE,
      });
    }

    try {
      await publishControl(buildSyncModulesMessage(requestedAt));
    } catch {
      console.error("Could not publish module sync request");
      return {
        success: false,
        message: "Could not reach the scanner control queue. No sync was requested.",
      };
    }
    return {
      success: true,
      message:
        "Module sync requested. The engine applies updates between scans, so this can take a few minutes.",
      requestedAt: requestedAt.toISOString(),
    };
  });
}
