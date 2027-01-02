# website/

The showcase site, published to GitHub Pages at
<https://eduardoac.github.io/food-ingredients-database/>. It is its own npm workspace
(`@food-ingredients-database/website`, private) and never ships in the npm package: the
package's `files` allowlist doesn't include it.

## Commands

```bash
npm run dev -w website        # Vite dev server at http://localhost:5173/food-ingredients-database/
npm run build -w website      # typecheck (tsc), then build to website/dist
npm run preview -w website    # serve website/dist under the production base path
npm run typecheck -w website  # tsc only
```

Vite 7 needs Node 20.19 or later; use the version in `.nvmrc`. `SITE_BASE=/` builds for a
custom domain instead of the `/food-ingredients-database/` project path.

## What lives here

| Path                     | What it is                                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `*.html`                 | One file per page: `index`, `ingredients`, `agents`, `skills`, `roadmap`                                                                             |
| `plugins/repoContent.ts` | Fills `<!--slot:…-->` and `<!--value:…-->` markers with static HTML read from `agents/`, `skills/`, `workflows/`, `docs/context/` and `package.json` |
| `src/data.ts`            | The foods, from `database/fdc/shards/*.json` through `import.meta.glob`, plus lookups and formatting                                                 |
| `src/label.ts`           | The per-100 g label                                                                                                                                  |
| `src/home.ts`            | The three live uses on the home page (recipe totals, tag filter, lookup by id)                                                                       |
| `src/ingredients.ts`     | The ingredient search and label                                                                                                                      |
| `src/styles.css`         | Every style; tokens at the top                                                                                                                       |

## Rules

- **Read the repo, never write it.** The site reads the committed data and docs at build
  time. It has no copy of them, so it can't go stale, and it never changes them.
- **No site files outside `website/`.** In particular none in the root `scripts/`: staging
  anything there runs `test:skills` in the pre-commit hook, and the workflow code there is
  locked.
- **The site can't import the package at runtime.** `src/local/foodsRepository.ts` uses
  `node:fs`, so `src/data.ts` does its own lookups over the same records. Code samples on the
  pages show the real package API; keep them in step with `src/index.ts`.
- **Unknown stays unknown.** A `null` amount shows as "not measured", never as 0, and a
  total that includes one shows as missing.
- **Links between pages are relative** (`ingredients.html`, `./`), so they work under any
  base path.

## Design

- **Palette:** celery paper `#EAF0DC`, aubergine ink `#2B1B2E`, beetroot `#B0245A` for
  links, focus and "not measured", leaf `#3F6B2A` for provenance, muted `#6C6470`, rule
  `#C9D3B4`.
- **Type:** one family, Archivo variable (self-hosted with `@fontsource-variable/archivo`).
  Headings and the label are set condensed and heavy through `font-stretch`; body text at
  normal width.
- **The one bold element:** the food label. Keep the rest quiet: no card grids with shadows,
  no all-caps labels, no per-section entrance animations.

## Deploy

`.github/workflows/pages.yml` builds and deploys on pushes to `main` that touch the site or
anything it reads. `ci.yml` builds it on every pull request. The repository's Pages source
must be set to "GitHub Actions" (Settings > Pages), once.
