# integrations/claude-code/

Claude Code support for the provider-neutral agents and skills. The agents in `agents/` and
the skills in `skills/` stay the single source of truth and work with any provider. This
folder adds only the Claude-specific choices, and a generator turns sources plus choices into
the files Claude Code reads.

```text
agents/<id>.md ─────────┐
skills/<name>/          ├─► scripts/build-claude-code.mjs ─► .claude/agents/<id>.md
config.json             │                                  ├► .claude/skills/fidb-<name>/SKILL.md
workflows/workflows.json┘                                  └► .claude/skills/fidb-wf-<id>/SKILL.md
```

Tested on Claude Code 2.1.358 (probes of 2027-01-01, `reports/workflows/`).

| File                                            | Edit it?          | What it holds                                                                                                                                                                 |
| ----------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `integrations/claude-code/config.json`          | yes               | Per agent: short description, model, effort, tools, colour. Per skill: the commands it may run without a prompt. Per workflow: the description of its `/fidb-wf-<id>` command |
| `.claude/settings.json`                         | by hand only      | Shared permission rules: network tools denied, risky commands ask first, reviewed skill commands allowed. Claude Code can't edit it                                           |
| `.claude/agents/*.md`, `.claude/skills/fidb-*/` | **no**, generated | Subagents and project skills. `npm run check:claude` fails if they drift from their sources or an unknown file appears                                                        |

## Use it

- Run `npm run build:claude` after changing an agent, a skill or `config.json`, then review
  the generated diff with the source change. CI and the Git hooks run `npm run check:claude`.
- In Claude Code, ask for an agent by name ("use the food-chemist agent on …") or let Claude
  delegate by description. Skills appear as `/fidb-composition-checks`, and so on.
- Run a workflow with its command: `/fidb-wf-data-change` on a branch that changes
  `database/sources/`, or `/fidb-wf-data-fix ing_chickpeas,ing_hummus` to correct records from
  the local FDC reference store (`workflows/AGENTS.md`). The commands are generated from
  `workflows/workflows.json`, run only when typed (`disable-model-invocation: true`) and
  pre-approve exactly `node scripts/workflow.mjs plan`, `status`, `check` and `gates`; `start`,
  `run-scripts` and the rest ask first. They stop at the gates verdict: the sync is the
  maintainer's.
- Other providers keep using `agents/*.md` directly, as described in `agents/AGENTS.md`.
- Before running a workflow or an agent, check the prerequisite below: the session needs the
  Grep and Glob tools.

## Prerequisite: Grep and Glob

All six agents search and list files with Claude Code's Grep and Glob tools (their envelopes
say so, and `config.json` gives them both). Grep is ripgrep-backed and Glob matches paths
natively. Both return only the matching lines or paths, which is faster and much cheaper in
tokens than reading whole files or running a search script. data-curator needs them most: it
finds reference records in `reference/fdc/shards/` (8,217 records), which is far too large to
read whole.

A subagent gets the tools in its `tools` line **only if the session that starts it has them
too**. Claude Code drops the rest without a warning.

- **Claude Code 2.1.358 leaves Grep and Glob out of its default tool set.** The tools are
  there, but a session started the usual way (the desktop app, plain `claude` or `claude -p`)
  has neither, so every agent runs with `Read` and `Bash` only. That explains the "Grep and
  Glob aren't available" reports in increment 2, and the two agents that fell back to shell
  `grep`.
- **Check:** ask the session to list its tools by name, or run a cheap headless session and
  read the `init` message's `tools` list:

  ```bash
  claude -p "Reply with ok." --model haiku --max-budget-usd 0.05 --no-session-persistence --output-format stream-json --verbose --tools "Task,Bash,Read,Edit,Write,Grep,Glob,Skill,ToolSearch"
  ```

- **Set up:** start the session from a terminal, in the repository root, with an explicit
  tool list that includes them. `Task` starts the subagents, `Skill` and `ToolSearch` keep
  skills and deferred tools working, and `Edit` and `Write` serve data-curator:

  ```bash
  claude --tools "Task,Bash,Read,Edit,Write,Grep,Glob,Skill,ToolSearch"
  ```

  If the shell says `claude: command not found`, the Claude Code CLI isn't installed: only
  the desktop app's bundled copy is there, and the app doesn't put it on `PATH`. Install the
  CLI (see Claude Code's setup docs; `npm install -g @anthropic-ai/claude-code` is one way),
  or run the bundled binary by its full path. Inside a desktop-app Code session that path is
  `$CLAUDE_CODE_EXECPATH`, but the app manages it, so it can move when the app updates.

  `--tools` replaces the default set, so name every tool the session needs. Mixing `default`
  with names (`--tools "default,Grep,Glob"`) gives only the named tools. With this list, the
  `/fidb-wf-*` commands still load.

- **Not found:** a settings key or an environment variable with the same effect. Tested
  without effect: `EMBEDDED_SEARCH_TOOLS=0`, `EMBEDDED_SEARCH_TOOLS=false`,
  `CLAUDE_CODE_USE_NATIVE_FILE_SEARCH=0`, `USE_BUILTIN_RIPGREP=0`. So a desktop-app session
  can't give its agents Grep and Glob: run workflows from a terminal session started as above.
- **If they're missing anyway,** agents must not fall back to shell `grep`, `ls` or `cat`
  (their envelopes forbid it). They read the files they need with Read and say in
  `openQuestions` that search was unavailable. The generated `/fidb-wf-*` procedures check
  the tools first and stop if they're missing.
- Evidence (2027-01-02, `claude -p`, haiku, untrusted copies). With the default set,
  food-chemist had `Read, Bash` and data-curator `Read, Bash, Edit, Write`, and both said
  Grep and Glob were missing ($0.0074 and $0.0070). With
  `--tools Task,Bash,Read,Edit,Write,Grep,Glob`, food-chemist had `Read, Grep, Glob, Bash`
  and ran one Grep and one Glob ($0.0071).

## Efficiency choices

Each subagent runs on its own model and effort instead of inheriting the main session's, so
a cheap check doesn't run on the most expensive model and a judgement call doesn't run on the
cheapest.

| Agent                 | Model  | Effort  | Why                                                                                                |
| --------------------- | ------ | ------- | -------------------------------------------------------------------------------------------------- |
| food-chemist          | opus   | high    | Judgement-heavy: state vs values, conventions, unit slips; where the benchmark gap is              |
| nutrition-scientist   | opus   | high    | Biological plausibility and evidence grading; low volume                                           |
| dietitian             | sonnet | medium  | Practical checks; move to opus if the benchmark shows allergen misses                              |
| data-curator          | sonnet | medium  | Structured mapping and checklists                                                                  |
| formulation-scientist | sonnet | medium  | Low volume; structured reasoning                                                                   |
| qa-validator          | haiku  | default | Runs scripts and applies fixed rules; no domain judgement. `default` resolves to `medium` on haiku |

These are **starting hypotheses**. For each agent, run the benchmark on the candidate models
(`evaluation/AGENTS.md`) and keep the cheapest one that meets the target; record the score
next to the choice in `config.json`.

Other savings built in:

- **Arithmetic runs in scripts, not in the model.** Every agent starts from the skill
  scripts' JSON, so tokens go to judgement.
- **Skills are preloaded** into each subagent (`skills:` frontmatter), so it doesn't spend
  turns finding and reading them.
- **CLAUDE.md is not loaded into subagents** (`omitClaudeMd: true`). The prompts are
  self-contained, and agents read `AGENTS.md` only when they need it.
- **Short descriptions.** Every session carries all subagent and skill descriptions in
  context; the generator keeps agent descriptions between 20 and 400 characters.
- **Reviewed commands don't prompt** (`allow` rules and skill `allowed-tools`), so runs
  don't stall on approvals. The benchmark scorer is the exception: it prints the answer key's
  defects, so it asks first.
- **A different model checks the work.** Domain agents review; `qa-validator` and the
  maintainer's benchmark gate them on a different model and on deterministic checks, so no
  agent grades its own output.

## What is enforced and what is policy

| Rule                                                              | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No web access                                                     | `WebFetch` and `WebSearch` removed from every subagent (`disallowedTools`) and denied in settings; `curl`, `wget` and `git push` denied. Command-text rules are not a security boundary (`sh -c 'curl …'` slips past); for real isolation turn on Claude Code's sandbox                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Review agents can't write                                         | Their tools exclude `Edit` and `Write`; the generator rejects those tools for any agent except `data-curator`. Bash can still write, so the envelope's rules still matter. The pre-approved skill scripts write their `--out` file without a prompt, but only inside `reports/` under the working directory: any other path, a `..` or a link out is refused with exit 2. Whether shell redirection of a pre-approved command (`… > scripts/x.mjs`) runs without a prompt is unconfirmed; the lock catches the damage at the next `verify:skills`                                                                                                                                                                                                                                                                                                                                                          |
| data-curator writes only `database/sources/*.json`                | A `PreToolUse` hook (matcher `Edit\|Write`) generated into data-curator's frontmatter runs `node "$CLAUDE_PROJECT_DIR/scripts/guard-writes.mjs" \|\| exit 2`. It allows only a `.json` file directly inside `database/sources/` (resolved, no `..`, no link out) and blocks anything else with a fixed reason. It fails closed: a missing script, a crash or an unset variable also exits 2. Edits prompt in the default permission mode anyway; in `acceptEdits`, auto or bypass mode the hook is the only barrier. It runs only in a **trusted** folder: the AC 6 probe (Claude Code 2.1.358) saw it block an out-of-scope edit once the folder was trusted, and not run at all in an untrusted folder under `claude -p`. So in an untrusted folder, in `acceptEdits`, auto or bypass mode, data-curator's writes are confined by its envelope only: trust the folder or use the default permission mode |
| data-curator writes only `database/sources/*.json`, untrusted too | The maintainer adds the same guard to `.claude/settings.json` by hand (0.5 D12): `PreToolUse`, matcher `Edit\|Write`, the same fail-closed command; `tests/workflows/settings.test.mjs` checks it is there and exact. Settings hooks fire in an untrusted folder too (probes H4 and P2u: the frontmatter guard didn't run, the settings hook did), and they fire for every session, so `guard-writes.mjs` applies the path rule only when the payload's `agent_type` is `data-curator`. Claude Code 2.1.358 sends `agent_type` for data-curator both as a subagent and as the main agent (`claude --agent data-curator`, probe P2), and none for the main session (probe P1), which then passes to the normal permission rules. An `agent_type` that isn't a string, or a payload of the wrong shape, still blocks                                                                                         |
| Reports are checked when an agent stops                           | Every agent's frontmatter has a `Stop` hook, which Claude Code runs as `SubagentStop` (0.5 D11): `node "$CLAUDE_PROJECT_DIR/scripts/workflow.mjs" hook`. In **record mode** it saves the agent's `last_assistant_message` (the exact report, probe P4; the orchestrator's hand-back adds a frame and a two-space indent) to the active run's step report path and runs the same check as `workflow.mjs check`. It never blocks and always exits 0; with no active run, another agent or no pending step it does nothing. Like the frontmatter guard it runs only in a trusted folder; untrusted, the orchestrator saves the report and runs `check` by hand. `gates` never relies on the hook, and a stop it can't attribute blocks the gates                                                                                                                                                              |
| Generated data is untouchable by file tools                       | `Edit` denied on `database/fdc/**`, `src/local/bundledShards.ts`, the skills lock and the generated wrappers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Benchmark material stays hidden                                   | `Read` denied on `evaluation/**` and `reports/benchmark/**` (the older `evaluation/benchmark/answer-key.json` deny stays, as defence in depth). No agent reads the folder, qa-validator included: the benchmark is a maintainer step, with input handed over as a copy in `reports/benchmark-input/` (`evaluation/AGENTS.md`). The scorer still reads the key through Node and prints every case's defect, so `score.mjs` is in `ask`, not `allow`: approve it only when scoring a finished report                                                                                                                                                                                                                                                                                                                                                                                                         |
| Settings are security policy                                      | `Edit` denied on `.claude/settings.json`, so Claude Code can't change its own permissions. Settings changes are made by hand. A shell write (`echo {} > .claude/settings.json`) was denied too, in the default and in bypass mode, and succeeded in bypass mode once the deny was removed (probes P3a to P3c), so the Edit deny is what stops it. The deny also stops the `Write` tool: in a probe (Claude Code 2.1.358, `claude -p`, `acceptEdits`, trusted folder) a `Write` to the file was refused with "File is in a directory that is denied by your permission settings" and the file was unchanged. With the rule removed, the same `Write` still needed approval (Claude Code's own protection of the file, which `acceptEdits` doesn't skip), but that is a prompt a person can approve; the deny can't be approved. Shell writes to the file were not probed                                    |
| No third-party installs                                           | `npx skills`, `gh skill` denied; package installs and `verify_skills.py --rehash` ask first. `/plugin` is a command, not a tool, so plugins stay a team rule: don't install them for this repo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Only project skills                                               | Policy. Claude Code has no setting that hides personal skills, and **a personal skill overrides a project skill of the same name**, which is why ours are prefixed `fidb-`. Project subagents do take precedence over personal ones                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Deny rules win over allow rules from any settings file, so a personal setting can't undo
them. `allow` rules in the committed file apply only after each person trusts the folder.

- **`allow` rules apply to every agent.** Claude Code has no per-subagent allow list, so any
  subagent can run any allowed command without a prompt: for example, dietitian can run
  `outlier-screen` and `check-citations`, although its envelope lists only composition-checks.
  The envelopes narrow this by policy, not by enforcement. Every allowed command is a
  read-only, offline script today, so the widening is small.
- **In an untrusted folder, settings hooks run and frontmatter hooks don't** (H4, `claude -p`).
  So there the settings guard confines data-curator, the completion hook is silent and the
  orchestrator checks each report by hand. Interactive `claude` asks for trust first.
- **Skill `allowed-tools` apply in an untrusted folder, in `claude -p`.** There, a skill ran
  its allowed command without a prompt while the settings `allow` rules were dropped. Whether
  interactive sessions behave the same is unconfirmed.
- **The envelope's shell rule is policy.** Agents are told to use Glob, Read and Grep for
  files and Bash only for their listed commands, exactly as written. Claude Code doesn't
  enforce that: in auto mode its own approval check let an `ls` and a redirected skill command
  run in the step 0b rerun, because a background subagent can't show a prompt. For the
  permission prompts to hold agents to their envelopes, run workflows in the default
  permission mode.

## Ideas taken from the research

Reviewed as text, inspiration only, nothing copied (details in `third_party/PROVENANCE.md`):

- One source file per agent, with host-specific files generated from it and a `--check`
  mode in CI (K-Dense `scientific-agents`, `claude-scientific-writer`).
- Pin each specialist's model and thinking level instead of inheriting the session's, and
  check work with a different model from the one that produced it (K-Dense `k-dense-byok`).
- Short always-loaded descriptions, with detail loaded only when used (Agent Skills format;
  Claude Code docs).

None of the reviewed repositories recommends a particular model per role. The table above
is our own, to be confirmed with the benchmark.
