---
title: "Finding resolution"
description: "When a stored finding becomes resolved or active again, and how the API reports it."
template: "TEMPLATE.reference"
llm_context: "medium"
categories: ["api", "architecture"]
tags: ["findings", "resolution", "coverage", "ingestion"]
related_docs:
  - "../extensions/scoped-ingestion.md"
  - "../apps/scanner/README.scanner.md"
---

# Finding resolution

The binding rules are in the
[finding resolution contract](https://github.com/SiriusScan/go-api/blob/main/docs/finding-resolution.md)
of the Go SDK. This page is a summary.

## When a finding is resolved

A finding becomes `resolved` only when the check that found it has run again on
the same host and has stated the safe result. A finding that is merely missing
from a report stays `active`: the check may not have run.

A reporter lists its clean checks in the optional `coverage` object of the
report. A clean check counts only for the same host, source, endpoint, check,
check revision and context, and only if it started after the finding was last
seen. If several checks found the same problem, all of them must come back clean.

When a check finds the problem again, the finding is `active` again. It keeps its
`first_seen`, and `reopened_at` is set. Neither a finding nor a clean check
changes the status `false_positive`.

Most Nmap findings, all Scribe findings, and agent templates without a
`clean_regex` never send a clean result. Their findings stay `active`.

`resolved` means that the check found the safe state it looks for. It does not
mean that the host is safe.

## API

`POST /host/with-source` accepts `coverage` and says in its response what
happened to it:

| `coverage.status` | Meaning |
|---|---|
| `applied` | The coverage was used. This does not mean that a finding was resolved. |
| `ignored` | The report was stored, the coverage was not used. `reason` is `invalid`, `version` or `clock`. |
| `absent` | The report had no coverage. |

`POST /host` and `PUT /host/:id` do not accept coverage and never resolve a
finding. An extension that mounts the
[scoped ingestion handler](../extensions/scoped-ingestion.md) accepts it too, but
answers 204 without a body.

`GET /vulnerability/:id/hosts` lists every stored observation of a vulnerability,
whatever its status, with `status`, `first_seen`, `last_seen` and, if set,
`resolved_at` and `reopened_at`:

```json
{ "vulnerability_id": "CWE-250", "hosts": [] }
```
