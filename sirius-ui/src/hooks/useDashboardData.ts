import { api } from "~/utils/api";

// Each metric can render as soon as its own response arrives. The timeline,
// telemetry and top-host widgets fetch their own data.
export const metricOptions = {
  trpc: { context: { skipBatch: true } },
  refetchOnWindowFocus: false,
};

export function useDashboardData() {
  const hosts = api.host.getAllHosts.useQuery(undefined, metricOptions);
  const findings = api.vulnerability.getAllVulnerabilities.useQuery(
    undefined,
    metricOptions
  );

  return {
    hostCount: hosts.data?.length,
    counts: findings.data?.counts,
    loadingCounts: findings.isLoading,
    error: [hosts.error?.message, findings.error?.message].filter(Boolean).join(" "),
  };
}
