# Architecture

Snapshot of how the code is put together (v1.1.0, Dec 2026). For record shapes see
[data-model.md](./data-model.md); for defects see [known-issues.md](./known-issues.md).

## Shape

Ports and adapters. One sync loop moves `FoodRecord`s from a data source into a local
database; read helpers load what was persisted.

```text
             ┌─────────────────────── providers/ ────────────────────────┐
             │ ProviderRegistry ── fdcProvider ── additionalIngredients… │
             └───────────────┬───────────────────────────────────────────┘
                             │ createAdapter(options)
                             ▼
 FDC REST API ──► FdcDataSourceAdapter ─┐
 (Orval client)                         │  DataSourceAdapter.fetchBatch()
 database/sources/ ──► AdditionalIngre- ┤        returns FoodRecord[]
 additional-ingredients.json  dientsAdap│
                                        ▼
                        runFoodSync()  (sync/services/foodSyncService.ts)
                                        │  LocalDatabaseAdapter.upsertFoods()
                                        ▼                 .read/writeSyncState()
                     JsonShardedDatabaseAdapter ──► database/fdc/{index.json,
                                                      shards/NNNN.json, sync-state.json}
                                        │
              build: generate-bundled-shards.mjs ──► src/local/bundledShards.ts
                                        ▼
       local/foodsRepository.ts: loadLocalFoods · findFoodById · searchLocalFoods
                                        ▲
                          cli/ (Stricli): sync init|run|status, search
```

## Modules

| Path                                              | Role                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/sync/ports.ts`                               | Domain types (`FoodRecord`, `NutrientRecord`, `SyncState`) and the two ports: `DataSourceAdapter`, `LocalDatabaseAdapter`.                                                                                                                                                                                      |
| `src/sync/services/foodSyncService.ts`            | `runFoodSync`: read state → fetch batch → upsert → write state, loop while `hasMore && cursor`. Optional throttle between pages.                                                                                                                                                                                |
| `src/sync/adapters/fdc/fdcAdapter.ts`             | Calls `GET /v1/foods/list` page by page in ascending `fdcId` order for the configured `dataTypes` (default Foundation, SR Legacy, Survey (FNDDS)), maps `AbridgedFoodItem` → `FoodRecord`, filters out ids `<=` the stored `lastExternalId`. `pageLimit` caps pages; the API caps a listing at 100,000 results. |
| `src/sync/additionalIngredientsSource.ts`         | Reads and validates `database/sources/additional-ingredients.json`, maps its 8 per-100 g fields to FDC nutrient numbers, hashes the document (SHA-256).                                                                                                                                                         |
| `src/sync/adapters/additionalIngredients/`        | One-batch adapter: if the source hash equals `lastExternalId`, returns nothing; otherwise returns every ingredient.                                                                                                                                                                                             |
| `src/sync/adapters/jsonShardedDatabaseAdapter.ts` | Default store. `upsertFoods` loads **all** foods, merges by `id`, sorts by description then id, rewrites every shard (500 per file) and deletes surplus shard files.                                                                                                                                            |
| `src/sync/adapters/jsonDatabaseAdapter.ts`        | Older single-file store (`database/foods.json`). Still exported; unused by the CLI.                                                                                                                                                                                                                             |
| `src/providers/`                                  | `FoodProvider` = `{ id, label, createAdapter }`. `createDefaultProviderRegistry()` registers `fdc` then `additional-ingredients`; `syncFoods()` runs them in that order unless `providerId`/`dataSource` is given.                                                                                              |
| `src/syncFoods.ts`                                | Public sync entry point: wires registry + sharded adapter, defaults `pageSize 200`, `throttleMs 1500`. Has no side effects on import; `src/bin/syncFoods.ts` is the runnable entry.                                                                                                                             |
| `src/local/foodsRepository.ts`                    | Read API. Without `baseDir`, uses `./database/fdc` if present, else the bundled snapshot. With `baseDir`, reads only that directory (no fallback). Every call reloads all shards; search is a linear substring scan.                                                                                            |
| `src/local/bundledShards.ts`                      | Generated. Imports every shard JSON so the package works with no files on disk.                                                                                                                                                                                                                                 |
| `src/cli/`                                        | Stricli app `food-ingredients`: `sync init`, `sync run`, `sync status`, `search`. All take `--dataDir`.                                                                                                                                                                                                         |
| `src/api/`, `src/schema/fdc.schema.yml`           | Orval-generated FDC client, models and MSW/faker mocks. Requests go through `src/customFetch.ts`, which sends the key as an `X-Api-Key` header.                                                                                                                                                                 |
| `scripts/validate-meal-ingredient-coverage.mjs`   | Contributor tool: validates a meals file against an ingredient source (ids resolve, per-100 g numbers present, recomputed meal nutrition within 0.5 of stated). Loads TS via jiti.                                                                                                                              |

## Sync semantics

- **State** lives per provider in `sync-state.json`: `cursor.page`, `lastExternalId`,
  `totalImported`, `lastSyncedAt`. It is written after every batch, so an interrupted run resumes.
- **Incrementality** differs by provider. FDC uses "highest fdcId seen" as a watermark,
  which is safe because pages are requested sorted by `fdcId` (the adapter stops if a page isn't).
  The watermark is shared across data types: reset the `fdc` state before adding a data type. The tracked source uses a content hash:
  any edit re-imports all of it.
- **Upsert is last-write-wins by `id`.** There are no deletes: an ingredient removed from the
  source stays in the shards until removed by hand or by a rebuild from empty.
- `totalImported` counts records written, including overwrites, not distinct foods.

## Build and release

- `npm run build` = `generate-bundled-shards.mjs` + Rollup, four configs: library
  (`dist/index.{esm.js,es.js,cjs}` from `src/index.ts`), `dist/syncFoods.esm.js` from `src/bin/syncFoods.ts`,
  and the CLI (`dist/cli/index.js`, shebang) from `src/bin/cli.ts`.
  Env values are not inlined: the key is read at runtime (`src/customFetch.ts`), and
  `scripts/check-dist-secrets.mjs` (part of `check:bundle`) fails if a bundle contains it.
  Node-resolve bundles dependencies; `msw` and `@faker-js/faker` are devDependencies and are not
  reachable from `src/index.ts`. A fourth config bundles the type declarations into
  `dist/index.d.ts` (`rollup-plugin-dts`). The library's CJS build is `dist/index.cjs`.
- CI (`ci.yml`): lint → test:coverage → build → check:bundle. Release (`release.yml`) repeats
  that and runs semantic-release on `main` with npm trusted publishing (OIDC).
- Node version comes from `.nvmrc` (v24.12.0).

## Extension points

- **New source** → implement `DataSourceAdapter` under `src/sync/adapters/<provider>/`, add a
  `FoodProvider` in `src/providers/`, register it in `createDefaultProviderRegistry()`, export it
  from the barrels, add an MSW-backed or fixture-backed import test like
  `tests/sync/additionalIngredientsImport.test.ts`.
- **New store** → implement `LocalDatabaseAdapter` and pass it as `database` to `syncFoods()`.
  The read API (`foodsRepository.ts`) is hard-wired to the shard layout, so a new store also
  needs its own reader.
