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

The six scanner phases print their own catalog commit and resolved Scribe
version. The default scanner revisions for TLS and SMB apply the pinned
profile-policy admission commit in their respective temporary checkouts.
For iteration, set either or both root variables for a phase:

| Phase | Scanner root | Scripts catalog root |
| --- | --- | --- |
| MySQL and MariaDB | `POLICY_EVIDENCE_MYSQL_SCANNER` | `POLICY_EVIDENCE_MYSQL_CATALOG` |
| TLS | `POLICY_EVIDENCE_TLS_SCANNER` | `POLICY_EVIDENCE_TLS_CATALOG` |
| SMB | `POLICY_EVIDENCE_SMB_SCANNER` | `POLICY_EVIDENCE_SMB_CATALOG` |
| Redis | `POLICY_EVIDENCE_REDIS_SCANNER` | `POLICY_EVIDENCE_REDIS_CATALOG` |
| Microsoft SQL Server | `POLICY_EVIDENCE_SQL_SCANNER` | `POLICY_EVIDENCE_SQL_CATALOG` |
| NGINX | `POLICY_EVIDENCE_NGINX_SCANNER` | `POLICY_EVIDENCE_NGINX_CATALOG` |

A scanner override must already include its adapter and, for TLS and SMB,
profile-policy support. The override is used as-is, including its Go module
pins. Scanner overlays write only to the temp directory. Set
`POLICY_EVIDENCE_NODE_MODULES` to reuse a compatible node_modules directory
without reinstalling it. Set `POLICY_EVIDENCE_SUITES=1` for the broader scanner
tests over the same revisions, with `-short` to skip external-target tests.

The runner exercises the registered responder tests from sirius-scripts #31,
#33, #35, #39, #38 and #16. Its AST overlay adds source-capture calls at named
test locations and rejects unexpected test shapes. For MySQL, MariaDB, Redis
and SQL Server, it substitutes a test-only observation timestamp of December
11, 2026 UTC. The SQL Server phase uses a disposable checkout of Scribe #38
for the timestamp overlay, with the same revision as the scanner module pin.
NGINX uses the scanner's existing response-receipt clock option and the
scanner's Scribe #29 pin. All observed versions come from the wire exchanges.
Redis requires loopback TCP port 6379 to be free because the pinned production
module selects that port.

Eight conditions produce nine records:

- MySQL and MariaDB each produce one upstream lifecycle record.
- TLS 1.0 and 1.1 each produce one below-minimum record at the selected endpoint.
- SMB signing optional produces records on separate SMB 2.1 and 3.1.1 ports.
- Redis 7.0.15 produces a declared-product lifecycle record from RESP3 HELLO.
  The Valkey compatibility declaration produces no source finding.
- SQL Server 2016 SP3 build 13.0.6500 produces an upstream lifecycle record from
  TDS PRELOGIN. The unpublished build control produces no source finding.
- NGINX 1.28.3 produces a historical stable lifecycle record from the HTTP
  Server header. An open-ended stable branch evaluated with a stale snapshot
  produces no source finding.

The test compares typed scanner source evidence with the JSONB rows, the
Community source GET response and HostEvidence's selected and rendered records,
including endpoint labels. Community and go-api pins are shared with the
adjacent certificate and mail integration fixture.
