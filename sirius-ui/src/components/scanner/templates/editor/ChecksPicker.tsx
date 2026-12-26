import React, { useState } from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import {
  AlertCircle,
  Check,
  ChevronDown,
  FileCode2,
  Minus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Badge } from "~/components/lib/ui/badge";
import { Button } from "~/components/lib/ui/button";
import { Checkbox } from "~/components/lib/ui/checkbox";
import { Input } from "~/components/lib/ui/input";
import { Switch } from "~/components/lib/ui/switch";
import { cn } from "~/components/lib/utils";
import {
  filterCheckItems,
  groupCheckState,
  type CheckEngine,
  type CheckEngineFilter,
  type CheckItem,
  type CheckSelectionFilter,
} from "~/utils/profileChecks";
import { SCRIBE_SEVERITY_CLASSES } from "../../nmap/ScribeModuleLibrary";
import type { ScribeSeverity } from "~/utils/scribeModules";
import { SwitchRow } from "./EditorSection";

export interface CatalogState {
  loading: boolean;
  error: boolean;
  onRetry: () => void;
}

export interface ChecksPickerProps {
  nseItems: CheckItem[];
  scribeItems: CheckItem[];
  nseCatalog: CatalogState;
  scribeCatalog: CatalogState;
  /** Whether the profile lists the script itself. */
  isNseChecked: (id: string) => boolean;
  /**
   * The `*` entry: the scanner runs its own reviewed NSE set. Which scripts
   * that is depends on the scanner, so no rows are ticked for it.
   */
  defaultNseCatalog: boolean;
  onDefaultNseCatalogChange: (on: boolean) => void;
  onSetNse: (ids: string[], selected: boolean) => void;
  /** Scribe module ids the profile lists explicitly. */
  explicitScribe: ReadonlySet<string>;
  /** Whether Sirius default modules run with this profile. */
  defaultsApply: boolean;
  onSetScribe: (ids: string[], selected: boolean) => void;
  /** The "Sirius default checks" rule; omitted when the engine lacks it. */
  defaultsRule?: {
    checked: boolean;
    onChange: (checked: boolean) => void;
    lockedReason?: string;
  };
  onClearAll: () => void;
  onInspectScribe?: (id: string) => void;
  /** How many settings are set, for each module that has settings to offer. */
  scribeSettings?: ReadonlyMap<string, number>;
  onConfigureScribe?: (id: string) => void;
}

const ENGINE_LABEL: Record<CheckEngine, string> = {
  scribe: "Scribe modules",
  nse: "NSE scripts",
};

const ENGINE_PILL: Record<CheckEngine, string> = {
  scribe: "bg-indigo-500/15 text-indigo-300",
  nse: "bg-violet-500/15 text-violet-300",
};

/** Checkbox that can show a dash for a partly selected group. */
const TriStateCheckbox: React.FC<{
  checked: boolean | "indeterminate";
  onCheckedChange: () => void;
  disabled?: boolean;
  "aria-label": string;
}> = ({ checked, onCheckedChange, disabled, ...rest }) => (
  <CheckboxPrimitive.Root
    checked={checked}
    onCheckedChange={onCheckedChange}
    disabled={disabled}
    aria-label={rest["aria-label"]}
    className={cn(
      "peer h-4 w-4 shrink-0 rounded-sm border border-primary ring-offset-background",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      "disabled:cursor-not-allowed disabled:opacity-50",
      "data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground",
      "data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground"
    )}
  >
    <CheckboxPrimitive.Indicator className="flex items-center justify-center text-current">
      {checked === "indeterminate" ? (
        <Minus className="h-3.5 w-3.5" />
      ) : (
        <Check className="h-4 w-4" />
      )}
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
);

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; count?: number }[];
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex rounded-md border border-gray-700 bg-gray-900/60 p-0.5"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500",
              active
                ? "bg-violet-600 text-white"
                : "text-gray-400 hover:bg-gray-800 hover:text-gray-200"
            )}
          >
            {option.label}
            {option.count !== undefined && (
              <span
                className={cn(
                  "ml-1.5 tabular-nums",
                  active ? "text-violet-200" : "text-gray-500"
                )}
              >
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

export const ChecksPicker: React.FC<ChecksPickerProps> = ({
  nseItems,
  scribeItems,
  nseCatalog,
  scribeCatalog,
  isNseChecked,
  defaultNseCatalog,
  onDefaultNseCatalogChange,
  onSetNse,
  explicitScribe,
  defaultsApply,
  onSetScribe,
  defaultsRule,
  onClearAll,
  onInspectScribe,
  scribeSettings,
  onConfigureScribe,
}) => {
  const [query, setQuery] = useState("");
  const [engine, setEngine] = useState<CheckEngineFilter>("all");
  const [selection, setSelection] = useState<CheckSelectionFilter>("all");
  const [collapsed, setCollapsed] = useState<Set<CheckEngine>>(new Set());

  const isScribeAuto = (item: CheckItem) => defaultsApply && item.isDefault;
  const isChecked = (item: CheckItem) =>
    item.engine === "nse"
      ? isNseChecked(item.id)
      : explicitScribe.has(item.id) || isScribeAuto(item);

  const filters = { query, engine, selection };
  const visibleScribe = filterCheckItems(scribeItems, filters, isChecked);
  const visibleNse = filterCheckItems(nseItems, filters, isChecked);
  const isFiltering = query.trim() !== "" || selection !== "all";

  const nseCheckedCount = nseItems.filter((item) => isNseChecked(item.id)).length;
  const scribeExplicitItems = scribeItems.filter((item) =>
    explicitScribe.has(item.id)
  );
  const scribeAutoOnly = scribeItems.filter(
    (item) => isScribeAuto(item) && !explicitScribe.has(item.id)
  );
  const scribeCheckedCount = scribeExplicitItems.length + scribeAutoOnly.length;
  const defaultModuleCount = scribeItems.filter((item) => item.isDefault).length;
  const totalListed = nseCheckedCount + scribeCheckedCount;
  const defaultsRuleOn = !defaultNseCatalog && defaultsApply;

  const nseExplicitItems = nseItems.filter((item) => isNseChecked(item.id));

  const clearFilters = () => {
    setQuery("");
    setSelection("all");
  };

  const toggleCollapsed = (group: CheckEngine) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });

  const toggleRow = (item: CheckItem) => {
    if (item.engine === "nse") {
      onSetNse([item.id], !isNseChecked(item.id));
    } else {
      onSetScribe([item.id], !explicitScribe.has(item.id));
    }
  };

  const toggleGroup = (group: CheckEngine, visible: CheckItem[]) => {
    // Rows included automatically by Sirius defaults cannot be toggled here.
    const actionable =
      group === "scribe"
        ? visible.filter((item) => !isScribeAuto(item) || explicitScribe.has(item.id))
        : visible;
    const selectAll = groupCheckState(actionable, isChecked) !== true;
    const ids = actionable.map((item) => item.id);
    if (group === "nse") onSetNse(ids, selectAll);
    else onSetScribe(ids, selectAll);
  };

  const renderGroup = (
    group: CheckEngine,
    items: CheckItem[],
    visible: CheckItem[],
    checkedCount: number,
    catalog: CatalogState
  ) => {
    const isCollapsed = collapsed.has(group);
    const headerId = `checks-group-${group}`;
    const actionable =
      group === "scribe"
        ? visible.filter((item) => !isScribeAuto(item) || explicitScribe.has(item.id))
        : visible;
    const state = groupCheckState(actionable, isChecked);

    let body: React.ReactNode;
    if (catalog.loading) {
      body = (
        <div className="space-y-2 p-3" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-8 animate-pulse rounded bg-gray-800/60" />
          ))}
          <span className="sr-only">Loading {ENGINE_LABEL[group]}</span>
        </div>
      );
    } else if (catalog.error) {
      body = (
        <div className="flex flex-wrap items-center gap-3 px-3 py-4 text-sm text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            Couldn&apos;t load {ENGINE_LABEL[group]}. Saved selections are kept.
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={catalog.onRetry}
            className="h-7 border-red-500/40 text-red-200 hover:bg-red-500/10"
          >
            Retry
          </Button>
        </div>
      );
    } else if (items.length === 0) {
      body = (
        <p className="px-3 py-4 text-sm text-gray-400">
          {group === "scribe"
            ? "No Scribe modules are published yet. Sync modules from the Scripts view, or check that the scanner supports Scribe."
            : "No NSE scripts in the catalog yet. Sync scripts from the Scripts view."}
        </p>
      );
    } else if (visible.length === 0) {
      body = (
        <p className="px-3 py-4 text-sm text-gray-500">
          No {ENGINE_LABEL[group]} match.
        </p>
      );
    } else {
      body = (
        <ul className="divide-y divide-gray-800/80">
          {visible.map((item) => (
            <CheckRow
              key={item.key}
              item={item}
              checked={isChecked(item)}
              auto={item.engine === "scribe" && isScribeAuto(item)}
              explicit={item.engine === "scribe" && explicitScribe.has(item.id)}
              onToggle={() => toggleRow(item)}
              onInspect={
                item.engine === "scribe" && onInspectScribe
                  ? () => onInspectScribe(item.id)
                  : undefined
              }
              settingsCount={
                item.engine === "scribe" && isChecked(item)
                  ? scribeSettings?.get(item.id)
                  : undefined
              }
              onConfigure={
                onConfigureScribe ? () => onConfigureScribe(item.id) : undefined
              }
            />
          ))}
        </ul>
      );
    }

    return (
      <div role="group" aria-labelledby={headerId}>
        <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-gray-700/70 bg-gray-900/95 px-3 py-2 backdrop-blur">
          <TriStateCheckbox
            checked={state}
            onCheckedChange={() => toggleGroup(group, visible)}
            disabled={catalog.loading || actionable.length === 0}
            aria-label={
              state === true
                ? `Clear ${isFiltering ? "shown " : "all "}${ENGINE_LABEL[group]}`
                : `Select ${isFiltering ? "shown " : "all "}${ENGINE_LABEL[group]}`
            }
          />
          <button
            type="button"
            onClick={() => toggleCollapsed(group)}
            aria-expanded={!isCollapsed}
            className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
          >
            <span id={headerId} className="text-sm font-medium text-white">
              {ENGINE_LABEL[group]}
            </span>
            <span className="truncate text-xs text-gray-400">
              {group === "nse" && defaultNseCatalog
                ? "Default catalog"
                : `${checkedCount} of ${items.length} selected`}
              {isFiltering && !catalog.loading && ` · ${visible.length} shown`}
            </span>
            <ChevronDown
              className={cn(
                "ml-auto h-4 w-4 shrink-0 text-gray-500 transition-transform",
                isCollapsed && "-rotate-90"
              )}
            />
          </button>
        </div>
        {!isCollapsed && body}
      </div>
    );
  };

  // One "no matches" message replaces the groups only when every shown group
  // has a loaded, non-empty catalog; otherwise each group keeps its own
  // loading, error (with Retry) or empty state.
  const shownGroups = [
    engine !== "nse" && { items: scribeItems, visible: visibleScribe, catalog: scribeCatalog },
    engine !== "scribe" && { items: nseItems, visible: visibleNse, catalog: nseCatalog },
  ].filter(Boolean) as { items: CheckItem[]; visible: CheckItem[]; catalog: CatalogState }[];
  const nothingVisible =
    isFiltering &&
    shownGroups.every(
      (group) =>
        !group.catalog.loading &&
        !group.catalog.error &&
        group.items.length > 0 &&
        group.visible.length === 0
    );

  return (
    <div className="space-y-4">
      {/* Rules that include checks automatically, now and as catalogs grow */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <SwitchRow
          id="rule-default-nse"
          label="Default NSE catalog"
          description={
            defaultNseCatalog
              ? "Runs the curated NSE checks the scanner ships with. Selecting a script below switches to your own list."
              : "Off: NSE scripts run from your selection below."
          }
          control={
            <Switch
              id="rule-default-nse"
              checked={defaultNseCatalog}
              onCheckedChange={(checked) => onDefaultNseCatalogChange(checked)}
            />
          }
        />
        {defaultsRule && (
          <SwitchRow
            id="rule-sirius-defaults"
            label="Sirius default checks"
            description={
              <>
                NSE scripts and Scribe modules Sirius marks as default, now and later
                {defaultModuleCount > 0 &&
                  ` (${plural(defaultModuleCount, "Scribe module")} today)`}
                .{defaultsRule.lockedReason && ` ${defaultsRule.lockedReason}`}
              </>
            }
            control={
              <Switch
                id="rule-sirius-defaults"
                checked={defaultsRule.checked}
                disabled={!!defaultsRule.lockedReason}
                onCheckedChange={(checked) => defaultsRule.onChange(checked)}
              />
            }
          />
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:h-[40rem] lg:grid-cols-[minmax(0,1fr)_16rem]">
        {/* Catalog */}
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
            <Input
              type="search"
              aria-label="Search checks"
              placeholder="Search by name, service, tag or CVE"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="border-gray-600 bg-gray-800/50 pl-9 pr-9 text-white placeholder:text-gray-500 [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-500 hover:text-gray-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented
              label="Engine"
              value={engine}
              onChange={setEngine}
              options={[
                { value: "all", label: "All", count: nseItems.length + scribeItems.length },
                { value: "scribe", label: "Scribe", count: scribeItems.length },
                { value: "nse", label: "NSE", count: nseItems.length },
              ]}
            />
            <Segmented
              label="Selection"
              value={selection}
              onChange={setSelection}
              options={[
                { value: "all", label: "Any" },
                { value: "selected", label: "Selected" },
                { value: "unselected", label: "Not selected" },
              ]}
            />
          </div>

          <div
            className="max-h-[32rem] min-h-0 flex-1 overflow-y-auto rounded-md border border-gray-700/70 bg-gray-950/30 lg:max-h-none"
          >
            {nothingVisible ? (
              <div className="flex h-full min-h-[10rem] flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-sm text-gray-400">No checks match these filters.</p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={clearFilters}
                  className="border-gray-600 hover:bg-gray-800"
                >
                  Clear filters
                </Button>
              </div>
            ) : (
              <>
                {engine !== "nse" &&
                  renderGroup("scribe", scribeItems, visibleScribe, scribeCheckedCount, scribeCatalog)}
                {engine !== "scribe" &&
                  renderGroup("nse", nseItems, visibleNse, nseCheckedCount, nseCatalog)}
              </>
            )}
          </div>
        </div>

        {/* What this profile runs */}
        <aside
          aria-label="Checks in this profile"
          className="flex max-h-[24rem] min-h-0 flex-col rounded-md border border-gray-700/70 bg-gray-900/50 lg:max-h-none"
        >
          <div className="flex items-baseline justify-between border-b border-gray-700/70 px-3 py-2.5">
            <span className="text-xs font-medium uppercase tracking-wide text-gray-400">
              In this profile
            </span>
            <span className="text-lg font-semibold tabular-nums text-white">
              {totalListed > 0 || !defaultsApply ? totalListed : "Defaults"}
            </span>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3">
            {(defaultNseCatalog || defaultsRuleOn || scribeAutoOnly.length > 0) && (
              <div className="space-y-1.5">
                {defaultNseCatalog && <RuleChip label="Default NSE catalog" />}
                {defaultsRuleOn && <RuleChip label="Sirius default checks" />}
                {scribeAutoOnly.length > 0 && (
                  <RuleChip label="Default Scribe modules" count={scribeAutoOnly.length} />
                )}
              </div>
            )}
            <SelectedList
              title="Scribe modules"
              engine="scribe"
              items={scribeExplicitItems}
              onRemove={(id) => onSetScribe([id], false)}
            />
            <SelectedList
              title="NSE scripts"
              engine="nse"
              items={nseExplicitItems}
              onRemove={(id) => onSetNse([id], false)}
            />
            {totalListed === 0 && !defaultNseCatalog && !defaultsApply && (
              <p className="text-xs leading-relaxed text-gray-500">
                Nothing selected yet. Tick checks in the list, or turn on a
                rule above.
              </p>
            )}
          </div>
          {(defaultNseCatalog || scribeExplicitItems.length > 0 || nseExplicitItems.length > 0) && (
            <div className="border-t border-gray-700/70 px-3 py-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={onClearAll}
                className="h-7 w-full text-xs text-gray-400 hover:bg-gray-800 hover:text-white"
              >
                Clear selections
              </Button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};

const RuleChip: React.FC<{ label: string; count?: number }> = ({ label, count }) => (
  <div className="flex items-center justify-between rounded border border-green-500/20 bg-green-500/5 px-2 py-1 text-xs text-green-300">
    <span>{label}</span>
    {count !== undefined && (
      <span className="tabular-nums text-green-400/80">{count}</span>
    )}
  </div>
);

const SelectedList: React.FC<{
  title: string;
  engine: CheckEngine;
  items: CheckItem[];
  onRemove: (id: string) => void;
}> = ({ title, engine, items, onRemove }) => {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="mb-1 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-gray-500">
        <span>{title}</span>
        <span className="tabular-nums">{items.length}</span>
      </p>
      <ul className="space-y-0.5">
        {items.map((item) => (
          <li
            key={item.key}
            className="group flex items-center gap-1 rounded px-1.5 py-1 text-xs text-gray-300 hover:bg-gray-800/60"
          >
            <span
              className={cn("min-w-0 flex-1 truncate", engine === "nse" && "font-mono")}
              title={item.engine === "scribe" ? `${item.title} (${item.id})` : item.id}
            >
              {item.title}
            </span>
            <button
              type="button"
              aria-label={`Remove ${item.title}`}
              onClick={() => onRemove(item.id)}
              className="shrink-0 rounded p-0.5 text-gray-600 hover:bg-gray-700 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-500"
            >
              <X className="h-3 w-3" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};

const CheckRow: React.FC<{
  item: CheckItem;
  checked: boolean;
  /** Included automatically by Sirius defaults. */
  auto: boolean;
  explicit: boolean;
  onToggle: () => void;
  onInspect?: () => void;
  /** Settings already set; undefined when the module has none to offer. */
  settingsCount?: number;
  onConfigure?: () => void;
}> = ({
  item,
  checked,
  auto,
  explicit,
  onToggle,
  onInspect,
  settingsCount,
  onConfigure,
}) => {
  const inputId = `check-${item.engine}-${item.id}`;
  const lockedByDefaults = auto && !explicit;
  const severity = item.severity as ScribeSeverity | null;
  const detail =
    item.description ||
    (item.tags.length > 0 ? item.tags.join(" · ") : "");

  return (
    <li
      className={cn(
        "group flex items-start gap-3 px-3 py-2 transition-colors hover:bg-gray-800/40",
        checked && "bg-violet-500/[0.04]"
      )}
    >
      <Checkbox
        id={inputId}
        checked={checked}
        disabled={lockedByDefaults}
        onCheckedChange={onToggle}
        className="mt-0.5"
      />
      <label
        htmlFor={inputId}
        className={cn(
          "min-w-0 flex-1",
          lockedByDefaults ? "cursor-default" : "cursor-pointer"
        )}
        title={
          lockedByDefaults
            ? "Included by Sirius default checks. Turn off the defaults rule to drop it."
            : auto && explicit
            ? "Also included by Sirius defaults. Unticking removes only the explicit selection."
            : undefined
        }
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={cn(
              "text-sm text-gray-100",
              item.engine === "nse" && "font-mono text-[13px]"
            )}
          >
            {item.title}
          </span>
          {severity && severity !== "info" && SCRIBE_SEVERITY_CLASSES[severity] && (
            <Badge
              className={cn(
                "px-1.5 py-0 text-[10px] capitalize",
                SCRIBE_SEVERITY_CLASSES[severity]
              )}
            >
              {severity}
            </Badge>
          )}
          {item.isDefault && (
            <Badge className="bg-green-500/15 px-1.5 py-0 text-[10px] text-green-300">
              Default
            </Badge>
          )}
          {item.cves.slice(0, 2).map((cve) => (
            <Badge
              key={cve}
              className="bg-gray-700/70 px-1.5 py-0 font-mono text-[10px] text-gray-300"
            >
              {cve}
            </Badge>
          ))}
          {item.cves.length > 2 && (
            <span className="text-[10px] text-gray-500">+{item.cves.length - 2}</span>
          )}
        </span>
        {(item.engine === "scribe" || detail) && (
          <span
            className="mt-0.5 block truncate text-xs text-gray-500"
            title={detail || undefined}
          >
            {item.engine === "scribe" && (
              <code className="text-gray-400">{item.id}</code>
            )}
            {item.engine === "scribe" && detail && " · "}
            {detail}
          </span>
        )}
      </label>
      {item.protocol && (
        <span
          className={cn(
            "mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]",
            ENGINE_PILL[item.engine]
          )}
        >
          {item.protocol}
        </span>
      )}
      {settingsCount !== undefined && onConfigure && (
        <button
          type="button"
          onClick={onConfigure}
          aria-label={`Settings for ${item.title}${settingsCount > 0 ? `, ${settingsCount} set` : ""}`}
          className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-gray-400 hover:bg-gray-700 hover:text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-500"
        >
          <SlidersHorizontal className="h-3 w-3" />
          <span className="hidden sm:inline">Settings</span>
          {settingsCount > 0 && (
            <span className="tabular-nums text-violet-300">{settingsCount}</span>
          )}
        </button>
      )}
      {onInspect && (
        <button
          type="button"
          onClick={onInspect}
          aria-label={`View source of ${item.title}`}
          title="View module details and source"
          className="mt-0.5 shrink-0 rounded p-0.5 text-gray-500 opacity-60 transition hover:bg-gray-700 hover:text-white focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-500 group-hover:opacity-100"
        >
          <FileCode2 className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
};

export default ChecksPicker;
