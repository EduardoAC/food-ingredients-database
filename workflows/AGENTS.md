# workflows/

Defined, checkable workflows for the expert agents (`agents/`). A workflow says which scripts
and agents run for a kind of change, in what order, on which inputs, and which checks and gates
decide that the work was done right. The definitions are provider-neutral; any runtime can
follow them by hand, and the scripts below do the bookkeeping.

- `workflows.json`: the definitions, one JSON file (D1): `data-change` (a change that
  already exists) and `data-fix` (a correction drafted inside the run).
- The scripts that use them live in `scripts/`: `route-change.mjs` (which workflow, which
  flags), `workflow.mjs` (plan, start, run the scripts, check reports, decide gates) and
  `check-workflows.mjs` (`npm run check:workflows`, the static check).
- Everything here, and those scripts, is locked in `third_party/skills.lock.json`
  (`workflowCode`): `npm run verify:skills` fails on any change until it is reviewed and
  rehashed.

## Principles

- **Routing is rules, not judgement.** What a change touches decides the workflow. No rule
  matches: stop and ask a person.
- **Flat, mechanical orchestration.** One orchestrator runs one workflow; agents never start
  agents.
- **Agents judge; scripts check and decide gates.** A failed check stops the workflow
  (`stopOn: "any-failure"`).
- **The runner records facts.** Input hashes, script outputs and their hashes are recorded by
  `workflow.mjs` in `reports/runs/<id>/run.json`, never taken from an agent report.
- **No network, no production writes.** The sync into `database/fdc/` is a maintainer step.
- **Verified values come from the reference store.** `reference/fdc/` is a local, gitignored
  FDC store (SR Legacy and Foundation) that only the maintainer syncs; nothing bundles or
  commits it, and no agent writes it. It is the only source besides a run's own inputs that
  counts as verified (see "Reference store" below).
- **Agents never see benchmark material.** No step may take an input under `evaluation/` or
  `reports/benchmark/`.

## `data-change`

Triggered by an added or modified file matching `database/sources/*.json`.

```text
run-scripts (composition-checks + outlier-screen, one step)
  → food-chemist
  → nutrition-scientist   when nutrientsChanged || zerosChanged        ┐
  → dietitian             when namesOrTagsChanged || zerosChanged      ├ parallel group "review"
  → formulation-scientist when compositesInvolved                      ┘
  → check (every agent report)
  → gates (decides readiness)
  → sync (maintainer; recorded with `confirm`)
```

qa-validator is not a step: `gates` decides. Its prompt stays for other providers and for an
optional human-readable summary.

### Flags

`route-change.mjs` computes every flag from the before and after versions of the changed
source files, with no judgement:

| Flag                 | True when                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `nutrientsChanged`   | any nutrient value was added, removed or changed                                                |
| `zerosChanged`       | any value changed to or from 0 or null (an absent key counts as null)                           |
| `namesOrTagsChanged` | a record's `name`, `category` or `allergens` changed                                            |
| `compositesInvolved` | composition-checks flags a changed record as a composite                                        |
| `newSource`          | a file was added under `database/sources/` or `src/providers/` (for `source-onboarding`, later) |

A step's `when` is a boolean expression over the workflow's flags (`||`, `&&`, `!`,
parentheses). A step whose `when` is false is `skipped`, with the reason recorded.

### Fields

- Workflow: `id`, `version`, `description`, `trigger` (`paths` globs, `statuses` from
  `git diff --name-status`; or exactly `{ "manual": true }`), `flags`, `steps`, `stopOn`,
  `budget`, `hookMode`.
- `budget`: `agentRuns` (the agent steps that may run) plus `hookRetries` (retries the
  completion hook may ask for, one per agent, D3). They count only in block mode; record
  mode keeps a per-step `hookRuns` count.
- `hookMode`: `record` (the completion hook records check results, D2) or `block`. Increment
  2 has record mode: the agents' generated `Stop` hook (`workflow.mjs hook`, run as
  `SubagentStop`) saves each agent's last message to its step's report path and runs `check`,
  never blocking. It runs only in a trusted folder; otherwise, and whenever a step is still
  pending after its agent returns, run `check` by hand. `gates` never relies on the hook, and
  blocks on a stop it couldn't attribute (`hookEvents` in `run.json`).
- Step: `id`, `kind` (`script`, `route`, `agent`, `check`, `gate`, `maintainer`), `agent`,
  `skills` (skill ids the step must have run, checked against the report's `skillRuns`),
  `inputs` (repository paths, earlier step ids, or `reference/fdc/` for data-curator),
  `output` (inside `reports/runs/{run}/`, or a `database/sources/*.json` draft for
  data-curator, which then also has a `report` path), `when`, `parallelGroup`, `brief`.
- A `route` step needs an earlier draft step and comes before every step with a `when`.

## Run a workflow by hand, with any provider

From the repository root, on the branch with the change:

1. **Route.** Give the router the change list and the base versions; it runs no git itself:

   ```bash
   base=$(git merge-base HEAD main)
   git diff --name-status "$base" > /tmp/changes.txt
   mkdir -p /tmp/before/database/sources
   git show "$base":database/sources/additional-ingredients.json > /tmp/before/database/sources/additional-ingredients.json
   node scripts/route-change.mjs --changes /tmp/changes.txt --before /tmp/before > /tmp/route.json
   ```

   Exit 3 means no workflow matches: stop and ask a person.

2. **Plan.** `node scripts/workflow.mjs plan data-change --flags /tmp/route.json` prints every
   step with its command or brief, the inputs by path, the report path, the completion
   criteria and the parallel groups.
3. **Start.** `node scripts/workflow.mjs start data-change --base "$base" --flags /tmp/route.json`
   creates `reports/runs/<id>/run.json` and `reports/runs/ACTIVE`. Only one run can be active.
4. **Scripts.** `node scripts/workflow.mjs run-scripts <id>` runs the script step and records
   its outputs under `reports/runs/<id>/scripts/`.
5. **Agents.** For each agent step the plan lists, in order (the `review` group may run in
   parallel): send the agent file as the system message and the step's brief, with its input
   paths and script outputs, as the user message. Save the agent's final message, unchanged,
   at the step's report path. Then check it:

   ```bash
   node scripts/workflow.mjs check <id> food-chemist reports/runs/<id>/food-chemist.md
   ```

   A failed check stops the workflow. Fix the cause (usually: rerun the agent) before going on.

6. **Gates.** `node scripts/workflow.mjs gates <id>` recomputes the input hashes and decides
   `ready`, `ready_with_conditions` or `blocked` (`reports/runs/<id>/gates.json`).
7. **Sync.** The maintainer runs the sync, reviews the diff and records it:
   `node scripts/workflow.mjs confirm <id> sync --by <name>`. An unconfirmed maintainer step
   stays pending.
8. **Finish.** `node scripts/workflow.mjs finish <id>` removes `ACTIVE`. A blocked run can be
   finished too; `status <id>` shows where every step stands.

In Claude Code, run in the default permission mode, so the permission prompts hold the agents
to their envelopes (`integrations/claude-code/AGENTS.md`).

## `data-fix`

Started by hand (`trigger: { "manual": true }`; the router never picks it), for a correction
that starts from a request rather than from a diff. The draft happens inside the run, so the
runner hashes the source before it and after it.

```text
draft (data-curator writes the source file from reference/fdc/; report draft.md)
  → route (flags from the base copy against the draft; run by run-scripts)
  → run-scripts → food-chemist → review group (when decided by route) → check → gates
  → sync (maintainer; npm test, meal coverage green)
```

- `start data-fix --base <sha> --targets ing_a,ing_b` records the targets, copies the source
  file to `reports/runs/<id>/base/`, and needs the reference store. It takes no `--flags`:
  steps with a `when` stay pending ("waits for the route step") until `run-scripts` runs the
  route step, which records the flags in `run.json`.
- `check <id> draft reports/runs/<id>/draft.md` runs the value check below, then makes the
  draft's hash the baseline, so any later edit still fails `gates`. The draft can't be
  checked again once a later step ran: start a new run.
- `start` also runs the script steps' skills on the base copy and records the outputs in
  `run.json` as the `baseline` (`reports/runs/<id>/baseline/<step>/<skill>.json`). The draft
  is checked before `run-scripts`, so its `DC-`/`OS-` citations are checked against the
  baseline. Script ids are positional and move once the file changes, so the draft cites the
  baseline's ids, not those of its own script runs.
- `gates` is `ready` only if the draft's value check passed; its warnings become conditions.
- **Old errors are conditions, not blockers.** `gates` blocks only on errors the draft
  introduced: a script error whose skill, check, target and field aren't in the baseline, or
  an agent error on a field the draft changed (by name or nutrient number), on a record it
  added, or on the whole record (`record`) of a record whose values it changed. Every other
  error is a condition, listed in `gates.json` and in `status` as
  `pre-existing error, not introduced by this change: <id> on <target>.<field>`, after the
  step id. `data-change` has no base copy, so no baseline: there, every agent error still
  blocks.
- In Claude Code, `/fidb-wf-data-fix ing_a,ing_b` runs this procedure up to the gates verdict
  (`integrations/claude-code/AGENTS.md`).

### Lessons from the first runs (Jan 2027)

- **Old errors blocked the corrections** in run 1: the rashers' pre-existing DC-034 blocked
  `gates`. Since the close-out, an error the draft didn't introduce is a condition, so a
  record that needs a source (D15) can share a run with the corrections.
- **Every agent gets the citing rule in its prompt.** Since the close-out, `plan` appends
  `CITING_RULE` (`scripts/workflow.mjs`) to every agent step's brief, and the generated
  `/fidb-wf-*` procedures print it; citation-check gives an agent finding id used as a source
  its own error (`skills/citation-check/SKILL.md`, "How agents cite"). A source is a record
  id from the input, a repository file outside `reports/`, a `DC-`/`OS-` id about the same
  record, or an FDC id. Files under `reports/` (the draft, the
  base copy, `run.json`, upstream reports) and upstream `CU-`/`FC-` ids are named in the
  evidence, never listed as sources. Reviewers can't read `reference/fdc/`, so their `fdc:`
  ids are `unverified`; only data-curator's can be verified. All three failed checks in the
  first runs broke one of these rules.
- **After the sync, meals that use a corrected ingredient drift.** Recompute their totals from
  the corrected ingredients (`tests/fixtures/meal-coverage/README.md`); never widen a tolerance.

### Value check (R12)

For the draft step, and for any report with `proposedValues`:

1. Each proposal's `source` is a `fdc:<id>` the store holds, cited as `verified` in a finding,
   never the record itself (a citation-check `self_sourced_value` warning fails it too).
2. The store amount for `nutrient`, after the derivation (`copied`, or `converted` by
   `kj_to_kcal`, `salt_to_sodium`, `mg_to_ug`, `ug_to_mg`), agrees with `value` within half a
   unit of the last digit the source file writes. A core field must be its own nutrient and
   unit (`carbsPer100g` is 205 in g).
3. For the draft: every changed number has exactly one proposal with the same target, field
   and value; every proposal is in the diff; every other change (a name, tags, a number set to
   null) has a finding on that record naming the field; only targets change; `meta` doesn't.
4. A record's core values come from one reference record. A value that keeps its old number,
   or comes from a second record, is a warning unless a finding names that field.
5. `updatedAt` may change only on a target whose values changed. It must name the same
   instant as the run's `startedAt`, in ISO 8601 with a zone, and be later than the old
   value; any other `updatedAt` change fails. A changed record whose `updatedAt` kept its old
   value is a warning, which becomes a gate condition. The one exception is
   `start ... --restamp ing_a,ing_b`: each id must also be a target, `run.json` records them
   as `restamp`, and the draft may give them the run's start time with no value change (for
   records changed in an earlier commit that left `updatedAt` behind). The same time and
   "later" rules apply, and a restamp record left unstamped is a warning. The maintainer
   names them; the runner doesn't read git history to check.

Each failure fails the step with the field named. A record with no reference record stays
unchanged with a `needs-source` finding (D15).

## Reference store

The maintainer syncs it with the existing CLI (needs `FDC_API_KEY` and network; 8,217 records
on 2027-01-01, 7,793 SR Legacy and 424 Foundation):

```bash
npm run sync:foods -- --provider fdc --dataTypes "SR Legacy,Foundation" --dataDir reference/fdc
```

- `node scripts/workflow.mjs reference-status` (`--format json` for the JSON) prints the
  record count, the `sync-state.json` date, the hashes and, per data type, how many records
  lack each core-8 value. The sync fetches the abridged nutrient list, so a core value can be
  missing; missing is `null`, and a `null` can't back a proposed value. On 2027-01-01, 329 of
  424 Foundation records had no 208 (kcal; they report energy as 957/958 only), so a
  Foundation match keeps its old energy, with a finding, or the food comes from SR Legacy.
- `start` records the store's fingerprint in `run.json` (`reference`: SHA-256 of
  `index.json`, of `sync-state.json` and of the shards, and the record count), or
  `present: false` when there is no store. `check` and `gates` fail if it changed since
  `start`, so a store refreshed mid-run means a new run.
- `check` passes the store's ids to citation-check: a `fdc:<id>` marked verified passes only
  if the store holds it. Each check records the cited `fdc:` ids, and whether the store holds
  them, in `run.json` (`check.fdcCited`).
- `reference/` and `reference/fdc/` must be real folders, not links.

## Adding or changing a workflow

- Edit `workflows.json`, run `npm run check:workflows`, and bump the workflow's `version`.
- Then `python3 scripts/verify_skills.py --rehash` (maintainer approval) and review the lock
  diff.
- One workflow at a time; `source-onboarding` and `store-audit` come in increment 4.
