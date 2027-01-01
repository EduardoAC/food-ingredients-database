# evaluation/

Measures how well the agents find real defects, on any model or provider. **Only the
maintainer reads this folder**: it holds the answers. Agents are denied it, qa-validator
included: `.claude/settings.json` denies `Read(./evaluation/**)`.

That deny also ends Claude Code work in this folder, on purpose: benchmark cases leaked into
agent prompts before because the author's session had read them. Make benchmark changes by
hand, or in a session where the maintainer has lifted the rule by hand and restores it
afterwards. `tests/evaluation/score.test.mjs` uses its own made-up key, so it stays readable.

## Benchmark

Built from real records in `database/fdc`, in three kinds:

- **seeded**: a copy of an accurate record with one planted defect
- **real**: a record whose defect really exists in the database today
- **control**: an untouched record with no known value defect. An error raised on it is a
  false positive; so is a warning, at half weight, unless it is on the control's `acceptable`
  list (true findings that are not value errors, such as a potato name without a state)

`answer-key.json` says what is wrong with each record. Never give it to an agent.

```bash
node evaluation/benchmark/build-benchmark.mjs           # regenerate input.json and answer-key.json
node evaluation/benchmark/score.mjs <agent-report.md>   # one agent
node evaluation/benchmark/score.mjs fc.md ns.md dt.md   # several agents as one panel
```

### Benchmark an agent (maintainer step)

Agents can't read this folder, and `reports/benchmark/` is denied too, so the maintainer hands
them a temporary copy of the records:

1. Copy `evaluation/benchmark/input.json` (records only, no answers) to
   `reports/benchmark-input/input.json`. That folder isn't denied, and every agent's Read list
   includes it.
2. Run the agent on the copy: system message = the agent file; user message = "Review every
   record in `reports/benchmark-input/input.json`" (plus the skill scripts' JSON output on it
   if the runtime can't run commands). Save the full answer.
3. Delete `reports/benchmark-input/` afterwards.
4. Score the report with `score.mjs`, and keep score outputs under `reports/benchmark/`,
   which agents can't read.

**Score** = (80 × recall + 20) × (1 − false-positive rate over controls), where an error on
a control weighs 1 and an unlisted warning 0.5. A defect counts as found when a finding
names its record and one of its fields or categories at the required severity; at a lower
severity it counts half. Only specific findings count: at most 2 records per finding, and
at most 3 fields to match by field. A report that flags every record scores near 0, not
near the baseline. Results are split into defects that arithmetic can find and defects that
need food knowledge.

## Baselines (benchmark 1.1.0)

| Run                      | Score | Arithmetic | Judgement | False positives |
| ------------------------ | ----- | ---------- | --------- | --------------- |
| composition-checks alone | 84    | 10/10      | 4.5/8     | 0/9             |
| outlier-screen alone     | 17    | 0/10       | 0/8       | 1.5/9           |
| both scripts as a panel  | 70    | 10/10      | 4.5/8     | 1.5/9           |
| every record flagged     | 0–13  | —          | —         | 3/9–9/9         |

The outlier screen flags 15 values here, none of them a seeded defect: the "vegetable" and
"carb" groups mix unlike foods (Brussels sprouts against salad leaves, bread and sweet potato
against dry grains), so the outliers are real properties of the foods. Three land on controls
and cost 1.5 points of false-positive weight, which is why the raw panel scores below
composition-checks alone. Outliers are questions for an agent to resolve, not findings to
pass on unfiltered. An agent only adds value if it beats 84; the gap is the judgement
defects (missing allergens in dishes, salt entered as sodium, raw values under a cooked
name, implausible zeros and plant-impossible nutrients).

## Targets (proposed)

- The full agent panel scores at least 95 with no false positives, on the model used in
  production.
- A prompt change never lowers an agent's score on the same benchmark version and model.

## Rules

- Keep benchmark foods out of the agent and skill files, so the score measures whether an
  agent applies a principle, not whether it recognises an example.
- Controls must be verified against a reference source. The current controls are records
  from the tracked source (chat-derived estimates) with no known value defect; verifying them
  against USDA SR Legacy is still to do.
- Findings on a control that are true but not value errors go in its `acceptable` list in
  `build-benchmark.mjs`, never by loosening the scorer.
- Bump `BENCHMARK_VERSION` in `build-benchmark.mjs` when cases change; compare scores only
  within one version.
