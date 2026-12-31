# Training dataset roadmap

Goal: a robust ingredient database that can be used as training (and evaluation) data.
This doc defines what "robust" means here, measures the current gap, and sets the order of work.
Issue numbers (#n) refer to [known-issues.md](./known-issues.md).

## Working assumption about "training"

The consumer is a model that learns from ingredient records: for example nutrient estimation
from an ingredient name, meal-level nutrition from an ingredient list, or an LLM fine-tuned or
grounded on ingredient facts. The requirements below hold for all of these. If the target task
narrows (for example only the 8 core nutrients), Phase 3 can be trimmed.

## What training-grade means

| Requirement                      | Why it matters for training                                                                | Today                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Missing ≠ zero                   | A model learns false zeros as facts.                                                       | Missing FDC amounts stored as `0` (#6).                                       |
| Per-value provenance             | Lets you filter, weight or audit by source and method.                                     | Only `provider` per food; FDC derivation codes and source notes dropped (#7). |
| Explicit conventions             | Carbs by difference vs available carbs, energy method, basis (raw/cooked, edible portion). | Not recorded; tracked source mixes conventions silently.                      |
| Licence per record               | Mixed licences decide what can be trained on and redistributed.                            | Not recorded.                                                                 |
| Stable, namespaced ids           | Joins, dedup and split assignment must survive re-imports.                                 | Mixed scheme (#10); no tombstones (#9).                                       |
| Entity resolution                | The same food from several sources must link, or splits leak.                              | None.                                                                         |
| Validation beyond shape          | Garbage rows poison training silently.                                                     | Shape-only (#11).                                                             |
| Deterministic, versioned exports | Reproducible experiments need a frozen, checksummed dataset version.                       | No export; the npm bundle is the only artifact.                               |
| Scale                            | Thousands to hundreds of thousands of foods.                                               | Full rewrite per batch (#12); bundle at budget (#4).                          |
| Evaluation set                   | Measure models against known answers.                                                      | 31 estimated meals in a test fixture.                                         |

Current size: 47 foods (1 FDC, 46 tracked), 8 core nutrients for 46 of them.

## Source candidates

| Source                         | Licence (verify before ingesting) | Fit                                                                |
| ------------------------------ | --------------------------------- | ------------------------------------------------------------------ |
| USDA FDC Foundation, SR Legacy | Public domain (CC0)               | Best base: analytical values, derivation codes, portions.          |
| USDA FDC Survey (FNDDS)        | Public domain (CC0)               | Mixed dishes as eaten; good for meal-level tasks.                  |
| USDA FDC Branded               | Public domain (CC0)               | Label data, large and noisy; keep separate or exclude.             |
| UK CoFID (McCance & Widdowson) | Open Government Licence           | UK foods; available-carbohydrate convention.                       |
| Open Food Facts                | ODbL (share-alike)                | Products and ingredients lists; licence constrains redistribution. |
| FooDB (`example1/2.json`)      | CC BY-NC                          | Compounds and taxonomy; non-commercial only.                       |
| Tracked source (chat-derived)  | Own                               | Estimates; keep, but flag as `estimated` and never as reference.   |

Prefer FDC bulk downloads (full JSON/CSV per data type) over paging the REST list endpoint:
they include full nutrient detail, are versioned by release date, and have no 100,000-result cap (#8).

## Target model (proposal)

Separate the canonical ingredient from what each source says about it.

```text
Ingredient            canonical entity: id (ing:<slug>), name, synonyms[], category, taxonomy
  └─ Observation      one source's record: id (<provider>:<externalId>), provider, sourceVersion,
                      licence, basis (per 100 g edible, raw|cooked), retrievedAt, url
       └─ NutrientValue  nutrientNumber, value | null, unit (canonical), method/derivation,
                         min?, max?, n?, flags[] (estimated | imputed | label | analytical)
```

- `value: null` for unknown; never default to `0`.
- Units normalised to one canonical unit per nutrient at import; keep the original unit too.
- Conventions as fields, not assumptions: `carbohydrateMethod: by_difference | available`,
  `energyMethod`.
- Ingredient ↔ observation links carry a match method and confidence (exact id, curated, fuzzy).

`FoodRecord` can grow toward this without breaking consumers: add optional fields first,
switch readers, then deprecate the old shape in a major release.

## Quality gates (run on every import, fail the build on errors)

- Schema: required fields, types, namespaced unique ids.
- Ranges: no negatives; each macro and water ≤ 100 g per 100 g; protein + fat + carbs + water + ash ≤ ~105.
- Sub-components: sugars ≤ carbs, saturated ≤ total fat, fibre ≤ carbs when carbs are by difference.
- Energy: compare stated kcal to 4·protein + 4·carbs + 9·fat (+ 7·alcohol, adjust for fibre);
  warn above ~15 %, error above ~35 %.
- Duplicates: normalised-name and nutrient-vector near-duplicates across providers.
- Coverage report: per-nutrient fill rate, per-category counts, share of estimated values.
- Regression: the meal reproduction test (`tests/local/mealCoverageDatabase.test.ts`) and a
  frozen sample of reference foods with known values.

## Export (the training artifact)

- `exports/<version>/` with JSONL (or Parquet) for ingredients, observations and nutrient values,
  a `manifest.json` (source versions, counts, checksums, licence summary) and a datasheet
  (what's in it, known biases, intended use).
- Deterministic: sorted by id, stable float formatting, same input gives byte-identical output.
- Leakage-safe splits: assign train/validation/test by canonical ingredient id (hash-based), so all
  observations of one ingredient land in the same split.
- Publish exports as release assets or a dataset repo, not inside the npm bundle.

## Phases

1. **Make the base safe** (small, do first). Fix #1 (key in bundle), #6 (null instead of 0, with a
   migration of existing zeros to "unknown" where the source had no amount), #10 (namespace ids
   with a compatibility lookup), #7 (persist dropped fields). Add range and sub-component checks
   to source validation (#11).
2. **Decouple data from the package.** Stop bundling every shard (#4): ship a small seed in the
   package and load the full dataset from disk or a download. Move test-only exports out of
   `src/index.ts` (#3). Add a `files` allowlist and fix `main`/`exports` (#2).
3. **Rich schema and provenance.** Introduce observations and nutrient-level provenance as above.
   Write an FDC bulk importer for Foundation and SR Legacy using `example3.json` as the first
   fixture; keep the REST adapter (now sorted by `fdcId`, capped at 100,000 results per listing) for
   incremental top-ups.
4. **Scale the store.** Key shards by id range or hash, not by sorted position (#12), or move the
   canonical store to SQLite / DuckDB and keep JSON shards as a generated, diff-friendly view.
   Add an id index for reads (#13). Add tombstones so removals propagate (#9).
5. **Entity resolution and coverage.** Canonical ingredient table seeded from
   `database/fruits-vegetables-list.json` and FDC Foundation names; link observations; report coverage.
6. **Versioned exports and eval sets.** Export pipeline, datasheet, splits; grow the meal fixture
   into a labelled evaluation set with non-estimated meals.

## Decisions to make before Phase 3

- The model task(s) the dataset serves, which sets the required nutrient set.
- Commercial use or not: it decides whether FooDB (non-commercial) and Open Food Facts
  (share-alike) can go in the same export.
- Whether Branded label data belongs in the training set or a separate one.
- Canonical store technology (JSON shards vs SQLite/DuckDB).
