# Known issues

Verified against the code on 2026-12-31 (v1.1.0). Each item names where it lives so it can
be fixed or tested. When an item is fixed, mark it **Fixed** and keep its number: the roadmap cites them.

## Security and packaging

1. **Fixed (Dec 2026): API key baked into local builds.** `rollup.config.mjs` used to inline
   `process.env.API_KEY` from `.env` into every bundle, and `src/customFetch.ts` logged the full
   request URL with the key. The key is now read per request, the logging is gone, and
   `scripts/check-dist-secrets.mjs` (run by `npm run check:bundle`) fails the build if a bundle
   contains the key or stops reading it at runtime. Bundles built locally before the fix still
   contain the key.
2. **No `files` allowlist in `package.json`.** The tarball ships 159 files: workflows,
   `.ai-context/`, configs, example JSON, scripts. `main` points to `index.js` at the root, which
   doesn't exist (the CJS bundle is `dist/index.js`), and there is no `exports` or `types` field.
3. **Test tooling is a runtime dependency.** `msw` and `@faker-js/faker` are in `dependencies`,
   and `src/index.ts` re-exports `src/api/fdc/fdc.msw.ts`, so they're bundled and pulled into
   consumers.
4. **Bundle is near its budget.** `dist/index.esm.js` is 778 KB against an 800 KB limit, with
   47 foods. Bundled shards plus msw/faker account for most of it; the next data import will
   fail `check:bundle`.
5. **Terser always runs.** `createSharedPlugins()` includes a bare `terser()` before the
   conditional one, so `BUILD_MINIFY=false` (recommended in `.ai-context/USAGE.md`) does not
   disable minification.

## Data integrity

6. **Missing amounts become `0`.** `mapNutrient` in `src/sync/adapters/fdc/fdcAdapter.ts`
   stores `amount ?? 0` and `unitName ?? 'unit'`. Downstream code cannot tell measured zero from
   unknown.
7. **Fields dropped on write.** `toStoredFood` in `jsonShardedDatabaseAdapter.ts` doesn't
   persist `brandOwner` or `lastUpdated`; the source importer drops `vitamins`, `minerals`,
   `isCustom` and provenance (`meta.source`).
8. **FDC sync may skip foods.** `fdcAdapter.ts` requests `/foods/list` without `sortBy` or
   `dataType`, then discards ids `<=` the stored `lastExternalId`. If the API's default order is
   not ascending `fdcId`, a resumed or repeat run drops foods. It also pulls every data type,
   including Branded (hundreds of thousands of rows), and uses the abridged nutrient list only.
9. **No deletes.** Upsert never removes records, so an ingredient removed from the tracked source
   remains in `database/fdc/`.
10. **Inconsistent id scheme.** FDC ids are namespaced (`fdc:2706337`); tracked-source ids are
    not (`ing_apple`), although docs describe ids as `<provider>:<externalId>`. Two providers can
    collide on the same raw id.
11. **Source validation is shape-only.** Nothing checks ranges (negative or >100 g per 100 g),
    sub-component limits (sugar ≤ carbs, saturated fat ≤ fat), energy vs macros, names or
    categories.

## Scale

12. **Every upsert rewrites the whole store.** `upsertFoods` reads all shards, merges, re-sorts
    by description and rewrites every shard per batch. A full sync is O(N²) in I/O, and because
    shard membership is positional, adding one food changes most shard files in Git.
13. **Reads reload everything.** Each `findFoodById` / `searchLocalFoods` call parses all shards;
    search is a linear substring scan with no index.

## Housekeeping

14. `.context/` is in `.gitignore` but its three files are tracked, and its README says "Do not commit".
15. `database/fruits-vegatables-list-simplified.json` filename typo; neither produce list is used.
16. `jsonDatabaseAdapter.ts` (single-file store) is exported but unused.
17. `orval.config.ts` targets `src/api/fdc-client.ts`, but the generated client lives at
    `src/api/fdc/fdc.ts` (tags-split). Regenerate carefully and diff before committing.

## Runtime

18. **Every CLI command also runs a full sync.** The CLI bundle includes `src/syncFoods.ts`, whose
    `isExecutedDirectly()` check compares against `process.argv[1]`, which is the CLI file itself.
    So `node dist/cli/index.js search …` (or `sync status`) also starts `syncFoods()` against
    `./database/fdc` and the live FDC API. Fix: move the direct-run block into a separate entry file.
19. **FDC requests currently fail.** Live `/foods/list` calls return a body that is not an array
    (`t.map is not a function` in `fdcAdapter.ts`), most likely an auth error: `customFetch.ts`
    sends the key as `API_KEY`, while api.data.gov documents `api_key`. Not yet confirmed.
