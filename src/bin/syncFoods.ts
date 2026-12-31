// Executable entry for `node dist/syncFoods.esm.js`: syncs every default
// provider into ./database/fdc. See src/bin/cli.ts for why this lives apart.
import { loadEnvFile } from '../env'
import { syncFoods } from '../syncFoods'

loadEnvFile()
syncFoods().catch((error) => {
  console.error('[sync] Failed to synchronize foods', error)
  process.exitCode = 1
})
