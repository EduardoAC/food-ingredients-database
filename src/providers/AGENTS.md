# src/providers/

Maps a provider id to a factory for its `DataSourceAdapter`, so the CLI and `syncFoods()` never
import adapters directly.

- `types.ts`: `FoodProvider<TOptions> = { id, label, description?, createAdapter(options) }`.
- `registry.ts`: `ProviderRegistry` (`register`, `get`, `list`, `createAdapter`). The first
  registered provider is the default; duplicate ids throw.
- `fdcProvider.ts` (`fdc`) and `additionalIngredientsProvider.ts` (`additional-ingredients`).
- `index.ts`: `createDefaultProviderRegistry()` registers `fdc` then `additional-ingredients`.
  `syncFoods()` with no `providerId` runs every registered provider in that order.

## Rules

- Provider ids are stable: they key `sync-state.json` and prefix food ids. Never rename one
  without a migration.
- Options reach providers untyped: `sync run` passes one `providerOptions` object
  (`pageLimit`, `dataTypes`) to every provider. Ignore unknown fields; validate the ones you use.
- A new provider needs: the adapter in `src/sync/adapters/`, a `FoodProvider` here, registration
  in `createDefaultProviderRegistry()` (order matters: later providers win on id collisions),
  exports, and an import test.
