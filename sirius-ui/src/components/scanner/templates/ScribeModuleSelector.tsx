import React, { useMemo, useState } from "react";
import { AlertCircle, CheckSquare, Search, Square } from "lucide-react";
import { Badge } from "~/components/lib/ui/badge";
import { Button } from "~/components/lib/ui/button";
import { Checkbox } from "~/components/lib/ui/checkbox";
import { Input } from "~/components/lib/ui/input";
import { isValidScribeModuleId } from "~/utils/nseScriptIds";
import type { ScribeModule } from "~/utils/scribeModules";
import {
  ModuleTypeBadge,
  ScribeSeverityBadge,
} from "../nmap/ScribeModuleLibrary";

interface ScribeModuleSelectorProps {
  modules: ScribeModule[];
  /** Selected module ids, without the `scribe:` prefix. */
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  /**
   * True for system profiles, profiles using all NSE scripts (`*`) and
   * profiles that include Sirius default modules (`sirius:defaults`), when
   * the Vulnerability scan phase is enabled.
   */
  defaultsApply: boolean;
  /** Shown when Scribe modules will not run (e.g. Vulnerability phase disabled). */
  inactiveReason?: string;
  isLoading?: boolean;
  /**
   * The "Include Sirius default modules" toggle. Omitted when the engine
   * does not support it. `lockedReason` shows it disabled with an explanation.
   */
  defaultsToggle?: {
    checked: boolean;
    onChange: (checked: boolean) => void;
    lockedReason?: string;
  };
}

/**
 * Scribe module picker for the profile editor. Selected modules are saved
 * as `scribe:<id>` by the caller. Valid selections that no longer exist in the
 * manifest are kept (the module channel may be temporarily empty) and shown
 * as missing so they can be removed explicitly; malformed ids are flagged as
 * invalid so they can be removed before save.
 */
export const ScribeModuleSelector: React.FC<ScribeModuleSelectorProps> = ({
  modules,
  selectedIds,
  onChange,
  defaultsApply,
  inactiveReason,
  isLoading = false,
  defaultsToggle,
}) => {
  const [search, setSearch] = useState("");
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const available = useMemo(() => new Set(modules.map((m) => m.id)), [modules]);
  const invalid = selectedIds.filter((id) => !isValidScribeModuleId(id));
  const missing = selectedIds.filter(
    (id) => isValidScribeModuleId(id) && !available.has(id)
  );
  const selectedCount = selectedIds.filter((id) => available.has(id)).length;
  const defaultCount = modules.filter((m) => m.enabledByDefault).length;

  const isAutoIncluded = (module: ScribeModule) =>
    defaultsApply && module.enabledByDefault;

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return modules;
    return modules.filter(
      (m) =>
        m.id.includes(query) ||
        m.title.toLowerCase().includes(query) ||
        m.description.toLowerCase().includes(query) ||
        m.cve.some((cve) => cve.toLowerCase().includes(query))
    );
  }, [modules, search]);

  const toggle = (id: string) => {
    onChange(selected.has(id) ? selectedIds.filter((s) => s !== id) : [...selectedIds, id]);
  };

  const selectAllFiltered = () => {
    const next = [...selectedIds];
    filtered.forEach((m) => {
      if (!selected.has(m.id) && !isAutoIncluded(m)) next.push(m.id);
    });
    onChange(next);
  };

  const clearAvailable = () => {
    // Clearing keeps missing refs; they have their own remove action.
    onChange(selectedIds.filter((id) => !available.has(id)));
  };

  return (
    <div className="space-y-3 rounded-md border border-gray-700 bg-gray-800/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h5 className="flex items-center gap-2 text-sm font-medium text-white">
            <ModuleTypeBadge type="scribe" />
            Scribe Modules ({selectedCount} of {modules.length} selected)
            {missing.length > 0 && (
              <span className="text-xs text-yellow-400">+ {missing.length} missing</span>
            )}
            {invalid.length > 0 && (
              <span className="text-xs text-red-400">+ {invalid.length} invalid</span>
            )}
          </h5>
          <p className="text-xs text-gray-400">
            {inactiveReason
              ? inactiveReason
              : defaultCount > 0
              ? defaultsApply
                ? `${defaultCount} default module${defaultCount !== 1 ? "s" : ""} always run with this profile.`
                : `${defaultCount} default module${defaultCount !== 1 ? "s" : ""} run automatically in built-in profiles and profiles that include Sirius default modules; select them here to include them in this profile.`
              : "Choose which Scribe modules to include in this profile."}
          </p>
        </div>
        {modules.length > 0 && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={selectAllFiltered}
              className="border-gray-600 hover:bg-gray-700"
            >
              <CheckSquare className="mr-1 h-3 w-3" />
              Select All
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={clearAvailable}
              className="border-gray-600 hover:bg-gray-700"
            >
              <Square className="mr-1 h-3 w-3" />
              Clear
            </Button>
          </div>
        )}
      </div>

      {defaultsToggle && (
        <div className="flex items-start gap-3 rounded border border-gray-700 bg-gray-900/40 p-3">
          <Checkbox
            id="include-sirius-defaults"
            checked={defaultsToggle.checked}
            disabled={!!defaultsToggle.lockedReason}
            onCheckedChange={(value) => defaultsToggle.onChange(value === true)}
            className="mt-0.5"
          />
          <label htmlFor="include-sirius-defaults" className="min-w-0 flex-1 cursor-pointer">
            <span className="block text-sm font-medium text-white">
              Include Sirius default modules
            </span>
            <span className="mt-0.5 block text-xs text-gray-400">
              Default modules are the checks Sirius marks as recommended for every scan,
              including newly published ones.
            </span>
            {defaultsToggle.lockedReason && (
              <span className="mt-1 block text-xs text-gray-500">
                {defaultsToggle.lockedReason}
              </span>
            )}
          </label>
        </div>
      )}

      {invalid.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-yellow-600/40 bg-yellow-900/15 p-2 text-xs text-yellow-200">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-yellow-400" />
            {invalid.length} non-standard Scribe module reference{invalid.length !== 1 ? "s" : ""} may
            be warned and skipped by the scanner ({invalid.slice(0, 5).join(", ")}
            {invalid.length > 5 ? ", …" : ""}).
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onChange(selectedIds.filter((id) => isValidScribeModuleId(id)))}
            className="border-yellow-500/50 text-yellow-200 hover:bg-yellow-900/30"
          >
            Remove non-standard references
          </Button>
        </div>
      )}

      {missing.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-yellow-600/40 bg-yellow-900/10 p-2 text-xs text-yellow-200">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4" />
            {missing.length} selected Scribe module{missing.length !== 1 ? "s are" : " is"} not in
            the current module manifest and will be kept as is ({missing.slice(0, 5).join(", ")}
            {missing.length > 5 ? ", …" : ""}).
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              onChange(
                selectedIds.filter((id) => available.has(id) || !isValidScribeModuleId(id))
              )
            }
            className="border-yellow-600/50 text-yellow-200 hover:bg-yellow-900/30"
          >
            Remove missing modules
          </Button>
        </div>
      )}

      {isLoading ? (
        <p className="text-sm text-gray-400">Loading Scribe modules...</p>
      ) : modules.length === 0 ? (
        <p className="text-sm text-gray-400">
          No Scribe modules available. The scanner may not support Scribe modules
          yet, or modules have not been synced.
        </p>
      ) : (
        <>
          {modules.length > 8 && (
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <Input
                placeholder="Search Scribe modules or CVE ids..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="border-gray-600 bg-gray-800/50 pl-10 text-white placeholder:text-gray-500"
              />
            </div>
          )}
          <ul className="max-h-96 divide-y divide-gray-700/60 overflow-y-auto rounded border border-gray-700">
            {filtered.map((module) => {
              const auto = isAutoIncluded(module);
              const explicitlySelected = selected.has(module.id);
              const checked = auto || explicitlySelected;
              const inputId = `scribe-module-${module.id}`;
              return (
                <li key={module.id} className="flex items-start gap-3 p-3 hover:bg-gray-700/20">
                  <Checkbox
                    id={inputId}
                    checked={checked}
                    disabled={auto && !explicitlySelected}
                    onCheckedChange={() => toggle(module.id)}
                    className="mt-0.5"
                  />
                  <label
                    htmlFor={inputId}
                    className="min-w-0 flex-1 cursor-pointer"
                    title={
                      auto && explicitlySelected
                        ? "Also explicitly selected — click to remove redundant selection while keeping automatic default coverage"
                        : undefined
                    }
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-white">{module.title}</span>
                      <ScribeSeverityBadge severity={module.severity} />
                      {module.enabledByDefault && (
                        <Badge className="bg-green-500/15 text-xs text-green-300">
                          Always included in built-in profiles
                        </Badge>
                      )}
                      {auto && explicitlySelected && (
                        <Badge className="bg-indigo-500/15 text-xs text-indigo-300">
                          Explicitly selected
                        </Badge>
                      )}
                      {module.cve.map((cve) => (
                        <Badge key={cve} className="bg-gray-700 text-xs text-gray-300">
                          {cve}
                        </Badge>
                      ))}
                    </span>
                    <span className="mt-0.5 block text-xs text-gray-400">
                      <code>{module.id}</code>
                      {module.description ? ` · ${module.description}` : ""}
                    </span>
                  </label>
                </li>
              );
            })}
            {filtered.length === 0 && (
              <li className="p-3 text-sm text-gray-400">No Scribe modules match your search</li>
            )}
          </ul>
        </>
      )}
    </div>
  );
};

export default ScribeModuleSelector;
