# src/sync/

The core: domain types, the sync loop, and the adapters on both sides of it.

- `ports.ts`: `FoodRecord`, `NutrientRecord`, `SyncState`, and the two ports
  `DataSourceAdapter` (`fetchBatch`) and `LocalDatabaseAdapter` (`init`, `upsertFoods`,
  `readSyncState`, `writeSyncState`). Changing these changes the public API.
- `services/foodSyncService.ts`: `runFoodSync` loops fetch → upsert → write state until a batch
  says `hasMore: false` or has no cursor. State is written after every batch, so runs resume.
- `adapters/fdc/`: USDA FDC `/foods/list` adapter.
- `adapters/additionalIngredients/` + `additionalIngredientsSource.ts`: imports
  `database/sources/additional-ingredients.json` (validation, nutrient mapping, content hash).
- `adapters/jsonShardedDatabaseAdapter.ts`: the default store (`database/fdc`).
- `adapters/jsonDatabaseAdapter.ts`: old single-file store; exported, unused.

## FDC adapter invariants (don't break these)

- Requests must stay sorted (`sortBy=fdcId&sortOrder=asc`). The `lastExternalId` watermark
  drops every id at or below it, which is only safe in ascending order; `FdcOrderingError`
  guards it.
- The API rejects `pageSize × pageNumber > 100,000` (`FDC_LIST_RESULT_LIMIT`). Fail with
  `FdcPagingLimitError`; never stop silently, which would look like a complete sync.
- Default data types are Foundation, SR Legacy and Survey (FNDDS). The watermark is shared
  across data types, so adding a type needs the `fdc` state reset.
- Non-200 or non-list responses throw `FdcRequestError`; don't map error bodies as foods.

## Data rules

- Missing values: `mapNutrient` still turns an absent amount into `0` (known-issues #6). New code
  must not add more defaults like this; prefer leaving a nutrient out, or `null` once the model
  supports it.
- Ids: FDC records are `fdc:<fdcId>`. Tracked-source ids aren't namespaced yet (#10); don't add a
  third scheme.
- `toStoredFood` drops `brandOwner` and `lastUpdated` (#7). When you add a field to `FoodRecord`,
  persist it in `toStoredFood` and read it in `local/foodsRepository.ts`.
- Upsert is last-write-wins by `id` and never deletes (#9). It rewrites every shard per batch
  (#12), so keep batch counts low for large imports.

## Adding a data source

1. `adapters/<provider>/<provider>Adapter.ts` implementing `DataSourceAdapter`; map to
   `FoodRecord` with an id of `<provider>:<externalId>`.
2. Export it from `index.ts` here, register a `FoodProvider` (see `../providers/AGENTS.md`).
3. Add an import test under `tests/sync/` with MSW handlers or a fixture file; cover paging,
   resume (`lastExternalId`/cursor) and error responses.
