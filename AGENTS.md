# AGENTS.md

Entry point for AI coding agents (any tool) and new contributors. Read this first, then open
only the context doc the task needs (see the map below). `CLAUDE.md` only imports this file, so
Claude Code reads the same instructions; edit this file, not that one.

## What this project is

`food-ingredients-database` is a TypeScript SDK + CLI (published to npm) that pulls food
and nutrient data from providers (USDA FoodData Central, plus a repo-tracked ingredient
source) into a local, Git-friendly sharded JSON store, and exposes loaders and search over it.

**Direction:** one commercial-safe package with every basic food ingredient and its
nutrients per 100 g (core 8 guaranteed, full panel where sources have it). It is seeded from
permissive sources (USDA FDC Foundation and SR Legacy, UK CoFID) and then curated in this repo as
the source of truth. Apps filter it by group, tags and nutrient ranges. Shipping: a curated
core bundled in the JS plus the full dataset as a SQLite file in the same package. Products and
recipes are separate areas, added later. Every value traceable to a source, missing values never
disguised as zero: the same rules make it usable as **training data**
([docs/context/training-dataset-roadmap.md](docs/context/training-dataset-roadmap.md)).

## Context map

| Read this                                                                                    | When you are…                                                          |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [docs/context/architecture.md](docs/context/architecture.md)                                 | changing sync, adapters, providers, CLI, build, exports; target design |
| [docs/context/data-model.md](docs/context/data-model.md)                                     | touching records, ids, nutrients, shards or the ingredient source      |
| [docs/context/ingredient-nutrients-mapping.md](docs/context/ingredient-nutrients-mapping.md) | mapping nutrients to app fields, scaling per 100 g, unit conversion    |
| [docs/context/training-dataset-roadmap.md](docs/context/training-dataset-roadmap.md)         | adding data, sources, quality checks or exports for training           |
| [docs/context/known-issues.md](docs/context/known-issues.md)                                 | before fixing a bug or building on top of an existing behaviour        |

Each main folder also has its own `AGENTS.md` with what lives there, its rules and how to extend
it. **Before changing files in a folder, read its `AGENTS.md`** (and the ones in the folders above
it); some tools load them automatically, others don't:
[src/](src/AGENTS.md), [src/sync/](src/sync/AGENTS.md), [src/providers/](src/providers/AGENTS.md),
[src/local/](src/local/AGENTS.md), [src/cli/](src/cli/AGENTS.md), [src/bin/](src/bin/AGENTS.md),
[database/](database/AGENTS.md), [scripts/](scripts/AGENTS.md), [tests/](tests/AGENTS.md).
When you change how a folder works, update its file in the same commit. Keep the root file for
what applies everywhere, and the folder files for local detail. Name new ones `AGENTS.md`, not
after a specific tool.

`.ai-context/USAGE.md` and `.context/` are older notes (Oct 2025). Parts are stale (for
example "Abalone is the only seed" and "`BUILD_MINIFY=false` skips terser"); where they
disagree with `docs/context/`, `docs/context/` wins.

## Commands

```bash
npm test                      # Vitest (39 tests, MSW mocks the FDC API; no key needed)
npm run typecheck             # tsc --noEmit
npm run lint                  # ESLint over ts/js/json/md
npm run build                 # regenerates src/local/bundledShards.ts, then Rollup
npm run check:bundle          # bundle under 800 KB, and no API key in dist/
npm run sync:foods -- --provider additional-ingredients --throttleMs 0   # re-import tracked source
npm run validate:meal-coverage -- --meals <meals.json> --ingredients <ingredients.json>
```

A real FDC sync needs `FDC_API_KEY` in `.env` (gitignored) or the environment. Don't rely on
`API_KEY`: it's only a fallback, and an unrelated `API_KEY` in the shell wins over `.env`. Git hooks (Husky, installed by `npm install` through the `prepare` script):

- **pre-commit**: lint-staged on staged files (prettier, eslint --fix, `vitest related`) and
  `npm run typecheck`.
- **pre-push**: the full CI set on the whole repo (`lint`, `typecheck`, `test`, `build`,
  `check:bundle`), plus a check that `src/local/bundledShards.ts` matches `database/fdc`. Takes
  about a minute. Don't skip it with `--no-verify` unless you'll fix CI right after.

## Rules that are easy to get wrong

- **Never hand-edit `database/fdc/`.** Change `database/sources/*.json` (or a provider),
  then import through the sync flow so `index.json`, shards and `sync-state.json` stay consistent.
- **`src/local/bundledShards.ts` is generated** by `scripts/generate-bundled-shards.mjs`
  during `npm run build`. Commit it after a re-import, never edit it by hand.
- **`src/api/` is generated** by Orval from `src/schema/fdc.schema.yml` (`npm run generate:api`).
  Treat those types as external DTOs; the domain model is `FoodRecord` in `src/sync/ports.ts`.
- **The FDC key is read at runtime only.** `src/customFetch.ts` reads it per request and sends
  it as an `X-Api-Key` header, never in the URL; the CLI and the direct `syncFoods` entry load `.env` via `src/env.ts`. Never
  inline env values in `rollup.config.mjs`, and never log request URLs (they carry the key).
  `npm run check:bundle` fails if a bundle contains the key.
- **Library modules never run anything on import.** Executable entries live in `src/bin/`
  (`cli.ts` for the `food-ingredients` bin, `syncFoods.ts` for `dist/syncFoods.esm.js`). A
  "run if executed directly" check inside a library module fires for every bundle that includes
  it, because bundled modules share one `import.meta.url`.
- **Unknown is `null`, never `0`.** Nutrient amounts are `number | null`. Don't add defaults
  that turn a missing value into a number. The Abalone record predates this, so its zeros may
  still mean "unknown".
- **Ids are `<provider>:<externalId>`** (`fdc:2706337`, `additional-ingredients:ing_apple`).
  Meal fixtures and apps may still use bare tracked ids (`ing_apple`): resolve them with
  `toAdditionalIngredientFoodId` or `findFoodById`.
- **All shards are bundled into the JS.** The bundle is ~100 KB today, but a large import grows
  it; the 800 KB `check:bundle` cap still applies.
- New public exports go through `src/index.ts`; public API changes need a Conventional
  Commit (semantic-release derives the version and CHANGELOG).
- Keep the package database-agnostic: new persistence goes behind `LocalDatabaseAdapter`,
  new sources behind `DataSourceAdapter` + a `FoodProvider` in the registry.

## Testing approach

Outside-in with Vitest + MSW: start from the public function or CLI command, use temp dirs
via `baseDir`/`--dataDir`, never the real `database/fdc` for write tests.
`tests/local/mealCoverageDatabase.test.ts` is the end-to-end proof that the committed
database reproduces 31 meals' nutrition within tolerance; keep it green after any data change.
