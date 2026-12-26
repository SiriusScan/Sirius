// src/hooks/useStartScan.ts
import { useState } from "react";
import { TRPCClientError } from "@trpc/client";
import { api } from "~/utils/api";
import { type AgentScanConfig } from "~/types/scanTypes";

export type TargetType =
  | "single_ip"
  | "ip_range"
  | "cidr"
  | "dns_name"
  | "dns_wildcard";

interface Target {
  value: string;
  type: TargetType;
}

/** The server refused the request before it did anything. */
export function isRejected(data: unknown): boolean {
  const status = (data as { httpStatus?: unknown } | null | undefined)?.httpStatus;
  return typeof status === "number" && status >= 400 && status < 500 && status !== 408;
}

export const useStartScan = () => {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unconfirmedScanId, setUnconfirmedScanId] = useState<string | null>(null);
  const submitNetworkScan = api.scanner.submitNetworkScan.useMutation({
    retry: false,
  });
  const startAgentScan = api.agentScan.startAgentScan.useMutation({
    retry: false,
  });
  const utils = api.useContext();

  const generateScanId = () => {
    const suffix = Math.random().toString(36).slice(2, 11) || "0";
    return `scan-${Date.now()}-${suffix}`;
  };

  const initiateScan = async (
    targets: Target[],
    templateId: string,
    priority: number = 3,
    agentScanConfig?: AgentScanConfig,
    skipNetworkScan?: boolean
  ) => {
    try {
      setIsLoading(true);
      setError(null);
      setUnconfirmedScanId(null);

      const scanId = generateScanId();
      const hasNetworkScan = targets.length > 0 && !skipNetworkScan;
      const hasAgentScan = agentScanConfig?.enabled ?? false;

      if (hasNetworkScan && !hasAgentScan) {
        const receipt = await submitNetworkScan.mutateAsync({
          scanId,
          targets,
          templateId,
          priority,
        }).catch(() => ({ outcome: "unconfirmed" } as const));

        if ("scan" in receipt && receipt.scan) return;
        switch (receipt.outcome) {
          case "unsupported":
            throw new Error("This API version does not support network scan submission.");
          case "rejected":
            throw new Error("The API rejected the network scan request.");
          case "busy":
            throw new Error("A scan is already active or its state cannot be replaced.");
          case "failed":
            throw new Error("The network scan could not be submitted.");
          case "not_recorded":
            throw new Error("Could not record the scan. No scan request was published.");
          default:
            setUnconfirmedScanId(scanId);
            throw new Error("Could not confirm scan submission. Check the dashboard before retrying.");
        }
      }

      if (hasAgentScan && agentScanConfig) {
        // The server stores the scan, publishes it and asks the agents.
        const { outcome } = await startAgentScan.mutateAsync({
          scanId,
          targets,
          networkScan: hasNetworkScan,
          templateId,
          priority,
          agentIds: agentScanConfig.agent_ids,
          mode: agentScanConfig.mode,
          timeout: agentScanConfig.timeout,
          concurrency: agentScanConfig.concurrency,
          templateFilter: agentScanConfig.template_filter,
        }).catch((cause: unknown) => {
          if (cause instanceof TRPCClientError && isRejected(cause.data)) {
            throw new Error("The server rejected the scan request. Check the scan profile.");
          }
          return { outcome: "unconfirmed" } as const;
        });
        switch (outcome) {
          case "started":
            return;
          case "busy":
            throw new Error("A scan is already active or its state cannot be replaced.");
          case "not_recorded":
            throw new Error("Could not record the scan. No scan request was published.");
          default:
            setUnconfirmedScanId(scanId);
            throw new Error("Could not confirm the scan start. Check the dashboard before retrying.");
        }
      }
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : "Failed to start scan";
      setError(errorMessage);
      throw err;
    } finally {
      setIsLoading(false);
      void utils.store.getValue.invalidate({ key: "currentScan" });
    }
  };

  return {
    initiateScan,
    isLoading,
    error,
    unconfirmedScanId,
  };
};
