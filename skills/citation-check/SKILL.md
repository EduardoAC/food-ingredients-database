---
name: citation-check
description: Offline integrity gate for agent reports. Flags sources without identifiers, malformed DOIs, "verified" claims a run could not have verified, proposed values without a verified source, evidence statements without citations, and malformed reports. Use on every agent report before its findings change any data.
license: Apache-2.0
compatibility: Node 18+. Offline. No dependencies, no environment variables.
metadata:
  version: '1.2.2'
  origin: original
---

# Citation check

The project rule is that knowledge can raise a doubt but never supply a value. This check
enforces it mechanically on agent output, so an invented number or reference can't slip
through to the database.

## Run

```bash
node skills/citation-check/scripts/check-citations.mjs <report> [<report> ...] \
  --input database/sources/additional-ingredients.json \
  --findings reports/checks.json --findings reports/outliers.json --store database/fdc
```

A report is an agent's answer in the shared output contract: a JSON file, or text or
Markdown ending with a fenced `json` block. Run it from the repository root: cited repository
paths are checked against the files there. The exit code is 1 when any error is found
(`--no-fail` to always exit 0).

- `--input <file>` (repeatable): the record files the agent reviewed, in any shape
  composition-checks reads. Their exact record ids count as local sources.
- `--findings <file>` (repeatable): the script outputs the agent was given
  (composition-checks, outlier-screen). Cited `DC-`/`OS-` ids are checked against them.
- `--store <dir>`: FDC ids found in the local store count as local sources.
- `--out <file>` writes the report to a file instead of stdout. The path must resolve inside
  `reports/` under the working directory (no `..`, no link out); missing folders there are
  created. Any other path is refused with exit 2, and nothing is written.

## How agents cite

| What the agent relies on | `id`                                         | `name`                |
| ------------------------ | -------------------------------------------- | --------------------- |
| A record it read         | the exact record id from the input           | the file it came from |
| A repository file        | its repository path                          | what it is            |
| A script result          | the `DC-`/`OS-` id, also cited in `evidence` | the script            |
| An FDC record            | its FDC id (`fdc:171688`)                    | the release           |

A source is `verified` only if it was read in this run. Knowledge from memory is not a source:
it goes in `evidence`, marked "from memory", never sets a value and caps the finding at
`info`. Files under `reports/` are run outputs, not sources: cite their finding ids. Agent
finding ids (`CU-`, `FC-`, `NS-`, `DT-`, `FS-`, `QA-`) are not sources either: mention them in
`evidence`.

## What it checks

- Every source has a name and an identifier (record id, DOI, PMID, repo path) or a URL.
- DOIs are well formed (`10.NNNN/suffix`).
- `verification` is `verified` or `unverified`; `verified` requires that the source is local:
  an exact record id from an `--input` file, a repository file that exists, a script finding
  id that the `--findings` outputs contain for the same target, or an FDC record present in
  the local store.
- A near miss for an input record id (a bare `ing_example` when the id is
  `additional-ingredients:ing_example`) is an error that names the exact id.
- Every `DC-`/`OS-` id cited in a finding's `evidence` or `sources` exists in the `--findings`
  outputs with the same `target` as the finding. Without `--findings` they can't be checked,
  which is a warning.
- Every finding has something checkable: a source with an id or URL, or a cited script
  finding id. An empty `sources` list with no finding id is an error.
- A source under `reports/` is an error: cite the script finding ids instead.
- A source whose id is an agent finding id (`CU-`, `FC-`, `NS-`, `DT-`, `FS-`, `QA-`) is an
  error with its own message: mention it in `evidence` instead.
- A report that claims web access (`capabilities.webAccess: true`) is an error: agents have no
  network access by project policy, so the claim is not trusted and sources are judged as if
  the run were offline.
- Cited repository paths must exist.
- A recommendation that proposes a concrete value ("replace with 7.9 g") has at least one
  verified source. Otherwise it is an error: remove the number and name where to look it up.
  If its only verified source is the finding's own target record, it is a warning ("value
  derived from the record itself: confirm at source"): the record shows the old value, so it
  can't justify the new one.
- Evidence statements have at least one citation, and their citations aren't marked
  verified (no run has web access).
- Finding ids are unique; every finding has a target and a valid severity.

## Limits

Offline by policy: it checks that identifiers are **well formed**, not that they **exist**
or point to the cited work. The value-proposal rule uses wording patterns and can miss an
unusually phrased proposal; reviewers still read recommendations. Online resolution
(for example checking DOIs at Crossref) needs an approved network allowlist first.
