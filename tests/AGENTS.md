# tests/

Vitest, outside-in: start from a public function or CLI command and assert on what a user sees
(stored files, returned records, CLI output).

- `setup/msw.ts` starts the MSW server for every test with `onUnhandledRequest: 'error'`, so an
  unmocked network call fails the test. Default FDC handlers are in `msw/handlers/`; override
  per test with `server.use(...)`.
- `api/`: key handling in `customFetch` and `.env` loading.
- `cli/`: `runCli` in a temp cwd, and the `src/bin/cli.ts` entry in a child process.
- `sync/`: provider imports and FDC paging (a fake API that, like the real one, sorts only when
  asked).
- `local/`: read API, and `mealCoverageDatabase.test.ts`, the end-to-end proof that the committed
  `database/fdc` reproduces 31 meals' nutrition within tolerance.
- `skills/`: the agents' skill scripts (`skill-scripts.test.mjs`, Node's built-in `node:test`) and
  `scripts/verify_skills.py` (`test_verify_skills.py`, Python `unittest`, including tampering
  cases such as hidden files, symlinks and disallowed imports), and the Claude Code wrapper
  generator (`claude-code-wrappers.test.mjs`, `node:test`).
- `evaluation/`: the benchmark scorer (`score.test.mjs`, `node:test`), including the 84
  baseline and blanket reports scoring far below it.
- `workflows/` (`node:test`): the settings deny rules (`settings.test.mjs`), the data-curator
  write guard and its D12 `agent_type` rule (`guard-writes.test.mjs`), the completion hook
  in record mode on canned `SubagentStop` payloads (`hook.test.mjs`, AC 4), the router (`route-change.test.mjs`, fixture
  `fixtures/workflows/carb-convention/`), the runner (`workflow.test.mjs`, in `mkdtemp`
  copies, with the plan snapshots in `fixtures/workflows/plans/` and a real food-chemist
  report in `fixtures/workflows/agent-reports/`, kept byte for byte and out of Prettier, plus a
  two-record fixture store in `fixtures/workflows/reference-store/` with fake ids, and the
  tracked source as it was before the first data fix in `fixtures/workflows/sources/`, byte for
  byte and out of Prettier, so the fixture reports still match when the real file changes), the
  data-fix workflow and value check (`data-fix.test.mjs`, one case per R12 failure, and the
  baseline: old errors as conditions, new ones blocking) and
  the static check (`check-workflows.test.mjs`, one failing fixture per rule).
- Run `skills/`, `evaluation/` and `workflows/` with `npm run test:skills`; vitest doesn't pick
  them up (its include is `tests/**/*.test.ts`).
- The pre-commit hook runs `npm run test:skills` only when the staged files include anything
  under `database/sources/`, `scripts/`, `workflows/`, `skills/` or `tests/workflows/`: a data
  or workflow change can break those tests without touching them (increment 2's data commit
  broke 12). Other commits skip them and stay fast; pre-push always runs them.
- `scripts/`: the meal coverage validator. Fixtures in `fixtures/meal-coverage/` (see its README).

## Rules

- Write tests against temp dirs (`mkdtemp`) via `baseDir` / `--dataDir`; only read the repo's
  `database/` and never write to it.
- Restore anything global you change: `process.env` keys, `process.cwd()`, spies.
- For a bug fix, add a test that fails on the old code. Check it by stashing the fix and running
  the test once.
- Don't let tests depend on the shard count or order of `database/fdc`, since imports change it.
  Exception to fix before a large FDC import: `local/searchLocalFoods.test.ts` expects exactly one
  `abalone` match in two places; FDC's SR Legacy abalone foods will add more.
