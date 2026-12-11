# Certificate and mail integration test

Run `./testing/scribe-cert-mail/run` from any working directory. It checks that
the open certificate and mail PRs work together in one Community build, from a
saved scan profile to the vulnerability detail view. It does not change this
checkout or any existing database.

The script clones pinned PR heads into a temporary directory and merges them
with a fixed author and date, so the combined commits are reproducible. It
prints each combined commit and tree.

| Repository | Pinned PRs |
| --- | --- |
| scribe | #31 `tls.certificate_chain`, #32 `mail.capabilities` |
| app-scanner | #33 profile policy arguments, #39 certificate adapter, #41 mail adapter |
| sirius-scripts | #20 `certificate-chain`, #23 `mail-capabilities` |
| go-api | #41 endpoint-scoped findings (migration 013) |
| Sirius | #231 profile policy arguments, #232 typed host evidence, #233 per-endpoint observations |

A temporary `go.work` builds app-scanner against the combined Scribe module,
and sirius-api against go-api#41. No `go.mod` pin or image SHA is changed.
Promoting go-api into this repo is Sirius#234's job.

`resolve.py` handles the known conflicts. Scribe#31 and #32 both edit the
`cmd/scribe` capability registry. app-scanner#39 and #41 conflict in the
capability names, registry, registry test and the `scribe` require line, and
both raise `ExampleFunctions` to 8 where the combination needs 9. Any other
conflict stops the run.

## Stages

Each stage runs as a test inside the real package. The script adds the test
file with `go -overlay`, or copies it into the temporary checkout for the UI.

1. **Profiles.** The sirius-api template handlers save four profiles:
   - certificate plus mail with `service_role: submission`
   - mail only, with no role
   - two forged profiles that put evidence-shaped keys in
     `scribe_policy_args`

   The stage writes out the key/value bytes app-scanner reads.
2. **Scanner.** app-scanner's `TemplateManager` loads those bytes. They then
   pass through `resolveScanPlanWithModules`, manifest `policy_args`
   validation and `runScribePhase`, which runs the combined catalog against
   loopback listeners:
   - two TLS endpoints that present the same expired leaf, issued by a fixture
     root that the host injects as its trust anchor
   - SMTP, IMAP and POP3 listeners that offer cleartext authentication but
     never STARTTLS or STLS

   The stage captures the exact `/host/with-source` request bodies from four
   scans: initial, mailbox, second endpoint, and a refresh of the first
   endpoint. All six `SCRIBE-MAIL-CAPABILITIES-*` VIDs are mapped from live
   replies. Both forged profiles are refused at admission.
3. **PostgreSQL.** Core migrations run through `013_host_vulnerability_endpoint`.
   The captured bodies are replayed through the real `AddHostWithSource`
   handler and `GET /host/:ip/sources` is recorded after each one. The test
   checks that:
   - each row's typed snapshot matches its own endpoint
   - the second `EXPIRED` endpoint does not rewrite the first
   - the refresh updates the first endpoint in place, keeping `first_seen`
     and advancing `last_seen` and `observed_at_unix`, and leaves the second
     endpoint unchanged
   - issuer, `not_after_unix`, protocol, `encrypted: false` and policy stay on
     the right VID
4. **UI.** The recorded responses go through the vulnerability page's
   `selectHostEvidence` and `FindingEvidence`, rendered with
   `react-dom/server`. Each rendered observation must carry its own endpoint
   label and typed fields. The second endpoint's record must be unchanged by
   the refresh, and no mail fields may appear in certificate records or the
   reverse.

Set `CERT_MAIL_SUITES=1` to also run, on the same combined revisions:

- `go vet` and `go test ./...` for Scribe
- `-short` app-scanner `internal/scribe`, `internal/scan` and `modules/nmap`
- sirius-api `handlers`
- `npm run test:scribe-modules`
- go-api's `sirius/host` and `sirius/migrate` database suites

`-short` skips app-scanner's NSE test, which scans an external host.

## Requirements

You need:

- Git, Go 1.24+, Python 3, Node.js and npm
- network access to GitHub, the Go module proxy and the npm registry
- one of these databases:
  - Docker and a `postgres:16` image. The script starts a throwaway container
    on a random loopback port and stops it on exit.
  - An empty, disposable database you provide through `CERT_MAIL_DB_PORT`,
    with optional `CERT_MAIL_DB_HOST`, `CERT_MAIL_DB_USER`,
    `CERT_MAIL_DB_PASSWORD` and `CERT_MAIL_DB_NAME`. The PostgreSQL stage
    fails if the database already has the fixture host.

Set `CERT_MAIL_KEEP=1` to keep the temporary directory.

## Limits

Every listener is synthetic and bound to `127.0.0.1`. The run makes no remote
AIA, CRL or OCSP lookups and scans no external target. It does not test queue
delivery, Valkey, authentication middleware or a browser.

Policy arguments are set per module, not per endpoint. One profile therefore
cannot evaluate the SMTP submission upgrade policy and the IMAP or POP3 upgrade
policy together. With `service_role: submission`, IMAP and POP3 are
`unknown_service_role`. Without a role, SMTP is. The test uses two profiles and
checks that SMTP's upgrade VID stays absent under the mailbox profile.

When a pinned PR merges, replace its SHA with the merge commit on its default
branch, rerun, and check that `resolve.py` still matches.
