import React from "react";
import { cn } from "~/components/lib/utils";
import type { FindingStatus } from "~/utils/findingStatus";

export const RESOLVED_HELP =
  "Resolved means the check that found this ran again and found the safe setting. It does not mean the host is safe.";

const STATUS: Record<FindingStatus, { label: string; help?: string; classes: string }> = {
  active: { label: "Active", classes: "bg-amber-500/15 text-amber-300" },
  resolved: {
    label: "Resolved",
    help: RESOLVED_HELP,
    classes: "bg-emerald-500/15 text-emerald-300",
  },
  false_positive: { label: "False positive", classes: "bg-gray-500/15 text-gray-300" },
};

export function FindingStatusBadge({ status }: { status: FindingStatus }) {
  const { label, help, classes } = STATUS[status];
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
        classes,
      )}
      title={help}
    >
      {label}
    </span>
  );
}
