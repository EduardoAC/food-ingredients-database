# scripts/

Node scripts (ESM, no build step) used by npm scripts and CI.

| Script                                  | Run by                                                                                             | Does                                                                                                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generate-bundled-shards.mjs`           | `npm run build` (first step)                                                                       | Writes `src/local/bundledShards.ts` from `database/fdc/index.json`                                                                                               |
| `check-bundle-size.mjs`                 | `npm run check:bundle`                                                                             | Fails if `dist/index.esm.js` > 800 KB                                                                                                                            |
| `check-dist-secrets.mjs`                | `npm run check:bundle`                                                                             | Fails if a bundle contains an FDC key or stops reading it at runtime                                                                                             |
| `validate-meal-ingredient-coverage.mjs` | `npm run validate:meal-coverage`                                                                   | Validates a meals file against an ingredient source (exit 0/1/2)                                                                                                 |
| `verify_skills.py`                      | `npm run verify:skills`                                                                            | Fails if agents or skills drift from `third_party/skills.lock.json`                                                                                              |
| `build-claude-code.mjs`                 | `npm run build:claude`, `npm run check:claude`                                                     | Generates the Claude Code wrappers in `.claude/agents/` and `.claude/skills/`; `--check` fails on drift or unknown files                                         |
| `route-change.mjs`                      | by hand, with `git diff --name-status` output                                                      | Picks the workflow for a change and computes its flags from the before and after source files (exit 3: no workflow)                                              |
| `workflow.mjs`                          | by hand (see `workflows/AGENTS.md`); `hook` by the agents' generated `Stop` hook                   | `plan`, `start`, `run-scripts`, `check`, `gates`, `status`, `confirm`, `finish`, `reference-status`, `hook`; writes only under `reports/runs/`                   |
| `check-workflows.mjs`                   | `npm run check:workflows`                                                                          | Static check of `workflows/workflows.json` (R6)                                                                                                                  |
| `guard-writes.mjs`                      | data-curator's generated `PreToolUse` hook, and the same hook in `.claude/settings.json` (by hand) | For `agent_type` data-curator, allows Edit/Write only on `database/sources/*.json`; exit 2 with a fixed reason otherwise. Other agents and the main session pass |

## Rules

- Scripts run from the repo root; resolve paths from `process.cwd()` or the script's own dir,
  as the existing ones do.
- The coverage validator loads TypeScript from `src/` through jiti, so the validation rules live
  once, in `src/sync/additionalIngredientsSource.ts`. Don't duplicate them here.
- CI runs `lint`, `verify:skills`, `check:claude`, `check:workflows`, `test:skills`, `typecheck`, `test:coverage`,
  `build`, `check:bundle`. A check that must run in CI goes into one of those npm scripts, since the
  workflows call only them. `.husky/pre-push` runs the same set (`test` instead of
  `test:coverage`); keep the two in step when you add a check.
- Never print secret values; report that a secret was found, not what it is.
- `verify_skills.py` is the one Python script: standard library only, Python 3.8+, so it runs
  anywhere without `npm install`. It changes files only with `--rehash`; CI and hooks never
  pass that flag.
- `workflow.mjs`, `route-change.mjs`, `check-workflows.mjs` and `guard-writes.mjs` are locked
  in the `workflowCode` section of `third_party/skills.lock.json` with every file under
  `workflows/`. After a reviewed change, run `python3 scripts/verify_skills.py --rehash` and
  review the lock diff. They use Node's standard library only, make no network calls, and
  `workflow.mjs` writes only paths it derives from the run id and `run.json`.
