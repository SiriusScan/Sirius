import React, { useEffect, useMemo, useState } from "react";
import { api } from "~/utils/api";
import { cn } from "~/components/lib/utils";
import { type NmapScript } from "./mockScriptsData";
import { ScriptLibrary } from "./ScriptLibrary";
import {
  ModuleChannelStatus,
  ScribeModuleLibrary,
  type ModuleType,
} from "./ScribeModuleLibrary";

type ModuleTypeFilter = "all" | ModuleType;

interface NmapScriptsTabProps {
  onSelectScript: (script: NmapScript) => void;
  onCreateNew: () => void;
  onDeleteScript: (script: NmapScript) => void;
}

const NmapScriptsTab: React.FC<NmapScriptsTabProps> = ({
  onSelectScript,
  onCreateNew,
  onDeleteScript,
}) => {
  const utils = api.useContext();
  const [typeFilter, setTypeFilter] = useState<ModuleTypeFilter>("all");

  const {
    data: scribeCatalog,
    isLoading: scribeLoading,
    isError: scribeError,
    refetch: refetchScribeModules,
  } = api.store.getScribeModules.useQuery(undefined, {
    staleTime: 1000 * 30,
  });
  const scribeModules = scribeCatalog?.modules ?? [];

  // Fetch scripts from Redis via TRPC
  const {
    data: scripts,
    isLoading,
    error,
  } = api.store.getNseScripts.useQuery(undefined, {
    staleTime: 1000 * 60 * 5, // Cache for 5 minutes
    onError: (err) => {
      console.error("Failed to load NSE scripts:", err);
    },
  });

  const { mutate: initializeScripts } =
    api.store.initializeNseScripts.useMutation({
      onSuccess: () => {
        utils.store.getNseScripts.invalidate();
      },
    });

  useEffect(() => {
    // Only auto-initialize when we have a clean empty-state response.
    if (!isLoading && !error && scripts && scripts.length === 0) {
      initializeScripts();
    }
  }, [scripts, isLoading, error, initializeScripts]);

  // Use scripts from the canonical store source only.
  const availableScripts: NmapScript[] = useMemo(() => {
    return scripts || [];
  }, [scripts]);

  const typeOptions: { value: ModuleTypeFilter; label: string; count?: number }[] = [
    { value: "all", label: "All types" },
    { value: "nse", label: "NSE", count: availableScripts.length },
    { value: "scribe", label: "Scribe", count: scribeModules.length },
  ];

  return (
    <div className="space-y-4">
      <ModuleChannelStatus />

      <div
        role="radiogroup"
        aria-label="Module type"
        className="inline-flex rounded-md border border-gray-700 bg-gray-800/50 p-1"
      >
        {typeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={typeFilter === option.value}
            onClick={() => setTypeFilter(option.value)}
            className={cn(
              "rounded px-3 py-1 text-sm transition-colors",
              typeFilter === option.value
                ? "bg-violet-600 text-white"
                : "text-gray-300 hover:bg-gray-700/50 hover:text-white"
            )}
          >
            {option.label}
            {option.count !== undefined && (
              <span className="ml-1.5 text-xs opacity-70">{option.count}</span>
            )}
          </button>
        ))}
      </div>

      {typeFilter !== "scribe" && error && (
        <div className="rounded-md border border-red-800 bg-red-900/20 p-4 text-white">
          <p className="font-medium">Failed to load NSE scripts</p>
          <p className="text-sm text-gray-300">
            Unable to load scripts from the canonical store source.
          </p>
        </div>
      )}

      {typeFilter !== "scribe" && (
        <ScriptLibrary
          scripts={availableScripts}
          onCreateNew={onCreateNew}
          onView={onSelectScript}
          onDelete={onDeleteScript}
          isLoading={isLoading}
        />
      )}

      {typeFilter !== "nse" && (
        <ScribeModuleLibrary
          modules={scribeModules}
          isLoading={scribeLoading}
          isError={scribeError}
          onRetry={() => void refetchScribeModules()}
        />
      )}
    </div>
  );
};

export default NmapScriptsTab;
