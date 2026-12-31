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
8. **Fixed (Dec 2026): FDC sync skipped foods.** The adapter requested `/foods/list` in the API's
   default order (not by id) and then discarded ids `<=` the stored `lastExternalId`, so later
   pages and repeat runs dropped every lower id. It now requests `sortBy=fdcId&sortOrder=asc`,
   throws `FdcOrderingError` if a page comes back out of order, and syncs only the reference data
   types by default (Foundation, SR Legacy, Survey (FNDDS), about 14k foods; this also drops the
   `Experimental` records with no nutrients). What remains:
   - The list endpoint rejects `pageSize × pageNumber > 100,000`, so Branded (far more foods)
     can't be listed completely; the adapter throws `FdcPagingLimitError` at that point instead of
     stopping silently. Full Branded data needs the FDC bulk downloads.
   - The watermark is one per provider. If you sync more data types later (for example add
     `Branded`), remove the `fdc` entry from `sync-state.json` first, or lower-id foods of the new
     type are skipped.
   - Updated foods are never re-fetched: the watermark only admits new ids.
   - Only the abridged nutrient list is fetched.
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

18. **Fixed (Dec 2026): every CLI command also ran a full sync.** `src/syncFoods.ts` had a
    "run if executed directly" block, and in the CLI bundle it compared true, so `search` or
    `sync status` also synced `./database/fdc` against the live FDC API. Auto-run code now lives
    only in `src/bin/`; `tests/cli/binEntry.test.ts` checks that `sync status` starts no sync.
19. **Fixed (Dec 2026): FDC requests failed.** Live syncs died with `items.map is not a function`.
    The key name `API_KEY` clashed with an unrelated `API_KEY` exported in the shell, which wins
    over `.env`, so FDC rejected it (HTTP 403 `API_KEY_INVALID`) and the adapter tried to map the
    error body. The key is now read from `FDC_API_KEY` first and sent as an `X-Api-Key` header, and
    `fdcAdapter.ts` throws `FdcRequestError` (status, FDC error code, a hint) on any non-200 or
    non-list response.
20. **Fixed (Dec 2026): `totalImported` double-counted multi-page syncs.** `runFoodSync` added the
    run total to a state total that it had already updated after each batch (600 foods were
    recorded as 1,200). It now adds the run total to the value read at the start of the run.
