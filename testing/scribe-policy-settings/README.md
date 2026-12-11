# Scribe profile settings integration test

Run `./testing/scribe-policy-settings/run` from any working directory. Each case in
`cases.json` runs one chain against a scanner revision built from immutable
app-scanner PR commits:

1. The scanner's real `scribe.Catalog` loads fixture modules that carry the
   production modules' `policy_args` declarations and publishes `scribe:manifest`
   to a disposable ValKey. The manifest includes `admitted_policy_args` when the
   scanner has app-scanner#55.
2. The UI test calls the real `store.getScribeModules` and `templates` tRPC
   procedures as a signed-in Community operator. It checks:
   - which declared settings the editor offers and why the others are read-only;
   - that read-only settings never render a control and that their saved values
     can be removed;
   - that a profile edited through the editor's own input conversion survives
     save, reopen, edit, save and reopen through the Community API's template
     routes, keeping JSON booleans, integers and exact strings.

   Saved values of read-only settings are kept unchanged unless removed.
3. The scanner reads the stored profile from ValKey with its `TemplateManager` and
   runs admission (`resolveScanPlanWithModules`). The admitted settings must equal
   the final values byte for byte. Each selected module then runs and reports a
   finding only if it received exactly its final names, Lua types and values.
   Where a case keeps a copy of the profile that still holds an unsupported value,
   admission must refuse that copy.

| Case | Scanner revision | What it shows |
| --- | --- | --- |
| `composed-cookie-mail` | #55 + #35 + #49 | Cookie and mail settings are editable. A saved `regex` value the scanner cannot decode is read-only and kept; admission refuses it until the operator removes it. |
| `composed-dns-tls` | #55 + #35 + #49 | DNS, DS and TLS settings are editable and saved exactly. |
| `no-dnssec` | #55 + #35 | The scanner reports that it cannot admit `dns-name` or `dnssec-ds`, so those fields are read-only while `rrtype` and TLS stay editable. A saved DS value is kept, refused at admission, then removed. |
| `older` | #33 | The scanner predates `admitted_policy_args`, so every setting is read-only. Saved values are kept or removed, and the scanner admits what remains. |

A revision with several commits is the first commit with the others merged in.
app-scanner#35 and #49 both add types to the same `case` line of `decode`. That is
the only conflict the script accepts, and it resolves to the union of both
lists. The script fails if a pinned PR head has moved.

Requirements: Git, Go 1.24, Node with `sirius-ui` dependencies installed
(`npm ci`), Python 3, `valkey-server` and `valkey-cli` (or `redis-server` and
`redis-cli`), and network access for the public scanner repository and Go
modules. ValKey and the API harness listen on random loopback ports, ValKey
without persistence. Everything is removed on exit, and the source checkout is
not changed.

Not covered: the production API key middleware and session handling, the browser
itself, queue delivery, and scanning a live service.
