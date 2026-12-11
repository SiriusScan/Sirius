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

The three scanner phases print their own catalog commit and resolved Scribe
version. The default scanner revisions for TLS and SMB apply the pinned
profile-policy admission commit in their respective temporary checkouts.
For iteration, set either or both root variables for a phase:

| Phase | Scanner root | Scripts catalog root |
| --- | --- | --- |
| MySQL and MariaDB | `POLICY_EVIDENCE_MYSQL_SCANNER` | `POLICY_EVIDENCE_MYSQL_CATALOG` |
| TLS | `POLICY_EVIDENCE_TLS_SCANNER` | `POLICY_EVIDENCE_TLS_CATALOG` |
| SMB | `POLICY_EVIDENCE_SMB_SCANNER` | `POLICY_EVIDENCE_SMB_CATALOG` |

A scanner override must already include its adapter and, for TLS and SMB,
profile-policy support. The override is used as-is, including its Go module
pins. Scanner overlays write only to the temp directory. Set
`POLICY_EVIDENCE_NODE_MODULES` to reuse a compatible node_modules directory
without reinstalling it. Set `POLICY_EVIDENCE_SUITES=1` for the broader scanner
tests over the same revisions, with `-short` to skip external-target tests.

The runner exercises the existing registered responder tests for scripts
#31, #33 and #35. Its AST overlay adds source-capture calls at named test
locations and rejects unexpected test shapes. For MySQL and MariaDB, a
second overlay changes just the native greeting timestamp to a fixture time
of December 11, 2026 UTC. The actual wire greeting still supplies the release,
and the test asserts the fixed timestamp survived mapping. No Lua arguments
or target metadata supply the timestamp or the protocol results.

Five conditions produce six records. MySQL and MariaDB each produce one
upstream lifecycle record. TLS 1.0 and 1.1 each produce one below-minimum
record at its selected endpoint. The SMB policy condition produces two
signing-optional records on the separate 2.1 and 3.1.1 responder ports.
The test compares the scanner's typed source evidence to the JSONB rows,
Community source GET responses and HostEvidence's selected and rendered
records, including ports. The Community and go-api pins are shared with
the adjacent certificate and mail integration fixture.
