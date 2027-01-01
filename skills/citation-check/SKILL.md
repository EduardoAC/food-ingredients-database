---
name: citation-check
description: Offline integrity gate for agent reports. Flags sources without identifiers, malformed DOIs, "verified" claims a run could not have verified, proposed values without a verified source, evidence statements without citations, and malformed reports. Use on every agent report before its findings change any data.
license: Apache-2.0
compatibility: Node 18+. Offline. No dependencies, no environment variables.
metadata:
  version: '1.0.0'
  origin: original
---

# Citation check

The project rule is that knowledge can raise a doubt but never supply a value. This check
enforces it mechanically on agent output, so an invented number or reference can't slip
through to the database.

## Run

```bash
node skills/citation-check/scripts/check-citations.mjs <report> [<report> ...] --store database/fdc
```

A report is an agent's answer in the shared output contract: a JSON file, or text or
Markdown ending with a fenced `json` block. Run it from the repository root: cited repository
paths are checked against the files there. `--store` lets FDC ids found in the local store
count as locally verifiable. The exit code is 1 when any error is found (`--no-fail` to
always exit 0).

## What it checks

- Every source has a name and an identifier (record id, DOI, PMID, repo path) or a URL.
- DOIs are well formed (`10.NNNN/suffix`).
- `verification` is `verified` or `unverified`; `verified` requires that the source is a
  repository file that exists or an FDC record present in the local store.
- A report that claims web access (`capabilities.webAccess: true`) is an error: agents have no
  network access by project policy, so the claim is not trusted and sources are judged as if
  the run were offline.
- Cited repository paths must exist.
- A recommendation that proposes a concrete value ("replace with 7.9 g") has at least one
  verified source. Otherwise it is an error: remove the number and name where to look it up.
- Evidence statements have at least one citation, and their citations aren't marked
  verified (no run has web access).
- Finding ids are unique; every finding has a target and a valid severity.

## Limits

Offline by policy: it checks that identifiers are **well formed**, not that they **exist**
or point to the cited work. The value-proposal rule uses wording patterns and can miss an
unusually phrased proposal; reviewers still read recommendations. Online resolution
(for example checking DOIs at Crossref) needs an approved network allowlist first.
