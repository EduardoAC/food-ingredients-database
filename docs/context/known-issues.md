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
2. **Fixed (Jan 2027): no `files` allowlist, broken entry points.** The tarball shipped workflows,
   `.ai-context/`, configs, scripts and example JSON (a local `npm pack` also picked up untracked
   files such as `.claude/settings.local.json`), and `main` pointed to a missing `index.js`. `package.json` now has `files` (`dist`,
   `database/sources`, `CHANGELOG.md`), `main` (`dist/index.cjs`), `module`, `types`
   (`dist/index.d.ts`, bundled by `rollup-plugin-dts`) and an `exports` map. `./dist/*` stays
   exported so existing deep imports keep working. The tarball is now 16 files (about 220 KB,
   down from 2.1 MB).
3. **Fixed (Jan 2027): test tooling was a runtime dependency.** `msw` and `@faker-js/faker` are
   devDependencies now, and `src/index.ts` no longer re-exports `src/api/fdc/fdc.msw.ts`, so
   the mock factories are no longer part of the public API.
4. **Bundle is sized by the data.** Without msw/faker, `dist/index.esm.js` dropped from 778 KB to
   about 100 KB with 47 foods. Every shard is still bundled, so a large FDC import grows it
   again; the plan is a curated core in the JS and the full data in a SQLite file.
5. **Fixed (Jan 2027): terser always ran.** The bare `terser()` in `createSharedPlugins()` is
   gone, so `BUILD_MINIFY=false` now disables minification.

## Data integrity

6. **Fixed (Jan 2027): missing amounts became `0`.** `NutrientRecord.value` and the stored
   `amount` are `number | null`; `mapNutrient` and `normalizeFood` keep an absent amount as
   `null`. What remains:
   - `unitName` still defaults to `'unit'` when FDC omits it.
   - The one FDC record already stored (Abalone) was imported before the fix, so its zeros
     can't be told apart from unknowns until it is re-synced.
7. **Fixed (Jan 2027): fields dropped on write.** `toStoredFood` persists `brandOwner`,
   `lastUpdated`, `createdAt`, `isCustom` and `provenance` (the tracked source's `meta.source`).
   Non-empty `vitamins`/`minerals` in the tracked source now fail validation
   (`ingredient_micronutrients_unsupported`) instead of being dropped silently.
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
10. **Fixed (Jan 2027): inconsistent id scheme.** Tracked-source ids are now namespaced
    (`additional-ingredients:ing_apple`) like FDC ones. For compatibility (`src/sync/foodIds.ts`):
    - Stores written before the change migrate on read.
    - `findFoodById('ing_apple')` still resolves.
    - The mapping version is part of the source hash, so the next sync re-imports everything.
11. **Fixed (Jan 2027): source validation was shape-only.** It now checks:
    - no negatives
    - each mass field ≤ 100 g and energy ≤ 900 kcal
    - sodium ≤ 40,000 mg
    - protein + carbs + fat ≤ 105 g
    - sugar ≤ carbs and saturated fat ≤ fat
    - stated energy against a fibre-adjusted Atwater estimate (warning above 15 %, error above
      35 %, with 10 and 20 kcal floors)
    - a missing name (warning)

    Categories are not checked yet (they wait for the taxonomy). Five tracked ingredients got
    energy warnings, probably because they use available rather than by-difference
    carbohydrate. Two of them, `ing_chickpeas` and `ing_hummus`, were corrected from USDA SR
    Legacy (`fdc:173800`, `fdc:174289`) through the `data-fix` workflow in Jan 2027, which cut
    the composition-checks energy warnings from 4 to 2. What remains:
    - The tracked source has no per-record provenance: corrected records still carry the file's
      `meta.source` ("Normalised from all_meals_from_chat.json") and their old `updatedAt`. The
      fdc ids live in the commit message and the run reports only. Schema work comes next.
    - No field says which carbohydrate convention a record uses.
    - `ing_vegan_rashers` stores fibre (6.3 g) above carbohydrate (3.4 g), DC-034. No reference
      record is the same food, so it waits for a reviewed product source (D15).
    - `ing_hummus` is commercial hummus, but its name doesn't say so.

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
21. **The library bundle looks for the tracked source in the wrong place.**
    `additionalIngredientsSource.ts` resolves `../../database/sources/…` from `import.meta.url`.
    That is right for `dist/cli/index.js`, but from `dist/index.esm.js` and
    `dist/syncFoods.esm.js` it points one folder above the package. Calling `syncFoods()` from
    the installed library without a `sourcePath` fails for the tracked provider; the CLI works.
22. **Agents run without Grep and Glob in a default Claude Code session.** Claude Code 2.1.358
    leaves both tools out of its default set, and a subagent gets only the tools its session
    has, so the agents ran with Read and Bash (increment 2: four reports said so, two used
    shell `grep`). Workaround: start the session with
    `claude --tools "Task,Bash,Read,Edit,Write,Grep,Glob,Skill,ToolSearch"`. No settings key
    or environment variable was found, so desktop-app sessions can't run workflows with them
    (`integrations/claude-code/AGENTS.md`, "Prerequisite: Grep and Glob").
