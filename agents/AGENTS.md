# agents/

Expert agents that evaluate the accuracy and quality of the food data in this repo. Each file
is a complete, self-contained **system prompt** in plain Markdown, with no vendor-specific
syntax, so it works with any LLM provider or agent framework.

| Agent                                                  | Prefix | Role                                                                       |
| ------------------------------------------------------ | ------ | -------------------------------------------------------------------------- |
| [data-curator.md](./data-curator.md)                   | `CU`   | Source review, mapping, provenance, licences; drafts source changes        |
| [food-chemist.md](./food-chemist.md)                   | `FC`   | Analytical accuracy, consistency, state, conventions; grades records A–D   |
| [nutrition-scientist.md](./nutrition-scientist.md)     | `NS`   | Biological plausibility, zeros, bioavailability, evidence grading          |
| [dietitian.md](./dietitian.md)                         | `DT`   | Fitness for real people and products: names, state, allergens, safety      |
| [formulation-scientist.md](./formulation-scientist.md) | `FS`   | Composite foods, recipes and products: derivation, allergen roll-up, specs |
| [qa-validator.md](./qa-validator.md)                   | `QA`   | Runs every gate and decides release readiness                              |

## Rules that apply to every agent

- **Only project skills.** Agents use only the skills their file lists, from `skills/` in
  this repo, and only skills recorded in `third_party/skills.lock.json`. Global or user-level
  skills, plugins and MCP servers are not to be relied on, even if a runtime offers them.
- **Operating envelope.** Each agent file starts with a binding envelope: scope, skills,
  read and write paths, the exact shell commands allowed, inputs and outputs, guardrails and
  handoffs. **No agent has network access.**
- **No production writes.** Only `data-curator` may write data, and only proposed changes to
  `database/sources/*.json` on a feature branch. `database/fdc/` and
  `src/local/bundledShards.ts` change only through the sync flow, run by the maintainer after
  `qa-validator` passes.
- **No value from memory.** Knowledge can raise a doubt; only a source read in the run can
  supply a value. `skills/citation-check` enforces this on reports.
- **Benchmark material stays hidden.** No agent reads `evaluation/` or `reports/benchmark/`,
  qa-validator included. The benchmark is a maintainer step (`evaluation/AGENTS.md`): the
  maintainer hands an agent a temporary copy of the records in `reports/benchmark-input/` and
  scores its report afterwards.

## How to run an agent with any provider

1. Send the whole agent file as the system (or developer / instructions) message.
2. Send the task as the user message: what to review plus the data (records as JSON, file
   paths if the runtime gives file access, or a diff).
3. If the runtime can run commands, restrict it to the commands in the agent's envelope. If
   it can't, run the listed skill scripts yourself and paste their JSON output in.
4. Save the answer under `reports/reviews/` (ignored by Git) and pass it to the next agent.

## Review pipeline

```text
new or changed source ─► data-curator (source review, mapping, proposed diff)
                                │
                                ▼
              skill scripts (composition-checks + outlier-screen)
                                │
                                ▼
                          food-chemist
                                │
        ┌───────────────────────┼─────────────────────────┐  parallel review group
        ▼                       ▼                         ▼
nutrition-scientist         dietitian          formulation-scientist
(nutrients or zeros    (names, tags or zeros    (composites only)
 changed)               changed)
        └───────────────────────┼─────────────────────────┘
                                ▼
          citation check on every report ─► gates (qa-validator, or
                                             scripts/workflow.mjs gates)
                                ▼
                     maintainer runs the sync
```

The agents in the review group don't depend on each other, so they can run at the same
time; each gets food-chemist's report and the script output. The benchmark is not part of
this pipeline: when an agent changes, the maintainer runs it (`evaluation/AGENTS.md`).

Agents can also run alone on existing data. Pass each downstream agent the upstream reports;
a finding names another agent in `handoff` to ask it to look.

## Shared output contract

Every agent and skill script ends with one JSON report in this shape. Fields not relevant
are omitted, never filled with placeholders.

```text
{
  "agent": "<agent id or skill name>",
  "promptVersion": "<version>",
  "scope": "<what was reviewed: ids, files, commit>",
  "capabilities": { "fileAccess": bool, "codeExecution": bool, "webAccess": bool },
  "workflow": { "id": "<workflow id>", "runId": "<run id>", "step": "<step id>" },
  "inputs": ["<repository path the brief gave you>"],
  "skillRuns": ["<skill id>"],
  "summary": { "errors": n, "warnings": n, "info": n, "verdict": "pass | pass_with_warnings | fail" },
  "findings": [
    {
      "id": "<PREFIX>-001",
      "target": "<exact record id from the input>",
      "field": "<nutrient number, name, tags, provenance or record>",
      "severity": "error | warning | info",
      "category": "<agent-specific category>",
      "observed": <value or null>,
      "expected": <value, range or null>,
      "evidence": "<reasoning, calculation or rule; cite DC/OS ids it builds on>",
      "sources": [{ "name": "...", "id": "...", "url": "...", "verification": "verified | unverified" }],
      "recommendation": "<concrete fix and where it goes>",
      "confidence": "high | medium | low",
      "handoff": "<agent id | maintainer | null>"
    }
  ],
  "proposedValues": [
    {
      "target": "<exact record id>", "field": "<source file field, e.g. carbsPer100g>",
      "nutrient": "<FDC nutrient number>", "value": n, "unit": "g | mg | kcal",
      "source": "fdc:<id>", "derivation": "copied | converted", "conversion": "<rule, only when converted>"
    }
  ],
  "openQuestions": ["..."]
}
```

### Workflow fields (contract v2)

- **In a workflow run** (the brief names a workflow, a run id and a step), copy them into
  `workflow`, list the repository paths the brief gave you in `inputs`, and list in
  `skillRuns` the ids of the skills whose script you ran or whose recorded output you used
  (`composition-checks`, `outlier-screen`, …). Paths and ids only: no hashes and no commands,
  because the runner records those in `run.json` and checks your lists against it. Outside a
  workflow, omit `workflow`; `inputs` and `skillRuns` are still welcome.
- **`proposedValues`** lists every number a report proposes to write into a source file. It
  is required from data-curator whenever it proposes or drafts a value, and optional for
  other agents. The runner checks each entry against its source record and against the diff,
  so each changed number in the diff needs exactly one entry, and every entry must be in the
  diff:
  - `source` is a `fdc:<id>` record in the local reference store (`reference/fdc/`), cited as
    a `verified` source in a finding. The record being corrected is never its own source.
  - `derivation` is `copied` (the store value, rounded to the decimals the source file writes)
    or `converted`, with `conversion` naming one of the allowed rules: `kj_to_kcal` (divide
    by 4.184), `salt_to_sodium` (divide by 2.5, times 1000, g salt to mg sodium), `mg_to_ug`
    or `ug_to_mg`.
  - Any other derivation (by-difference arithmetic, averaging two records, a value from
    memory) is not a proposal. Put it in `evidence` as an open question instead.

Agent-specific additions: `recordGrades` (food-chemist, composition-checks),
`nutrientPriorities` and `evidenceLevels` (nutrition-scientist), `coverageGaps` and
`scenarios` (dietitian), `sourceReview` and `mapping` (data-curator), `specification`
(formulation-scientist), `gates` and `release` (qa-validator). Only `error` blocks a change.

### Citations, severity and the final message

`skills/citation-check` checks every report against these rules (run it with `--input` for the
record files and `--findings` for the script outputs the agent was given).

- **How to cite.** Every source has an `id` the check can resolve:
  - a record you read: `id` is the exact record id from the input, `name` is the file it came
    from
  - a repository file: `id` is its repository path
  - a script result: cite its `DC-`/`OS-` id in `evidence`, and as a source if you rely on it
  - an FDC record: its FDC id (`fdc:<number>`), with the release in `name`. It counts as
    verified only if you read it in the local reference store (`reference/fdc/`), which only
    data-curator reads; the runner checks that the store holds it

  Mark a source `verified` only if you read it in this run. Files under `reports/` are not
  sources: cite their finding ids.

- **Knowledge is not a source.** Something you know but didn't read in this run goes in
  `evidence`, marked "from memory". It is never a source without an id, and it never sets a
  value. It can raise a doubt only, so the severity rule caps it.
- **Severity follows the evidence:**
  - `error`: the data in this run prove it, such as fibre above carbohydrate by difference,
    or arithmetic that fits only one reading beyond the validator's error threshold
  - `warning`: strongly indicated by the data but not proven, such as energy that fits only
    the other convention within the warning band; say what would confirm it
  - `info` or an open question: knowledge from memory alone, or a schema suggestion
- **The final message is the complete report:** the prose plus the fenced `json` block, with
  nothing after it. No one-line summary at the end.
- **Tools:** list, read and search files with the Glob, Read and Grep tools. Use Bash only for
  the commands the agent's envelope lists, exactly as written: no redirection, no `;`, `&&` or
  pipes, no extra commands. This is policy; a runtime may not stop a command (see
  `integrations/claude-code/AGENTS.md`).

## Editing agents

- Keep them provider-agnostic and self-contained; the envelope, quality bar and output
  contract are repeated in each file on purpose.
- Versions start at 0.1.0. An agent stays on 0.x until it has been run on the production
  model and the panel meets the benchmark targets (`evaluation/AGENTS.md`); it then becomes
  1.0.0.
- Bump the version in the agent card when behaviour changes, have the maintainer re-run the
  benchmark (`evaluation/AGENTS.md`), then run `python3 scripts/verify_skills.py --rehash` and review
  the lock diff. An agent that references a skill not in the lock fails verification.
- Never paste text from third-party skills or agents into these files. Upstream material is
  reviewed in quarantine and used for inspiration only (`third_party/PROVENANCE.md`).
