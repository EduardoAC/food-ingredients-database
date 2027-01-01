# src/

Library, CLI and sync sources. Everything public is re-exported from `index.ts`; a new export
that isn't added there doesn't reach the bundles.

| Folder / file     | What lives there                                                    | Context file          |
| ----------------- | ------------------------------------------------------------------- | --------------------- |
| `sync/`           | Domain types, the sync loop, data source and storage adapters       | `sync/AGENTS.md`      |
| `providers/`      | Provider registry that the CLI and `syncFoods()` resolve sources by | `providers/AGENTS.md` |
| `local/`          | Read API over the stored shards (load, find, search)                | `local/AGENTS.md`     |
| `cli/`            | Stricli commands for the `food-ingredients` CLI                     | `cli/AGENTS.md`       |
| `bin/`            | The only files allowed to run code on start                         | `bin/AGENTS.md`       |
| `api/`, `schema/` | Orval-generated FDC client and its OpenAPI source                   | (this file, below)    |
| `customFetch.ts`  | HTTP layer for the generated client: adds the FDC key header        |                       |
| `env.ts`          | `.env` loader used only by `bin/` entries and `runCli()`            |                       |
| `syncFoods.ts`    | Public `syncFoods()` entry: registry + sharded store + defaults     |                       |

## Rules

- **No side effects on import.** Modules here must not run anything at top level. Bundled
  modules share one `import.meta.url`, so a "run if executed directly" check fires for every
  bundle that includes it. Runnable code goes in `bin/`.
- **Secrets are read at runtime.** Never read `process.env` values at build time or inline them
  through Rollup. Never log URLs or headers of FDC requests.
- **Domain types over DTOs.** Map provider payloads to `FoodRecord` (`sync/ports.ts`) at the
  adapter boundary; don't pass generated `api/model` types beyond the adapter.

## Generated code: `api/` and `schema/`

- `api/` is produced by `npm run generate:api` (Orval, `orval.config.ts`) from
  `schema/fdc.schema.yml`. Don't edit it by hand, and don't add files inside it: Orval runs with
  `clean: true` and may delete them. ESLint ignores `src/api/**`.
- `api/fdc/fdc.msw.ts` holds faker-based mocks for tests. Don't re-export it from `index.ts`:
  that bundles msw and faker, which are devDependencies.
- Change request behaviour in `customFetch.ts`, not in the generated functions.
- `types/index.d.ts` declares a stale global `GetFoodsListParams`; nothing uses it.

See `docs/context/architecture.md` for how these fit together.
