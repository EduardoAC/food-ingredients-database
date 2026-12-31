// Executable entry for the `food-ingredients` bin. Library modules must not
// run anything on import: in a bundle they share one import.meta.url, so a
// "run if executed directly" check in one of them fires for every entry.
import { runCli } from '../cli'

runCli().catch((error) => {
  console.error('[cli] Failed to execute command', error)
  process.exitCode = 1
})
