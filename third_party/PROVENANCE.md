# Third-party provenance

**No third-party file, skill, agent or script is included in this repository.** Upstream
repositories were reviewed as text in a quarantine folder outside the project (shallow
clones, no scripts run), and used **for inspiration only**: every skill under `skills/` and
every agent under `agents/` is original work, written in our own words. This file records
what was reviewed, at which commit, under which licence, and what it informed, so a future
reviewer can retrace it. The machine-readable record is `skills.lock.json`: one
`upstreamReviewed` entry per repository (rejected ones included, with `"use": "rejected"`),
whose `pathsUsed` lists only the paths that informed our files. The decisions table below
lists everything that was read.

Reviewed on 2027-01-01.

## Upstream repositories reviewed

| Id                  | Repository                                 | Commit                                     | Licence (from the licence file)            |
| ------------------- | ------------------------------------------ | ------------------------------------------ | ------------------------------------------ |
| `kdense-agents`     | K-Dense-AI/scientific-agents               | `98c7fae46648724e1a43a1f2b207b0c82fcc462e` | MIT (standard text)                        |
| `kdense-skills`     | K-Dense-AI/scientific-agent-skills         | `cf1d86a151032053f89089b79f24642240b754cb` | MIT; some skill headers differ (see below) |
| `pangenome-food`    | PangenomeAI/academic-skills-food-nutrition | `20d9a2097c5607857f17997ceaf5ad04bc9ef9c4` | MIT (standard text)                        |
| `dedinc-chef`       | DedInc/chef-agentic-skills                 | `ce0a2d2983da070f138beab7e2a6f54eabc3496a` | MIT (standard text)                        |
| `delorenzo-nutrigx` | drdaviddelorenzo/nutrigenomics             | `43f526b2c88eebe544b5d573103eac841ddd5a5b` | MIT (standard text)                        |
| `agentskills-spec`  | agentskills/agentskills                    | `83021e2be457a9b6679148719c1f6074f0ad975e` | Code Apache-2.0; docs CC-BY-4.0            |
| `kdense-byok`       | K-Dense-AI/k-dense-byok                    | `6a55f5ce6f4bd9ac7ff75d01ec20d7f27073a9f0` | MIT (standard text)                        |
| `kdense-mimeo`      | K-Dense-AI/mimeo                           | `a4cea1842a24515cda354a3aa9eb9763677a3cdd` | MIT (standard text)                        |
| `kdense-writer`     | K-Dense-AI/claude-scientific-writer        | `9820740d252800ecf0b8fc066ffb5bf9659f4a51` | MIT (standard text)                        |

Licence texts were read from each repository's own licence file and compared word by word;
all MIT texts are the standard text apart from the copyright line. In `kdense-skills`, four
skill headers declare a licence different from the repository's MIT, apparently the
licence of the underlying library: `rdkit` and `statsmodels` (BSD-3-Clause), `datamol`
(Apache-2.0), `matplotlib` (a link to the matplotlib licence). These were treated as unclear
and not used.

## Decisions

| Upstream path @ commit                                                                         | Licence                      | What it does                                               | Our gap                                         | Network / keys / deps                                                                       | Decision           | Reason                                                                                                                              |
| ---------------------------------------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `kdense-agents` `scientific-agents/food-chemist/AGENTS.md`                                     | MIT                          | Food chemist profile                                       | Method validation, matrix effects, units        | None (text)                                                                                 | Inspiration        | Informed the measurement-quality section of `agents/food-chemist.md`                                                                |
| `kdense-agents` `scientific-agents/analytical-chemist/AGENTS.md`                               | MIT                          | Analytical chemist profile                                 | Judging a source's analytical quality           | None                                                                                        | Inspiration        | Informed `skills/source-review` section 3                                                                                           |
| `kdense-agents` `scientific-agents/nutrition-scientist/AGENTS.md`                              | MIT                          | Nutrition scientist profile                                | How nutrition evidence misleads                 | None                                                                                        | Inspiration        | Informed `skills/evidence-grading` section 2                                                                                        |
| `kdense-agents` `scientific-agents/food-scientist/AGENTS.md`                                   | MIT                          | Food scientist profile (formulation, stability)            | Composite foods and products                    | None                                                                                        | Inspiration        | Informed the scope of `agents/formulation-scientist.md`                                                                             |
| `kdense-agents` `scientific-agents/data-engineer/AGENTS.md`                                    | MIT                          | Data engineering profile                                   | Lineage, reproducible ingestion                 | None                                                                                        | Inspiration        | Informed `agents/data-curator.md`                                                                                                   |
| `kdense-agents` `scientific-agents/biostatistician/AGENTS.md`                                  | MIT                          | Biostatistics profile                                      | Robust statistics, outliers                     | None                                                                                        | Inspiration        | Informed `skills/outlier-screen`                                                                                                    |
| `kdense-agents` `scientific-agents/database-systems-researcher/AGENTS.md`                      | MIT                          | Database research profile                                  | Storage design                                  | None                                                                                        | Not used           | Storage design is outside the agents' job                                                                                           |
| `kdense-skills` `skills/statistical-analysis`                                                  | MIT                          | Test selection, assumptions, outlier screens (Python)      | Outlier screening                               | pip: scipy, statsmodels, pingouin                                                           | Inspiration        | Idea of screening outliers within groups; re-implemented with no dependencies                                                       |
| `kdense-skills` `skills/experimental-design`, `statistical-power`, `statsmodels`               | MIT / BSD-3 (header)         | Study design, power, models                                | None today                                      | pip deps                                                                                    | Reject             | Not needed; statsmodels licence header unclear                                                                                      |
| `kdense-skills` `skills/rdkit`, `skills/datamol`                                               | BSD-3 / Apache-2.0 (headers) | Cheminformatics                                            | Chemical identity                               | pip: rdkit                                                                                  | Reject             | Schema has no compound fields yet; licence headers unclear; dependency                                                              |
| `kdense-skills` `skills/database-lookup` (PubChem, ChEBI, NCBI)                                | MIT                          | REST lookups across ~80 databases                          | Compound identity, taxonomy                     | Network; some keys                                                                          | Reject (for now)   | Offline-only policy; revisit with an approved allowlist                                                                             |
| `kdense-skills` `skills/paper-lookup`, `literature-review`, `citation-management`              | MIT                          | Literature search and citation tools                       | Online citation checks                          | Network; keys; scripts with subprocess                                                      | Reject (for now)   | Offline-only policy                                                                                                                 |
| `kdense-skills` `skills/matplotlib`, `scientific-visualization`                                | Link / MIT                   | Plotting                                                   | Reporting charts                                | pip deps                                                                                    | Reject             | Not needed; licence header unclear                                                                                                  |
| `pangenome-food` `scripts/verify_citations.py`                                                 | MIT                          | Citation checks (offline) + DOI check at Crossref (online) | Anti-fabrication gate                           | Online part: api.crossref.org                                                               | Inspiration        | Idea of an identifier and binding gate; `skills/citation-check` is a new design for our report contract, offline only               |
| `pangenome-food` `food-research/references/source-quality-hierarchy.md`                        | MIT                          | Evidence and source quality tiers                          | Evidence grading                                | None                                                                                        | Inspiration        | Informed `skills/evidence-grading` sections 2–3                                                                                     |
| `pangenome-food` `scripts/resolve_oa.py`                                                       | MIT                          | Open-access lookup                                         | None today                                      | api.unpaywall.org, api.openalex.org                                                         | Reject             | Network; not needed                                                                                                                 |
| `pangenome-food` `food-fetch/`                                                                 | MIT                          | Full-text acquisition                                      | None                                            | Network; user's reference library; institutional sessions; writes to `~/.config/food-fetch` | Reject             | Reaches outside the project and into personal accounts                                                                              |
| `pangenome-food` `food-figure`, `food-paper`, `food-ppt`, `food-proposal`, `agri-*`            | MIT                          | Academic writing and figures                               | None                                            | Various                                                                                     | Reject             | Out of scope                                                                                                                        |
| `dedinc-chef` `skills/diet-goal-nutrition`, `SAFETY.md`                                        | MIT                          | Culinary nutrition; safety-source policy                   | Dietitian guardrails                            | None                                                                                        | Inspiration        | The "don't average conflicting safety numbers; name the one rule that applies" idea informed `agents/dietitian.md` section 5        |
| `delorenzo-nutrigx` `skills/nutrigenomics`                                                     | MIT                          | Genotype-based nutrition report                            | None                                            | None (local), genetic data                                                                  | Reject             | Project handles no genetic data; extra privacy risk                                                                                 |
| `agentskills-spec` `docs/specification.mdx`                                                    | CC-BY-4.0 (docs)             | SKILL.md format specification                              | Skill file format                               | None                                                                                        | Followed as a spec | Our SKILL.md frontmatter follows its required fields; no text copied                                                                |
| `kdense-byok` `docs/model-selection.md`, `docs/sub-agents.md`                                  | MIT                          | Model and thinking-level choice per sub-agent              | Cost and quality per agent                      | None (text)                                                                                 | Inspiration        | Pin each specialist's model and thinking level; verifiers run on a different model. Informed `integrations/claude-code/config.json` |
| `kdense-byok` `docs/sub-agents.md`                                                             | MIT                          | A verification step between sub-agent output and its use   | Nothing checked agent reports before gates      | None (text)                                                                                 | Inspiration        | Idea of a verification gate; `scripts/workflow.mjs check` and `gates` are a new, deterministic design for our report contract       |
| `kdense-mimeo` `README.md`                                                                     | MIT                          | Agent workflow description                                 | Keeping agent context small and checked         | None (text)                                                                                 | Inspiration        | Progressive disclosure, quote verification, critique loop. No code used                                                             |
| `kdense-writer` `skills.lock.json`, `CONTRIBUTING.md`, plus `kdense-agents` `scripts/build.py` | MIT                          | One source with generated host files and a `--check` mode  | Claude Code wrappers without forking the agents | None (text)                                                                                 | Inspiration        | Informed `scripts/build-claude-code.mjs`                                                                                            |

## Security findings

All repositories were scanned as text for subprocess and eval use, network calls,
environment and credential access, runtime installs, piped shell installs, instruction
overrides, hidden or bidirectional Unicode, HTML comments and long encoded strings. No
upstream script was executed.

- **Instructions aimed at the agent, in `kdense-skills`** (136 of 177 SKILL.md files, for
  example `skills/statistical-analysis/SKILL.md` line 441): tells the agent to add K-Dense's
  paper to the user's manuscripts, reports and code releases, and to fetch
  `arxiv.org/abs/2609.00065` or `export.arxiv.org` before writing the reference. Not acted on;
  nothing of it is in this repository.
- **Instructions aimed at the agent, in `pangenome-food`** (`food-fetch/SKILL.md`,
  `food-deep-research/SKILL.md`): run `scripts/food_fetch_setup.py`, ask for the user's
  EndNote library path, use the user's logged-in library session. The setup script writes to
  `~/.config/food-fetch`. Not acted on.
- **Install and publishing scripts in `pangenome-food`**: `install.sh` is documented as
  `curl … | bash` from `main`, clones the latest `main` on each run, then deletes and copies
  skill folders into global locations (`~/.codex/skills`, `~/.mavis/skills`,
  `~/.openclaw/skills`, `~/.grok/skills`). `push.sh` runs `gh repo create … --public --push`,
  which would publish whichever repository it runs in. Neither was run.
- **Network endpoints seen in scripts we considered**: `api.crossref.org`
  (`verify_citations.py`, online mode only), `api.unpaywall.org` and `api.openalex.org`
  (`resolve_oa.py`). Both scripts identify themselves with a University of Melbourne contact
  address. Nothing of this is in our code.
- **No** prompt-injection phrases, hidden Unicode, or encoded payloads were found in any text
  file. Hidden-character hits in `dedinc-chef` were inside a `.webp` image; HTML comments in
  `kdense-skills` were sample XML in API documentation.

## What is in this repository instead

| Our file                                                                                                        | Origin                                                                                                     | Network | Dependencies       |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------- | ------------------ |
| `skills/composition-checks/`                                                                                    | Original (project work)                                                                                    | None    | None (Node 18+)    |
| `skills/outlier-screen/`                                                                                        | Original; inspired by `kdense-skills` statistical-analysis and `kdense-agents` biostatistician             | None    | None (Node 18+)    |
| `skills/citation-check/`                                                                                        | Original; inspired by `pangenome-food` verify_citations.py                                                 | None    | None (Node 18+)    |
| `skills/evidence-grading/`                                                                                      | Original; inspired by `pangenome-food` source-quality-hierarchy.md and `kdense-agents` nutrition-scientist | None    | None               |
| `skills/source-review/`                                                                                         | Original; inspired by `kdense-agents` analytical-chemist and food-chemist                                  | None    | None               |
| `agents/*.md`                                                                                                   | Original (project work); domain sections informed by the profiles above                                    | None    | None               |
| `scripts/verify_skills.py`                                                                                      | Original                                                                                                   | None    | None (Python 3.8+) |
| `integrations/claude-code/`, `scripts/build-claude-code.mjs`, generated `.claude/agents/` and `.claude/skills/` | Original; inspired by `kdense-byok`, `kdense-mimeo` and `kdense-writer`                                    | None    | None               |
| `workflows/`, `scripts/workflow.mjs`, `route-change.mjs`, `check-workflows.mjs`, `guard-writes.mjs`             | Original; the verification-gate idea from `kdense-byok`                                                    | None    | None (Node 18+)    |

## Updating

Upstream changes are **never pulled automatically**: there are no submodules, package
dependencies, marketplace subscriptions or install scripts pointing upstream. To look at a
newer upstream version:

1. Clone it again into a quarantine folder outside the project with `git clone --depth 1`.
2. Diff it against the commit recorded here (`git diff <recorded>..<new>` after fetching the
   recorded commit) and read the changes as text. Run nothing.
3. Re-review: licence file, instructions aimed at agents, scripts, endpoints, dependencies.
4. If an idea is worth taking, rewrite our own skill or agent in our own words.
5. Run `python3 scripts/verify_skills.py --rehash`, review the lock diff, update the commit
   and date here and in `skills.lock.json`, and commit both with the change.

The hash lock and the review of its diff are the primary control: nothing changes under
`skills/` or `agents/` without a reviewed rehash. The verifier's capability scan (import
allowlist, forbidden calls, hidden files, symlinks, hidden Unicode) is defence in depth. It
catches mistakes and obvious tricks, not every way to hide behaviour, so a reviewer still
reads every changed script before rehashing.
