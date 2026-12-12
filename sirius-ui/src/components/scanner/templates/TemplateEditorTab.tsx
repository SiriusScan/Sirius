import React, { useState, useEffect, useMemo } from "react";
import { Button } from "~/components/lib/ui/button";
import { Input } from "~/components/lib/ui/input";
import { Label } from "~/components/lib/ui/label";
import { Textarea } from "~/components/lib/ui/textarea";
import { Badge } from "~/components/lib/ui/badge";
import { Checkbox } from "~/components/lib/ui/checkbox";
import {
  Save,
  X,
  CheckSquare,
  Square,
  AlertCircle,
  Loader2,
  Search,
  ChevronDown,
  ChevronRight,
  Filter,
  Settings2,
  Bot,
} from "lucide-react";
import { api } from "~/utils/api";
import ScriptTable from "../shared/ScriptTable";
import type { NmapScript } from "../nmap/mockScriptsData";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/lib/ui/select";
import { type AgentScanMode } from "~/types/scanTypes";
import { toast } from "sonner";
import {
  ALL_NSE_SCRIPTS,
  canonicalizeScriptId,
  canonicalizeScriptIds,
  buildEnabledScriptRefs,
  expandWildcardExcluding,
  hasVulnerabilityScanType,
  initialIncludeDefaults,
  isValidScribeModuleId,
  partitionScriptRefs,
} from "~/utils/nseScriptIds";
import ScribeModuleSelector from "./ScribeModuleSelector";
import ScribePolicySettings from "./ScribePolicySettings";
import {
  buildPolicyArgsPayload,
  formatPolicyArgIssue,
  readSavedPolicyArgs,
  reviewPolicyArgs,
  type ScribePolicyArgs,
} from "~/utils/scribePolicyArgs";

interface TemplateEditorTabProps {
  templateId?: string;
  onClose: () => void;
}

const TemplateEditorTab: React.FC<TemplateEditorTabProps> = ({
  templateId,
  onClose,
}) => {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // NSE refs (and the `*` wildcard) as stored; Scribe module ids are kept
  // separately and saved back as `scribe:<id>`.
  const [selectedScripts, setSelectedScripts] = useState<string[]>([]);
  const [selectedScribeModules, setSelectedScribeModules] = useState<string[]>([]);
  // Per-module Scribe settings, including ones for modules that are currently
  // deselected (not saved unless the module is selected again).
  const [scribePolicyArgs, setScribePolicyArgs] = useState<ScribePolicyArgs>({});
  // "Include Sirius default modules": the reserved `sirius:defaults` entry.
  // On for a new profile; set from the stored profile when editing.
  const [includeDefaults, setIncludeDefaults] = useState(true);
  const [storedIncludesDefaults, setStoredIncludesDefaults] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [groupByProtocol, setGroupByProtocol] = useState(true);
  const [filterMode, setFilterMode] = useState<
    "all" | "selected" | "unselected"
  >("all");
  const [collapsedProtocols, setCollapsedProtocols] = useState<Set<string>>(
    new Set()
  );

  // Scan options state
  const [scanTypes, setScanTypes] = useState<string[]>([
    "fingerprint",
    "enumeration",
    "vulnerability",
  ]);
  const [portRange, setPortRange] = useState("");
  const [aggressive, setAggressive] = useState(false);
  const [maxRetries, setMaxRetries] = useState(2);
  const [parallel, setParallel] = useState(true);
  const [excludePorts, setExcludePorts] = useState("");
  const [scanOptionsExpanded, setScanOptionsExpanded] = useState(false);

  // Agent scan config state
  const [agentScanEnabled, setAgentScanEnabled] = useState(false);
  const [agentScanMode, setAgentScanMode] = useState<AgentScanMode>("comprehensive");
  const [agentScanTimeout, setAgentScanTimeout] = useState(300);
  const [agentScanConcurrency, setAgentScanConcurrency] = useState(5);
  const [agentScanExpanded, setAgentScanExpanded] = useState(false);

  const utils = api.useContext();

  // Fetch existing template if editing
  const { data: existingTemplate } = api.templates.getTemplate.useQuery(
    { id: templateId! },
    { enabled: !!templateId }
  );

  // Check if this is a system profile (read-only)
  const isSystemProfile = existingTemplate?.type === "system";

  // Fetch scripts - with proper loading and error handling
  const {
    data: scripts,
    isLoading: scriptsLoading,
    error: scriptsError,
  } = api.store.getNseScripts.useQuery(undefined, {
    retry: 2,
    refetchOnWindowFocus: false,
  });

  const {
    data: scribeCatalog,
    isLoading: scribeLoading,
    error: scribeError,
    refetch: refetchScribeModules,
  } = api.store.getScribeModules.useQuery(undefined, {
    refetchOnWindowFocus: false,
  });
  const scribeModules = useMemo(
    () => scribeCatalog?.modules ?? [],
    [scribeCatalog]
  );
  // The engine understands `sirius:defaults` only when it publishes the
  // Scribe manifest.
  const defaultsSupported = scribeCatalog?.available === true;

  const availableScripts = useMemo(() => scripts ?? [], [scripts]);
  const availableCanonicalScriptIds = useMemo(
    () => canonicalizeScriptIds(availableScripts.map((script) => script.id)),
    [availableScripts]
  );
  const availableCanonicalIds = useMemo(
    () => new Set(availableCanonicalScriptIds),
    [availableCanonicalScriptIds]
  );
  const hasWildcardSelection = useMemo(
    () => selectedScripts.some((id) => canonicalizeScriptId(id) === ALL_NSE_SCRIPTS),
    [selectedScripts]
  );
  const selectedCanonicalIds = useMemo(
    () =>
      new Set(
        hasWildcardSelection
          ? availableCanonicalScriptIds
          : canonicalizeScriptIds(selectedScripts).filter(
              (id) => id !== ALL_NSE_SCRIPTS
            )
      ),
    [availableCanonicalScriptIds, hasWildcardSelection, selectedScripts]
  );
  const isScriptSelected = (scriptId: string) =>
    selectedCanonicalIds.has(canonicalizeScriptId(scriptId));

  // Initialize form with existing template data
  useEffect(() => {
    if (existingTemplate) {
      setName(existingTemplate.name);
      setDescription(existingTemplate.description ?? "");
      const refs = partitionScriptRefs(existingTemplate.enabled_scripts);
      const hasWildcard = refs.nse.some(
        (ref) => canonicalizeScriptId(ref) === ALL_NSE_SCRIPTS
      );
      setSelectedScripts(refs.nse);
      setSelectedScribeModules(refs.scribe);
      setScribePolicyArgs(readSavedPolicyArgs(existingTemplate.scribe_policy_args));
      setStoredIncludesDefaults(refs.includesDefaults);
      setIncludeDefaults(
        initialIncludeDefaults({
          isNew: false,
          profileType: existingTemplate.type,
          storedIncludesDefaults: refs.includesDefaults,
          hasWildcard,
        })
      );
      // Initialize scan options from existing template
      const opts = existingTemplate.scan_options;
      if (opts) {
        setScanTypes(
          opts.scan_types ?? ["fingerprint", "enumeration", "vulnerability"]
        );
        setPortRange(opts.port_range ?? "");
        setAggressive(opts.aggressive || false);
        setMaxRetries(opts.max_retries || 2);
        setParallel(opts.parallel ?? true);
        setExcludePorts(opts.exclude_ports?.join(", ") ?? "");
        // Load agent scan config
        if (opts.agent_scan) {
          setAgentScanEnabled(opts.agent_scan.enabled ?? false);
          setAgentScanMode(opts.agent_scan.mode ?? "comprehensive");
          setAgentScanTimeout(opts.agent_scan.timeout ?? 300);
          setAgentScanConcurrency(opts.agent_scan.concurrency ?? 5);
          if (opts.agent_scan.enabled) setAgentScanExpanded(true);
        }
      }
    }
  }, [existingTemplate]);

  // Check for missing scripts (scripts in profile but not in available list)
  const missingScripts = useMemo(() => {
    return canonicalizeScriptIds(selectedScripts).filter(
      (id) => id !== ALL_NSE_SCRIPTS && !availableCanonicalIds.has(id)
    );
  }, [availableCanonicalIds, selectedScripts]);

  // Valid selected scripts (only those that exist)
  const validSelectedScripts = useMemo(() => {
    if (hasWildcardSelection) {
      return availableCanonicalScriptIds;
    }

    return canonicalizeScriptIds(selectedScripts).filter((id) =>
      availableCanonicalIds.has(id)
    );
  }, [
    availableCanonicalIds,
    availableCanonicalScriptIds,
    hasWildcardSelection,
    selectedScripts,
  ]);

  // Check for invalid Scribe module references (malformed ids that the API will reject)
  const invalidScribeModules = useMemo(
    () => selectedScribeModules.filter((id) => !isValidScribeModuleId(id)),
    [selectedScribeModules]
  );

  // What is persisted: keep the `*` wildcard instead of expanding it, so
  // wildcard profiles round-trip and keep running default Scribe modules.
  // Explicit script references are preserved even if not yet synced to ValKey.
  const enabledScriptRefs = useMemo(
    () =>
      buildEnabledScriptRefs({
        nseRefs: hasWildcardSelection
          ? [ALL_NSE_SCRIPTS]
          : canonicalizeScriptIds(selectedScripts),
        scribeIds: selectedScribeModules,
        includeDefaults,
        defaultsSupported,
        storedIncludesDefaults,
      }),
    [
      defaultsSupported,
      hasWildcardSelection,
      includeDefaults,
      selectedScribeModules,
      selectedScripts,
      storedIncludesDefaults,
    ]
  );

  const scribeCatalogById = useMemo(
    () => new Map(scribeModules.map((module) => [module.id, module])),
    [scribeModules]
  );
  const scribePolicyArgsPayload = useMemo(
    () => buildPolicyArgsPayload(scribePolicyArgs, enabledScriptRefs),
    [enabledScriptRefs, scribePolicyArgs]
  );

  const vulnerabilityPhaseEnabled = useMemo(
    () => hasVulnerabilityScanType(scanTypes),
    [scanTypes]
  );
  const noScriptsForVulnerabilityPhase =
    vulnerabilityPhaseEnabled && enabledScriptRefs.length === 0;

  const createMutation = api.templates.createTemplate.useMutation({
    onSuccess: () => {
      void utils.templates.getTemplates.invalidate();
      onClose();
    },
    onError: (error) => {
      toast.error("Failed to create profile", {
        description: error.message || "Could not create this scan profile.",
      });
    },
  });

  const updateMutation = api.templates.updateTemplate.useMutation({
    onSuccess: () => {
      void utils.templates.getTemplates.invalidate();
      onClose();
    },
    onError: (error) => {
      toast.error("Failed to update profile", {
        description: error.message || "Could not update this scan profile.",
      });
    },
  });

  const handleToggleScript = (scriptId: string) => {
    const canonicalTarget = canonicalizeScriptId(scriptId);
    if (hasWildcardSelection) {
      // Unselecting one script from "all scripts" turns the wildcard into
      // the explicit list of every other available script and preserves
      // default Scribe modules via sirius:defaults.
      setSelectedScripts(
        expandWildcardExcluding(availableCanonicalScriptIds, [canonicalTarget])
      );
      setIncludeDefaults(true);
      return;
    }
    setSelectedScripts((prev) => {
      const alreadySelected = prev.some(
        (id) => canonicalizeScriptId(id) === canonicalTarget
      );
      if (alreadySelected) {
        return prev.filter((id) => canonicalizeScriptId(id) !== canonicalTarget);
      }
      return [...prev, scriptId];
    });
  };

  const handleSelectAll = () => {
    // Select all filtered scripts, not all available scripts
    const newSelections = filteredScripts.map((s) => canonicalizeScriptId(s.id));
    setSelectedScripts((prev) => {
      const next = [...prev];
      const selectedCanonical = new Set(
        prev.map((id) => canonicalizeScriptId(id)).filter(Boolean)
      );
      newSelections.forEach((id) => {
        if (id && !selectedCanonical.has(id)) {
          next.push(id);
          selectedCanonical.add(id);
        }
      });
      return next;
    });
  };

  const handleDeselectAll = () => {
    setSelectedScripts([]);
  };

  const handleToggleProtocol = (protocol: string) => {
    // Use filteredScripts instead of availableScripts to respect current filters
    const protocolScripts = filteredScripts
      .filter((s) => s.protocol === protocol)
      .map((s) => s.id);
    const protocolCanonicalIds = new Set(
      protocolScripts.map((id) => canonicalizeScriptId(id)).filter(Boolean)
    );

    const allSelected =
      protocolScripts.length > 0 &&
      protocolScripts.every((id) => isScriptSelected(id));

    if (allSelected) {
      if (hasWildcardSelection) {
        // Unselecting a protocol from "all scripts" expands the wildcard
        // cleanly and preserves default Scribe modules via sirius:defaults.
        setSelectedScripts(
          expandWildcardExcluding(availableCanonicalScriptIds, protocolScripts)
        );
        setIncludeDefaults(true);
        return;
      }
      setSelectedScripts((prev) =>
        prev.filter((id) => !protocolCanonicalIds.has(canonicalizeScriptId(id)))
      );
    } else {
      setSelectedScripts((prev) => {
        const next = [...prev];
        const selectedCanonical = new Set(
          prev.map((id) => canonicalizeScriptId(id)).filter(Boolean)
        );
        protocolScripts.forEach((id) => {
          const canonical = canonicalizeScriptId(id);
          if (canonical && !selectedCanonical.has(canonical)) {
            next.push(canonical);
            selectedCanonical.add(canonical);
          }
        });
        return next;
      });
    }
  };

  const toggleProtocolCollapse = (protocol: string) => {
    setCollapsedProtocols((prev) => {
      const next = new Set(prev);
      if (next.has(protocol)) {
        next.delete(protocol);
      } else {
        next.add(protocol);
      }
      return next;
    });
  };

  const expandAll = () => setCollapsedProtocols(new Set());
  const collapseAll = () =>
    setCollapsedProtocols(new Set(Object.keys(scriptsByProtocol)));

  const validateBeforeSave = (targetName: string): boolean => {
    if (!targetName.trim()) {
      toast.error("Profile name is required");
      return false;
    }
    if (scanTypes.length === 0) {
      toast.error("At least one scan phase is required");
      return false;
    }
    const policyReview = reviewPolicyArgs(
      scribePolicyArgsPayload,
      enabledScriptRefs,
      scribeCatalogById
    );
    if (policyReview.errors.length > 0) {
      toast.error("Fix Scribe module settings before saving", {
        description: policyReview.errors.slice(0, 3).map(formatPolicyArgIssue).join("; "),
      });
      return false;
    }
    if (policyReview.warnings.length > 0) {
      toast.warning("Some saved Scribe module settings are kept unchanged", {
        description: policyReview.warnings.slice(0, 3).map(formatPolicyArgIssue).join("; "),
      });
    }
    if (missingScripts.length > 0) {
      toast.warning("Profile includes scripts not yet in the local catalog", {
        description: "Saving anyway; the scanner will run available scripts and warn on missing ones.",
      });
    }
    if (invalidScribeModules.length > 0) {
      toast.warning("Profile includes non-standard Scribe module references", {
        description: "Saving anyway; the scanner will warn and skip unrecognized entries.",
      });
    }
    if (noScriptsForVulnerabilityPhase) {
      toast.warning("No explicit scripts or modules selected for Vulnerability phase", {
        description: "Saving anyway; the scanner will run service detection (-sV).",
      });
    }
    if (scribeError) {
      toast.warning("Scribe module catalog could not be loaded", {
        description: "Saving anyway with existing selections preserved.",
      });
    }
    return true;
  };

  const buildProfilePayload = (targetName: string) => ({
    name: targetName.trim(),
    description: description.trim(),
    enabled_scripts: enabledScriptRefs,
    // Always explicit: the editor owns these settings, and {} clears them.
    scribe_policy_args: scribePolicyArgsPayload,
    type: "custom" as const,
    scan_options: {
      scan_types: scanTypes,
      port_range: portRange,
      aggressive: aggressive,
      max_retries: maxRetries,
      parallel: parallel,
      exclude_ports: excludePorts
        ? excludePorts
            .split(",")
            .map((p) => p.trim())
            .filter(Boolean)
        : undefined,
      agent_scan: agentScanEnabled
        ? {
            enabled: true,
            mode: agentScanMode,
            agent_ids: [] as string[],
            timeout: agentScanTimeout,
            concurrency: agentScanConcurrency,
          }
        : undefined,
    },
  });

  const handleSave = () => {
    if (!validateBeforeSave(name)) return;
    const baseData = buildProfilePayload(name);

    if (templateId && !isSystemProfile) {
      // Update existing custom profile
      updateMutation.mutate({ id: templateId, ...baseData });
    } else {
      // Create new profile (either new or copy of system profile)
      const newId = `custom-${Date.now()}-${Math.random()
        .toString(36)
        .substr(2, 9)}`;
      createMutation.mutate({ id: newId, ...baseData });
    }
  };

  const handleSaveAsCopy = () => {
    const baseName = (existingTemplate?.name ?? name).trim();
    const copyName = baseName ? `${baseName} (Copy)` : "";
    if (!validateBeforeSave(copyName)) return;

    const newId = `custom-${Date.now()}-${Math.random()
      .toString(36)
      .substr(2, 9)}`;
    createMutation.mutate({ id: newId, ...buildProfilePayload(copyName) });
  };

  const isLoading = createMutation.isLoading || updateMutation.isLoading;

  // Filter and search scripts
  const filteredScripts = useMemo(() => {
    let filtered = availableScripts;

    // Apply search
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (script) =>
          script.name.toLowerCase().includes(query) ||
          script.description.toLowerCase().includes(query) ||
          script.tags.some((tag) => tag.toLowerCase().includes(query)) ||
          script.author.toLowerCase().includes(query)
      );
    }

    // Apply filter mode
    if (filterMode === "selected") {
      filtered = filtered.filter((script) =>
        selectedCanonicalIds.has(canonicalizeScriptId(script.id))
      );
    } else if (filterMode === "unselected") {
      filtered = filtered.filter(
        (script) => !selectedCanonicalIds.has(canonicalizeScriptId(script.id))
      );
    }

    return filtered;
  }, [availableScripts, searchQuery, filterMode, selectedCanonicalIds]);

  // Group scripts by protocol
  const scriptsByProtocol = useMemo(() => {
    const grouped: Record<string, NmapScript[]> = {};
    filteredScripts.forEach((script) => {
      const protocol = script.protocol || "other";
      if (!grouped[protocol]) {
        grouped[protocol] = [];
      }
      grouped[protocol]!.push(script);
    });
    return grouped;
  }, [filteredScripts]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h4 className="text-md font-medium text-white">
            {templateId ? "Edit Profile" : "Create New Profile"}
          </h4>
          {isSystemProfile && (
            <p className="mt-1 text-xs text-yellow-400">
              System profiles are read-only. Create a copy to customize.
            </p>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={onClose}
          className="border-gray-600 text-white hover:bg-gray-700"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Template Info */}
      <div className="space-y-4 rounded-md border border-gray-700 bg-gray-800/20 p-4">
        <div>
          <Label htmlFor="templateName" className="text-gray-400">
            Profile Name
          </Label>
          <Input
            id="templateName"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Web Application Security Scan"
            disabled={isSystemProfile}
            className="mt-1 border-gray-600 bg-gray-800/50 text-white disabled:opacity-60"
          />
        </div>
        <div>
          <Label htmlFor="templateDescription" className="text-gray-400">
            Description
          </Label>
          <Textarea
            id="templateDescription"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what this profile is for..."
            disabled={isSystemProfile}
            className="mt-1 border-gray-600 bg-gray-800/50 text-white disabled:opacity-60"
            rows={3}
          />
        </div>
      </div>

      {/* Scan Options - Collapsible */}
      <div className="rounded-md border border-gray-700 bg-gray-800/20">
        <div
          className="flex cursor-pointer items-center justify-between p-4 transition-colors hover:bg-gray-700/30"
          onClick={() => setScanOptionsExpanded(!scanOptionsExpanded)}
        >
          <div className="flex items-center gap-2">
            {scanOptionsExpanded ? (
              <ChevronDown className="h-4 w-4 text-gray-400" />
            ) : (
              <ChevronRight className="h-4 w-4 text-gray-400" />
            )}
            <Settings2 className="h-4 w-4 text-violet-400" />
            <span className="font-medium text-white">Scan Options</span>
            <span className="text-xs text-gray-500">
              {scanTypes.length} phases, {portRange || "auto"} ports
            </span>
          </div>
          <span className="text-xs text-gray-500">
            Click to {scanOptionsExpanded ? "collapse" : "expand"}
          </span>
        </div>

        {scanOptionsExpanded && (
          <div className="space-y-6 border-t border-gray-700 p-4">
            {/* Scan Phases */}
            <div>
              <Label className="mb-3 block text-gray-400">Scan Phases</Label>
              <div className="grid grid-cols-2 gap-3">
                {[
                  {
                    id: "fingerprint",
                    label: "Fingerprint",
                    desc: "Host liveness & OS detection",
                  },
                  {
                    id: "enumeration",
                    label: "Enumeration",
                    desc: "Port discovery via Naabu",
                  },
                  {
                    id: "discovery",
                    label: "Discovery",
                    desc: "Broader port discovery",
                  },
                  {
                    id: "vulnerability",
                    label: "Vulnerability",
                    desc: "NSE script scanning",
                  },
                ].map((phase) => (
                  <div
                    key={phase.id}
                    className="flex items-start gap-2 rounded-md border border-gray-700 bg-gray-800/30 p-3"
                  >
                    <Checkbox
                      id={`phase-${phase.id}`}
                      checked={scanTypes.includes(phase.id)}
                      disabled={isSystemProfile}
                      onCheckedChange={(checked) => {
                        if (checked) {
                          setScanTypes((prev) => [...prev, phase.id]);
                        } else {
                          setScanTypes((prev) =>
                            prev.filter((t) => t !== phase.id)
                          );
                        }
                      }}
                    />
                    <div>
                      <Label
                        htmlFor={`phase-${phase.id}`}
                        className="cursor-pointer text-sm text-white"
                      >
                        {phase.label}
                      </Label>
                      <p className="text-xs text-gray-500">{phase.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
              {scanTypes.length === 0 && (
                <p className="mt-2 text-xs text-red-400">
                  At least one scan phase is required
                </p>
              )}
            </div>

            {/* Port Configuration */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="portRange" className="text-gray-400">
                  Port Range
                </Label>
                <Input
                  id="portRange"
                  value={portRange}
                  onChange={(e) => setPortRange(e.target.value)}
                  placeholder="e.g., 22,80,443 or 1-1000"
                  disabled={isSystemProfile}
                  className="mt-1 border-gray-600 bg-gray-800/50 text-white disabled:opacity-60"
                />
                <p className="mt-1 text-xs text-gray-500">
                  Leave empty to use discovered ports (recommended)
                </p>
              </div>
              <div>
                <Label htmlFor="excludePorts" className="text-gray-400">
                  Exclude Ports
                </Label>
                <Input
                  id="excludePorts"
                  value={excludePorts}
                  onChange={(e) => setExcludePorts(e.target.value)}
                  placeholder="e.g., 22,3389"
                  disabled={isSystemProfile}
                  className="mt-1 border-gray-600 bg-gray-800/50 text-white disabled:opacity-60"
                />
                <p className="mt-1 text-xs text-gray-500">
                  Comma-separated ports to skip
                </p>
              </div>
            </div>

            {/* Scan Behavior */}
            <div className="grid grid-cols-3 gap-4">
              <div className="flex items-center gap-3 rounded-md border border-gray-700 bg-gray-800/30 p-3">
                <Checkbox
                  id="aggressive"
                  checked={aggressive}
                  disabled={isSystemProfile}
                  onCheckedChange={(checked) => setAggressive(!!checked)}
                />
                <div>
                  <Label
                    htmlFor="aggressive"
                    className="cursor-pointer text-sm text-white"
                  >
                    Aggressive Mode
                  </Label>
                  <p className="text-xs text-gray-500">Faster but noisier</p>
                </div>
              </div>
              <div className="flex items-center gap-3 rounded-md border border-gray-700 bg-gray-800/30 p-3">
                <Checkbox
                  id="parallel"
                  checked={parallel}
                  disabled={isSystemProfile}
                  onCheckedChange={(checked) => setParallel(!!checked)}
                />
                <div>
                  <Label
                    htmlFor="parallel"
                    className="cursor-pointer text-sm text-white"
                  >
                    Parallel Execution
                  </Label>
                  <p className="text-xs text-gray-500">
                    Run scripts in parallel
                  </p>
                </div>
              </div>
              <div>
                <Label htmlFor="maxRetries" className="text-gray-400">
                  Max Retries
                </Label>
                <Input
                  id="maxRetries"
                  type="number"
                  min={1}
                  max={5}
                  value={maxRetries}
                  onChange={(e) =>
                    setMaxRetries(
                      Math.max(1, Math.min(5, parseInt(e.target.value) || 2))
                    )
                  }
                  disabled={isSystemProfile}
                  className="mt-1 border-gray-600 bg-gray-800/50 text-white disabled:opacity-60"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Agent Scan Configuration - Collapsible */}
      <div className="rounded-md border border-gray-700 bg-gray-800/20">
        <div
          className="flex cursor-pointer items-center justify-between p-4 transition-colors hover:bg-gray-700/30"
          onClick={() => setAgentScanExpanded(!agentScanExpanded)}
        >
          <div className="flex items-center gap-2">
            {agentScanExpanded ? (
              <ChevronDown className="h-4 w-4 text-gray-400" />
            ) : (
              <ChevronRight className="h-4 w-4 text-gray-400" />
            )}
            <Bot className="h-4 w-4 text-cyan-400" />
            <span className="font-medium text-white">Agent Scan</span>
            {agentScanEnabled ? (
              <Badge className="bg-cyan-600/20 text-cyan-300">Enabled</Badge>
            ) : (
              <span className="text-xs text-gray-500">Disabled</span>
            )}
          </div>
          <span className="text-xs text-gray-500">
            Click to {agentScanExpanded ? "collapse" : "expand"}
          </span>
        </div>

        {agentScanExpanded && (
          <div className="space-y-6 border-t border-gray-700 p-4">
            {/* Enable Toggle */}
            <div className="flex items-center gap-3 rounded-md border border-gray-700 bg-gray-800/30 p-3">
              <Checkbox
                id="agentScanEnabled"
                checked={agentScanEnabled}
                disabled={isSystemProfile}
                onCheckedChange={(checked) => setAgentScanEnabled(!!checked)}
              />
              <div>
                <Label
                  htmlFor="agentScanEnabled"
                  className="cursor-pointer text-sm text-white"
                >
                  Include Agent Scan
                </Label>
                <p className="text-xs text-gray-500">
                  Run agent-based vulnerability scans alongside network scans
                </p>
              </div>
            </div>

            {agentScanEnabled && (
              <>
                {/* Scan Mode */}
                <div>
                  <Label className="text-gray-400">Scan Mode</Label>
                  <Select
                    value={agentScanMode}
                    onValueChange={(v) => setAgentScanMode(v as AgentScanMode)}
                    disabled={isSystemProfile}
                  >
                    <SelectTrigger className="mt-1 border-gray-600 bg-gray-800/50 text-white">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="border-gray-600 bg-gray-900 text-white">
                      <SelectItem value="comprehensive">
                        Comprehensive (Templates + Scripts)
                      </SelectItem>
                      <SelectItem value="templates-only">
                        Templates Only
                      </SelectItem>
                      <SelectItem value="scripts-only">
                        Scripts Only
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="mt-1 text-xs text-gray-500">
                    Determines which agent scan modules to execute
                  </p>
                </div>

                {/* Timeout and Concurrency */}
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="agentTimeout" className="text-gray-400">
                      Timeout (seconds)
                    </Label>
                    <Input
                      id="agentTimeout"
                      type="number"
                      min={30}
                      max={3600}
                      value={agentScanTimeout}
                      onChange={(e) =>
                        setAgentScanTimeout(
                          Math.max(30, Math.min(3600, parseInt(e.target.value) || 300))
                        )
                      }
                      disabled={isSystemProfile}
                      className="mt-1 border-gray-600 bg-gray-800/50 text-white disabled:opacity-60"
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      Max time per agent (30-3600s)
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="agentConcurrency" className="text-gray-400">
                      Concurrency
                    </Label>
                    <Input
                      id="agentConcurrency"
                      type="number"
                      min={1}
                      max={20}
                      value={agentScanConcurrency}
                      onChange={(e) =>
                        setAgentScanConcurrency(
                          Math.max(1, Math.min(20, parseInt(e.target.value) || 5))
                        )
                      }
                      disabled={isSystemProfile}
                      className="mt-1 border-gray-600 bg-gray-800/50 text-white disabled:opacity-60"
                    />
                    <p className="mt-1 text-xs text-gray-500">
                      Parallel template workers per agent (1-20)
                    </p>
                  </div>
                </div>

                {/* Info notice */}
                <div className="rounded-md border border-cyan-500/20 bg-cyan-500/5 p-3">
                  <p className="text-xs text-cyan-300">
                    Agent scans target all connected agents by default. You can
                    select specific agents when starting a scan from the Scan Controls.
                  </p>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Script Selection */}
      {scriptsLoading ? (
        <div className="flex items-center justify-center rounded-md border border-gray-700 bg-gray-800/20 p-12">
          <div className="flex flex-col items-center gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-violet-400" />
            <p className="text-sm text-gray-400">Loading NSE scripts...</p>
          </div>
        </div>
      ) : scriptsError ? (
        <div className="rounded-md border border-red-500/30 bg-red-500/5 p-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-red-400" />
            <div>
              <h5 className="font-medium text-red-300">
                Failed to Load Scripts
              </h5>
              <p className="mt-1 text-sm text-red-400">
                Unable to fetch NSE scripts from the backend. Please ensure the
                sirius-valkey service is running and scripts are initialized.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void utils.store.getNseScripts.invalidate()}
                className="mt-3 border-red-500/30 text-red-300 hover:bg-red-500/10"
              >
                Retry
              </Button>
            </div>
          </div>
        </div>
      ) : availableScripts.length === 0 ? (
        <div className="rounded-md border border-yellow-500/30 bg-yellow-500/5 p-6 text-center">
          <AlertCircle className="mx-auto mb-3 h-8 w-8 text-yellow-400" />
          <h5 className="mb-2 font-medium text-yellow-300">
            No NSE Scripts Available
          </h5>
          <p className="text-sm text-yellow-400">
            No NSE scripts found in the database. Initialize scripts using the
            scanner to populate them.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Missing scripts warning */}
          {missingScripts.length > 0 && (
            <div className="rounded-md border border-yellow-500/30 bg-yellow-500/5 p-3">
              <div className="flex items-start gap-2">
                <AlertCircle className="h-5 w-5 text-yellow-400" />
                <div>
                  <p className="text-sm font-medium text-yellow-300">
                    {missingScripts.length} Selected Scripts Not Found
                  </p>
                  <p className="text-xs text-yellow-400">
                    This profile references {missingScripts.length} script
                    {missingScripts.length !== 1 ? "s" : ""} that{" "}
                    {missingScripts.length !== 1 ? "are" : "is"} not in the
                    current NSE script database.
                    {missingScripts.length <= 5 && (
                      <span className="ml-1">
                        ({missingScripts.join(", ")})
                      </span>
                    )}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      // Remove missing scripts from selection
                      setSelectedScripts(validSelectedScripts);
                    }}
                    className="mt-2 border-yellow-500/30 text-yellow-300 hover:bg-yellow-500/10"
                  >
                    Remove Missing Scripts
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Header with counts and actions */}
          <div className="flex items-center justify-between">
            <div>
              <h5 className="text-sm font-medium text-white">
                NSE Scripts ({validSelectedScripts.length} of{" "}
                {availableScripts.length} selected)
                {missingScripts.length > 0 && (
                  <span className="ml-2 text-xs text-yellow-400">
                    + {missingScripts.length} missing
                  </span>
                )}
              </h5>
              <p className="text-xs text-gray-400">
                {filteredScripts.length < availableScripts.length && (
                  <span className="text-violet-400">
                    Showing {filteredScripts.length} matching scripts
                  </span>
                )}
                {filteredScripts.length === availableScripts.length && (
                  <span>
                    Choose which NSE scripts to include in this profile
                  </span>
                )}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleSelectAll}
                className="border-gray-600 hover:bg-gray-700"
              >
                <CheckSquare className="mr-1 h-3 w-3" />
                Select All
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleDeselectAll}
                className="border-gray-600 hover:bg-gray-700"
              >
                <Square className="mr-1 h-3 w-3" />
                Clear
              </Button>
            </div>
          </div>

          {/* Search and Filter Bar */}
          <div className="flex gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <Input
                placeholder="Search scripts by name, description, tags, or author..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="border-gray-600 bg-gray-800/50 pl-10 text-white placeholder:text-gray-500"
              />
            </div>
            <div className="flex gap-2">
              <Button
                variant={filterMode === "all" ? "default" : "outline"}
                size="sm"
                onClick={() => setFilterMode("all")}
              >
                All
              </Button>
              <Button
                variant={filterMode === "selected" ? "default" : "outline"}
                size="sm"
                onClick={() => setFilterMode("selected")}
              >
                <Filter className="mr-1 h-3 w-3" />
                Selected ({validSelectedScripts.length})
                {missingScripts.length > 0 && (
                  <span className="ml-1 text-xs opacity-60">
                    +{missingScripts.length}
                  </span>
                )}
              </Button>
              <Button
                variant={filterMode === "unselected" ? "default" : "outline"}
                size="sm"
                onClick={() => setFilterMode("unselected")}
              >
                Unselected
              </Button>
            </div>
          </div>

          {/* Group by protocol checkbox + expand/collapse */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Checkbox
                id="groupByProtocol"
                checked={groupByProtocol}
                onCheckedChange={(checked) => setGroupByProtocol(!!checked)}
              />
              <Label
                htmlFor="groupByProtocol"
                className="text-sm text-gray-400"
              >
                Group by protocol
              </Label>
            </div>
            {groupByProtocol && Object.keys(scriptsByProtocol).length > 0 && (
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={expandAll}
                  className="h-7 text-xs text-gray-400 hover:text-white"
                >
                  Expand All
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={collapseAll}
                  className="h-7 text-xs text-gray-400 hover:text-white"
                >
                  Collapse All
                </Button>
              </div>
            )}
          </div>

          {groupByProtocol ? (
            <div className="space-y-3">
              {Object.entries(scriptsByProtocol).length === 0 ? (
                <div className="rounded-md border border-gray-700 bg-gray-800/20 p-8 text-center">
                  <p className="text-sm text-gray-400">
                    No scripts match your current filters
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchQuery("");
                      setFilterMode("all");
                    }}
                    className="mt-3 border-gray-600 hover:bg-gray-700"
                  >
                    Clear Filters
                  </Button>
                </div>
              ) : (
                Object.entries(scriptsByProtocol).map(
                  ([protocol, protocolScripts]) => {
                    const allSelected = protocolScripts.every((s) =>
                      isScriptSelected(s.id)
                    );
                    const someSelected = protocolScripts.some((s) =>
                      isScriptSelected(s.id)
                    );
                    const selectedCount = protocolScripts.filter((s) =>
                      isScriptSelected(s.id)
                    ).length;
                    const isCollapsed = collapsedProtocols.has(protocol);

                    return (
                      <div
                        key={protocol}
                        className="rounded-md border border-gray-700 bg-gray-800/20"
                      >
                        {/* Protocol Header - Collapsible */}
                        <div
                          className="flex cursor-pointer items-center gap-3 border-b border-gray-700 p-3 transition-colors hover:bg-gray-700/30"
                          onClick={() => toggleProtocolCollapse(protocol)}
                        >
                          {isCollapsed ? (
                            <ChevronRight className="h-4 w-4 text-gray-400" />
                          ) : (
                            <ChevronDown className="h-4 w-4 text-gray-400" />
                          )}
                          <Checkbox
                            checked={allSelected}
                            onCheckedChange={() =>
                              handleToggleProtocol(protocol)
                            }
                            onClick={(e) => e.stopPropagation()}
                            className={
                              someSelected && !allSelected ? "opacity-50" : ""
                            }
                          />
                          <Badge
                            variant="outline"
                            className="bg-violet-800/20 text-violet-200"
                          >
                            {protocol}
                          </Badge>
                          <span className="text-sm text-gray-400">
                            {protocolScripts.length}{" "}
                            {protocolScripts.length === 1
                              ? "script"
                              : "scripts"}
                          </span>
                          {selectedCount > 0 && (
                            <Badge className="bg-green-600/20 text-green-300">
                              {selectedCount} selected
                            </Badge>
                          )}
                          <div className="flex-1" /> {/* Spacer */}
                          <span className="text-xs text-gray-500">
                            Click to {isCollapsed ? "expand" : "collapse"}
                          </span>
                        </div>

                        {/* Protocol Scripts - Collapsible */}
                        {!isCollapsed && (
                          <div className="p-2">
                            <ScriptTable
                              scripts={protocolScripts}
                              showCheckboxes={true}
                              selectedScripts={Array.from(selectedCanonicalIds)}
                              onToggleScript={handleToggleScript}
                            />
                          </div>
                        )}
                      </div>
                    );
                  }
                )
              )}
            </div>
          ) : (
            <ScriptTable
              scripts={filteredScripts}
              showCheckboxes={true}
              selectedScripts={Array.from(selectedCanonicalIds)}
              onToggleScript={handleToggleScript}
            />
          )}
        </div>
      )}

      {/* Scribe module selection */}
      {scribeError ? (
        <div className="rounded-md border border-red-500/30 bg-red-500/5 p-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-red-400" />
            <div>
              <h5 className="font-medium text-red-300">
                Failed to Load Scribe Modules
              </h5>
              <p className="mt-1 text-sm text-yellow-300">
                Unable to read Scribe module status from ValKey. You can still save
                this profile and existing selections will be preserved.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void refetchScribeModules()}
                className="mt-3 border-red-500/30 text-red-300 hover:bg-red-500/10"
              >
                Retry
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <ScribeModuleSelector
          modules={scribeModules}
          selectedIds={selectedScribeModules}
          onChange={setSelectedScribeModules}
          defaultsApply={
            vulnerabilityPhaseEnabled &&
            (isSystemProfile ||
              hasWildcardSelection ||
              (defaultsSupported ? includeDefaults : storedIncludesDefaults))
          }
          inactiveReason={
            !vulnerabilityPhaseEnabled
              ? "The Vulnerability scan phase is disabled, so Scribe modules (including Sirius defaults) will not run with this profile. Stored selections are preserved."
              : undefined
          }
          isLoading={scribeLoading}
          defaultsToggle={
            defaultsSupported
              ? {
                  checked: isSystemProfile
                    ? vulnerabilityPhaseEnabled
                    : hasWildcardSelection
                    ? vulnerabilityPhaseEnabled
                    : includeDefaults,
                  onChange: setIncludeDefaults,
                  lockedReason: isSystemProfile
                    ? vulnerabilityPhaseEnabled
                      ? "Built-in profiles always include Sirius default modules. A copy of this profile includes them too."
                      : "This built-in profile does not include the Vulnerability scan phase, so default Scribe modules do not run."
                    : hasWildcardSelection
                    ? vulnerabilityPhaseEnabled
                      ? "This profile runs all NSE scripts (*), which always includes Sirius default modules."
                      : "This profile stores the wildcard (*), but default Scribe modules only run when the Vulnerability scan phase is enabled."
                    : undefined,
                }
              : undefined
          }
        />
      )}

      <ScribePolicySettings
        modules={scribeModules}
        catalogLoaded={!!scribeCatalog && !scribeError}
        policyArgsReported={scribeCatalog?.policyArgsReported === true}
        enabledScripts={enabledScriptRefs}
        args={scribePolicyArgs}
        onChange={setScribePolicyArgs}
      />

      {/* Sticky Save Bar */}
      <div className="sticky bottom-0 z-10 flex justify-between gap-2 border-t border-gray-700 bg-gray-900/95 p-4 backdrop-blur-sm">
        <div className="flex flex-wrap items-center gap-3 text-sm text-gray-400">
          {validSelectedScripts.length > 0 && (
            <span>
              {validSelectedScripts.length} script
              {validSelectedScripts.length !== 1 ? "s" : ""} selected
            </span>
          )}
          {selectedScribeModules.length > 0 && (
            <span>
              {selectedScribeModules.length} Scribe module
              {selectedScribeModules.length !== 1 ? "s" : ""} selected
            </span>
          )}
          {missingScripts.length > 0 && (
            <span className="text-yellow-400">
              + {missingScripts.length} missing
            </span>
          )}
          {invalidScribeModules.length > 0 && (
            <span className="text-yellow-400">
              {invalidScribeModules.length} non-standard Scribe ref
              {invalidScribeModules.length !== 1 ? "s" : ""} (warning)
            </span>
          )}
          {noScriptsForVulnerabilityPhase && (
            <span className="text-yellow-400">
              No scripts/modules selected — Vulnerability phase will run service
              detection (-sV)
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={onClose}
            className="border-gray-600 text-white hover:bg-gray-700"
            disabled={isLoading}
          >
            Cancel
          </Button>
          {isSystemProfile ? (
            <Button
              onClick={handleSaveAsCopy}
              disabled={
                !(existingTemplate?.name ?? name).trim() ||
                scanTypes.length === 0 ||
                isLoading
              }
            >
              <Save className="mr-2 h-4 w-4" />
              Save as Copy
            </Button>
          ) : (
            <Button
              onClick={handleSave}
              disabled={
                !name.trim() ||
                scanTypes.length === 0 ||
                isLoading
              }
            >
              <Save className="mr-2 h-4 w-4" />
              {isLoading
                ? "Saving..."
                : templateId
                ? "Update Profile"
                : "Create Profile"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};

export default TemplateEditorTab;
