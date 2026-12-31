import { execFile } from 'node:child_process'
import { access, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, test } from 'vitest'

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
)
const jitiBin = path.resolve(repoRoot, 'node_modules', '.bin', 'jiti')
const cliEntry = path.resolve(repoRoot, 'src', 'bin', 'cli.ts')

async function exists(target: string) {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

describe('CLI bin entry', () => {
  test('sync status only reads state and never starts a sync', async () => {
    const workdir = await mkdtemp(path.join(tmpdir(), 'food-bin-'))
    const env = { ...process.env }
    delete env.API_KEY

    const { stdout, stderr } = await execFileAsync(
      jitiBin,
      [cliEntry, 'sync', 'status'],
      { cwd: workdir, env }
    )

    expect(stdout).toContain('[cli] No sync state found yet')
    expect(stdout).not.toContain('[sync:')
    expect(stderr).not.toContain('Failed to synchronize')
    // A sync would initialise ./database/fdc in the working directory.
    expect(await exists(path.join(workdir, 'database'))).toBe(false)
  }, 30_000)
})
