# workflows/

Defined, checkable workflows for the expert agents (`agents/`). A workflow says which scripts
and agents run for a kind of change, in what order, on which inputs, and which checks and gates
decide that the work was done right. The definitions are provider-neutral; any runtime can
follow them by hand, and the scripts below do the bookkeeping.

- `workflows.json`: the definitions, one JSON file (D1). Today only `data-change`.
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
  `git diff --name-status`), `flags`, `steps`, `stopOn`, `budget`, `hookMode`.
- `budget`: `agentRuns` (the agent steps that may run) plus `hookRetries` (retries the
  completion hook may ask for, one per agent, D3). Increment 2 enforces the retries.
- `hookMode`: `record` (the completion hook records check results, D2) or `block`.
  Increment 1 has no hook; `check` is run by hand.
- Step: `id`, `kind` (`script`, `agent`, `check`, `gate`, `maintainer`), `agent`, `skills`
  (skill ids the step must have run), `inputs` (repository paths or earlier step ids),
  `output` (inside `reports/runs/{run}/`), `when`, `parallelGroup`, `brief`.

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

## Reference store

The maintainer syncs it with the existing CLI (needs `FDC_API_KEY` and network; about 14k
foods at the default throttle):

```bash
npm run sync:foods -- --provider fdc --dataTypes "SR Legacy,Foundation" --dataDir reference/fdc
```

- `node scripts/workflow.mjs reference-status` (`--format json` for the JSON) prints the
  record count, the `sync-state.json` date, the hashes and, per data type, how many records
  lack each core-8 value. The sync fetches the abridged nutrient list, so a core value can be
  missing; missing is `null`, and a `null` can't back a proposed value.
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
