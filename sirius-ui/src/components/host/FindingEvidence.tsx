import React from "react";
import { FindingStatusBadge } from "~/components/shared/FindingStatusBadge";
import { SourceBadge } from "~/components/shared/SourceBadge";
import { readFindingStatus } from "~/utils/findingStatus";
import { shortSha, type BoundedEvidence, type ScribeFindingDetails } from "~/utils/scribeModules";
import type {
  DeduplicatedVulnerability,
  HostFindingObservation,
  HostFindingSnapshot,
} from "./types";

function EvidenceValue({ value }: { value: BoundedEvidence }) {
  if (value === null || typeof value !== "object") {
    return <span className="whitespace-pre-wrap break-words">{String(value)}</span>;
  }
  if (Array.isArray(value)) {
    return value.length ? (
      <ol className="list-decimal space-y-1 pl-5">
        {value.map((item, index) => (
          <li key={index}><EvidenceValue value={item} /></li>
        ))}
      </ol>
    ) : <span>[]</span>;
  }
  const entries = Object.entries(value);
  return entries.length ? (
    <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 border-l border-violet-500/15 pl-2">
      {entries.map(([key, item]) => (
        <div key={key} className="contents">
          <dt className="break-words text-gray-400">{key}</dt>
          <dd className="min-w-0"><EvidenceValue value={item} /></dd>
        </div>
      ))}
    </dl>
  ) : <span>{"{}"}</span>;
}

function ScribeDetails({ scribe }: { scribe: ScribeFindingDetails }) {
  return (
    <>
      {scribe.moduleId && (
        <div>
          <dt className="text-gray-400">Scribe module</dt>
          <dd>
            <code>{scribe.moduleId}</code>
            {scribe.moduleSha256 && (
              <code className="ml-2 text-gray-400" title={scribe.moduleSha256}>
                {shortSha(scribe.moduleSha256, 12)}
              </code>
            )}
          </dd>
        </div>
      )}
      {scribe.verdict && (
        <div>
          <dt className="text-gray-400">Verdict</dt>
          <dd className="capitalize">{scribe.verdict}</dd>
        </div>
      )}
      {scribe.relatedCve && (
        <div>
          <dt className="text-gray-400">Related CVE</dt>
          <dd>
            {scribe.relatedCveUrl ? (
              <a
                href={scribe.relatedCveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-violet-300 underline hover:text-violet-200"
              >
                {scribe.relatedCve}
              </a>
            ) : (
              scribe.relatedCve
            )}
          </dd>
        </div>
      )}
      {scribe.findingFields !== undefined && (
        <div>
          <dt className="mb-1 text-gray-400">Finding details</dt>
          <dd><EvidenceValue value={scribe.findingFields} /></dd>
        </div>
      )}
      {scribe.data.length > 0 && (
        <div>
          <dt className="text-gray-400">Module data</dt>
          <dd>
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded bg-gray-950/40 p-2 font-mono">
              {scribe.data.map(({ key, value }) => (
                <div key={key} className="contents">
                  <dt className="text-gray-400">{key}</dt>
                  <dd className="whitespace-pre-wrap break-all">{value}</dd>
                </div>
              ))}
            </dl>
          </dd>
        </div>
      )}
    </>
  );
}

export function ObservationTime({ value }: { value?: string }) {
  return value ? (
    <time dateTime={value}>{new Date(value).toLocaleString()}</time>
  ) : (
    "Unknown"
  );
}

function ObservationStatus({ observation }: { observation: HostFindingObservation }) {
  const status = readFindingStatus(observation.status);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <FindingStatusBadge status={status} />
      {status !== observation.status && (
        <span className="text-gray-400">Reported status: {observation.status ?? "unknown"}</span>
      )}
      {status === "active" && observation.reopenedAt && (
        <span>Reopened <ObservationTime value={observation.reopenedAt} /></span>
      )}
    </span>
  );
}

function RecordedSnapshot({ snapshot }: { snapshot?: HostFindingSnapshot }) {
  if (!snapshot) {
    return (
      <p className="mt-3 text-xs text-gray-400">Source finding details unavailable.</p>
    );
  }

  return (
    <div className="mt-3 space-y-2 border-t border-violet-500/15 pt-2 text-xs">
      {snapshot.title && <p className="font-medium text-gray-200">{snapshot.title}</p>}
      {snapshot.description && (
        <p className="whitespace-pre-wrap break-words">{snapshot.description}</p>
      )}
      <dl className="space-y-2">
        {snapshot.scribe && <ScribeDetails scribe={snapshot.scribe} />}
        {snapshot.severity && (
          <div>
            <dt className="text-gray-400">Reported severity</dt>
            <dd>{snapshot.severity}</dd>
          </div>
        )}
        {snapshot.remediation && (
          <div>
            <dt className="text-gray-400">Remediation</dt>
            <dd className="whitespace-pre-wrap break-words">{snapshot.remediation}</dd>
          </div>
        )}
        {snapshot.evidence.map(({ label, text }) => (
          <div key={label}>
            <dt className="text-gray-400">{label}</dt>
            <dd className="whitespace-pre-wrap break-words">{text}</dd>
          </div>
        ))}
        {snapshot.references.length > 0 && (
          <div>
            <dt className="text-gray-400">References</dt>
            <dd>
              <ul className="space-y-1">
                {snapshot.references.map((reference) => (
                  <li key={reference}>
                    <a
                      href={reference}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-all text-violet-300 underline hover:text-violet-200"
                    >
                      {reference}
                    </a>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

export function FindingEvidence({
  finding,
  initiallyOpen = false,
}: {
  finding: DeduplicatedVulnerability;
  initiallyOpen?: boolean;
}) {
  const count = finding.observations.length;
  return (
    <details open={initiallyOpen || undefined} className="min-w-48" onClick={(event) => event.stopPropagation()}>
      <summary className="cursor-pointer text-xs font-medium text-violet-300 hover:text-violet-200">
        <span>View {count} source {count === 1 ? "record" : "records"}</span>
        <span className="mt-1 flex flex-wrap gap-1">
          {finding.sources.map((source) => (
            <SourceBadge key={source} source={source} />
          ))}
          {finding.sources.length === 0 && <span className="text-gray-400">Unknown source</span>}
        </span>
      </summary>
      <ul className="mt-2 space-y-2">
        {finding.observations.map((observation) => (
          <li
            key={observation.key}
            className="rounded border border-violet-500/20 bg-gray-900/60 p-2"
          >
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {observation.source ? (
                <SourceBadge source={observation.source} />
              ) : (
                <span className="text-xs text-gray-400">Unknown source</span>
              )}
              {observation.endpoint && (
                <span
                  className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-xs text-gray-200"
                  title="Endpoint this source reported the finding on"
                >
                  {observation.endpoint.label}
                </span>
              )}
              {observation.version && (
                <span className="text-xs text-gray-400">{observation.version}</span>
              )}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-gray-400">Status</dt>
              <dd><ObservationStatus observation={observation} /></dd>
              <dt className="text-gray-400">First seen</dt>
              <dd><ObservationTime value={observation.firstSeen} /></dd>
              <dt className="text-gray-400">Last seen</dt>
              <dd><ObservationTime value={observation.lastSeen} /></dd>
              {(observation.status === "resolved" || observation.resolvedAt) && (
                <>
                  <dt className="text-gray-400">
                    {observation.status === "resolved" ? "Resolved" : "Previously resolved"}
                  </dt>
                  <dd><ObservationTime value={observation.resolvedAt} /></dd>
                </>
              )}
              <dt className="text-gray-400">Confidence</dt>
              <dd>
                {observation.confidence === undefined
                  ? "Unknown"
                  : `${Math.round(observation.confidence * 100)}%`}
              </dd>
              {!observation.endpoint && observation.port !== undefined && (
                <>
                  <dt className="text-gray-400">Port</dt>
                  <dd>{observation.port}</dd>
                </>
              )}
              {observation.serviceInfo && (
                <>
                  <dt className="text-gray-400">Service</dt>
                  <dd className="break-words">{observation.serviceInfo}</dd>
                </>
              )}
              {observation.notes && (
                <>
                  <dt className="text-gray-400">Notes</dt>
                  <dd className="whitespace-pre-wrap break-words">{observation.notes}</dd>
                </>
              )}
            </dl>
            <RecordedSnapshot snapshot={observation.snapshot} />
          </li>
        ))}
      </ul>
    </details>
  );
}
