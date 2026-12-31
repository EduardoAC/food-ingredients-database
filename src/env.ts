import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Loads KEY=VALUE pairs from a `.env` file into `process.env` at runtime.
 * Variables that are already set win, and a missing file is not an error.
 * Only the CLI and the direct `syncFoods` entry point call this: importing
 * the library never reads `.env`.
 */
export function loadEnvFile(filePath = path.resolve(process.cwd(), '.env')) {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf-8')
  } catch {
    return
  }

  for (const line of raw.split(/\r?\n/)) {
    const match =
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line)
    if (!match) continue

    const [, key] = match
    const rawValue = match[2].trim()
    if (process.env[key] !== undefined) continue

    const quoted = /^(['"])(.*)\1$/.exec(rawValue)
    process.env[key] = quoted ? quoted[2] : rawValue.replace(/\s+#.*$/, '')
  }
}
