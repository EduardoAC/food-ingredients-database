# src/local/

Read-only API over stored foods: `loadLocalFoods`, `findFoodById`, `findFoodByExternalId`,
`searchLocalFoods`. Types in `types.ts` (`LocalFoodItem` = stored shard item).

## Where data comes from

- With `baseDir`: reads only that directory (`index.json` + `shards/`). No fallback, so an empty
  or missing directory returns `[]`.
- Without `baseDir`: uses `./database/fdc` if it has an index and shards, otherwise the bundled
  snapshot in `bundledShards.ts`.

## Rules

- `bundledShards.ts` is **generated** by `scripts/generate-bundled-shards.mjs` during
  `npm run build`. Never edit it; commit the regenerated file after a data import. It imports
  every shard, so the bundle grows with the data (known-issues #4).
- `normalizeFood` migrates legacy bare tracked ids to namespaced ones and reads rows without an
  `id` with the write-side defaults (`amount ?? null`, `unitName ?? 'unit'`). Keep read and write
  mappings in step with `sync/adapters/jsonShardedDatabaseAdapter.ts`.
- `findFoodById` falls back to old bare tracked ids (`ing_apple`) after an exact match fails.
- Every call reloads and parses all shards; search is a linear substring scan over description
  and tags (#13). Fine for thousands of foods; add an index before relying on it at larger scale.
- Tests must pass `baseDir` pointing at a temp dir or the repo's `database/fdc`, never rely on cwd.
