// src/hooks/useScanDataMapping.ts
import { useMemo } from "react";
import { api } from "~/utils/api";
import {
  type EnvironmentTableData,
  type VulnerabilityTableData,
} from "~/types/scanTypes";
import type { VulnerabilitySummary } from "~/types/scanTypes";
import type { HostEntry } from "~/types/scanTypes";
import { mapVulnerabilitySummaryToTableData } from "~/utils/scanDataMapping";

/**
 * Maps raw scan results (hosts + vulnerabilities from useScanResults) into
 * display-ready hostList and vulnerabilityList. Fetches db hosts for OS
 * enrichment and derives CVSS/severity consistently.
 */
export function useScanDataMapping(
  hosts: HostEntry[],
  vulnerabilities: VulnerabilitySummary[],
): {
  hostList: EnvironmentTableData[];
  vulnerabilityList: VulnerabilityTableData[];
} {
  const { data: dbHosts } = api.host.getEnvironmentSummary.useQuery(
    undefined,
    { refetchInterval: 5000, refetchOnWindowFocus: false }
  );

  return useMemo(() => {
    if (hosts.length === 0 && vulnerabilities.length === 0) {
      return { hostList: [], vulnerabilityList: [] };
    }

    // Map vulnerabilities into table data using centralized utilities
    const mappedVulnerabilities = vulnerabilities.map(
      mapVulnerabilitySummaryToTableData,
    );

    // Build per-host vulnerability count and max CVSS using host_id
    const perHostVulnCount: Record<string, number> = {};
    const perHostMaxCvss: Record<string, number> = {};
    for (const vuln of vulnerabilities) {
      const hid = vuln.host_id;
      if (hid) {
        perHostVulnCount[hid] = (perHostVulnCount[hid] ?? 0) + 1;
      }
    }
    for (const mv of mappedVulnerabilities) {
      const hid = mv.host_id;
      if (hid) {
        perHostMaxCvss[hid] = Math.max(perHostMaxCvss[hid] ?? 0, mv.cvss || 0);
      }
    }

    const osLookup: Record<string, string> = {};
    if (dbHosts && Array.isArray(dbHosts)) {
      for (const dbHost of dbHosts as { ip?: string; os?: string }[]) {
        if (dbHost.ip && dbHost.os && dbHost.os !== "Unknown") {
          osLookup[dbHost.ip] = dbHost.os;
        }
      }
    }

    let mappedHosts: EnvironmentTableData[];

    if (hosts.length > 0) {
      mappedHosts = hosts.map((host: HostEntry) => ({
        hostname: host.hostname || host.ip,
        ip: host.ip,
        os: osLookup[host.ip] || osLookup[host.id] || "unknown",
        vulnerabilityCount:
          perHostVulnCount[host.ip] ?? perHostVulnCount[host.id] ?? 0,
        maxCvss: perHostMaxCvss[host.ip] ?? perHostMaxCvss[host.id] ?? 0,
        groups: [],
        tags: [],
        scan_sources: host.sources || [],
      }));
    } else {
      // Hosts not decoded yet but agent vulns present — show rows from host_id so findings don't vanish.
      const hostKeys = new Set<string>();
      for (const v of vulnerabilities) {
        if (v.host_id) {
          hostKeys.add(v.host_id);
        }
      }
      mappedHosts = Array.from(hostKeys).map((hid) => ({
        hostname: hid,
        ip: hid,
        os: osLookup[hid] || "unknown",
        vulnerabilityCount: perHostVulnCount[hid] ?? 0,
        maxCvss: perHostMaxCvss[hid] ?? 0,
        groups: [],
        tags: [],
        scan_sources: ["agent"],
      }));
    }

    return {
      hostList: mappedHosts,
      vulnerabilityList: mappedVulnerabilities,
    };
  }, [hosts, vulnerabilities, dbHosts]);
}
