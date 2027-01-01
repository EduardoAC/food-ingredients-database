# skills/

The project's own skills. Each is a folder with a `SKILL.md` (frontmatter `name`,
`description`, `license`, `compatibility`, `metadata`) and, optionally, `scripts/`. Agents
reference them by path; nothing here is installed globally or loaded from anywhere else.

| Skill                                       | Kind      | What it does                                                |
| ------------------------------------------- | --------- | ----------------------------------------------------------- |
| [composition-checks](./composition-checks/) | script    | Deterministic accuracy checks and grade ceilings per record |
| [outlier-screen](./outlier-screen/)         | script    | Robust within-category outlier detection (median, MAD)      |
| [citation-check](./citation-check/)         | script    | Offline integrity gate for agent reports and their sources  |
| [evidence-grading](./evidence-grading/)     | procedure | Grading evidence for health statements and source conflicts |
| [source-review](./source-review/)           | procedure | Licence, provenance, method, conventions and mapping review |

## Rules

- **Every file here is locked.** `third_party/skills.lock.json` holds a SHA-256 for each
  file; `python3 scripts/verify_skills.py` fails on any change, unknown file or unlocked
  skill. After a reviewed change run it with `--rehash` and review the lock diff.
- **Offline and self-contained.** Scripts are Node (`.mjs`, `.js`, `.cjs`) or Python (`.py`)
  and import only `node:fs`, `node:path`, `node:url`, relative files inside `skills/` (or
  Python's allowlisted standard modules). No network, subprocesses, `eval`, environment
  variables or runtime installs. The verifier rejects other imports, other file types,
  symlinks and hidden files. A skill that needs any of these needs the maintainer's approval
  first and a change to the policy in the verifier and the lock.
- **The lock and its review are the primary control.** The capability scan is pattern based
  and is defence in depth: a reviewer still reads every changed script before `--rehash`.
- **A skill that imports another skill's script declares it** under `requiresSkills` in the
  lock, and every agent that uses it must list both.
- **Original work.** Skills are written in our own words. Third-party skills may inspire a
  design but are never copied; record what was reviewed in `third_party/PROVENANCE.md` and
  the skill's `inspiredBy` entry in the lock.
- **Scripts read their input path and write only to stdout or to `--out` under `reports/`.**
  `--out` must resolve inside `<working directory>/reports/` after following links, or the
  script exits 2 and writes nothing (composition-checks' `resolveOutPath`, shared by the
  others). They never change data files.
- **No benchmark cases as examples.** Examples here must not use the foods in
  `evaluation/benchmark/answer-key.json`.
- Tests live in `tests/skills/`, not in the skill folders (`npm run test:skills`).
