import React, { useMemo, useState } from "react";
import { AlertCircle, ChevronDown, ChevronRight, SlidersHorizontal, X } from "lucide-react";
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
import type { ScribeModule } from "~/utils/scribeModules";
import {
  clearModulePolicyArgs,
  policyArgInputValue,
  policyArgValueError,
  policyModuleStatus,
  setPolicyArg,
  type PolicyArgDeclaration,
  type PolicyArgScalar,
  type PolicyModuleStatus,
  type ScribePolicyArgs,
  unsupportedPolicyArgReason,
} from "~/utils/scribePolicyArgs";

const UNSET = "__unset__";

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
}

const STATUS_LABEL: Record<PolicyModuleStatus, string> = {
  selected: "Selected",
  default: "Sirius default",
  "not-admitted": "Not run by this selection",
  deselected: "Not selected",
};

const STATUS_CLASS: Record<PolicyModuleStatus, string> = {
  selected: "bg-indigo-500/15 text-indigo-300",
  default: "bg-green-500/15 text-green-300",
  "not-admitted": "bg-yellow-500/15 text-yellow-300",
  deselected: "bg-gray-700 text-gray-300",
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
}) => {
  // Explicit open/closed choices; otherwise default modules without settings start closed.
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
      status: policyModuleStatus(enabledScripts, id, catalog.get(id)),
      values: args[id] ?? {},
    }));
  }, [args, catalog, enabledScripts, modules]);

  if (rows.length === 0) return null;

  const update = (moduleId: string, name: string, value: PolicyArgScalar | undefined) =>
    onChange(setPolicyArg(args, moduleId, name, value));

  return (
    <div className="space-y-3 rounded-md border border-gray-700 bg-gray-800/30 p-4">
      <div>
        <h5 className="flex items-center gap-2 text-sm font-medium text-white">
          <SlidersHorizontal className="h-4 w-4 text-gray-400" />
          Scribe Module Settings
        </h5>
        <p className="text-xs text-gray-400">
          Operator policy for modules in this profile, such as a policy name, the
          scanning vantage or a minimum requirement. A setting applies only when its
          module runs. Leave a setting unset to use the module&apos;s default.
        </p>
      </div>

      {!catalogLoaded && (
        <p className="flex items-center gap-2 rounded border border-yellow-600/40 bg-yellow-900/10 p-2 text-xs text-yellow-200">
          <AlertCircle className="h-4 w-4" />
          The module catalog is unavailable, so saved settings are shown read-only and
          kept unchanged.
        </p>
      )}

      {catalogLoaded && !policyArgsReported && (
        <p className="flex items-center gap-2 rounded border border-yellow-600/40 bg-yellow-900/10 p-2 text-xs text-yellow-200">
          <AlertCircle className="h-4 w-4" />
          This scanner does not report which module settings it accepts, so settings
          are read-only and saved values are kept unchanged. Update the engine to edit
          them.
        </p>
      )}

      <ul className="space-y-2">
        {rows.map(({ id, module, status, values }) => {
          const declarations = module?.policyArgs ?? [];
          const declared = new Set(declarations.map((d) => d.name));
          const undeclared = Object.keys(values).filter((name) => !declared.has(name));
          const setCount = Object.keys(values).length;
          const open = expanded[id] ?? (status !== "default" || setCount > 0);
          // New values only for modules the scanner will run with this selection.
          const editable = !!module && (status === "selected" || status === "default");
          return (
            <li key={id} className="rounded border border-gray-700 bg-gray-900/40">
              <div className="flex flex-wrap items-center justify-between gap-2 p-3">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => setExpanded((prev) => ({ ...prev, [id]: !open }))}
                  aria-expanded={open}
                >
                  {open ? (
                    <ChevronDown className="h-4 w-4 shrink-0 text-gray-400" />
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" />
                  )}
                  <span className="truncate text-sm font-medium text-white">
                    {module?.title ?? id}
                  </span>
                  <code className="text-xs text-gray-400">{id}</code>
                  <Badge className={`text-xs ${STATUS_CLASS[status]}`}>
                    {STATUS_LABEL[status]}
                  </Badge>
                  {setCount > 0 && (
                    <Badge className="bg-gray-700 text-xs text-gray-300">
                      {setCount} set
                    </Badge>
                  )}
                </button>
                {setCount > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onChange(clearModulePolicyArgs(args, id))}
                    className="border-gray-600 hover:bg-gray-700"
                  >
                    Clear settings
                  </Button>
                )}
              </div>

              {open && (
                <div className="space-y-3 border-t border-gray-700 p-3">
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
                      unchanged and checked by the scanner when the module is available.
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
    </div>
  );
};

const SavedValueRow: React.FC<{
  name: string;
  value: PolicyArgScalar;
  note: string;
  onRemove: () => void;
}> = ({ name, value, note, onRemove }) => (
  <div className="flex flex-wrap items-start justify-between gap-2">
    <div className="min-w-0">
      <code className="text-sm text-white">{name}</code>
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
        <SelectTrigger id={inputId} className={selectClass}>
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
      />
    );
  }

  return (
    <div className="grid gap-1 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] sm:items-center sm:gap-3">
      <label htmlFor={inputId} className="min-w-0">
        <code className="text-sm text-white">{declaration.name}</code>
        <span className="block text-xs text-gray-500">
          {describeDeclaration(declaration)}
        </span>
      </label>
      <div className="min-w-0">
        {control}
        {error && (
          <p className="mt-1 text-xs text-red-400">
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
        className="justify-self-start text-gray-300 hover:bg-gray-700"
        aria-label={`Clear ${declaration.name}`}
      >
        <X className="h-3 w-3" />
      </Button>
    </div>
  );
};

export default ScribePolicySettings;
