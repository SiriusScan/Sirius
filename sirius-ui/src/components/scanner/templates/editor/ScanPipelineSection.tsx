import React from "react";
import { Check, ChevronRight, Workflow } from "lucide-react";
import { Input } from "~/components/lib/ui/input";
import { Label } from "~/components/lib/ui/label";
import { Switch } from "~/components/lib/ui/switch";
import { cn } from "~/components/lib/utils";
import { EditorSection, NumberField, SwitchRow } from "./EditorSection";

export const SCAN_PHASES = [
  {
    id: "fingerprint",
    label: "Fingerprint",
    description: "Host liveness and OS detection",
  },
  {
    id: "enumeration",
    label: "Enumeration",
    description: "Port discovery with Naabu",
  },
  {
    id: "discovery",
    label: "Discovery",
    description: "Broader port discovery",
  },
  {
    id: "vulnerability",
    label: "Vulnerability",
    description: "Runs the checks you pick below",
  },
] as const;

export function phaseLabel(id: string): string {
  return SCAN_PHASES.find((phase) => phase.id === id)?.label ?? id;
}

/** Labels of the enabled phases in pipeline order; unknown types last. */
export function orderedPhaseLabels(scanTypes: readonly string[]): string[] {
  const known = SCAN_PHASES.filter((phase) => scanTypes.includes(phase.id)).map(
    (phase) => phase.label
  );
  const extra = scanTypes.filter((t) => !SCAN_PHASES.some((p) => p.id === t));
  return [...known, ...extra];
}

interface ScanPipelineSectionProps {
  scanTypes: string[];
  onTogglePhase: (phaseId: string) => void;
  portRange: string;
  onPortRangeChange: (value: string) => void;
  excludePorts: string;
  onExcludePortsChange: (value: string) => void;
  maxRetries: number;
  onMaxRetriesChange: (value: number) => void;
  aggressive: boolean;
  onAggressiveChange: (value: boolean) => void;
  parallel: boolean;
  onParallelChange: (value: boolean) => void;
}

export const ScanPipelineSection: React.FC<ScanPipelineSectionProps> = ({
  scanTypes,
  onTogglePhase,
  portRange,
  onPortRangeChange,
  excludePorts,
  onExcludePortsChange,
  maxRetries,
  onMaxRetriesChange,
  aggressive,
  onAggressiveChange,
  parallel,
  onParallelChange,
}) => {
  const enabledCount = SCAN_PHASES.filter((phase) =>
    scanTypes.includes(phase.id)
  ).length;

  return (
    <EditorSection
      id="profile-pipeline"
      icon={<Workflow className="h-4 w-4 text-violet-400" />}
      title="Scan pipeline"
      description="Phases run in order for every target. Click a phase to turn it on or off."
      aside={
        <span className="text-xs text-gray-400">
          {enabledCount} of {SCAN_PHASES.length} phases
        </span>
      }
      bodyClassName="space-y-5"
    >
      <div>
        <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {SCAN_PHASES.map((phase, index) => {
            const enabled = scanTypes.includes(phase.id);
            return (
              <li key={phase.id} className="relative">
                <button
                  type="button"
                  aria-pressed={enabled}
                  onClick={() => onTogglePhase(phase.id)}
                  className={cn(
                    "flex h-full w-full items-start gap-3 rounded-md border px-3 py-3 text-left transition-colors",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500",
                    enabled
                      ? "border-violet-500/50 bg-violet-500/10 hover:bg-violet-500/15"
                      : "border-dashed border-gray-700 bg-transparent hover:border-gray-600 hover:bg-gray-800/40"
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
                      enabled
                        ? "bg-violet-500 text-white"
                        : "border border-gray-600 text-gray-500"
                    )}
                    aria-hidden
                  >
                    {enabled ? <Check className="h-3 w-3" /> : index + 1}
                  </span>
                  <span className="min-w-0">
                    <span
                      className={cn(
                        "block text-sm font-medium",
                        enabled ? "text-white" : "text-gray-400"
                      )}
                    >
                      {phase.label}
                    </span>
                    <span className="mt-0.5 block text-xs text-gray-500">
                      {enabled ? phase.description : "Skipped"}
                    </span>
                  </span>
                </button>
                {index < SCAN_PHASES.length - 1 && (
                  <ChevronRight
                    aria-hidden
                    className="absolute -right-2.5 top-1/2 z-10 hidden h-4 w-4 -translate-y-1/2 text-gray-600 xl:block"
                  />
                )}
              </li>
            );
          })}
        </ol>
        {scanTypes.length === 0 && (
          <p className="mt-2 text-xs text-gray-400">
            Network scanning is off. Enable Agent Scan below to run only on connected agents.
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <Label htmlFor="portRange" className="text-xs text-gray-400">
            Port range
          </Label>
          <Input
            id="portRange"
            value={portRange}
            onChange={(e) => onPortRangeChange(e.target.value)}
            placeholder="Discovered ports"
            aria-describedby="portRange-hint"
            className="mt-1 border-gray-600 bg-gray-800/50 text-white placeholder:text-gray-500"
          />
          <p id="portRange-hint" className="mt-1 text-xs text-gray-500">
            e.g. 22,80,443 or 1-1000. Empty uses discovered ports.
          </p>
        </div>
        <div>
          <Label htmlFor="excludePorts" className="text-xs text-gray-400">
            Exclude ports
          </Label>
          <Input
            id="excludePorts"
            value={excludePorts}
            onChange={(e) => onExcludePortsChange(e.target.value)}
            placeholder="None"
            aria-describedby="excludePorts-hint"
            className="mt-1 border-gray-600 bg-gray-800/50 text-white placeholder:text-gray-500"
          />
          <p id="excludePorts-hint" className="mt-1 text-xs text-gray-500">Comma-separated, e.g. 22,3389</p>
        </div>
        <div>
          <Label htmlFor="maxRetries" className="text-xs text-gray-400">
            Max retries
          </Label>
          <NumberField
            id="maxRetries"
            min={1}
            max={5}
            value={maxRetries}
            onChange={onMaxRetriesChange}
            aria-describedby="maxRetries-hint"
          />
          <p id="maxRetries-hint" className="mt-1 text-xs text-gray-500">1 to 5 per probe</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <SwitchRow
          id="aggressive"
          label="Aggressive timing"
          description="Faster, but noisier on the network"
          control={
            <Switch
              id="aggressive"
              checked={aggressive}
              onCheckedChange={(checked) => onAggressiveChange(checked)}
            />
          }
        />
        <SwitchRow
          id="parallel"
          label="Parallel execution"
          description="Run scripts and modules concurrently"
          control={
            <Switch
              id="parallel"
              checked={parallel}
              onCheckedChange={(checked) => onParallelChange(checked)}
            />
          }
        />
      </div>
    </EditorSection>
  );
};

export default ScanPipelineSection;
