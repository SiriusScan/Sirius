# Scribe profile settings integration test

Run `./testing/scribe-policy-settings/run` from any working directory. Each case in
`cases.json` exercises one chain against an immutable app-scanner commit:

1. The scanner's real `scribe.Catalog` loads fixture modules that carry the
   production modules' `policy_args` declarations and publishes `scribe:manifest`
   to a disposable ValKey.
2. The UI test calls the real `store.getScribeModules` and `templates` tRPC
   procedures as a signed-in Community operator. It checks that every declared
   setting is an enabled editor control. It enters each setting through the same
   conversion the editor controls use, saves the profile through the Community
   API's template routes, reopens it, edits it, saves it again and reopens it.
   JSON booleans, integers and exact strings must survive every step.
3. The scanner reads the stored profile from ValKey with its `TemplateManager` and
   runs admission (`resolveScanPlanWithModules`). The admitted settings must equal
   the final values byte for byte. Each module then runs with the admitted
   settings and reports a finding only if it received exactly those names, Lua
   types and values.

| Case | Scanner | Modules |
| --- | --- | --- |
| `cookie` | app-scanner#35 (`cookie-name`) | `http-cookie-policy` (selected), `mail-capabilities` (Sirius default) |
| `dns` | app-scanner#49 (`dns-name`, `dnssec-ds`) | `dns-policy`, `tls-negotiation` (selected) |

The two scanner PRs change the same admission line, so no single scanner commit
admits all three types yet. Each case pins the commit that admits its types.

Requirements: Git, Go 1.24, Node with `sirius-ui` dependencies installed
(`npm ci`), Python 3, `valkey-server` and `valkey-cli` (or `redis-server` and
`redis-cli`), and network access for the public scanner repository and Go
modules. ValKey listens on a random loopback port without persistence. The API
harness listens on a random loopback port. Everything is removed on exit, and the
source checkout is not changed.

Not covered: the production API key middleware and session handling, the browser
itself, queue delivery, and scanning a live service.
