import React, { useMemo } from "react";
import { VulnerabilityTable } from "~/components/VulnerabilityTable";
import { columns, type VulnTableData } from "~/components/VulnerabilityTableColumns";
import { cn } from "~/components/lib/utils";
import { FindingStatusBadge, RESOLVED_HELP } from "~/components/shared/FindingStatusBadge";
import { FindingEvidence, ObservationTime } from "./FindingEvidence";
import type { DeduplicatedVulnerability } from "./types";

export type FindingFilter = "active" | "resolved" | "all";

const FILTERS: { id: FindingFilter; label: string }[] = [
  { id: "active", label: "Active" },
  { id: "resolved", label: "Resolved" },
  { id: "all", label: "All" },
];

const timeColumn = (key: "firstSeen" | "lastSeen", header: string) => ({
  id: key,
  header,
  // Sort by moment. The number is not text a user would search for.
  accessorFn: (row: VulnTableData) => {
    const time = row[key] as string | undefined;
    return time ? Date.parse(time) : undefined;
  },
  sortUndefined: 1 as const,
  enableGlobalFilter: false,
});

export function HostFindingsPanel({
  findings,
  filter,
  onFilterChange,
  onOpen,
}: {
  findings: DeduplicatedVulnerability[];
  filter: FindingFilter;
  onFilterChange: (filter: FindingFilter) => void;
  onOpen: (id: string) => void;
}) {
  const byStatus = useMemo(
    () => ({
      active: findings.filter(({ status }) => status === "active"),
      resolved: findings.filter(({ status }) => status === "resolved"),
      all: findings,
    }),
    [findings],
  );

  const enhancedColumns = useMemo(() => {
    const findingsById = new Map(findings.map((finding) => [finding.cve, finding]));
    const cell = (render: (finding: DeduplicatedVulnerability) => React.ReactNode) =>
      function FindingCell({ row }: { row: { original: VulnTableData } }) {
        const finding = findingsById.get(row.original.cve);
        return finding ? <>{render(finding)}</> : null;
      };
    return [
      ...columns,
      {
        accessorKey: "status",
        header: "Status",
        cell: cell(({ status, resolvedAt }) => (
          <>
            <FindingStatusBadge status={status} />
            {status === "resolved" && (
              <div className="mt-1 text-xs text-gray-400">
                <ObservationTime value={resolvedAt} />
              </div>
            )}
          </>
        )),
      },
      {
        ...timeColumn("firstSeen", "First seen"),
        cell: cell(({ firstSeen }) => <ObservationTime value={firstSeen} />),
      },
      {
        ...timeColumn("lastSeen", "Last seen"),
        cell: cell(({ lastSeen }) => <ObservationTime value={lastSeen} />),
      },
      {
        accessorKey: "sources",
        header: "Source evidence",
        cell: cell((finding) => <FindingEvidence finding={finding} />),
      },
    ];
  }, [findings]);

  if (findings.length === 0) {
    return (
      <div className="scanner-section scanner-section-padding">
        <p className="text-sm text-gray-300">No findings recorded for this host.</p>
        <p className="mt-1 text-xs text-gray-400">Assessment coverage is unknown.</p>
      </div>
    );
  }

  const shown = byStatus[filter];
  const resolvedCount = byStatus.resolved.length;
  const falsePositiveCount = findings.length - byStatus.active.length - resolvedCount;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Finding status">
        {FILTERS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={filter === id}
            onClick={() => onFilterChange(id)}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-medium transition-all",
              filter === id
                ? "bg-violet-500/20 text-violet-300 ring-1 ring-violet-500/30"
                : "bg-gray-800 text-gray-400 hover:text-gray-300",
            )}
          >
            {`${label} (${byStatus[id].length})`}
          </button>
        ))}
      </div>
      {filter !== "active" && resolvedCount > 0 && (
        <p className="text-xs text-gray-400">{RESOLVED_HELP}</p>
      )}
      {shown.length > 0 ? (
        <div className="scanner-table-wrapper">
          {/* Row selection is kept by position, so a new filter starts a new table. */}
          <VulnerabilityTable
            key={filter}
            columns={enhancedColumns}
            data={shown}
            onRowClick={(finding) => onOpen(finding.cve)}
          />
        </div>
      ) : (
        <div className="scanner-section scanner-section-padding">
          <p className="text-sm text-gray-300">
            {filter === "active" ? "No active findings." : "No resolved findings."}
          </p>
          {filter === "active" && (
            <p className="mt-1 text-xs text-gray-400">
              {`${resolvedCount} resolved`}
              {falsePositiveCount > 0 && `, ${falsePositiveCount} marked as false positive`}.
              {" Assessment coverage is unknown."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
