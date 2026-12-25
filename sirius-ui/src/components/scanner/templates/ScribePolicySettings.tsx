import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, SlidersHorizontal, X } from "lucide-react";
import { Badge } from "~/components/lib/ui/badge";
import { Button } from "~/components/lib/ui/button";
import { Input } from "~/components/lib/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/lib/ui/select";
import { cn } from "~/components/lib/utils";
import type { ScribeModule } from "~/utils/scribeModules";
import {
  buildPolicyArgsPayload,
  clearModulePolicyArgs,
  policyArgInputValue,
  policyArgValueError,
  policyModuleStatus,
  reviewPolicyArgs,
  setPolicyArg,
  type PolicyArgDeclaration,
  type PolicyArgScalar,
  type PolicyModuleStatus,
  type ScribePolicyArgs,
  unsupportedPolicyArgReason,
} from "~/utils/scribePolicyArgs";
import { EditorSection } from "./editor/EditorSection";

const UNSET = "__unset__";
const NO_MODULES: readonly string[] = [];

const TEXT_PLACEHOLDER: Record<string, string> = {
  identifier: "Name or ID",
  host: "Hostname or IP address",
  path: "/path",
  "cookie-name": "Cookie name",
  "dns-name": "zone.example",
  "dnssec-ds": "Key tag, algorithm, digest type, digest",
};

interface ScribePolicySettingsProps {
  /** Installed catalog. Empty while loading or when it could not be read. */
  modules: ScribeModule[];
  /** False when the catalog could not be loaded: saved settings are shown read-only. */
  catalogLoaded: boolean;
  /**
   * False when the scanner does not publish which settings it admits (an
   * earlier scanner). Declared settings are then read-only.
   */
  policyArgsReported?: boolean;
  /** The enabled_scripts list that will be saved. */
  enabledScripts: string[];
  args: ScribePolicyArgs;
  onChange: (args: ScribePolicyArgs) => void;
  /** Modules the operator deselected; their settings are not saved. */
  deselectedModules?: readonly string[];
  /**
   * Opens a module's settings and moves focus to them, or to the named setting;
   * pass a new object each time.
   */
  focusModule?: { id: string; name?: string } | null;
}

/** With more modules than this, ones without saved settings start closed. */
const MAX_OPEN_MODULES = 3;

const STATUS_LABEL: Record<PolicyModuleStatus, string> = {
  selected: "Selected",
  default: "Default",
  "not-admitted": "Not run by this selection",
  deselected: "Not selected",
};

const STATUS_CLASS: Record<PolicyModuleStatus, string> = {
  selected: "bg-violet-500/15 text-violet-300",
  default: "bg-green-500/15 text-green-300",
  "not-admitted": "bg-yellow-500/15 text-yellow-300",
  deselected: "bg-gray-700/70 text-gray-300",
};

function describeDeclaration(declaration: PolicyArgDeclaration): string {
  switch (declaration.type) {
    case "integer":
      return `integer ${declaration.min}–${declaration.max}`;
    case "enum":
      return "choice";
    case "unsupported":
      return declaration.declaredType || "unknown type";
    default:
      return declaration.type;
  }
}

/**
 * Operator settings for selected Scribe modules. Only settings the installed
 * module declares (manifest `policy_args`) can be added or changed. Saved
 * values the editor cannot interpret are shown read-only and kept until
 * removed. Settings for modules that are no longer selected are not saved.
 */
export const ScribePolicySettings: React.FC<ScribePolicySettingsProps> = ({
  modules,
  catalogLoaded,
  policyArgsReported = true,
  enabledScripts,
  args,
  onChange,
  deselectedModules = NO_MODULES,
  focusModule,
}) => {
  // Explicit open/closed choices; the default is decided per row below.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const catalog = useMemo(() => new Map(modules.map((m) => [m.id, m])), [modules]);

  const rows = useMemo(() => {
    const ids: string[] = [];
    modules.forEach((module) => {
      if (module.policyArgs.length === 0 && !args[module.id]) return;
      const status = policyModuleStatus(enabledScripts, module.id, module);
      if (status === "selected" || status === "default" || args[module.id]) {
        ids.push(module.id);
      }
    });
    Object.keys(args)
      .filter((id) => !catalog.has(id))
      .sort()
      .forEach((id) => ids.push(id));
    return ids.map((id) => ({
      id,
      module: catalog.get(id),
      status: deselectedModules.includes(id)
        ? "deselected"
        : policyModuleStatus(enabledScripts, id, catalog.get(id)),
      values: args[id] ?? {},
    }));
  }, [args, catalog, deselectedModules, enabledScripts, modules]);

  const errors = useMemo(
    () =>
      reviewPolicyArgs(
        deselectedModules.reduce(
          clearModulePolicyArgs,
          buildPolicyArgsPayload(args, enabledScripts)
        ),
        enabledScripts,
        catalog
      ).errors,
    [args, catalog, deselectedModules, enabledScripts]
  );

  useEffect(() => {
    if (!focusModule) return;
    setExpanded((prev) => ({ ...prev, [focusModule.id]: true }));
    // Wait for the module to open: its fields are not rendered while closed.
    const frame = requestAnimationFrame(() => {
      const target =
        (focusModule.name &&
          document.getElementById(`scribe-policy-${focusModule.id}-${focusModule.name}`)) ||
        document.getElementById(`scribe-settings-${focusModule.id}`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusModule]);

  if (rows.length === 0) return null;

  const update = (moduleId: string, name: string, value: PolicyArgScalar | undefined) =>
    onChange(setPolicyArg(args, moduleId, name, value));

  return (
    <EditorSection
      id="profile-module-settings"
      icon={<SlidersHorizontal className="h-4 w-4 text-violet-400" />}
      title="Module settings"
      description="Policy for the Scribe modules in this profile, such as a policy name, the scanning vantage or a minimum requirement. Leave a setting unset to use the module's default."
      aside={
        errors.length > 0 ? (
          <span className="rounded-full bg-red-500/15 px-2.5 py-0.5 text-xs font-medium text-red-300">
            {errors.length} to fix
          </span>
        ) : (
          <span className="text-xs text-gray-400">
            {rows.length} {rows.length === 1 ? "module" : "modules"}
          </span>
        )
      }
      bodyClassName="space-y-3"
    >
      {!catalogLoaded && (
        <Notice>
          The module catalog is unavailable, so saved settings are shown read-only and
          kept unchanged.
        </Notice>
      )}

      {catalogLoaded && !policyArgsReported && (
        <Notice>
          This scanner does not report which module settings it accepts, so settings
          are read-only and saved values are kept unchanged. Update the engine to edit
          them.
        </Notice>
      )}

      <ul className="max-h-[32rem] divide-y divide-gray-800/80 overflow-y-auto rounded-md border border-gray-700/70 bg-gray-950/30">
        {rows.map(({ id, module, status, values }) => {
          const declarations = module?.policyArgs ?? [];
          const declared = new Set(declarations.map((d) => d.name));
          const undeclared = Object.keys(values).filter((name) => !declared.has(name));
          const setCount = Object.keys(values).length;
          const errorCount = errors.filter((issue) => issue.moduleId === id).length;
          const open =
            expanded[id] ??
            (setCount > 0 || (status !== "default" && rows.length <= MAX_OPEN_MODULES));
          // New values only for modules the scanner will run with this selection.
          const editable = !!module && (status === "selected" || status === "default");
          const headerId = `scribe-settings-${id}`;
          return (
            <li key={id}>
              <div className="flex flex-wrap items-center justify-between gap-2 bg-gray-900/60 px-3 py-2">
                <button
                  type="button"
                  id={headerId}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
                  onClick={() => setExpanded((prev) => ({ ...prev, [id]: !open }))}
                  aria-expanded={open}
                >
                  <ChevronDown
                    className={cn(
                      "h-4 w-4 shrink-0 text-gray-500 transition-transform",
                      !open && "-rotate-90"
                    )}
                  />
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm text-gray-100">{module?.title ?? id}</span>
                    <code className="text-xs text-gray-400">{id}</code>
                    <Badge className={cn("px-1.5 py-0 text-[10px]", STATUS_CLASS[status])}>
                      {STATUS_LABEL[status]}
                    </Badge>
                    {setCount > 0 && (
                      <Badge className="bg-gray-700/70 px-1.5 py-0 text-[10px] text-gray-300">
                        {setCount} set
                      </Badge>
                    )}
                    {errorCount > 0 && (
                      <Badge className="bg-red-500/15 px-1.5 py-0 text-[10px] text-red-300">
                        {errorCount} to fix
                      </Badge>
                    )}
                  </span>
                </button>
                {setCount > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onChange(clearModulePolicyArgs(args, id))}
                    aria-label={`Clear settings of ${module?.title ?? id}`}
                    className="h-7 px-2 text-xs text-gray-400 hover:bg-gray-800 hover:text-white"
                  >
                    Clear settings
                  </Button>
                )}
              </div>

              {open && (
                <div role="group" aria-labelledby={headerId} className="space-y-3 px-3 py-3 sm:pl-9">
                  {status === "deselected" && (
                    <p className="text-xs text-gray-400">
                      This module is no longer selected, so these settings will not be
                      saved. Select the module again to keep them.
                    </p>
                  )}
                  {status === "not-admitted" && (
                    <p className="text-xs text-yellow-300">
                      {module
                        ? "This module is not a Sirius default module. Select it explicitly, or the scanner will refuse to start a scan with these settings."
                        : "This module is not in the current catalog. Its settings are kept unchanged, but the scanner will refuse them until the module is available and selected."}
                    </p>
                  )}
                  {status === "selected" && !module && catalogLoaded && (
                    <p className="text-xs text-yellow-300">
                      This module is not in the current catalog. Its settings are kept
                      unchanged, but the scanner will refuse to start a scan with them until
                      the module is available. Clear the module from the profile to scan now.
                    </p>
                  )}
                  {module && declarations.length === 0 && (
                    <p className="text-xs text-gray-400">
                      The installed version of this module does not declare any settings.
                    </p>
                  )}

                  {declarations.map((declaration) => (
                    <PolicyArgField
                      key={declaration.name}
                      moduleId={id}
                      declaration={declaration}
                      value={values[declaration.name]}
                      editable={editable}
                      onChange={(value) => update(id, declaration.name, value)}
                    />
                  ))}

                  {undeclared.map((name) => (
                    <SavedValueRow
                      key={name}
                      name={name}
                      value={values[name]!}
                      note={
                        module
                          ? "Not declared by the installed module. Kept unchanged; the scanner will refuse it."
                          : "Saved setting, kept unchanged."
                      }
                      onRemove={() => update(id, name, undefined)}
                    />
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </EditorSection>
  );
};

const Notice: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="flex items-start gap-2 rounded-md border border-yellow-500/30 bg-yellow-500/5 px-3 py-2 text-sm text-yellow-200">
    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-400" />
    <span>{children}</span>
  </p>
);

const SavedValueRow: React.FC<{
  name: string;
  value: PolicyArgScalar;
  note: string;
  onRemove: () => void;
}> = ({ name, value, note, onRemove }) => (
  <div className="flex flex-wrap items-start justify-between gap-2">
    <div className="min-w-0">
      <code className="text-[13px] text-gray-100">{name}</code>
      <span className="ml-2 font-mono text-xs text-gray-300">{JSON.stringify(value)}</span>
      <p className="text-xs text-yellow-300">{note}</p>
    </div>
    <Button
      variant="ghost"
      size="sm"
      onClick={onRemove}
      className="text-gray-300 hover:bg-gray-700"
      aria-label={`Remove ${name}`}
    >
      <X className="mr-1 h-3 w-3" />
      Remove
    </Button>
  </div>
);

const PolicyArgField: React.FC<{
  moduleId: string;
  declaration: PolicyArgDeclaration;
  value: PolicyArgScalar | undefined;
  editable: boolean;
  onChange: (value: PolicyArgScalar | undefined) => void;
}> = ({ moduleId, declaration, value, editable, onChange }) => {
  const inputId = `scribe-policy-${moduleId}-${declaration.name}`;

  if (declaration.type === "unsupported") {
    return value === undefined ? (
      <div className="text-xs text-gray-500">
        <code>{declaration.name}</code> ({describeDeclaration(declaration)}):{" "}
        {unsupportedPolicyArgReason(declaration)}.
      </div>
    ) : (
      <SavedValueRow
        name={declaration.name}
        value={value}
        note={`${unsupportedPolicyArgReason(declaration)}. Kept unchanged.`}
        onRemove={() => onChange(undefined)}
      />
    );
  }

  const error = value === undefined ? null : policyArgValueError(declaration, value);
  const selectClass = "h-9 border-gray-600 bg-gray-800/50 text-white";
  let control: React.ReactNode;
  if (declaration.type === "boolean" || declaration.type === "enum") {
    const options =
      declaration.type === "boolean" ? ["true", "false"] : declaration.values;
    // A saved value outside the options is shown as unset; the error explains it.
    const current =
      value === undefined
        ? UNSET
        : declaration.type === "boolean"
        ? typeof value === "boolean"
          ? String(value)
          : UNSET
        : typeof value === "string" && options.includes(value)
        ? value
        : UNSET;
    control = (
      <Select
        value={current}
        disabled={!editable}
        onValueChange={(next) =>
          onChange(next === UNSET ? undefined : policyArgInputValue(declaration, next))
        }
      >
        <SelectTrigger
          id={inputId}
          className={selectClass}
          aria-invalid={!!error}
          aria-describedby={error ? `${inputId}-error` : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={UNSET}>Not set</SelectItem>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else {
    const isInteger = declaration.type === "integer";
    control = (
      <Input
        id={inputId}
        value={value === undefined ? "" : String(value)}
        disabled={!editable}
        inputMode={isInteger ? "numeric" : undefined}
        placeholder={
          isInteger
            ? `${declaration.min}–${declaration.max}`
            : TEXT_PLACEHOLDER[declaration.type]
        }
        onChange={(e) => onChange(policyArgInputValue(declaration, e.target.value))}
        className="h-9 border-gray-600 bg-gray-800/50 text-white placeholder:text-gray-500"
        aria-invalid={!!error}
        aria-describedby={error ? `${inputId}-error` : undefined}
      />
    );
  }

  return (
    <div className="grid gap-1 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] sm:items-center sm:gap-3">
      <label htmlFor={inputId} className="min-w-0">
        <code className="break-words text-[13px] text-gray-100">{declaration.name}</code>
        <span className="block text-xs text-gray-500">
          {describeDeclaration(declaration)}
        </span>
      </label>
      <div className="min-w-0">
        {control}
        {error && (
          <p id={`${inputId}-error`} className="mt-1 text-xs text-red-400">
            {error}
            {value !== undefined && ` (saved: ${JSON.stringify(value)})`}
          </p>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        disabled={!editable || value === undefined}
        onClick={() => onChange(undefined)}
        className={cn(
          "justify-self-start text-gray-300 hover:bg-gray-700",
          value === undefined && "hidden sm:inline-flex"
        )}
        aria-label={`Clear ${declaration.name}`}
      >
        <X className="h-3 w-3" />
      </Button>
    </div>
  );
};

export default ScribePolicySettings;
