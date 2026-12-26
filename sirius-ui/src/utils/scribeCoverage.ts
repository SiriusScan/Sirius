/**
 * What happened to every Scribe check a scan profile selected.
 *
 * The scanner writes `sub_scans.network.metadata.scribe_coverage`. The value is
 * absent on older scans and when no check was selected. Anything that does not
 * add up is rejected as a whole, so the page never shows a wrong count.
 */

export const COVERAGE_OUTCOMES = [
  "finding",
  "inconclusive",
  "failed",
  "cancelled",
  "no_endpoint",
  "not_matched",
] as const;
export type CoverageOutcome = (typeof COVERAGE_OUTCOMES)[number];
export type CoverageCounts = Record<CoverageOutcome, number>;

export interface CoverageReason {
  outcome: CoverageOutcome;
  code: string;
  count: number;
}

export interface CoverageCheck {
  host: string;
  port?: number;
  protocol?: string;
  outcome: CoverageOutcome;
  reason?: string;
  operatorSelected: boolean;
}

export interface CoverageModule {
  id: string;
  counts: CoverageCounts;
  reasons: CoverageReason[];
  checks: CoverageCheck[];
}

export interface ScribeCoverage {
  selected: number;
  hosts: number;
  /** Target hosts in the network scan, or null when the scan does not say. */
  hostsTotal: number | null;
  /** No more results will arrive. */
  ended: boolean;
  /** The scan was cancelled or failed, rather than running to the end. */
  stopped: boolean;
  totals: CoverageCounts;
  modules: CoverageModule[];
  unavailable: string[];
  modulesOmitted: number;
  checksOmitted: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Absent and null both mean "nothing"; any other non-list is malformed. */
function readList(value: unknown): unknown[] | null {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : null;
}

function readOptionalCount(value: unknown): number | null {
  if (value === undefined) return 0;
  return isCount(value) ? value : null;
}

/** An outcome this page does not know is undecided. It is never a pass. */
function readOutcome(value: string): CoverageOutcome {
  return COVERAGE_OUTCOMES.find((outcome) => outcome === value) ?? "inconclusive";
}

const REASON_CODE = /^[a-z][a-z0-9_]{0,63}$/;

function readReasonCode(value: unknown): string {
  return typeof value === "string" && REASON_CODE.test(value) ? value : "unspecified";
}

export function emptyCounts(): CoverageCounts {
  return { finding: 0, inconclusive: 0, failed: 0, cancelled: 0, no_endpoint: 0, not_matched: 0 };
}

export function sumCounts(counts: CoverageCounts): number {
  return COVERAGE_OUTCOMES.reduce((sum, outcome) => sum + counts[outcome], 0);
}

function parseCounts(raw: unknown): CoverageCounts | null {
  const counts = emptyCounts();
  if (raw === undefined || raw === null) return counts;
  if (!isRecord(raw)) return null;
  for (const [key, value] of Object.entries(raw)) {
    const known = COVERAGE_OUTCOMES.some((outcome) => outcome === key);
    if (!isCount(value)) {
      if (known) return null;
      continue;
    }
    counts[readOutcome(key)] += value;
  }
  return Number.isSafeInteger(sumCounts(counts)) ? counts : null;
}

/** True when no outcome in `part` is larger than in `whole`. */
function fitsWithin(part: CoverageCounts, whole: CoverageCounts): boolean {
  return COVERAGE_OUTCOMES.every((outcome) => part[outcome] <= whole[outcome]);
}

function parseCheck(raw: unknown): CoverageCheck | null {
  if (!isRecord(raw) || !isId(raw.host) || typeof raw.outcome !== "string") return null;
  const { port, protocol, operator_selected: operatorSelected } = raw;
  if (port !== undefined && (!isCount(port) || port < 1 || port > 65535)) return null;
  if (protocol !== undefined && typeof protocol !== "string") return null;
  if (operatorSelected !== undefined && typeof operatorSelected !== "boolean") return null;
  const outcome = readOutcome(raw.outcome);
  const check: CoverageCheck = { host: raw.host, outcome, operatorSelected: operatorSelected === true };
  if (port !== undefined) check.port = port;
  if (protocol) check.protocol = protocol;
  if (outcome !== "finding" && outcome !== "not_matched") check.reason = readReasonCode(raw.reason);
  return check;
}

function parseModule(raw: unknown): CoverageModule | null {
  if (!isRecord(raw) || !isId(raw.id)) return null;
  const counts = parseCounts(raw.counts);
  const rawReasons = readList(raw.reasons);
  const rawChecks = readList(raw.checks);
  if (!counts || !rawReasons || !rawChecks) return null;

  const reasonCounts = emptyCounts();
  const reasons: CoverageReason[] = [];
  for (const row of rawReasons) {
    if (!isRecord(row) || typeof row.outcome !== "string" || !isCount(row.count)) return null;
    const outcome = readOutcome(row.outcome);
    if (row.count === 0 || outcome === "finding" || outcome === "not_matched") continue;
    const code = readReasonCode(row.code);
    reasonCounts[outcome] += row.count;
    const same = reasons.find((reason) => reason.outcome === outcome && reason.code === code);
    if (same) same.count += row.count;
    else reasons.push({ outcome, code, count: row.count });
  }

  const checkCounts = emptyCounts();
  const checks: CoverageCheck[] = [];
  for (const row of rawChecks) {
    const check = parseCheck(row);
    if (!check) return null;
    checkCounts[check.outcome] += 1;
    checks.push(check);
  }

  // Both lists may have been cut to fit the size limit, so they can fall short
  // of the counts but never exceed them.
  if (!fitsWithin(reasonCounts, counts) || !fitsWithin(checkCounts, counts)) return null;
  return { id: raw.id, counts, reasons, checks };
}

const ENDED_STATUSES: unknown[] = ["completed", "cancelled", "failed"];

/** Null means there is nothing trustworthy to show. */
export function parseScribeCoverage(scan: unknown): ScribeCoverage | null {
  if (!isRecord(scan) || !isRecord(scan.sub_scans)) return null;
  const network = scan.sub_scans.network;
  if (!isRecord(network) || network.enabled === false || !isRecord(network.metadata)) return null;
  const raw = network.metadata.scribe_coverage;
  if (!isRecord(raw) || raw.version !== 1) return null;

  const { selected } = raw;
  const hosts = readOptionalCount(raw.hosts);
  const modulesOmitted = readOptionalCount(raw.modules_omitted);
  const checksOmitted = readOptionalCount(raw.checks_omitted);
  const totals = parseCounts(raw.totals);
  const rawModules = readList(raw.modules);
  const rawUnavailable = readList(raw.unavailable);
  if (
    !isCount(selected) || selected === 0 || hosts === null || modulesOmitted === null ||
    checksOmitted === null || !totals || !rawModules || !rawUnavailable ||
    !rawUnavailable.every(isId)
  ) {
    return null;
  }

  const modules: CoverageModule[] = [];
  const shown = emptyCounts();
  let checksShown = 0;
  for (const row of rawModules) {
    const parsed = parseModule(row);
    if (!parsed) return null;
    for (const outcome of COVERAGE_OUTCOMES) shown[outcome] += parsed.counts[outcome];
    checksShown += parsed.checks.length;
    modules.push(parsed);
  }

  const ids = [...modules.map(({ id }) => id), ...rawUnavailable];
  if (
    new Set(ids).size !== ids.length ||
    ids.length + modulesOmitted > selected ||
    checksShown + checksOmitted !== sumCounts(totals) ||
    !fitsWithin(shown, totals) ||
    (modulesOmitted === 0 && sumCounts(shown) !== sumCounts(totals))
  ) {
    return null;
  }

  const total = isRecord(network.progress) ? network.progress.total : undefined;
  return {
    selected,
    hosts,
    hostsTotal: isCount(total) ? total : null,
    ended: ENDED_STATUSES.includes(scan.status) || ENDED_STATUSES.includes(network.status),
    stopped: [scan.status, network.status].some(
      (status) => status === "cancelled" || status === "failed",
    ),
    totals,
    modules,
    unavailable: rawUnavailable,
    modulesOmitted,
    checksOmitted,
  };
}

export type CoverageResult =
  | "finding"
  | "passed"
  | "undecided"
  | "unfinished"
  | "not_run"
  | "waiting"
  | "unlisted";

export const COVERAGE_RESULT_LABELS: Record<CoverageResult, string> = {
  finding: "with findings",
  passed: "passed",
  undecided: "could not decide",
  unfinished: "did not finish",
  not_run: "did not run",
  waiting: "waiting",
  unlisted: "without details",
};

/** Target hosts a scan ended without checking. The scanner records none of them. */
export function hostsNotReached({ ended, hosts, hostsTotal }: ScribeCoverage): number {
  return ended && hostsTotal !== null ? Math.max(0, hostsTotal - hosts) : 0;
}

/**
 * One result per selected check, however many hosts it met. The least certain
 * answer wins over a pass, so one undecided host is enough to not say passed.
 * So is one host the scan never reached.
 */
export function moduleResult(
  counts: CoverageCounts, ended: boolean, notReached = 0,
): CoverageResult {
  if (counts.finding > 0) return "finding";
  if (counts.inconclusive > 0) return "undecided";
  if (counts.failed > 0 || counts.cancelled > 0) return "unfinished";
  if (notReached > 0 && counts.not_matched + counts.no_endpoint > 0) return "unfinished";
  if (counts.not_matched > 0) return "passed";
  return counts.no_endpoint > 0 || ended ? "not_run" : "waiting";
}

export interface CoverageSummary {
  /** Always adds up to `selected`. */
  counts: Record<CoverageResult, number>;
  modules: Record<CoverageResult, CoverageModule[]>;
  /** Selected checks with no row at all, cut rows not included. */
  unreported: number;
  /** Results that belong to module rows cut from the record. */
  omittedCounts: CoverageCounts;
}

export function summarizeScribeCoverage(coverage: ScribeCoverage): CoverageSummary {
  const modules: CoverageSummary["modules"] = {
    finding: [], passed: [], undecided: [], unfinished: [], not_run: [], waiting: [], unlisted: [],
  };
  const omittedCounts = { ...coverage.totals };
  const notReached = hostsNotReached(coverage);
  for (const row of coverage.modules) {
    modules[moduleResult(row.counts, coverage.ended, notReached)].push(row);
    for (const outcome of COVERAGE_OUTCOMES) omittedCounts[outcome] -= row.counts[outcome];
  }
  const unreported = coverage.selected - coverage.modules.length -
    coverage.unavailable.length - coverage.modulesOmitted;
  return {
    counts: {
      finding: modules.finding.length,
      passed: modules.passed.length,
      undecided: modules.undecided.length,
      unfinished: modules.unfinished.length,
      not_run: modules.not_run.length + coverage.unavailable.length + (coverage.ended ? unreported : 0),
      waiting: modules.waiting.length + (coverage.ended ? 0 : unreported),
      unlisted: coverage.modulesOmitted,
    },
    modules,
    unreported,
    omittedCounts,
  };
}

const HEADLINE_ORDER: CoverageResult[] = [
  "finding", "passed", "undecided", "unfinished", "not_run", "waiting", "unlisted",
];

export function describeCoverageHeadline({ counts }: CoverageSummary): string {
  return HEADLINE_ORDER.filter((result) => counts[result] > 0)
    .map((result) => `${counts[result]} ${COVERAGE_RESULT_LABELS[result]}`)
    .join(" · ");
}

/** Says so when the scan ended before every target host was checked. */
export function describeHostsNotReached(coverage: ScribeCoverage): string | null {
  const { stopped, hosts, hostsTotal } = coverage;
  if (hostsTotal === null || hostsNotReached(coverage) === 0) return null;
  return `${hosts} of ${plural(hostsTotal, "host")} ${hostsTotal === 1 ? "was" : "were"} checked before the scan ${
    stopped ? "stopped" : "ended"
  }.`;
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

const OUTCOME_VERBS: Record<CoverageOutcome, string> = {
  finding: "Found something on",
  inconclusive: "Could not decide on",
  failed: "Failed on",
  cancelled: "Cancelled on",
  no_endpoint: "Did not run on",
  not_matched: "Passed on",
};

const REASON_TEXT = new Map<string, string>([
  // The check had nothing to run against.
  ["no_open_ports", "No open ports were found on the host."],
  ["ports_not_scanned", "No port scan ran on this host, so no port is known to be open."],
  ["no_matching_service", "Ports are open, but this check applies to none of them with its settings."],
  ["port_not_open", "The port named in the check's settings was not open."],
  ["port_not_set", "This UDP check needs a port. Set one in the check's settings."],
  ["address_not_set", "This UDP check needs an address. Set one in the check's settings."],
  ["other_address", "The check's settings name a different host."],
  ["vulnerability_phase_off", "The profile does not include the vulnerability phase."],
  // The check broke off.
  ["engine_unavailable", "The scanner's check engine was not available."],
  ["port_scan_failed", "The port scan failed, so the open ports are not known."],
  ["module_missing", "The scanner no longer has this check."],
  ["settings_rejected", "The scanner did not accept the check's settings."],
  ["capability_missing", "The check needs something this scanner does not provide."],
  ["timed_out", "The check ran out of time."],
  ["module_error", "The check stopped on an error of its own."],
  ["scan_cancelled", "The scan was cancelled before this check finished."],
  // The check ran without a clear answer.
  ["no_outcome", "The check ended without giving a result."],
  ["unrecognised_outcome", "The check gave a result this scanner does not recognise."],
  ["unconfirmed_match", "Something matched, but not firmly enough to record as a finding."],
  ["probe_failed", "Every connection attempt failed."],
  ["observed_only", "The check recorded what it saw but does not judge it."],
  ["partly_checked", "The check reported no problem, but part of it could not be decided."],
  ["unspecified", "The check gave no reason."],
  ["other", "Other reasons."],
]);

/** The checks' own codes. Many mean the same to a reader, so they share a sentence. */
const REASON_FAMILIES: [text: string, codes: string][] = [
  [
    "The check is turned off in its settings.",
    "disabled_by_arg dispatch_disabled no_checks_enabled skipped_by_arg",
  ],
  [
    "The settings allow this exposure, so the check did not run.",
    "policy_disabled",
  ],
  [
    "The settings for this check are missing or not valid.",
    "invalid_args invalid_policy_arguments invalid_policy_flag invalid_target_or_args " +
      "missing_policy policy_missing unexpected_policy_argument",
  ],
  [
    "The check needs a specific IP address and port in its settings.",
    "endpoint_pin_required missing_endpoint_selection",
  ],
  [
    "This service is not the endpoint selected for the check.",
    "dane_endpoint_not_selected endpoint_ip_mismatch endpoint_mismatch " +
      "endpoint_not_selected endpoint_port_mismatch endpoint_protocol_mismatch " +
      "endpoint_scope_mismatch",
  ],
  [
    "The port was not recorded as open.",
    "endpoint_closed endpoint_closed_or_filtered endpoint_filtered endpoint_not_open",
  ],
  [
    "The service or product is not one this check covers.",
    "conflicting_product different_declared_product identity_mismatch " +
      "managed_cloud_endpoint_excluded commercial_edition_not_oss non_esxi_os_type " +
      "non_esxi_product_line vcenter_server_not_esxi_host",
  ],
  [
    "The service was not identified well enough to run this check.",
    "identity_missing product_or_release_unavailable",
  ],
  [
    "The endpoint did not reply with the expected protocol.",
    "non_rfb_banner non_tls_response not_smb2_protocol not_ssh not_tls_service " +
      "not_xmpp_stream unrecognized_protocol",
  ],
  [
    "The check runs only on endpoints without TLS.",
    "tls_forbidden",
  ],
  [
    "The check runs only on endpoints recorded as using TLS.",
    "tls_required",
  ],
  [
    "The scanner could not run the probe this check needs.",
    "capability_unavailable lifecycle_rule_missing release_matcher_unavailable " +
      "smb1_capability_denied smb1_capability_unavailable",
  ],
  [
    "The probe failed before a usable reply was received.",
    "capability_failed capability_unavailable_or_failed connection_error " +
      "dns_chaos_txt_failed dns_recursion_probe_failed dtls_probe_unavailable " +
      "greeting_unavailable http_observation_unavailable ike_probe_unavailable " +
      "ipp_probe_failed net_legacy_probe_unavailable nfs_probe_failed prelogin_unavailable " +
      "rdp_negotiate_unavailable read_error request_failed smb1_transport_error " +
      "tcp_exchange_failed tls_handshake_failed transport_error vmware_about_unavailable " +
      "zonemd_transfer_error",
  ],
  [
    "The service did not reply in time.",
    "greeting_timeout probe_timeout read_timeout timeout",
  ],
  [
    "No usable reply. Over UDP, silence does not show whether the port is closed.",
    "dtls_probe_incomplete ike_probe_incomplete probe_incomplete",
  ],
  [
    "The check did not get a complete, usable reply.",
    "axfr_incomplete axfr_truncated capabilities_incomplete dnskey_incomplete " +
      "dnskey_truncated empty_frame empty_response eof greeting_eof greeting_incomplete " +
      "incomplete_dane_observation incomplete_features incomplete_kexinit " +
      "incomplete_negotiate incomplete_observation incomplete_or_unrecognized_ipp_reply " +
      "incomplete_or_unrecognized_nfs_reply incomplete_response incomplete_xml " +
      "ldap_anon_search_failed_or_incomplete non_nla_probe_incomplete response_incomplete " +
      "response_truncated rfb_empty_security_reply rfb_truncated_security_types " +
      "rrset_truncated smb1_negotiate_incomplete stream_closed_before_features " +
      "truncated_negotiate_body truncated_negotiate_context truncated_netbios_header " +
      "truncated_response truncated_security_buffer truncated_smb2_header truncated_xml " +
      "vmware_about_incomplete zonemd_incomplete zonemd_incomplete_transfer",
  ],
  [
    "The reply was not in a form this check could interpret.",
    "contradictory_features dtls_ambiguous_response inconsistent_rfb_banner " +
      "invalid_banner_reply invalid_capability_response invalid_encryption_context " +
      "invalid_ipp_fields invalid_ldap_search_result invalid_negotiate_contexts " +
      "invalid_negotiate_structure_size invalid_netbios_header invalid_nfs_counts " +
      "invalid_non_nla_result invalid_preauth_integrity_context invalid_probe_result " +
      "invalid_response invalid_security_buffer invalid_security_mode " +
      "invalid_signing_context invalid_smb2_header malformed_kexinit malformed_xml " +
      "message_id_mismatch missing_about missing_response_flag non_xml_content_type " +
      "rfb_invalid_security_type rfb_trailing_bytes smb1_inconsistent_response " +
      "smb1_invalid_capability_response transport_state_mismatch unexpected_async_header " +
      "unexpected_chained_command unexpected_dialect unexpected_ntp_response unexpected_pdu " +
      "unexpected_smb1_response unexpected_smb2_command unexpected_stream_element " +
      "unexpected_wildcard_dialect unknown_encryption_cipher unsupported_preauth_hash " +
      "xml_directive_forbidden xml_parse_error xml_procinst_forbidden",
  ],
  [
    "The server returned an error instead of the information needed.",
    "axfr_error_rcode capabilities_rejected dnskey_error_rcode dnskey_non_noerror " +
      "greeting_rejected jdwp_error_reply rrset_non_noerror smb2_error_status soap_fault " +
      "stream_error xmpp_stream_error zonemd_error_rcode",
  ],
  [
    "The server asked for sign-in or denied access.",
    "access_denied auth_challenge",
  ],
  [
    "The response did not give enough information to decide.",
    "insufficient_evidence",
  ],
  [
    "The version is not in the release data used by this check.",
    "branch_outside_published_catalog build_not_in_published_catalog " +
      "build_outside_published_catalog release_outside_calendar unpublished_release " +
      "unsupported_branch_policy_unverified",
  ],
  [
    "The vendor may have added security fixes without changing the version number.",
    "vendor_backport_unverified",
  ],
];
for (const [text, codes] of REASON_FAMILIES) {
  for (const code of codes.split(" ")) REASON_TEXT.set(code, text);
}

const ACRONYMS = new Map(
  ["CORS", "DKIM", "DN", "DNS", "DNSSEC", "DS", "ESXi", "HTTP", "IP", "IPP", "NLA", "PDU", "RDN",
    "SMB1", "SMB3", "SQL", "TCP", "TLS", "TLSA", "UDP", "UUID", "XMPP"]
    .map((word) => [word.toLowerCase(), word]),
);

/**
 * Plain words for a reason code. Modules bring codes of their own, so one that
 * is not listed is shown as the words it is made of.
 */
export function describeReason(code: string, protocol?: string): string {
  if (code === "no_reply") {
    return protocol?.toLowerCase() === "tcp"
      ? "No reply."
      : "No reply. UDP gives no way to tell a closed port from a silent service.";
  }
  const text = REASON_TEXT.get(code);
  if (text) return text;
  const words = code.split("_").filter(Boolean)
    .map((word) => ACRONYMS.get(word) ?? word).join(" ");
  return words ? `The check reported: ${words}.` : "The check gave no reason.";
}

export interface CoverageLine {
  key: string;
  text: string;
  checks: CoverageCheck[];
  /** Results in this line whose endpoint was cut from the record. */
  unlisted: number;
}

/**
 * A check's results in words: one line per outcome and reason, worst first.
 * Pass `allHosts` once every target host has been checked.
 */
export function describeModuleLines(row: CoverageModule, allHosts = false): CoverageLine[] {
  const lines: CoverageLine[] = [];
  const add = (outcome: CoverageOutcome, count: number, checks: CoverageCheck[], code?: string) => {
    if (count <= 0) return;
    // A check that never reached an endpoint is recorded once for the host.
    const wholeHost = outcome === "no_endpoint" ||
      (checks.length > 0 && checks.every(({ port }) => port === undefined));
    const allTcp = checks.length > 0 &&
      checks.every(({ protocol }) => protocol?.toLowerCase() === "tcp");
    let reason = code === undefined ? "." : `: ${describeReason(code, allTcp ? "tcp" : undefined)}`;
    if (code === "other_address" && allHosts && count === sumCounts(row.counts)) {
      reason = ": The check's settings name a host that was not in this scan.";
    }
    lines.push({
      key: `${outcome}:${code ?? ""}`,
      text: `${OUTCOME_VERBS[outcome]} ${plural(count, wholeHost ? "host" : "endpoint")}${reason}`,
      checks,
      unlisted: Math.max(0, count - checks.length),
    });
  };

  for (const outcome of COVERAGE_OUTCOMES) {
    const checks = row.checks.filter((check) => check.outcome === outcome);
    if (outcome === "finding" || outcome === "not_matched") {
      add(outcome, row.counts[outcome], checks);
      continue;
    }
    const reasons = row.reasons.filter((reason) => reason.outcome === outcome);
    const own = new Set(reasons.map(({ code }) => code));
    let left = row.counts[outcome];
    let unclaimed = checks;
    for (const { code, count } of reasons) {
      // Rare codes are folded into "other", while their endpoints keep the code.
      const mine = checks.filter(
        ({ reason = "" }) => reason === code || (code === "other" && !own.has(reason)),
      );
      add(outcome, count, mine, code);
      left -= count;
      unclaimed = unclaimed.filter((check) => !mine.includes(check));
    }
    // The reason list was cut: fall back to what the endpoints say.
    for (const code of new Set(unclaimed.map(({ reason = "unspecified" }) => reason))) {
      const mine = unclaimed.filter(({ reason }) => reason === code);
      add(outcome, mine.length, mine, code);
      left -= mine.length;
    }
    add(outcome, left, []);
  }
  return lines;
}

/** For example "10.0.0.5 UDP 123 (port from the profile)". */
export function describeEndpoint({ host, port, protocol, operatorSelected }: CoverageCheck): string {
  const endpoint = [host, protocol?.toUpperCase(), port].filter((part) => part !== undefined).join(" ");
  return operatorSelected ? `${endpoint} (port from the profile)` : endpoint;
}
