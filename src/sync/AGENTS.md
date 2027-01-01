# src/sync/

The core: domain types, the sync loop, and the adapters on both sides of it.

- `foodIds.ts`: canonical id helpers (`toFoodId`, legacy bare-id migration and lookup).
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

- Missing values: an absent amount is `null` (`NutrientRecord.value: number | null`). Never
  default it to `0`; leave a nutrient out when the source doesn't list it.
- Ids: every record is `<provider>:<externalId>`; build them with `toFoodId`. Tracked-source
  ids used to be bare, and `foodIds.ts` keeps old stores and lookups working.
- When you add a field to `FoodRecord`, persist it in `toStoredFood`, add it to `StoredFoodItem`,
  and read it in `local/foodsRepository.ts`.
- When the tracked-source mapping changes, bump `ADDITIONAL_INGREDIENTS_MAPPING_VERSION` so the
  next sync re-imports every ingredient.
- Source validation issues carry `severity`: `error` drops the ingredient and fails the import,
  `warning` is only reported.
- Upsert is last-write-wins by `id` and never deletes (#9). It rewrites every shard per batch
  (#12), so keep batch counts low for large imports.

## Adding a data source

1. `adapters/<provider>/<provider>Adapter.ts` implementing `DataSourceAdapter`; map to
   `FoodRecord` with an id of `<provider>:<externalId>`.
2. Export it from `index.ts` here, register a `FoodProvider` (see `../providers/AGENTS.md`).
3. Add an import test under `tests/sync/` with MSW handlers or a fixture file; cover paging,
   resume (`lastExternalId`/cursor) and error responses.
