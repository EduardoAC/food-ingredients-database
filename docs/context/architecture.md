# Architecture

How the code is put together today (v2.0.0, Jan 2027), and the target design it is moving
toward. For record shapes see [data-model.md](./data-model.md); for defects see
[known-issues.md](./known-issues.md). Diagrams are Mermaid, so they render on GitHub.

## Shape

Ports and adapters. One sync loop moves `FoodRecord`s from a data source into a local
database; read helpers load what was persisted.

```mermaid
flowchart LR
  subgraph Entry["Entry points (src/bin, src/cli)"]
    CLI["food-ingredients CLI<br/>sync init · sync run · sync status · search"]
    SF["syncFoods()"]
  end

  REG["ProviderRegistry<br/>src/providers"]

  subgraph Sources["DataSourceAdapter.fetchBatch()"]
    FDCA["FdcDataSourceAdapter<br/>GET /v1/foods/list, sorted by fdcId"]
    ADDA["AdditionalIngredientsAdapter<br/>validated tracked JSON, content hash"]
  end

  API[("USDA FDC REST API")]
  SRC[("database/sources/<br/>additional-ingredients.json")]

  LOOP["runFoodSync()<br/>fetch → upsert → write state"]

  subgraph Store["LocalDatabaseAdapter"]
    SH["JsonShardedDatabaseAdapter"]
  end

  FILES[("database/fdc/<br/>index.json · shards/NNNN.json · sync-state.json")]
  GEN["generate-bundled-shards.mjs<br/>(npm run build)"]
  BUN["src/local/bundledShards.ts"]
  READ["src/local/foodsRepository.ts<br/>loadLocalFoods · findFoodById · searchLocalFoods"]

  CLI --> REG
  SF --> REG
  REG --> FDCA
  REG --> ADDA
  API --> FDCA
  SRC --> ADDA
  FDCA --> LOOP
  ADDA --> LOOP
  LOOP --> SH --> FILES
  FILES --> GEN --> BUN
  FILES --> READ
  BUN --> READ
  CLI -. search .-> READ
```

## Modules

| Path                                              | Role                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/sync/ports.ts`                               | Domain types (`FoodRecord`, `NutrientRecord`, `SyncState`) and the two ports: `DataSourceAdapter`, `LocalDatabaseAdapter`.                                                                                                                                                                                      |
| `src/sync/services/foodSyncService.ts`            | `runFoodSync`: read state → fetch batch → upsert → write state, loop while `hasMore && cursor`. Optional throttle between pages.                                                                                                                                                                                |
| `src/sync/adapters/fdc/fdcAdapter.ts`             | Calls `GET /v1/foods/list` page by page in ascending `fdcId` order for the configured `dataTypes` (default Foundation, SR Legacy, Survey (FNDDS)), maps `AbridgedFoodItem` → `FoodRecord`, filters out ids `<=` the stored `lastExternalId`. `pageLimit` caps pages; the API caps a listing at 100,000 results. |
| `src/sync/additionalIngredientsSource.ts`         | Reads and validates `database/sources/additional-ingredients.json`, maps its 8 per-100 g fields to FDC nutrient numbers, hashes the document (SHA-256).                                                                                                                                                         |
| `src/sync/adapters/additionalIngredients/`        | One-batch adapter: if the source hash equals `lastExternalId`, returns nothing; otherwise returns every ingredient.                                                                                                                                                                                             |
| `src/sync/adapters/jsonShardedDatabaseAdapter.ts` | Default store. `upsertFoods` loads **all** foods, merges by `id`, sorts by description then id, rewrites every shard (500 per file) and deletes surplus shard files.                                                                                                                                            |
| `src/sync/adapters/jsonDatabaseAdapter.ts`        | Older single-file store (`database/foods.json`). Still exported; unused by the CLI.                                                                                                                                                                                                                             |
| `src/providers/`                                  | `FoodProvider` = `{ id, label, createAdapter }`. `createDefaultProviderRegistry()` registers `fdc` then `additional-ingredients`; `syncFoods()` runs them in that order unless `providerId`/`dataSource` is given.                                                                                              |
| `src/syncFoods.ts`                                | Public sync entry point: wires registry + sharded adapter, defaults `pageSize 200`, `throttleMs 1500`. Has no side effects on import; `src/bin/syncFoods.ts` is the runnable entry.                                                                                                                             |
| `src/local/foodsRepository.ts`                    | Read API. Without `baseDir`, uses `./database/fdc` if present, else the bundled snapshot. With `baseDir`, reads only that directory (no fallback). Every call reloads all shards; search is a linear substring scan.                                                                                            |
| `src/local/bundledShards.ts`                      | Generated. Imports every shard JSON so the package works with no files on disk.                                                                                                                                                                                                                                 |
| `src/cli/`                                        | Stricli app `food-ingredients`: `sync init`, `sync run`, `sync status`, `search`. All take `--dataDir`.                                                                                                                                                                                                         |
| `src/api/`, `src/schema/fdc.schema.yml`           | Orval-generated FDC client, models and MSW/faker mocks. Requests go through `src/customFetch.ts`, which sends the key as an `X-Api-Key` header.                                                                                                                                                                 |
| `scripts/validate-meal-ingredient-coverage.mjs`   | Contributor tool: validates a meals file against an ingredient source (ids resolve, per-100 g numbers present, recomputed meal nutrition within 0.5 of stated). Loads TS via jiti.                                                                                                                              |

## Sync semantics

- **State** lives per provider in `sync-state.json`: `cursor.page`, `lastExternalId`,
  `totalImported`, `lastSyncedAt`. It is written after every batch, so an interrupted run resumes.
- **Incrementality** differs by provider. FDC uses "highest fdcId seen" as a watermark,
  which is safe because pages are requested sorted by `fdcId` (the adapter stops if a page isn't).
  The watermark is shared across data types: reset the `fdc` state before adding a data type. The tracked source uses a content hash:
  any edit re-imports all of it.
- **Upsert is last-write-wins by `id`.** There are no deletes: an ingredient removed from the
  source stays in the shards until removed by hand or by a rebuild from empty.
- `totalImported` counts records written, including overwrites, not distinct foods.

## Build and release

- `npm run build` = `generate-bundled-shards.mjs` + Rollup, four configs: library
  (`dist/index.{esm.js,es.js,cjs}` from `src/index.ts`), `dist/syncFoods.esm.js` from `src/bin/syncFoods.ts`,
  and the CLI (`dist/cli/index.js`, shebang) from `src/bin/cli.ts`.
  Env values are not inlined: the key is read at runtime (`src/customFetch.ts`), and
  `scripts/check-dist-secrets.mjs` (part of `check:bundle`) fails if a bundle contains it.
  Node-resolve bundles dependencies; `msw` and `@faker-js/faker` are devDependencies and are not
  reachable from `src/index.ts`. A fourth config bundles the type declarations into
  `dist/index.d.ts` (`rollup-plugin-dts`). The library's CJS build is `dist/index.cjs`.
- CI (`ci.yml`): lint → test:coverage → build → check:bundle. Release (`release.yml`) repeats
  that and runs semantic-release on `main` with npm trusted publishing (OIDC).
- Node version comes from `.nvmrc` (v24.12.0).

## Extension points

- **New source** → implement `DataSourceAdapter` under `src/sync/adapters/<provider>/`, add a
  `FoodProvider` in `src/providers/`, register it in `createDefaultProviderRegistry()`, export it
  from the barrels, add an MSW-backed or fixture-backed import test like
  `tests/sync/additionalIngredientsImport.test.ts`.
- **New store** → implement `LocalDatabaseAdapter` and pass it as `database` to `syncFoods()`.
  The read API (`foodsRepository.ts`) is hard-wired to the shard layout, so a new store also
  needs its own reader.

## Target architecture (planned, not built yet)

Where the package is heading: one commercial-safe package with every basic ingredient, seeded from
permissive sources and then curated in this repo as the source of truth. Build against the
current code above; use this section to keep new work pointed the same way. The training-data
requirements are in
[training-dataset-roadmap.md](./training-dataset-roadmap.md).

### At a glance

One curated JSON source builds both tiers of a single npm package: a ~1k-food core bundled in the
JS, and the full dataset as a SQLite file. People edit only the curated JSON; both tiers are
build outputs.

```mermaid
flowchart TB
  subgraph Sources["Permissive sources"]
    direction LR
    F["FDC Foundation<br/>CC0 · priority 1"]
    S["FDC SR Legacy<br/>CC0 · priority 2"]
    C["UK CoFID<br/>OGL · priority 3"]
    Q["CIQUAL (later)<br/>Etalab 2.0 · priority 4"]
  end

  I["Importers and aggregation<br/>bulk adapter per source · merge by priority · null for unknown"]
  G["Curated source of truth in Git<br/>database/curation/ingredients.json · taxonomy · overrides with citations · core flag"]
  B["scripts/build-data.mjs<br/>deterministic, runs at release"]

  subgraph Pkg["npm package: food-ingredients-database"]
    direction LR
    CORE["Bundled core (in the JS)<br/>~1k staples · core 8 nutrients<br/>group, subgroup, state, tags"]
    DB[("data/ingredients.sqlite<br/>every ingredient · full panel<br/>provenance · portions · FTS5")]
  end

  RT["Any runtime, synchronous<br/>browser · React Native · edge · Node"]
  DRV["Any SQLite driver<br/>node:sqlite · better-sqlite3<br/>sql.js · expo-sqlite"]

  F --> I
  S --> I
  C --> I
  Q -.-> I
  I --> G --> B
  B --> CORE
  B --> DB
  CORE --> RT
  DB --> DRV

  classDef truth fill:#e6f0fb,stroke:#1f6feb,stroke-width:2px
  classDef later stroke-dasharray:4 4
  class G truth
  class Q later
```

### Domain model

A canonical `Ingredient` is separate from what each source says about it. Each shipped nutrient
value records the source, method and convention it came from. Unknown is `null`, never `0`, and
aggregation picks by source priority (Foundation, SR Legacy, CoFID, CIQUAL, then the tracked
estimates). `FoodRecord` stays until readers have switched over.

```mermaid
classDiagram
  direction LR
  class Ingredient {
    id: ing~slug~
    name: string
    synonyms: string[]
    group: GroupId
    subgroup: SubgroupId
    state: raw | cooked | dried | canned
    tags: string[]
    core: boolean
    densityGPerMl?: number
    nutrients: Map~NutrientKey, NutrientValue~
  }
  class SourceLink {
    matchMethod: exact | curated | fuzzy
    confidence: number
  }
  class SourceRecord {
    id: provider~externalId~
    provider: string
    sourceVersion: string
    licence: string
    url: string
    retrievedAt: date
  }
  class NutrientValue {
    value: number | null
    unit: canonical unit
    source: SourceRecord id
    method: analytical | calculated | imputed | label | estimated
    convention?: by_difference | available
  }
  class Nutrient {
    key: energyKcal | proteinG | ...
    fdcNumber: string
    unit: string
    core: boolean
  }
  class Portion {
    label: cup | tbsp | piece
    grams: number
  }
  class Group {
    id: string
    name: string
    parent?: Group
  }

  Ingredient "1" --> "1..*" SourceLink
  SourceLink "*" --> "1" SourceRecord
  SourceRecord "1" --> "*" NutrientValue : raw values
  Ingredient "1" --> "*" NutrientValue : aggregated per 100 g
  NutrientValue "*" --> "1" Nutrient
  Ingredient "1" --> "*" Portion
  Ingredient "*" --> "1" Group
```

### Import and build pipeline

Source data reaches the package only through a reviewed PR and the quality gates; a failed gate
stops the release. Downloads are cached in a gitignored `.cache/`, and the build is
deterministic.

```mermaid
sequenceDiagram
  autonumber
  actor Dev as Maintainer
  participant Rel as Source release<br/>(FDC bulk, CoFID)
  participant Imp as Bulk importer<br/>(FoodProvider)
  participant Agg as src/aggregate
  participant Cur as database/curation<br/>(Git)
  participant QA as check:data-quality
  participant Build as build-data.mjs
  participant NPM as npm package

  Dev->>Imp: sync run --provider fdc-bulk
  Imp->>Rel: download pinned release (date + SHA-256)
  Rel-->>Imp: full nutrients, categories, portions
  Imp->>Agg: SourceRecords (value | null, licence)
  Agg->>Cur: read curated list, links, overrides
  Agg-->>Cur: proposed links and values for review
  Dev->>Cur: review and edit in a PR
  Cur->>QA: ranges, sub-components, energy, core-8 fill
  alt any error
    QA-->>Dev: fail the build with the rows to fix
  else clean
    QA->>Build: curated JSON
    Build->>NPM: src/local/bundledCore.ts (core tier)
    Build->>NPM: data/ingredients.sqlite (full tier)
    NPM-->>Dev: semantic-release publishes feat(data) / fix(data)
  end
```

### SQLite schema

`data/ingredients.sqlite` holds the full dataset in normalised tables, one row per nutrient value
(`NULL` = unknown). An FTS5 table `ingredients_fts` (names and synonyms) serves text search and is
not drawn. The file is built with `node:sqlite` at build time; the SDK takes no SQLite dependency,
so apps bring a driver.

```mermaid
erDiagram
  groups ||--o{ groups : "parent of"
  groups ||--o{ ingredients : classifies
  ingredients ||--o{ synonyms : "known as"
  ingredients ||--o{ portions : "measured as"
  ingredients ||--o{ ingredient_nutrients : has
  nutrients ||--o{ ingredient_nutrients : "value of"
  source_records ||--o{ ingredient_nutrients : supplies
  ingredients ||--o{ ingredient_sources : "linked to"
  source_records ||--o{ ingredient_sources : "linked from"

  meta {
    text schema_version
    text data_version
    text built_at
  }
  groups {
    text id PK
    text name
    text parent_id FK
  }
  ingredients {
    text id PK "ing:slug"
    text name
    text group_id FK
    text state "raw, cooked, dried, canned"
    int core "1 = in bundled core"
    real density_g_per_ml "NULL if unknown"
  }
  synonyms {
    text ingredient_id FK
    text synonym
  }
  portions {
    text ingredient_id FK
    text label "cup, tbsp, piece"
    real grams
  }
  nutrients {
    text key PK "energyKcal, proteinG"
    text fdc_number
    text unit
    int core
  }
  ingredient_nutrients {
    text ingredient_id FK
    text nutrient_key FK
    real value "NULL = unknown"
    text source_id FK
    text method
    text convention
  }
  source_records {
    text id PK "provider:externalId"
    text provider
    text source_version
    text licence
    text url
  }
  ingredient_sources {
    text ingredient_id FK
    text source_id FK
    text match_method
    real confidence
  }
```

### Query API over both tiers

Apps call one API. A repository reads either the bundled core or the SQLite file, with the same
ids and result shapes. `getNutrients` scales per-100 g values and converts ml and portions, and
returns `null` when it can't. A nutrient filter never matches a `null` value.

```mermaid
flowchart LR
  subgraph Apps["Apps"]
    WEB["Browser / React Native / edge"]
    SRV["Node server or mobile with SQLite"]
  end

  subgraph SDK["SDK query API (src/index.ts)"]
    direction TB
    Q1["getIngredient(id)"]
    Q2["listIngredients({ group, tags, diet,<br/>nutrients: { proteinG: { min: 20 } },<br/>sort, limit, offset })"]
    Q3["searchIngredients(text, { fuzzy, synonyms })"]
    Q4["getNutrients(id, { grams | ml | portion })"]
    Q5["listGroups() · listNutrients()"]
  end

  subgraph Repos["IngredientRepository"]
    CR["Core repository<br/>in-memory index, built once"]
    SR["createSqliteRepository(db)<br/>any driver with prepare / all"]
  end

  CORE["Bundled core<br/>~1k staples, core 8"]
  DB[("data/ingredients.sqlite<br/>full panel")]

  WEB --> SDK
  SRV --> SDK
  SDK --> CR
  SDK --> SR
  CR --> CORE
  SR --> DB
```

### Source-of-truth lifecycle

New source releases arrive as reviewed PRs, never as direct writes. Manual curation takes the
same path. Each source record keeps its licence, and the build generates the `NOTICE` file that the
OGL and Etalab terms require.

```mermaid
sequenceDiagram
  autonumber
  participant Cron as Scheduled GitHub Action
  participant Src as Source releases
  participant Pipe as Import + aggregate + quality gates
  participant PR as Data PR
  actor Rev as Reviewer
  participant Main as main
  participant Rel as semantic-release

  Cron->>Src: check for new releases (weekly)
  alt nothing new
    Src-->>Cron: no change, stop
  else new release
    Src-->>Pipe: pinned download
    Pipe->>Pipe: re-import, re-aggregate, run gates
    Pipe->>PR: open PR with a readable data diff<br/>(added, changed, removed, per nutrient)
    Rev->>PR: review, edit curation, approve
    Note over PR,Main: nothing merges unreviewed
    PR->>Main: merge
    Main->>Rel: build data, publish new version
    Note over Main: removed ingredients become tombstones<br/>with replacedBy, and ids are never reused
  end
```
