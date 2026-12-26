import React, { useId, useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  COVERAGE_OUTCOMES,
  describeCoverageHeadline,
  describeEndpoint,
  describeHostsNotReached,
  describeModuleLines,
  hostsNotReached,
  plural,
  sumCounts,
  summarizeScribeCoverage,
  type CoverageModule,
  type ScribeCoverage,
} from "~/utils/scribeCoverage";

const FOCUS =
  "rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400";

interface CheckRowProps {
  id: string;
  title?: string;
  /** Said when the check has no results of its own. */
  note: string;
  row?: CoverageModule;
  allHosts?: boolean;
  /** Said after the results, for hosts that have none. */
  hostsLeft?: string;
}

const CheckRow: React.FC<CheckRowProps> = ({ id, title, note, row, allHosts, hostsLeft }) => {
  const lines = row ? describeModuleLines(row, allHosts) : [];
  return (
    <li className="py-1.5">
      <p className="break-words text-slate-200">
        {title ?? id}
        {title && title !== id && (
          <span className="ml-2 font-mono text-[11px] text-slate-400">{id}</span>
        )}
      </p>
      {lines.length === 0 && <p className="text-slate-400">{note}</p>}
      {lines.map((line) => (
        <div key={line.key} className="text-slate-400">
          <p>{line.text}</p>
          {line.checks.length > 0 && (
            <ul className="flex flex-wrap gap-x-4 pl-3 font-mono text-[11px] text-slate-300">
              {line.checks.map((check, index) => (
                <li key={index} className="break-all">{describeEndpoint(check)}</li>
              ))}
              {line.unlisted > 0 && (
                <li className="font-sans text-slate-400">and {line.unlisted} more</li>
              )}
            </ul>
          )}
        </div>
      ))}
      {hostsLeft && <p className="text-slate-400">{hostsLeft}</p>}
    </li>
  );
};

const Section: React.FC<{ label: string; count: number; children: React.ReactNode }> = ({
  label,
  count,
  children,
}) =>
  count === 0 ? null : (
    <section>
      <h4 className="font-medium text-violet-200">
        {label} ({count})
      </h4>
      {children}
    </section>
  );

export interface ScanCoverageProps {
  coverage: ScribeCoverage;
  titles?: ReadonlyMap<string, string>;
  /** Start opened. The reader's own choice wins from then on. */
  initiallyOpen?: boolean;
}

/** One line on what happened to the selected checks, which opens to details. */
export const ScanCoverage: React.FC<ScanCoverageProps> = ({
  coverage,
  titles,
  initiallyOpen = false,
}) => {
  const [open, setOpen] = useState(initiallyOpen);
  const [passedOpen, setPassedOpen] = useState(false);
  const baseId = useId();
  const summary = useMemo(() => summarizeScribeCoverage(coverage), [coverage]);
  const { counts, modules, unreported, omittedCounts } = summary;
  const { ended, stopped, totals, checksOmitted, modulesOmitted } = coverage;

  const allHosts = ended && coverage.hostsTotal !== null && coverage.hosts >= coverage.hostsTotal;
  const hostsNote = describeHostsNotReached(coverage);
  const totalResults = sumCounts(totals);
  const name = (id: string) => titles?.get(id) ?? id;
  const byName = (a: { id: string }, b: { id: string }) => name(a.id).localeCompare(name(b.id));
  const notReached = stopped
    ? "Not reached before the scan stopped."
    : "The scan ended without a result for this check.";

  const left = hostsNotReached(coverage);
  const hostsLeft = left > 0
    ? `Not reached on ${plural(left, "host")} before the scan ${stopped ? "stopped" : "ended"}.`
    : undefined;

  const rows = (list: CoverageModule[], note = notReached, extra?: string) => (
    <ul>
      {[...list].sort(byName).map((row) => (
        <CheckRow
          key={row.id}
          id={row.id}
          title={titles?.get(row.id)}
          row={row}
          note={note}
          allHosts={allHosts}
          hostsLeft={extra}
        />
      ))}
    </ul>
  );
  const Chevron = open ? ChevronDown : ChevronRight;
  const PassedChevron = passedOpen ? ChevronDown : ChevronRight;
  const omittedLines = describeModuleLines({
    id: "",
    counts: omittedCounts,
    reasons: [],
    checks: [],
  });

  return (
    <div className="mt-3 border-t border-violet-500/10 px-4 pt-3 text-xs">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={`${baseId}-details`}
        className={`flex max-w-full items-start gap-1.5 text-left hover:brightness-125 ${FOCUS}`}
      >
        <Chevron className="mt-px h-3.5 w-3.5 shrink-0 text-violet-400" aria-hidden="true" />
        <span>
          <span className="font-medium text-violet-100">
            {ended ? "Selected checks" : "Selected checks so far"}
          </span>{" "}
          <span className="ml-1 tabular-nums text-slate-300">
            {describeCoverageHeadline(summary)}
          </span>
        </span>
      </button>
      {hostsNote && <p className="mt-1 pl-5 text-slate-300">{hostsNote}</p>}
      {modulesOmitted > 0 && (
        <p className="mt-1 pl-5 text-slate-300">
          Details for {plural(modulesOmitted, "check")} did not fit in the scan record, so{" "}
          {modulesOmitted === 1 ? "its result is" : "their results are"} not known here.
          {omittedCounts.finding > 0 &&
            ` They include ${plural(omittedCounts.finding, "endpoint")} with findings.`}
        </p>
      )}
      <div
        id={`${baseId}-details`}
        role="region"
        aria-label="Selected check details"
        hidden={!open}
        tabIndex={0}
        className={`mt-2 max-h-80 space-y-3 overflow-y-auto pl-5 pr-2 ${FOCUS}`}
      >
        {open && (
          <>
            {checksOmitted > 0 && (
              <p className="text-slate-300">
                Showing {totalResults - checksOmitted} of {totalResults} endpoint results. The
                totals above cover all of them.
              </p>
            )}
            <Section label="With findings" count={counts.finding}>{rows(modules.finding)}</Section>
            <Section label="Could not decide" count={counts.undecided}>
              {rows(modules.undecided)}
            </Section>
            <Section label="Did not finish" count={counts.unfinished}>
              {rows(modules.unfinished, notReached, hostsLeft)}
            </Section>
            <Section label="Without details" count={counts.unlisted}>
              <p className="py-1.5 text-slate-400">
                {COVERAGE_OUTCOMES.some((outcome) => omittedCounts[outcome] > 0)
                  ? `Added together: ${omittedLines.map(({ text }) => text).join(" ")}`
                  : "No results are recorded for these checks."}
              </p>
            </Section>
            <Section label="Did not run" count={counts.not_run}>
              {rows(modules.not_run)}
              {coverage.unavailable.length > 0 && (
                <ul>
                  {[...coverage.unavailable].sort().map((id) => (
                    <CheckRow
                      key={id}
                      id={id}
                      title={titles?.get(id)}
                      note="This scanner does not have this check."
                    />
                  ))}
                </ul>
              )}
              {ended && unreported > 0 && (
                <p className="py-1.5 text-slate-400">
                  {plural(unreported, "selected check")}{" "}
                  {stopped ? "not reached before the scan stopped." : "without any result."}
                </p>
              )}
            </Section>
            <Section label="Waiting" count={counts.waiting}>
              {rows(modules.waiting, "No result yet.")}
              {!ended && unreported > 0 && (
                <p className="py-1.5 text-slate-400">
                  {plural(unreported, "selected check")} without a result yet.
                </p>
              )}
            </Section>
            {counts.passed > 0 && (
              <section>
                <h4 className="font-medium text-violet-200">
                  <button
                    type="button"
                    onClick={() => setPassedOpen(!passedOpen)}
                    aria-expanded={passedOpen}
                    aria-controls={`${baseId}-passed`}
                    className={`flex items-center gap-1 hover:brightness-125 ${FOCUS}`}
                  >
                    Passed ({counts.passed})
                    <PassedChevron className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
                  </button>
                </h4>
                <div id={`${baseId}-passed`}>
                  {passedOpen ? (
                    rows(modules.passed)
                  ) : (
                    <p className="break-words py-1.5 text-slate-400">
                      {modules.passed.map(({ id }) => name(id)).sort().join(", ")}
                    </p>
                  )}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
};
