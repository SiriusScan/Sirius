import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertCircle,
  CheckCircle,
  Eye,
  GitCommit,
  Loader2,
  RefreshCw,
  ScrollText,
  Search,
} from "lucide-react";
import { Badge } from "~/components/lib/ui/badge";
import { Button } from "~/components/lib/ui/button";
import { Input } from "~/components/lib/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "~/components/lib/ui/dialog";
import MonacoEditor from "~/components/editor/MonacoEditor";
import { cn } from "~/components/lib/utils";
import { api } from "~/utils/api";
import {
  cveRecordUrl,
  evaluateSyncPoll,
  shortSha,
  SYNC_POLL_INTERVAL_MS,
  type ScribeModule,
  type ScribeSeverity,
} from "~/utils/scribeModules";

export type ModuleType = "nse" | "scribe";

export const MODULE_TYPE_BADGE: Record<ModuleType, { label: string; className: string }> = {
  nse: { label: "NSE", className: "bg-violet-500/15 text-violet-300" },
  scribe: { label: "Scribe", className: "bg-indigo-500/15 text-indigo-300" },
};

export const ModuleTypeBadge: React.FC<{ type: ModuleType; className?: string }> = ({
  type,
  className,
}) => (
  <Badge className={cn("text-xs", MODULE_TYPE_BADGE[type].className, className)}>
    {MODULE_TYPE_BADGE[type].label}
  </Badge>
);

export const SCRIBE_SEVERITY_CLASSES: Record<ScribeSeverity, string> = {
  critical: "bg-red-500/20 text-red-300",
  high: "bg-orange-500/20 text-orange-300",
  medium: "bg-yellow-500/20 text-yellow-300",
  low: "bg-blue-500/20 text-blue-300",
  info: "bg-gray-500/20 text-gray-300",
};

export const ScribeSeverityBadge: React.FC<{ severity: ScribeSeverity }> = ({ severity }) => (
  <Badge className={cn("text-xs capitalize", SCRIBE_SEVERITY_CLASSES[severity])}>
    {severity}
  </Badge>
);

export const RunsByDefaultBadge: React.FC<{ title?: string }> = ({ title }) => (
  <Badge
    className="bg-green-500/15 text-xs text-green-300"
    title={title ?? "Runs automatically in built-in profiles and in profiles that include Sirius default modules or all scripts"}
  >
    Runs by default
  </Badge>
);

function formatSyncTime(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : "";
}

// ─── Module channel status ──────────────────────────────────────────────────

type SyncOutcome =
  | { kind: "updated"; commit: string }
  | { kind: "timed-out" }
  | { kind: "error" };

export const ModuleChannelStatus: React.FC = () => {
  const utils = api.useContext();
  // While a sync is pending: the manifest's synced_at when it was requested.
  const [poll, setPoll] = useState<{ baseline: string; startedAt: number } | null>(
    null
  );
  const [outcome, setOutcome] = useState<SyncOutcome | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const baselineRef = useRef("");
  const pollRef = useRef(poll);
  pollRef.current = poll;
  const finalRefetchStartedRef = useRef<number | null>(null);
  const lastSyncedAtRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const {
    data: catalog,
    isLoading,
    isError,
    isFetching,
    refetch,
  } = api.store.getScribeModules.useQuery(undefined, {
    staleTime: 1000 * 30,
    // The engine may wait for running scans before it applies a sync, so
    // keep checking (including in background tabs) until synced_at moves or
    // the poll times out.
    refetchInterval: poll ? SYNC_POLL_INTERVAL_MS : false,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: Boolean(poll),
  });

  // Invalidate cached module source whenever the manifest synced_at advances.
  useEffect(() => {
    const currentSyncedAt = catalog?.syncedAt ?? "";
    if (!currentSyncedAt) return;
    if (
      lastSyncedAtRef.current !== null &&
      lastSyncedAtRef.current !== currentSyncedAt
    ) {
      const prevMs = Date.parse(lastSyncedAtRef.current);
      const currMs = Date.parse(currentSyncedAt);
      if (
        !Number.isFinite(prevMs) ||
        (Number.isFinite(currMs) && currMs > prevMs)
      ) {
        void utils.store.getScribeModuleSource.invalidate();
      }
    }
    lastSyncedAtRef.current = currentSyncedAt;
  }, [catalog?.syncedAt, utils]);

  useEffect(() => {
    if (!poll) return;
    const timer = setInterval(() => setNow(Date.now()), SYNC_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [poll]);

  useEffect(() => {
    if (!poll) return;
    const state = evaluateSyncPoll(
      poll.baseline,
      catalog?.syncedAt ?? "",
      poll.startedAt,
      now
    );
    if (state === "pending") return;

    if (state === "updated") {
      const commit = shortSha(catalog?.commit);
      setPoll(null);
      setOutcome({ kind: "updated", commit });
      toast.success("Modules updated", {
        description: commit ? `Module repository commit ${commit}` : undefined,
      });
      void utils.store.getNseScripts.invalidate();
      void utils.store.getScribeModuleSource.invalidate();
      return;
    }

    // Trigger one final refetch before transitioning to "timed-out" so a sync
    // that landed right around the deadline (or while a tab was throttled) is
    // not misreported as timed out.
    if (finalRefetchStartedRef.current === poll.startedAt) return;
    finalRefetchStartedRef.current = poll.startedAt;
    const activePoll = poll;

    void refetch()
      .then((result) => {
        if (!mountedRef.current) return;
        if (pollRef.current?.startedAt !== activePoll.startedAt) return;

        const latest = result.data;
        const finalState = evaluateSyncPoll(
          activePoll.baseline,
          latest?.syncedAt ?? "",
          activePoll.startedAt,
          Date.now()
        );
        setPoll(null);
        if (finalState === "updated") {
          const commit = shortSha(latest?.commit);
          setOutcome({ kind: "updated", commit });
          toast.success("Modules updated", {
            description: commit
              ? `Module repository commit ${commit}`
              : undefined,
          });
          void utils.store.getNseScripts.invalidate();
          void utils.store.getScribeModuleSource.invalidate();
        } else {
          setOutcome({ kind: "timed-out" });
        }
      })
      .catch(() => {
        if (!mountedRef.current) return;
        if (pollRef.current?.startedAt !== activePoll.startedAt) return;
        setPoll(null);
        setOutcome({ kind: "timed-out" });
      });
  }, [catalog, now, poll, refetch, utils]);

  const sync = api.scanner.syncModules.useMutation({
    onSuccess: (result) => {
      if (result.success) {
        toast.success("Module sync requested", { description: result.message });
        const startedAt = Date.now();
        finalRefetchStartedRef.current = null;
        setNow(startedAt);
        setPoll({ baseline: baselineRef.current, startedAt });
      } else {
        setOutcome({ kind: "error" });
        toast.error("Module sync failed", { description: result.message });
      }
    },
    onError: (error) => {
      setOutcome({ kind: "error" });
      toast.error("Module sync failed", { description: error.message });
    },
  });

  const busy = sync.isLoading || poll !== null;
  const requestSync = () => {
    if (busy) return;
    baselineRef.current = catalog?.syncedAt ?? "";
    setOutcome(null);
    sync.mutate();
  };

  const commit = shortSha(catalog?.commit);
  const syncedAt = formatSyncTime(catalog?.syncedAt ?? "");

  return (
    <div className="scanner-section border-gray-700 bg-gray-800/50">
      <div className="scanner-section-padding flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="space-y-1">
          <p className="text-sm font-medium text-white">Module channel</p>
          {isLoading ? (
            <p className="text-xs text-gray-400">Checking module status…</p>
          ) : isError ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-red-400">
              <span className="inline-flex items-center gap-1">
                <AlertCircle className="h-3.5 w-3.5" />
                Could not read module channel status from the store.
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={isFetching}
                onClick={() => void refetch()}
                className="h-6 border-red-500/30 px-2 text-xs text-red-300 hover:bg-red-500/10"
              >
                {isFetching ? "Retrying…" : "Retry"}
              </Button>
            </div>
          ) : catalog?.available ? (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
              <span className="inline-flex items-center gap-1">
                <GitCommit className="h-3.5 w-3.5" />
                {commit ? (
                  <code className="text-gray-200" title={catalog.commit}>
                    {commit}
                  </code>
                ) : (
                  "commit unknown"
                )}
              </span>
              <span>
                Last sync: {syncedAt ? <time dateTime={catalog.syncedAt}>{syncedAt}</time> : "unknown"}
              </span>
              <span>{catalog.modules.length} Scribe modules</span>
            </p>
          ) : (
            <p className="text-xs text-gray-400">
              No module channel status reported. This engine does not support module
              sync yet, or has not finished starting. Update the engine image to enable it.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {poll && (
            <span className="inline-flex items-center gap-1 text-xs text-gray-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for the engine…
            </span>
          )}
          {!busy && outcome?.kind === "updated" && (
            <span className="inline-flex items-center gap-1 text-xs text-green-400">
              <CheckCircle className="h-3.5 w-3.5" /> Modules updated
              {outcome.commit && (
                <>
                  {" "}
                  to <code className="text-green-300">{outcome.commit}</code>
                </>
              )}
            </span>
          )}
          {!busy && outcome?.kind === "timed-out" && (
            <span className="max-w-xs text-xs text-yellow-400">
              No update yet. The engine applies updates between scans; check again
              shortly.
            </span>
          )}
          {!busy && outcome?.kind === "error" && (
            <span className="inline-flex items-center gap-1 text-xs text-red-400">
              <AlertCircle className="h-3.5 w-3.5" /> Failed
            </span>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={busy || isError || !catalog?.available}
            title={
              isError
                ? "Unavailable while module channel status cannot be read"
                : catalog?.available
                ? undefined
                : "Available once the engine reports module channel status"
            }
            onClick={requestSync}
            className="border-gray-700 text-gray-200 hover:bg-gray-700/50 hover:text-white"
          >
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            {sync.isLoading ? "Requesting…" : poll ? "Syncing…" : "Sync modules now"}
          </Button>
        </div>
      </div>
    </div>
  );
};

// ─── Read-only source viewer ────────────────────────────────────────────────

export const ScribeModuleViewer: React.FC<{
  module: ScribeModule | null;
  onClose: () => void;
}> = ({ module, onClose }) => {
  const { data: source, isLoading, error } = api.store.getScribeModuleSource.useQuery(
    { id: module?.id ?? "" },
    { enabled: !!module }
  );

  return (
    <Dialog open={!!module} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-4xl bg-gray-800 text-white">
        {module && (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                <ModuleTypeBadge type="scribe" />
                {module.title}
              </DialogTitle>
              <DialogDescription className="text-gray-400">
                {module.description || "No description available"}
              </DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
              <dt className="text-gray-400">Module id</dt>
              <dd><code>{module.id}</code></dd>
              <dt className="text-gray-400">Severity</dt>
              <dd><ScribeSeverityBadge severity={module.severity} /></dd>
              {module.cve.length > 0 && (
                <>
                  <dt className="text-gray-400">CVE</dt>
                  <dd className="flex flex-wrap gap-2">
                    {module.cve.map((cve) => {
                      const url = cveRecordUrl(cve);
                      return url ? (
                        <a key={cve} href={url} target="_blank" rel="noopener noreferrer" className="text-violet-300 underline hover:text-violet-200">
                          {cve}
                        </a>
                      ) : (
                        <span key={cve}>{cve}</span>
                      );
                    })}
                  </dd>
                </>
              )}
              {module.sha256 && (
                <>
                  <dt className="text-gray-400">SHA-256</dt>
                  <dd><code title={module.sha256}>{shortSha(module.sha256, 12)}</code></dd>
                </>
              )}
              {module.path && (
                <>
                  <dt className="text-gray-400">Path</dt>
                  <dd className="break-all"><code>{module.path}</code></dd>
                </>
              )}
              {(module.dialect || module.minApiVersion) && (
                <>
                  <dt className="text-gray-400">Engine</dt>
                  <dd>
                    {[module.dialect, module.minApiVersion && `API ≥ ${module.minApiVersion}`]
                      .filter(Boolean)
                      .join(" · ")}
                  </dd>
                </>
              )}
              {module.capabilities.length > 0 && (
                <>
                  <dt className="text-gray-400">Capabilities</dt>
                  <dd>{module.capabilities.join(", ")}</dd>
                </>
              )}
              <dt className="text-gray-400">Default</dt>
              <dd>
                {module.enabledByDefault
                  ? "Runs automatically in built-in profiles and in profiles that include Sirius default modules or all scripts"
                  : "Runs only when selected in a profile"}
              </dd>
            </dl>
            <div className="mt-2 overflow-hidden rounded border border-gray-700">
              {isLoading ? (
                <p className="p-4 text-sm text-gray-400">Loading module source…</p>
              ) : error ? (
                <p className="p-4 text-sm text-red-400">Failed to load module source.</p>
              ) : source ? (
                <MonacoEditor
                  value={source.content}
                  readOnly
                  height="420px"
                  language="lua"
                  theme="catppuccin-mocha"
                />
              ) : (
                <p className="p-4 text-sm text-gray-400">
                  Module source is not available in the store.
                </p>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

// ─── Scribe module list ─────────────────────────────────────────────────────

export const ScribeModuleLibrary: React.FC<{
  modules: ScribeModule[];
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: () => void;
}> = ({ modules, isLoading = false, isError = false, onRetry }) => {
  const [search, setSearch] = useState("");
  const [viewing, setViewing] = useState<ScribeModule | null>(null);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return modules;
    return modules.filter(
      (m) =>
        m.id.includes(query) ||
        m.title.toLowerCase().includes(query) ||
        m.description.toLowerCase().includes(query) ||
        m.severity.includes(query) ||
        m.cve.some((cve) => cve.toLowerCase().includes(query))
    );
  }, [modules, search]);

  if (isLoading) {
    return (
      <div className="flex h-32 items-center justify-center text-gray-400">
        Loading Scribe modules...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">Scribe Modules</h2>
          <p className="mt-1 text-sm text-gray-400">
            Read-only modules delivered by the module channel.{" "}
            {!isError && (modules.some((module) => module.enabledByDefault)
              ? "Built-in profiles include modules marked “Runs by default”."
              : "This catalog has no default modules.")}
          </p>
        </div>
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-500" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search modules or CVE ids..."
            className="border-gray-700 bg-gray-900/50 pl-8 text-white"
          />
        </div>
      </div>

      {isError ? (
        <div className="rounded-md border border-red-800 bg-red-900/20 p-4 text-white">
          <p className="font-medium">Failed to load Scribe modules</p>
          <p className="mt-1 text-sm text-gray-300">
            Unable to read Scribe module status from ValKey.
          </p>
          {onRetry && (
            <Button
              size="sm"
              variant="outline"
              onClick={onRetry}
              className="mt-3 border-red-500/30 text-red-300 hover:bg-red-500/10"
            >
              Retry
            </Button>
          )}
        </div>
      ) : filtered.length === 0 ? (
        <div className="scanner-section border-gray-700 bg-gray-800/50">
          <div className="scanner-section-padding flex flex-col items-center justify-center py-10">
            <ScrollText className="h-10 w-10 text-gray-400" />
            <p className="mt-3 text-sm text-gray-400">
              {modules.length === 0
                ? "No Scribe modules available. Sync modules or update the scanner to enable them."
                : "No Scribe modules match your search"}
            </p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {filtered.map((module) => (
            <div
              key={module.id}
              className="scanner-section border-2 border-gray-700 bg-gray-800/50 transition-all hover:border-indigo-500/30"
            >
              <div className="scanner-section-padding flex items-center justify-between gap-4 p-4">
                <div className="flex min-w-0 flex-1 items-center gap-4">
                  <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-indigo-600/10">
                    <ScrollText className="h-5 w-5 text-indigo-400" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="truncate text-base font-semibold text-white">
                        {module.title}
                      </h4>
                      <ModuleTypeBadge type="scribe" />
                      <ScribeSeverityBadge severity={module.severity} />
                      {module.enabledByDefault && <RunsByDefaultBadge />}
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-sm text-gray-400">
                      {module.description || module.id}
                    </p>
                    {module.cve.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {module.cve.map((cve) => (
                          <Badge key={cve} className="bg-gray-700 text-xs text-gray-300">
                            {cve}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setViewing(module)}
                  className="flex-shrink-0 border-gray-700 text-gray-300 hover:bg-gray-700/50 hover:text-white"
                >
                  <Eye className="mr-1.5 h-3.5 w-3.5" />
                  View source
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {viewing && <ScribeModuleViewer module={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
};
