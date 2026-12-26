import React from "react";
import { Bot } from "lucide-react";
import { Button } from "~/components/lib/ui/button";
import { Label } from "~/components/lib/ui/label";
import { Switch } from "~/components/lib/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/lib/ui/select";
import type { AgentScanConfig, AgentScanMode } from "~/types/scanTypes";
import { EditorSection, NumberField } from "./EditorSection";

interface AgentScanSectionProps {
  value: AgentScanConfig;
  onChange: (value: AgentScanConfig) => void;
}

/** "2 agents and 1 template", or "" when the saved profile has no limits. */
function savedLimits({ agent_ids, template_filter }: AgentScanConfig): string {
  const part = (count: number, noun: string) =>
    count > 0 ? [`${count} ${noun}${count === 1 ? "" : "s"}`] : [];
  return [
    ...part(agent_ids.length, "agent"),
    ...part(template_filter?.length ?? 0, "template"),
  ].join(" and ");
}

export const AgentScanSection: React.FC<AgentScanSectionProps> = ({ value, onChange }) => {
  const update = (patch: Partial<AgentScanConfig>) => onChange({ ...value, ...patch });
  const limits = savedLimits(value);
  return (
    <EditorSection
      id="profile-agent-scan"
      icon={<Bot className="h-4 w-4 text-cyan-400" />}
      title="Agent scan"
      description={
        limits
          ? "Also run agent-based checks on hosts with a connected Sirius agent."
          : "Also run agent-based checks on hosts with a connected Sirius agent. Scans target all connected agents."
      }
      aside={
        <>
          <label
            htmlFor="agentScanEnabled"
            className="cursor-pointer text-xs text-gray-400"
          >
            {value.enabled ? "On" : "Off"}
          </label>
          <Switch
            id="agentScanEnabled"
            aria-label="Include agent scan"
            checked={value.enabled}
            onCheckedChange={(enabled) => update({ enabled })}
          />
        </>
      }
      bodyClassName="space-y-4"
    >
      {value.enabled ? (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <Label className="text-xs text-gray-400" htmlFor="agentScanMode">
                Mode
              </Label>
              <Select
                value={value.mode}
                onValueChange={(mode) => update({ mode: mode as AgentScanMode })}
              >
                <SelectTrigger
                  id="agentScanMode"
                  className="mt-1 border-gray-600 bg-gray-800/50 text-white"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-gray-600 bg-gray-900 text-white">
                  <SelectItem value="comprehensive">Templates and scripts</SelectItem>
                  <SelectItem value="templates-only">Templates only</SelectItem>
                  <SelectItem value="scripts-only">Scripts only</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="agentTimeout" className="text-xs text-gray-400">
                Timeout (seconds)
              </Label>
              <NumberField
                id="agentTimeout"
                min={30}
                max={3600}
                value={value.timeout}
                onChange={(timeout) => update({ timeout })}
                aria-describedby="agentTimeout-hint"
              />
              <p id="agentTimeout-hint" className="mt-1 text-xs text-gray-500">
                Per agent, 30 to 3600
              </p>
            </div>
            <div>
              <Label htmlFor="agentConcurrency" className="text-xs text-gray-400">
                Concurrency
              </Label>
              <NumberField
                id="agentConcurrency"
                min={1}
                max={20}
                value={value.concurrency}
                onChange={(concurrency) => update({ concurrency })}
                aria-describedby="agentConcurrency-hint"
              />
              <p id="agentConcurrency-hint" className="mt-1 text-xs text-gray-500">
                Template workers per agent, 1 to 20
              </p>
            </div>
          </div>
          {limits && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400">
              <span>This profile is limited to {limits}. The limit is kept when you save.</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => update({ agent_ids: [], template_filter: undefined })}
                className="h-7 border-gray-600 text-xs hover:bg-gray-800"
              >
                Remove limit
              </Button>
            </div>
          )}
        </>
      ) : null}
    </EditorSection>
  );
};

export default AgentScanSection;
