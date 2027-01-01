# database/

Data the package ships and the tests rely on. Shapes are in `docs/context/data-model.md`.

- `fdc/` is the **generated canonical store**: `index.json`, `shards/NNNN.json` (up to 500 foods
  each, sorted by description then id) and `sync-state.json` (per-provider watermark, cursor,
  totals). Despite the name it holds every provider's foods.
- `sources/additional-ingredients.json` is the **hand-maintained source**: 46 meal-linked
  ingredients with 8 per-100 g nutrients. Values are estimates normalised from a chat-derived
  meal file; treat them as such.
- `fruits-vegetables-list.json`, `fruits-vegatables-list-simplified.json` (sic): plain name lists
  that nothing reads yet; candidates for a coverage target.

## Rules

- **Never hand-edit `fdc/`.** Edit `sources/` or run a provider, then import:
  `npm run sync:foods -- --provider additional-ingredients --throttleMs 0`. Afterwards run
  `npm run build` so `src/local/bundledShards.ts` is regenerated, and commit both.
- **Never put files in `fdc/shards/`.** The store deletes any file there that isn't a current
  shard on the next write.
- Editing the source: keep ids unique and stable (meals reference them; the store prefixes them
  as `additional-ingredients:<id>`). All 8 nutrient fields must be finite numbers per 100 g.
  Validation also rejects implausible values (negatives, more than 100 g, sugar above carbs,
  saturated fat above fat, energy far from the macros) and non-empty `vitamins`/`minerals`,
  which the importer can't read yet. Then run
  `npm run validate:meal-coverage -- --meals tests/fixtures/meal-coverage/meals.json --ingredients database/sources/additional-ingredients.json`.
- Removing an ingredient from the source does not remove it from `fdc/` (known-issues #9).
- Size: every shard is bundled into the JS (#4). A large FDC import will exceed the 800 KB
  `check:bundle` budget; decouple the data from the bundle first (roadmap Phase 2).
- After any data change, `tests/local/mealCoverageDatabase.test.ts` must still pass.
