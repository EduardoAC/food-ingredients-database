#!/usr/bin/env node
/**
 * data-curator write guard (R10, D7, 0.5 D12). It runs twice, with the same command,
 * `node "$CLAUDE_PROJECT_DIR/scripts/guard-writes.mjs" || exit 2`, so a missing script, a crash
 * or an unset variable also blocks:
 *   - scripts/build-claude-code.mjs emits it as a PreToolUse hook (matcher `Edit|Write`) in
 *     the frontmatter of every agent whose tools include Edit or Write. That hook runs only in
 *     a trusted folder.
 *   - the maintainer adds it by hand to .claude/settings.json (D12). Settings hooks run in an
 *     untrusted folder too, and fire for every session, so the path rule applies only when the
 *     payload's `agent_type` is "data-curator": as a subagent, or as the main agent
 *     (`claude --agent data-curator`), Claude Code 2.1.358 sends it either way. With
 *     `agent_type` absent (the main session) or naming another agent, the call is allowed and
 *     the normal permission rules decide. An `agent_type` that isn't a string still blocks.
 *
 * Reads the PreToolUse JSON payload on stdin. For data-curator it allows (exit 0, no output)
 * only an `Edit` or `Write` whose `tool_input.file_path` resolves to a `.json` file directly inside
 * `database/sources/` of the project: `$CLAUDE_PROJECT_DIR` when set, else the working
 * directory. Everything else exits 2 with a fixed reason on stderr, which Claude Code shows to
 * the agent: a `..` segment, a symlink whose real path leaves the folder, a linked
 * `database/sources`, another tool, or a missing or malformed payload. The payload is never
 * echoed.
 *
 * Node 18+, standard library only, no network. Not a skill, so it may read the environment.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const REASONS = {
  payload:
    'guard-writes: blocked. The hook payload is missing or malformed, so the edit is refused.',
  tool: 'guard-writes: blocked. Only Edit and Write are checked here; any other tool is refused.',
  path: 'guard-writes: blocked. This agent may edit only database/sources/*.json in this project.'
}

const ALLOWED_TOOLS = new Set(['Edit', 'Write'])
/** The only agent whose writes the guard confines (D7, D12). */
export const GUARDED_AGENT = 'data-curator'

function realOrNull(file) {
  try {
    return fs.realpathSync(file)
  } catch {
    return null
  }
}

/** Real path of `target`, following links in the part that exists; null if a link is broken. */
function resolveThroughExisting(target) {
  let existing = target
  const missing = []
  for (;;) {
    let exists = true
    try {
      fs.lstatSync(existing)
    } catch {
      exists = false
    }
    if (exists) break
    const parent = path.dirname(existing)
    if (parent === existing) return null
    missing.unshift(path.basename(existing))
    existing = parent
  }
  const real = realOrNull(existing)
  return real === null ? null : path.join(real, ...missing)
}

/**
 * Decides one payload. Returns null to allow, or the key of the reason to block.
 * `projectDir` is where `database/sources/` lives.
 */
export function decide(payload, projectDir) {
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    typeof payload.tool_name !== 'string' ||
    payload.tool_input === null ||
    typeof payload.tool_input !== 'object'
  ) {
    return 'payload'
  }
  const filePath = payload.tool_input.file_path
  if (
    typeof filePath !== 'string' ||
    filePath === '' ||
    filePath.includes('\0')
  )
    return 'payload'
  if ('agent_type' in payload && typeof payload.agent_type !== 'string')
    return 'payload'
  // D12: the path rule is data-curator's; the main session and other agents pass through.
  if (payload.agent_type !== GUARDED_AGENT) return null
  if (!ALLOWED_TOOLS.has(payload.tool_name)) return 'tool'
  if (filePath.split(/[\\/]/).includes('..')) return 'path'

  const root = realOrNull(projectDir)
  if (root === null) return 'path'
  const sources = path.join(root, 'database', 'sources')
  // database/sources itself must be a real folder of the project, not a link elsewhere.
  if (realOrNull(sources) !== sources) return 'path'

  const resolved = resolveThroughExisting(path.resolve(root, filePath))
  if (resolved === null) return 'path'
  if (path.dirname(resolved) !== sources) return 'path'
  if (!resolved.endsWith('.json') || path.basename(resolved) === '.json')
    return 'path'
  try {
    if (!fs.statSync(resolved).isFile()) return 'path'
  } catch {
    // A new file: its folder was checked above.
  }
  return null
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf-8')
  } catch {
    return ''
  }
}

function main() {
  let payload = null
  try {
    payload = JSON.parse(readStdin())
  } catch {
    payload = null
  }
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd()
  let reason
  try {
    reason = decide(payload, projectDir)
  } catch {
    reason = 'payload'
  }
  if (reason === null) return 0
  process.stderr.write(`${REASONS[reason]}\n`)
  return 2
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main()
}
