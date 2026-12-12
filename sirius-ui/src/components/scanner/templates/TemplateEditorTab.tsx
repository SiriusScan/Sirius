import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Info,
  Loader2,
  Save,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "~/components/lib/ui/badge";
import { Button } from "~/components/lib/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/lib/ui/dialog";
import { Input } from "~/components/lib/ui/input";
import { Label } from "~/components/lib/ui/label";
import { Textarea } from "~/components/lib/ui/textarea";
import { cn } from "~/components/lib/utils";
import { type AgentScanMode } from "~/types/scanTypes";
import { api } from "~/utils/api";
import {
  ALL_NSE_SCRIPTS,
  buildEnabledScriptRefs,
  canonicalizeScriptId,
  canonicalizeScriptIds,
  expandWildcardExcluding,
  hasVulnerabilityScanType,
  initialIncludeDefaults,
  isValidScribeModuleId,
  partitionScriptRefs,
} from "~/utils/nseScriptIds";
import { nseCheckItems, scribeCheckItems } from "~/utils/profileChecks";
import { ScribeModuleViewer } from "../nmap/ScribeModuleLibrary";
import { AgentScanSection } from "./editor/AgentScanSection";
import { ChecksPicker } from "./editor/ChecksPicker";
import { EditorSection } from "./editor/EditorSection";
import {
  SCAN_PHASES,
  ScanPipelineSection,
  orderedPhaseLabels,
} from "./editor/ScanPipelineSection";

interface TemplateEditorTabProps {
  /** Profile to edit; omitted when creating a new profile. */
  templateId?: string;
  onClose: () => void;
}

const DEFAULT_SCAN_TYPES = ["fingerprint", "enumeration", "vulnerability"];

function newProfileId() {
  return `custom-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

function listPreview(ids: string[], max = 4) {
  const shown = ids.slice(0, max).join(", ");
  return ids.length > max ? `${shown}, +${ids.length - max} more` : shown;
}

interface EditorIssue {
  key: string;
  tone: "warning" | "info";
  message: React.ReactNode;
  action?: { label: string; onClick: () => void };
}

/**
 * Scan profile editor. Mount it with a `key` per profile so each profile
 * starts from fresh state. Built-in (system) profiles are never changed in
 * place: saving one creates a custom copy.
 */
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
  // "Sirius default modules": the reserved `sirius:defaults` entry. On for a
  // new profile; set from the stored profile when editing.
  const [includeDefaults, setIncludeDefaults] = useState(true);
  const [storedIncludesDefaults, setStoredIncludesDefaults] = useState(false);

  const [scanTypes, setScanTypes] = useState<string[]>(DEFAULT_SCAN_TYPES);
  const [portRange, setPortRange] = useState("");
  const [aggressive, setAggressive] = useState(false);
  const [maxRetries, setMaxRetries] = useState(2);
  const [parallel, setParallel] = useState(true);
  const [excludePorts, setExcludePorts] = useState("");

  const [agentScanEnabled, setAgentScanEnabled] = useState(false);
  const [agentScanMode, setAgentScanMode] = useState<AgentScanMode>("comprehensive");
  const [agentScanTimeout, setAgentScanTimeout] = useState(300);
  const [agentScanConcurrency, setAgentScanConcurrency] = useState(5);

  const [dirty, setDirty] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [inspectingScribeId, setInspectingScribeId] = useState<string | null>(null);
  const initializedFor = useRef<string | null>(null);
  // The action bar is portalled to <body>: the app layout's overflow-x
  // makes its column a scroll container, so position: sticky never pins.
  const [portalReady, setPortalReady] = useState(false);
  useEffect(() => setPortalReady(true), []);

  const touch = () => setDirty(true);
  const utils = api.useContext();

  const {
    data: existingTemplate,
    isLoading: templateLoading,
    error: templateError,
    refetch: refetchTemplate,
  } = api.templates.getTemplate.useQuery(
    { id: templateId ?? "" },
    // Always load the stored profile fresh: the form is initialized once, so
    // a cached copy could otherwise be saved over newer changes.
    { enabled: !!templateId, refetchOnWindowFocus: false, cacheTime: 0, staleTime: 0 }
  );
  const isSystemProfile = existingTemplate?.type === "system";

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
  const scribeModules = useMemo(() => scribeCatalog?.modules ?? [], [scribeCatalog]);
  // The engine understands `sirius:defaults` only when it publishes the
  // Scribe manifest.
  const defaultsSupported = scribeCatalog?.available === true;

  // ── Load the stored profile once ──────────────────────────────────────────
  useEffect(() => {
    if (!existingTemplate || initializedFor.current === existingTemplate.id) return;
    initializedFor.current = existingTemplate.id;

    const isSystem = existingTemplate.type === "system";
    setName(isSystem ? `${existingTemplate.name} (Copy)` : existingTemplate.name);
    setDescription(existingTemplate.description ?? "");
    const refs = partitionScriptRefs(existingTemplate.enabled_scripts);
    const hasWildcard = refs.nse.some(
      (ref) => canonicalizeScriptId(ref) === ALL_NSE_SCRIPTS
    );
    setSelectedScripts(refs.nse);
    setSelectedScribeModules(refs.scribe);
    setStoredIncludesDefaults(refs.includesDefaults);
    setIncludeDefaults(
      initialIncludeDefaults({
        isNew: false,
        profileType: existingTemplate.type,
        storedIncludesDefaults: refs.includesDefaults,
        hasWildcard,
      })
    );
    const opts = existingTemplate.scan_options;
    if (opts) {
      setScanTypes(opts.scan_types ?? DEFAULT_SCAN_TYPES);
      setPortRange(opts.port_range ?? "");
      setAggressive(opts.aggressive || false);
      setMaxRetries(opts.max_retries || 2);
      setParallel(opts.parallel ?? true);
      setExcludePorts(opts.exclude_ports?.join(", ") ?? "");
      if (opts.agent_scan) {
        setAgentScanEnabled(opts.agent_scan.enabled ?? false);
        setAgentScanMode(opts.agent_scan.mode ?? "comprehensive");
        setAgentScanTimeout(opts.agent_scan.timeout ?? 300);
        setAgentScanConcurrency(opts.agent_scan.concurrency ?? 5);
      }
    }
  }, [existingTemplate]);

  // ── NSE selection ─────────────────────────────────────────────────────────
  const availableScripts = useMemo(() => scripts ?? [], [scripts]);
  const nseItems = useMemo(() => nseCheckItems(availableScripts), [availableScripts]);
  const scribeItems = useMemo(() => scribeCheckItems(scribeModules), [scribeModules]);
  const availableCanonicalScriptIds = useMemo(
    () => nseItems.map((item) => item.id),
    [nseItems]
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
          : canonicalizeScriptIds(selectedScripts).filter((id) => id !== ALL_NSE_SCRIPTS)
      ),
    [availableCanonicalScriptIds, hasWildcardSelection, selectedScripts]
  );
  const nseCatalogReady = !scriptsLoading && !scriptsError;

  // Scripts in the profile that the local catalog doesn't have (yet).
  const missingScripts = useMemo(
    () =>
      canonicalizeScriptIds(selectedScripts).filter(
        (id) => id !== ALL_NSE_SCRIPTS && !availableCanonicalIds.has(id)
      ),
    [availableCanonicalIds, selectedScripts]
  );
  const validSelectedCount = hasWildcardSelection
    ? availableCanonicalScriptIds.length
    : canonicalizeScriptIds(selectedScripts).filter((id) => availableCanonicalIds.has(id))
        .length;

  // ── Scribe selection ──────────────────────────────────────────────────────
  const explicitScribe = useMemo(
    () => new Set(selectedScribeModules),
    [selectedScribeModules]
  );
  const availableScribeIds = useMemo(
    () => new Set(scribeModules.map((module) => module.id)),
    [scribeModules]
  );
  const scribeCatalogReady = !scribeLoading && !scribeError;
  const invalidScribeModules = selectedScribeModules.filter(
    (id) => !isValidScribeModuleId(id)
  );
  const missingScribeModules = scribeCatalogReady
    ? selectedScribeModules.filter(
        (id) => isValidScribeModuleId(id) && !availableScribeIds.has(id)
      )
    : [];

  const vulnerabilityPhaseEnabled = hasVulnerabilityScanType(scanTypes);
  const defaultsApply =
    vulnerabilityPhaseEnabled &&
    (isSystemProfile ||
      hasWildcardSelection ||
      (defaultsSupported ? includeDefaults : storedIncludesDefaults));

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
  const noChecksForVulnerabilityPhase =
    vulnerabilityPhaseEnabled && enabledScriptRefs.length === 0;

  const explicitScribeCount = selectedScribeModules.filter((id) =>
    availableScribeIds.has(id)
  ).length;
  const autoScribeCount = defaultsApply
    ? scribeModules.filter((m) => m.enabledByDefault && !explicitScribe.has(m.id)).length
    : 0;
  const totalChecks = validSelectedCount + explicitScribeCount + autoScribeCount;

  // ── Mutations ─────────────────────────────────────────────────────────────
  const onSaved = (savedName: string) => {
    void utils.templates.getTemplates.invalidate();
    if (templateId) void utils.templates.getTemplate.invalidate({ id: templateId });
    toast.success(`Saved “${savedName}”`);
    onClose();
  };
  const createMutation = api.templates.createTemplate.useMutation({
    onSuccess: (_data, variables) => onSaved(variables.name),
    onError: (error) => {
      toast.error("Failed to create profile", {
        description: error.message || "Could not create this scan profile.",
      });
    },
  });
  const updateMutation = api.templates.updateTemplate.useMutation({
    onSuccess: (_data, variables) => onSaved(variables.name ?? name),
    onError: (error) => {
      toast.error("Failed to update profile", {
        description: error.message || "Could not update this scan profile.",
      });
    },
  });
  const isSaving = createMutation.isLoading || updateMutation.isLoading;

  // ── Selection handlers ────────────────────────────────────────────────────
  const setNseSelected = (ids: string[], selected: boolean) => {
    const targets = canonicalizeScriptIds(ids).filter((id) => id !== ALL_NSE_SCRIPTS);
    if (targets.length === 0) return;
    touch();
    if (selected) {
      if (hasWildcardSelection) return;
      setSelectedScripts((prev) => {
        const have = new Set(prev.map((id) => canonicalizeScriptId(id)));
        return [...prev, ...targets.filter((id) => !have.has(id))];
      });
      return;
    }
    if (hasWildcardSelection) {
      // Unticking scripts while "every NSE script" is on turns the wildcard
      // into the explicit list of every other script, and keeps the default
      // Scribe modules the wildcard implied via sirius:defaults.
      setSelectedScripts(expandWildcardExcluding(availableCanonicalScriptIds, targets));
      setIncludeDefaults(true);
      return;
    }
    const drop = new Set(targets);
    setSelectedScripts((prev) =>
      prev.filter((id) => !drop.has(canonicalizeScriptId(id)))
    );
  };

  const setAllNseScripts = (on: boolean) => {
    touch();
    if (on) {
      setSelectedScripts([ALL_NSE_SCRIPTS]);
    } else {
      // Keep the current scripts so the list can be trimmed, but stop adding
      // new ones; keep the default modules the wildcard implied.
      setSelectedScripts([...availableCanonicalScriptIds]);
      setIncludeDefaults(true);
    }
  };

  const setScribeSelected = (ids: string[], selected: boolean) => {
    if (ids.length === 0) return;
    touch();
    if (selected) {
      setSelectedScribeModules((prev) => {
        const have = new Set(prev);
        return [...prev, ...ids.filter((id) => !have.has(id))];
      });
    } else {
      const drop = new Set(ids);
      setSelectedScribeModules((prev) => prev.filter((id) => !drop.has(id)));
    }
  };

  const clearSelections = () => {
    touch();
    // References the catalogs don't know are kept; the issue list removes them.
    setSelectedScripts((prev) =>
      prev.filter((id) => {
        const canonical = canonicalizeScriptId(id);
        return canonical !== ALL_NSE_SCRIPTS && !availableCanonicalIds.has(canonical);
      })
    );
    setSelectedScribeModules((prev) => prev.filter((id) => !availableScribeIds.has(id)));
  };

  const togglePhase = (phaseId: string) => {
    touch();
    setScanTypes((prev) => {
      if (prev.includes(phaseId)) return prev.filter((t) => t !== phaseId);
      // Keep known phases in pipeline order; unknown stored types stay last.
      const order = (t: string) => {
        const index = SCAN_PHASES.findIndex((phase) => phase.id === t);
        return index === -1 ? SCAN_PHASES.length : index;
      };
      return [...prev, phaseId].sort((a, b) => order(a) - order(b));
    });
  };

  // ── Save ──────────────────────────────────────────────────────────────────
  const validateBeforeSave = (): boolean => {
    if (!name.trim()) {
      setNameTouched(true);
      toast.error("Profile name is required");
      return false;
    }
    if (scanTypes.length === 0) {
      toast.error("Turn on at least one scan phase");
      return false;
    }
    if (scribeError) {
      toast.warning("Scribe module catalog could not be loaded", {
        description: "Saving anyway with existing selections preserved.",
      });
    }
    return true;
  };

  const handleSave = () => {
    if (!validateBeforeSave()) return;
    const payload = {
      name: name.trim(),
      description: description.trim(),
      enabled_scripts: enabledScriptRefs,
      type: "custom" as const,
      scan_options: {
        scan_types: scanTypes,
        port_range: portRange,
        aggressive,
        max_retries: maxRetries,
        parallel,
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
    };
    if (templateId && !isSystemProfile) {
      updateMutation.mutate({ id: templateId, ...payload });
    } else {
      // New profile, or a copy of a built-in profile.
      createMutation.mutate({ id: newProfileId(), ...payload });
    }
  };

  const requestClose = () => {
    if (dirty && !isSaving) setDiscardOpen(true);
    else onClose();
  };

  // ── Issues shown above the checks ─────────────────────────────────────────
  const issues: EditorIssue[] = [];
  if (!vulnerabilityPhaseEnabled) {
    issues.push({
      key: "vuln-off",
      tone: "info",
      message:
        "The Vulnerability phase is off, so none of these checks run. Your selections are kept.",
      action: { label: "Turn on Vulnerability", onClick: () => togglePhase("vulnerability") },
    });
  } else if (noChecksForVulnerabilityPhase) {
    issues.push({
      key: "no-checks",
      tone: "warning",
      message:
        "No checks selected. The Vulnerability phase will only run service detection (-sV).",
    });
  }
  if (nseCatalogReady && availableScripts.length > 0 && missingScripts.length > 0) {
    issues.push({
      key: "missing-nse",
      tone: "warning",
      message: (
        <>
          {missingScripts.length === 1
            ? "1 NSE script in this profile isn't"
            : `${missingScripts.length} NSE scripts in this profile aren't`}{" "}
          in the catalog: <code className="text-yellow-100">{listPreview(missingScripts)}</code>.
          The scanner skips missing scripts with a warning.
        </>
      ),
      action: {
        label: "Remove",
        onClick: () => {
          touch();
          setSelectedScripts((prev) =>
            prev.filter((id) => {
              const canonical = canonicalizeScriptId(id);
              return canonical === ALL_NSE_SCRIPTS || availableCanonicalIds.has(canonical);
            })
          );
        },
      },
    });
  }
  if (missingScribeModules.length > 0) {
    issues.push({
      key: "missing-scribe",
      tone: "warning",
      message: (
        <>
          {missingScribeModules.length === 1
            ? "1 Scribe module isn't"
            : `${missingScribeModules.length} Scribe modules aren't`}{" "}
          in the current module manifest:{" "}
          <code className="text-yellow-100">{listPreview(missingScribeModules)}</code>. They
          stay in the profile and run once published.
        </>
      ),
      action: {
        label: "Remove",
        onClick: () => setScribeSelected(missingScribeModules, false),
      },
    });
  }
  if (invalidScribeModules.length > 0) {
    issues.push({
      key: "invalid-scribe",
      tone: "warning",
      message: (
        <>
          {invalidScribeModules.length === 1
            ? "1 Scribe reference isn't"
            : `${invalidScribeModules.length} Scribe references aren't`}{" "}
          a valid module id:{" "}
          <code className="text-yellow-100">{listPreview(invalidScribeModules)}</code>. The
          scanner skips them with a warning.
        </>
      ),
      action: {
        label: "Remove",
        onClick: () => setScribeSelected(invalidScribeModules, false),
      },
    });
  }

  const defaultsRule = defaultsSupported
    ? {
        checked: isSystemProfile || hasWildcardSelection ? vulnerabilityPhaseEnabled : includeDefaults,
        onChange: (checked: boolean) => {
          touch();
          setIncludeDefaults(checked);
        },
        lockedReason: isSystemProfile
          ? vulnerabilityPhaseEnabled
            ? "Built-in profiles always include them, and so do copies."
            : "They only run when the Vulnerability phase is on."
          : hasWildcardSelection
          ? vulnerabilityPhaseEnabled
            ? "Always included while every NSE script is on."
            : "Included with every NSE script once the Vulnerability phase is on."
          : undefined,
      }
    : undefined;

  const pipelineLabels = orderedPhaseLabels(scanTypes);
  const inspectingModule =
    scribeModules.find((module) => module.id === inspectingScribeId) ?? null;

  const heading = !templateId
    ? "New scan profile"
    : existingTemplate?.name ?? "Scan profile";
  const nameInvalid = nameTouched && !name.trim();
  const saveLabel = isSaving
    ? "Saving…"
    : isSystemProfile
    ? "Save as new profile"
    : templateId
    ? "Save changes"
    : "Create profile";

  // ── Render ────────────────────────────────────────────────────────────────
  const loadingTemplate = !!templateId && templateLoading;
  const templateMissing = !!templateId && !templateLoading && (!!templateError || !existingTemplate);

  return (
    <div className="space-y-5 pb-24">
      {/* Header */}
      <div className="space-y-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={requestClose}
          className="-ml-2 h-7 px-2 text-xs text-gray-400 hover:bg-gray-800 hover:text-white"
        >
          <ArrowLeft className="mr-1 h-3.5 w-3.5" />
          All profiles
        </Button>
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-xl font-semibold text-white">{heading}</h3>
          {templateId && existingTemplate && (
            <Badge
              className={cn(
                "text-xs",
                isSystemProfile
                  ? "bg-blue-600/20 text-blue-200"
                  : "bg-gray-700/60 text-gray-300"
              )}
            >
              {isSystemProfile ? "Built-in" : "Custom"}
            </Badge>
          )}
        </div>
        {isSystemProfile && (
          <div className="flex items-start gap-2 rounded-md border border-blue-500/25 bg-blue-500/5 px-3 py-2 text-sm text-blue-200">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Built-in profiles can&apos;t be changed. Adjust anything below and
              save it as a new custom profile; the original stays as it is.
            </span>
          </div>
        )}
      </div>

      {loadingTemplate ? (
        <div className="flex items-center justify-center gap-3 rounded-lg border border-gray-700/70 bg-gray-900/40 p-12 text-sm text-gray-400">
          <Loader2 className="h-5 w-5 animate-spin text-violet-400" />
          Loading profile…
        </div>
      ) : templateMissing ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-300">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span className="flex-1">
            {templateError
              ? "Couldn't load this profile."
              : "This profile no longer exists."}
          </span>
          {templateError && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void refetchTemplate()}
              className="border-red-500/40 text-red-200 hover:bg-red-500/10"
            >
              Retry
            </Button>
          )}
        </div>
      ) : (
        <>
          <EditorSection
            id="profile-details"
            icon={<SlidersHorizontal className="h-4 w-4 text-violet-400" />}
            title="Details"
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <Label htmlFor="templateName" className="text-xs text-gray-400">
                  Name
                </Label>
                <Input
                  id="templateName"
                  value={name}
                  onChange={(e) => {
                    touch();
                    setName(e.target.value);
                  }}
                  onBlur={() => setNameTouched(true)}
                  aria-invalid={nameInvalid}
                  aria-describedby={nameInvalid ? "templateName-error" : undefined}
                  placeholder="e.g. Web application sweep"
                  className={cn(
                    "mt-1 border-gray-600 bg-gray-800/50 text-white placeholder:text-gray-500",
                    nameInvalid && "border-red-500/70"
                  )}
                />
                {nameInvalid && (
                  <p id="templateName-error" className="mt-1 text-xs text-red-400">
                    A name is required.
                  </p>
                )}
              </div>
              <div>
                <Label htmlFor="templateDescription" className="text-xs text-gray-400">
                  Description <span className="text-gray-600">(optional)</span>
                </Label>
                <Textarea
                  id="templateDescription"
                  value={description}
                  onChange={(e) => {
                    touch();
                    setDescription(e.target.value);
                  }}
                  placeholder="What is this profile for?"
                  rows={2}
                  className="mt-1 min-h-[40px] border-gray-600 bg-gray-800/50 text-white placeholder:text-gray-500"
                />
              </div>
            </div>
          </EditorSection>

          <ScanPipelineSection
            scanTypes={scanTypes}
            onTogglePhase={togglePhase}
            portRange={portRange}
            onPortRangeChange={(value) => {
              touch();
              setPortRange(value);
            }}
            excludePorts={excludePorts}
            onExcludePortsChange={(value) => {
              touch();
              setExcludePorts(value);
            }}
            maxRetries={maxRetries}
            onMaxRetriesChange={(value) => {
              touch();
              setMaxRetries(value);
            }}
            aggressive={aggressive}
            onAggressiveChange={(value) => {
              touch();
              setAggressive(value);
            }}
            parallel={parallel}
            onParallelChange={(value) => {
              touch();
              setParallel(value);
            }}
          />

          <EditorSection
            id="profile-checks"
            icon={<ShieldCheck className="h-4 w-4 text-violet-400" />}
            title="Checks"
            description="NSE scripts and Scribe modules that run in the Vulnerability phase."
            aside={
              <span
                className={cn(
                  "rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums",
                  vulnerabilityPhaseEnabled
                    ? "bg-violet-500/15 text-violet-200"
                    : "bg-gray-800 text-gray-500"
                )}
              >
                {totalChecks} {totalChecks === 1 ? "check" : "checks"}
                {!vulnerabilityPhaseEnabled && " · not running"}
              </span>
            }
            bodyClassName="space-y-4"
          >
            {issues.length > 0 && (
              <ul className="space-y-2">
                {issues.map((issue) => (
                  <li
                    key={issue.key}
                    className={cn(
                      "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2 text-sm",
                      issue.tone === "warning"
                        ? "border-yellow-500/30 bg-yellow-500/5 text-yellow-200"
                        : "border-blue-500/25 bg-blue-500/5 text-blue-200"
                    )}
                  >
                    {issue.tone === "warning" ? (
                      <AlertTriangle className="h-4 w-4 shrink-0 text-yellow-400" />
                    ) : (
                      <Info className="h-4 w-4 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1">{issue.message}</span>
                    {issue.action && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={issue.action.onClick}
                        className={cn(
                          "h-7 text-xs",
                          issue.tone === "warning"
                            ? "border-yellow-500/40 text-yellow-100 hover:bg-yellow-500/10"
                            : "border-blue-500/40 text-blue-100 hover:bg-blue-500/10"
                        )}
                      >
                        {issue.action.label}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <ChecksPicker
              nseItems={nseItems}
              scribeItems={scribeItems}
              nseCatalog={{
                loading: scriptsLoading,
                error: !!scriptsError,
                onRetry: () => void utils.store.getNseScripts.invalidate(),
              }}
              scribeCatalog={{
                loading: scribeLoading,
                error: !!scribeError,
                onRetry: () => void refetchScribeModules(),
              }}
              isNseChecked={(id) => selectedCanonicalIds.has(id)}
              allNseScripts={hasWildcardSelection}
              onAllNseScriptsChange={setAllNseScripts}
              allNseScriptsDisabled={!nseCatalogReady}
              onSetNse={setNseSelected}
              explicitScribe={explicitScribe}
              defaultsApply={defaultsApply}
              onSetScribe={setScribeSelected}
              defaultsRule={defaultsRule}
              onClearAll={clearSelections}
              onInspectScribe={setInspectingScribeId}
            />
          </EditorSection>

          <AgentScanSection
            enabled={agentScanEnabled}
            onEnabledChange={(value) => {
              touch();
              setAgentScanEnabled(value);
            }}
            mode={agentScanMode}
            onModeChange={(value) => {
              touch();
              setAgentScanMode(value);
            }}
            timeout={agentScanTimeout}
            onTimeoutChange={(value) => {
              touch();
              setAgentScanTimeout(value);
            }}
            concurrency={agentScanConcurrency}
            onConcurrencyChange={(value) => {
              touch();
              setAgentScanConcurrency(value);
            }}
          />
        </>
      )}

      {/* Action bar, pinned to the bottom of the viewport (right of the sidebar) */}
      {portalReady &&
        createPortal(
      <div
        role="region"
        aria-label="Save profile"
        className="fixed bottom-0 left-20 right-0 z-40 flex flex-wrap items-center justify-between gap-3 border-t border-gray-700/70 bg-gray-900/95 px-6 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.35)] backdrop-blur"
      >
        <div className="min-w-0 flex-1 text-xs text-gray-400">
          {!loadingTemplate && !templateMissing && (
            <>
              <p className="truncate">
                {pipelineLabels.length > 0 ? pipelineLabels.join(" → ") : "No phases"}
                {vulnerabilityPhaseEnabled && (
                  <span className="text-gray-300">
                    {" · "}
                    {totalChecks} {totalChecks === 1 ? "check" : "checks"}
                  </span>
                )}
                {agentScanEnabled && <span className="text-cyan-300"> · agent scan</span>}
              </p>
              {dirty && (
                <p className="mt-0.5 flex items-center gap-1.5 text-amber-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden />
                  Unsaved changes
                </p>
              )}
            </>
          )}
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={requestClose}
            disabled={isSaving}
            className="border-gray-600 text-white hover:bg-gray-700"
          >
            Cancel
          </Button>
          {!templateMissing && (
            <Button
              onClick={handleSave}
              disabled={loadingTemplate || !name.trim() || scanTypes.length === 0 || isSaving}
            >
              {isSaving ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              {saveLabel}
            </Button>
          )}
        </div>
      </div>,
          document.body
        )}

      <Dialog open={discardOpen} onOpenChange={setDiscardOpen}>
        <DialogContent className="bg-gray-800 text-white">
          <DialogHeader>
            <DialogTitle>Discard unsaved changes?</DialogTitle>
            <DialogDescription className="text-gray-400">
              Your edits to this profile will be lost.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDiscardOpen(false)}
              className="border-gray-600 text-white hover:bg-gray-700"
            >
              Keep editing
            </Button>
            <Button
              onClick={() => {
                setDiscardOpen(false);
                onClose();
              }}
              className="bg-red-600 text-white hover:bg-red-700"
            >
              Discard
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ScribeModuleViewer
        module={inspectingModule}
        onClose={() => setInspectingScribeId(null)}
      />
    </div>
  );
};

export default TemplateEditorTab;
