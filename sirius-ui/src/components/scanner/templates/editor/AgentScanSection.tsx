import React from "react";
import { Bot } from "lucide-react";
import { Input } from "~/components/lib/ui/input";
import { Label } from "~/components/lib/ui/label";
import { Switch } from "~/components/lib/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/lib/ui/select";
import { type AgentScanMode } from "~/types/scanTypes";
import { EditorSection } from "./EditorSection";

interface AgentScanSectionProps {
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
  mode: AgentScanMode;
  onModeChange: (value: AgentScanMode) => void;
  timeout: number;
  onTimeoutChange: (value: number) => void;
  concurrency: number;
  onConcurrencyChange: (value: number) => void;
}

export const AgentScanSection: React.FC<AgentScanSectionProps> = ({
  enabled,
  onEnabledChange,
  mode,
  onModeChange,
  timeout,
  onTimeoutChange,
  concurrency,
  onConcurrencyChange,
}) => (
  <EditorSection
    id="profile-agent-scan"
    icon={<Bot className="h-4 w-4 text-cyan-400" />}
    title="Agent scan"
    description="Also run agent-based checks on hosts with a connected Sirius agent. Scans target all connected agents unless you pick specific ones when starting a scan."
    aside={
      <>
        <label
          htmlFor="agentScanEnabled"
          className="cursor-pointer text-xs text-gray-400"
        >
          {enabled ? "On" : "Off"}
        </label>
        <Switch
          id="agentScanEnabled"
          aria-label="Include agent scan"
          checked={enabled}
          onCheckedChange={(checked) => onEnabledChange(checked)}
        />
      </>
    }
  >
    {enabled ? (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <Label className="text-xs text-gray-400" htmlFor="agentScanMode">
            Mode
          </Label>
          <Select
            value={mode}
            onValueChange={(value) => onModeChange(value as AgentScanMode)}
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
          <Input
            id="agentTimeout"
            type="number"
            min={30}
            max={3600}
            value={timeout}
            onChange={(e) =>
              onTimeoutChange(
                Math.max(30, Math.min(3600, parseInt(e.target.value) || 300))
              )
            }
            className="mt-1 border-gray-600 bg-gray-800/50 text-white"
          />
          <p className="mt-1 text-xs text-gray-500">Per agent, 30 to 3600</p>
        </div>
        <div>
          <Label htmlFor="agentConcurrency" className="text-xs text-gray-400">
            Concurrency
          </Label>
          <Input
            id="agentConcurrency"
            type="number"
            min={1}
            max={20}
            value={concurrency}
            onChange={(e) =>
              onConcurrencyChange(
                Math.max(1, Math.min(20, parseInt(e.target.value) || 5))
              )
            }
            className="mt-1 border-gray-600 bg-gray-800/50 text-white"
          />
          <p className="mt-1 text-xs text-gray-500">
            Template workers per agent, 1 to 20
          </p>
        </div>
      </div>
    ) : null}
  </EditorSection>
);

export default AgentScanSection;
