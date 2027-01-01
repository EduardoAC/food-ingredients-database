# Data model

What a food looks like at each stage, and what is lost between stages. Nutrient numbers,
units and app-side scaling rules are in [ingredient-nutrients-mapping.md](./ingredient-nutrients-mapping.md).

## Stages

```text
provider payload ──map──► FoodRecord (in memory) ──toStoredFood──► StoredFoodItem (shard JSON)
                                                                       │ normalizeFood
                                                                       ▼
                                                                 LocalFoodItem (read API)
```

### `FoodRecord` (src/sync/ports.ts)

| Field             | Notes                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| `id`              | Canonical id `<provider>:<externalId>`: `fdc:<fdcId>`, `additional-ingredients:<source id>`.       |
| `externalId`      | Provider's own id (`fdcId` as string, or the source id).                                           |
| `provider`        | `fdc` or `additional-ingredients`.                                                                 |
| `name`            | FDC `description`; source `name` (falls back to id).                                               |
| `dataType`        | FDC data type (`Foundation`, `SR Legacy`, `Survey (FNDDS)`, `Branded`) or `Additional ingredient`. |
| `brandOwner`      | FDC branded foods only.                                                                            |
| `foodCode`        | FNDDS food code.                                                                                   |
| `publicationDate` | FDC publication date; source `updatedAt` date part.                                                |
| `lastUpdated`     | Source `updatedAt`.                                                                                |
| `createdAt`       | Tracked source `createdAt`.                                                                        |
| `isCustom`        | Tracked source `isCustom`.                                                                         |
| `provenance`      | Tracked source `meta.source` (where the values came from).                                         |
| `nutrients[]`     | `{ id, number?, name, unitName, value }`; `value` is `number \| null` (`null` = unknown).          |
| `tags[]`          | Tracked source only: `category:<x>`, `allergen:<x>`.                                               |

### `StoredFoodItem` (shards; also `LocalFoodItem`)

```json
{
  "id": "fdc:2706337",
  "provider": "fdc",
  "externalId": "2706337",
  "description": "Abalone",
  "dataType": "Survey (FNDDS)",
  "publicationDate": "2024-10-31",
  "foodCode": "26301110",
  "tags": [],
  "foodNutrients": [
    { "number": "203", "name": "Protein", "amount": 21.2, "unitName": "G" }
  ]
}
```

Renames on write: `name` → `description`, `nutrients[].value` → `foodNutrients[].amount`,
nutrient `id` collapses into `number` (falls back to the name when FDC gave no number).
`brandOwner`, `lastUpdated`, `createdAt`, `isCustom` and `provenance` are stored as they are.
Stores written before ids were namespaced migrate bare tracked ids on read (`src/sync/foodIds.ts`).

## Defaults that hide missing data

| Where                                | Missing input    | Stored as                |
| ------------------------------------ | ---------------- | ------------------------ |
| `fdcAdapter.ts` `mapNutrient`        | `amount`         | `null` (unknown)         |
| `fdcAdapter.ts` `mapNutrient`        | `unitName`       | `"unit"`                 |
| `fdcAdapter.ts` `mapNutrient`        | `number`, `name` | id `name` or `"unknown"` |
| `fdcAdapter.ts` `mapFood`            | `description`    | `"Unknown food"`         |
| `foodsRepository.ts` `normalizeFood` | legacy rows      | same defaults on read    |

Nutrients FDC does not report are absent from `foodNutrients[]`; a nutrient listed without an
amount is stored with `amount: null`. Data imported before this change (the Abalone record) may
still hold `0` for unknowns.

## Storage layout (`database/fdc/`)

- `index.json`: `{ shards: [{ shard: "0000.json", size }], lastUpdated }`.
- `shards/NNNN.json`: up to 500 `StoredFoodItem`s, globally sorted by `description` then `id`.
  Shard membership is positional, so inserting one food shifts every later shard.
- `sync-state.json`: `{ [provider]: { provider, cursor?, lastExternalId?, totalImported, lastSyncedAt } }`.

Current content: 47 foods in one shard. 1 from FDC (Abalone, 65 nutrients), 46 from
the tracked source (8 nutrients each). 70 of 433 stored amounts are `0`, most of them explicit
zeros in the tracked source.

## Tracked ingredient source (`database/sources/additional-ingredients.json`)

```json
{
  "meta": {
    "generatedAt": "…",
    "source": "Normalised from all_meals_from_chat.json",
    "count": 46,
    "units": { "nutritionBasis": "per100g" }
  },
  "ingredients": [
    {
      "id": "ing_almond_milk",
      "name": "Almond milk, unsweetened",
      "category": "dairy-alternative",
      "caloriesPer100g": 15,
      "proteinPer100g": 0.5,
      "carbsPer100g": 0.3,
      "fatPer100g": 1.2,
      "fiberPer100g": 0.2,
      "sugarPer100g": 0.2,
      "saturatedFatPer100g": 0.1,
      "sodiumPer100g": 60,
      "vitamins": {},
      "minerals": {},
      "allergens": ["nuts"],
      "isCustom": false,
      "createdAt": "…",
      "updatedAt": "…"
    }
  ]
}
```

- Validation (`validateAdditionalIngredientSourceDocument`): object with an `ingredients` array,
  non-empty unique `id`, all 8 nutrient fields finite numbers, then plausibility checks (ranges,
  macro sum, sub-components, energy against macros) and non-empty micronutrients as errors.
  Issues have a `severity`; only errors fail the import. `category` values are not checked yet.
- Mapping: `calories→208 KCAL`, `protein→203 G`, `carbs→205 G`, `fat→204 G`, `fiber→291 G`,
  `sugar→269 G`, `saturatedFat→606 G`, `sodium→307 MG`.
- `createdAt`, `isCustom` and `meta.source` (as `provenance`) are imported. `vitamins` and
  `minerals` are not; validation rejects them when non-empty so nothing is dropped silently.
- Provenance: values were normalised from a chat-derived meal file, and the paired meals are
  flagged `isEstimated: true`. Treat them as estimates, not reference data.
- Carbohydrate convention: nutrient 205 is USDA "carbohydrate by difference" (includes fibre).
  UK/EU labels report available carbohydrate (excludes fibre). Source rows don't record which
  one they used.

## Meal fixture (`tests/fixtures/meal-coverage/meals.json`)

31 meals: `{ id, name, slot, servings, nutrition{kcal…saltG}, ingredients[{ingredientId, amountG}], isEstimated }`.
`ingredientId` is the bare source id; `toAdditionalIngredientFoodId(ingredientId)` gives `food.id`. Used as a proof that the database reproduces
meal totals (`tests/local/mealCoverageDatabase.test.ts`); it is the closest thing the repo
has to a labelled evaluation set.

## Untracked-by-the-pipeline files

These are committed and shipped in the npm tarball but nothing in `src/` reads them:

- `database/fruits-vegetables-list.json`: a list of plain produce names (strings only).
- `database/fruits-vegatables-list-simplified.json` (sic): a shorter list of common produce names.
- `example1.json`: a FooDB-style content row (one nutrient for one food part, with min/max/unit and citation).
- `example2.json`: a FooDB-style food row (scientific name, food group/subgroup, taxonomy ids).
- `example3.json`: a raw FDC SR Legacy food payload (full nutrient detail with derivation codes).

They are useful seeds: the name lists as a coverage target, the FooDB rows as a model for
taxonomy and per-value ranges, and the FDC payload as a fixture for a richer FDC mapper.
