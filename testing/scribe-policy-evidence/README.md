# Scribe policy and lifecycle evidence integration

Run from the Sirius repository with Go 1.24.1 or newer, Node.js and npm, Git,
and native PostgreSQL binaries (`initdb` and `pg_ctl`). Run as an unprivileged
user, as required by `initdb`.

```sh
testing/scribe-policy-evidence/run
```

The opt-in runner fetches pinned scanner, scripts, go-api and Community
revisions and installs the UI lockfile dependencies in a temporary directory.
It launches its own PostgreSQL server on a private Unix socket with no TCP
listener. The scanner responders and source capture server listen on loopback.
The Community API is exercised in-process through its Fiber request adapter.
No external scan targets or container runtime are required.

Set `POLICY_EVIDENCE_PG_BIN` if the native PostgreSQL bin directory differs from
`pg_config --bindir`. Set `POLICY_EVIDENCE_KEEP=1` to keep the isolated checkout,
raw scanner submissions, JSONB query output and source GET response. The
database server still stops on exit.

The eight scanner phases print their own catalog commit and resolved Scribe
version. The default scanner revisions for TLS and SMB apply the pinned
profile-policy admission commit in their respective temporary checkouts. The
TDS application policy phase applies the same commit to its own SQL Server
adapter checkout.
For iteration, set either or both root variables for a phase:

| Phase | Scanner root | Scripts catalog root |
| --- | --- | --- |
| MySQL and MariaDB | `POLICY_EVIDENCE_MYSQL_SCANNER` | `POLICY_EVIDENCE_MYSQL_CATALOG` |
| TLS | `POLICY_EVIDENCE_TLS_SCANNER` | `POLICY_EVIDENCE_TLS_CATALOG` |
| SMB | `POLICY_EVIDENCE_SMB_SCANNER` | `POLICY_EVIDENCE_SMB_CATALOG` |
| Redis | `POLICY_EVIDENCE_REDIS_SCANNER` | `POLICY_EVIDENCE_REDIS_CATALOG` |
| Microsoft SQL Server | `POLICY_EVIDENCE_SQL_SCANNER` | `POLICY_EVIDENCE_SQL_CATALOG` |
| NGINX | `POLICY_EVIDENCE_NGINX_SCANNER` | `POLICY_EVIDENCE_NGINX_CATALOG` |
| TDS application channel | `POLICY_EVIDENCE_TDS_SCANNER` | `POLICY_EVIDENCE_TDS_CATALOG` |
| ESXi | `POLICY_EVIDENCE_ESXI_SCANNER` | `POLICY_EVIDENCE_ESXI_CATALOG` |

A scanner override must already include its adapter and, for TLS, SMB and TDS application policy,
profile-policy support. The override is used as-is, including its Go module
pins. Scanner overlays write only to the temp directory. Set
`POLICY_EVIDENCE_NODE_MODULES` to reuse a compatible node_modules directory
without reinstalling it. Set `POLICY_EVIDENCE_SUITES=1` for the broader scanner
tests over the same revisions, with `-short` to skip external-target tests.

The runner exercises the registered responder tests from sirius-scripts #31,
#33, #35, #39, #38, #16, #18 and #40. Its AST overlay adds source-capture calls at named
test locations and rejects unexpected test shapes. For MySQL, MariaDB, Redis
SQL Server and ESXi, it substitutes a test-only observation timestamp of
December 11, 2026 UTC. The SQL Server lifecycle and ESXi phases use disposable
checkouts of Scribe #38 and #40 for their timestamp overlays, matching the
scanner module pins. The SMB phase uses the scanner's Scribe #35 pin.
NGINX uses the scanner's existing response-receipt clock option and the
scanner's Scribe #29 pin. All observed versions come from the wire exchanges.
Redis requires loopback TCP port 6379 to be free because the pinned production
module selects that port.

Eleven conditions produce fifteen endpoint records:

- MySQL and MariaDB each produce one upstream lifecycle record.
- TLS 1.0 and 1.1 each produce one below-minimum record at the selected endpoint.
- SMB signing optional appears on an SMB 2.1 port and two SMB 3.1.1 ports.
  The encryption-policy finding shares the signing-optional SMB 2.1 port
  and also appears on a signing-required SMB 2.1 port. The ambiguous SMB
  3.1.1 response emits a signing record and zero encryption records.
- Redis 7.0.15 produces a declared-product lifecycle record from RESP3 HELLO.
  The Valkey compatibility declaration produces no source finding.
- SQL Server 2016 SP3 build 13.0.6500 produces an upstream lifecycle record from
  TDS PRELOGIN. The unpublished build control produces no source finding.
- NGINX 1.28.3 produces a historical stable lifecycle record from the HTTP
  Server header. An open-ended stable branch evaluated with a stale snapshot
  produces no source finding.
- TDS application-channel policy reports both login-packet-only protection
  and unencrypted PRELOGIN responses on separate endpoints. Fully encrypted
  modes produce no finding.
- ESXi 7.0 build 24784741 produces an upstream General Support finding from
  its HTTPS SOAP response, distinct from Technical Guidance and entitlement.
  The cross-branch mismatch, ESXi 8.0, and vCenter controls produce no finding.

The test compares typed scanner source evidence with the JSONB rows, the
Community source GET response and HostEvidence's selected and rendered records,
including endpoint labels. Community and go-api pins are shared with the
adjacent certificate and mail integration fixture.
