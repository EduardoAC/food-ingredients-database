# src/bin/

The only modules allowed to run code when loaded. Each one is a Rollup entry:

| File           | Bundle                  | Does                                                 |
| -------------- | ----------------------- | ---------------------------------------------------- |
| `cli.ts`       | `dist/cli/index.js`     | `runCli()`; the npm bin `food-ingredients`           |
| `syncFoods.ts` | `dist/syncFoods.esm.js` | loads `.env`, runs `syncFoods()` into `database/fdc` |

Keep them a few lines long: import, call, set `process.exitCode` on failure. No "is this the main
module" checks, and nothing else should import these files.
