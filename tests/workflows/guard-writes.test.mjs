// Tests for scripts/guard-writes.mjs, the data-curator PreToolUse write guard (R10, AC 6,
// 0.5 D12 and AC 10).
// Node's built-in runner, no dependencies: part of `npm run test:skills`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REASONS } from '../../scripts/guard-writes.mjs'
import { GUARD_HOOK_COMMAND } from '../../scripts/build-claude-code.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const GUARD = path.join(ROOT, 'scripts/guard-writes.mjs')

/** A throwaway project: database/sources, database/fdc, scripts, .claude, plus an outside folder. */
function withProject(fn, { copyGuard = false } = {}) {
  const base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'guard-writes-'))
  )
  const project = path.join(base, 'project')
  const outside = path.join(base, 'outside')
  const elsewhere = path.join(base, 'elsewhere')
  const put = (file, text = '{}\n') => {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true })
    fs.writeFileSync(path.join(project, file), text)
  }
  put('database/sources/x.json')
  put('database/sources/additional-ingredients.json')
  put('database/fdc/shards/0000.json')
  put('scripts/workflow.mjs', 'export {}\n')
  put('.claude/settings.json')
  fs.mkdirSync(outside)
  fs.mkdirSync(elsewhere)
  fs.writeFileSync(path.join(outside, 'x.json'), '{}\n')
  if (copyGuard)
    fs.copyFileSync(GUARD, path.join(project, 'scripts/guard-writes.mjs'))
  try {
    return fn({ base, project, outside, elsewhere })
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
}

const payload = (tool, filePath, extra = {}) =>
  JSON.stringify({
    session_id: 's',
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: { file_path: filePath, content: 'SECRET-PAYLOAD-TEXT' },
    // Frontmatter and settings payloads name the agent (0.5 H5, increment 2 probes P2, P2u).
    agent_type: 'data-curator',
    agent_id: 'a1',
    ...extra
  })

function runGuard(project, input, { cwd = project } = {}) {
  return spawnSync(process.execPath, [GUARD], {
    cwd,
    input,
    encoding: 'utf-8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: project }
  })
}

function assertBlocked(result, reason, label) {
  assert.equal(
    result.status,
    2,
    `${label}: expected exit 2, got ${result.status}`
  )
  assert.equal(result.stderr, `${REASONS[reason]}\n`, label)
  assert.equal(result.stdout, '', label)
  assert.doesNotMatch(result.stderr, /SECRET-PAYLOAD-TEXT/)
}

test('AC 6: database/sources/*.json is allowed, for existing and new files', () => {
  withProject(({ project }) => {
    for (const file of [
      path.join(project, 'database/sources/x.json'),
      path.join(project, 'database/sources/new-source.json'),
      'database/sources/x.json'
    ]) {
      for (const tool of ['Edit', 'Write']) {
        const result = runGuard(project, payload(tool, file))
        assert.equal(result.status, 0, `${tool} ${file}: ${result.stderr}`)
        assert.equal(result.stderr, '')
      }
    }
  })
})

test('AC 6: paths outside database/sources/*.json are blocked with the fixed reason', () => {
  withProject(({ project, outside }) => {
    fs.symlinkSync(
      path.join(outside, 'x.json'),
      path.join(project, 'database/sources/link.json')
    )
    fs.symlinkSync(outside, path.join(project, 'database/sources/dir-link'))
    fs.symlinkSync(
      path.join(outside, 'missing.json'),
      path.join(project, 'database/sources/dangling.json')
    )
    const blocked = [
      'scripts/workflow.mjs',
      '.claude/settings.json',
      'database/fdc/shards/0000.json',
      'database/sources/../../scripts/x.mjs',
      'database/sources/../sources/x.json',
      'database/sources/link.json',
      'database/sources/dir-link/x.json',
      'database/sources/dangling.json',
      'database/sources/sub/x.json',
      'database/sources/x.txt',
      'database/sources/.json',
      'database/sources',
      path.join(outside, 'x.json')
    ]
    for (const file of blocked) {
      assertBlocked(runGuard(project, payload('Edit', file)), 'path', file)
      assertBlocked(
        runGuard(
          project,
          payload('Write', path.isAbsolute(file) ? file : `${project}/${file}`)
        ),
        'path',
        `abs ${file}`
      )
    }
    assert.equal(fs.readFileSync(path.join(outside, 'x.json'), 'utf-8'), '{}\n')
  })
})

test('a linked database/sources folder is blocked', () => {
  withProject(({ project, outside }) => {
    fs.rmSync(path.join(project, 'database/sources'), { recursive: true })
    fs.symlinkSync(outside, path.join(project, 'database/sources'))
    assertBlocked(
      runGuard(project, payload('Edit', 'database/sources/x.json')),
      'path',
      'linked folder'
    )
  })
})

test('a missing or malformed payload, or another tool, is blocked', () => {
  withProject(({ project }) => {
    const ok = path.join(project, 'database/sources/x.json')
    assertBlocked(runGuard(project, ''), 'payload', 'empty stdin')
    assertBlocked(
      runGuard(project, 'not json SECRET-PAYLOAD-TEXT'),
      'payload',
      'not JSON'
    )
    assertBlocked(runGuard(project, '[]'), 'payload', 'array')
    assertBlocked(runGuard(project, 'null'), 'payload', 'null')
    assertBlocked(
      runGuard(project, JSON.stringify({ tool_name: 'Edit' })),
      'payload',
      'no tool_input'
    )
    assertBlocked(
      runGuard(project, JSON.stringify({ tool_input: { file_path: ok } })),
      'payload',
      'no tool_name'
    )
    assertBlocked(
      runGuard(project, JSON.stringify({ tool_name: 'Edit', tool_input: {} })),
      'payload',
      'no file_path'
    )
    assertBlocked(
      runGuard(
        project,
        JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 7 } })
      ),
      'payload',
      'numeric path'
    )
    assertBlocked(runGuard(project, payload('Read', ok)), 'tool', 'Read')
    assertBlocked(
      runGuard(project, payload('MultiEdit', ok)),
      'tool',
      'MultiEdit'
    )
    assertBlocked(
      runGuard(project, payload('NotebookEdit', ok)),
      'tool',
      'NotebookEdit'
    )
  })
})

function runHook(project, input, cwd, env = { CLAUDE_PROJECT_DIR: project }) {
  return spawnSync('/bin/sh', ['-c', GUARD_HOOK_COMMAND], {
    cwd,
    input,
    encoding: 'utf-8',
    env: { PATH: process.env.PATH, ...env }
  })
}

test('the emitted hook command decides correctly from another working directory', () => {
  withProject(
    ({ project, elsewhere }) => {
      const allowed = runHook(
        project,
        payload('Edit', 'database/sources/x.json'),
        elsewhere
      )
      assert.equal(allowed.status, 0, allowed.stderr)
      const abs = runHook(
        project,
        payload('Write', path.join(project, 'database/sources/x.json')),
        elsewhere
      )
      assert.equal(abs.status, 0, abs.stderr)
      const blocked = runHook(
        project,
        payload('Edit', path.join(project, 'scripts/workflow.mjs')),
        elsewhere
      )
      assert.equal(blocked.status, 2)
      assert.match(blocked.stderr, /guard-writes: blocked/)
    },
    { copyGuard: true }
  )
})

test('the emitted hook command blocks when the script is missing or the variable is unset', () => {
  withProject(({ project, elsewhere }) => {
    const input = payload('Edit', path.join(project, 'database/sources/x.json'))
    const missing = runHook(project, input, elsewhere)
    assert.equal(missing.status, 2, 'missing script must exit 2')
    const unset = runHook(project, input, elsewhere, {})
    assert.equal(unset.status, 2, 'unset CLAUDE_PROJECT_DIR must exit 2')
  })
})

test('AC 10: the D12 agent_type rule: data-curator is confined, the main session and other agents pass', () => {
  withProject(({ project }) => {
    const outsideSources = path.join(project, 'scripts/workflow.mjs')
    // data-curator outside database/sources/ blocks.
    assertBlocked(
      runGuard(project, payload('Edit', outsideSources)),
      'path',
      'data-curator'
    )
    // The same payload without agent_type (the main session, P1) passes.
    const main = JSON.parse(payload('Edit', outsideSources))
    delete main.agent_type
    delete main.agent_id
    const passed = runGuard(project, JSON.stringify(main))
    assert.equal(passed.status, 0, passed.stderr)
    assert.equal(passed.stderr, '')
    // Another agent passes; the normal permission rules decide for it.
    for (const other of ['food-chemist', 'Explore', 'data-curator-2']) {
      const result = runGuard(
        project,
        payload('Write', outsideSources, { agent_type: other })
      )
      assert.equal(result.status, 0, `${other}: ${result.stderr}`)
    }
    // data-curator as the main agent sends agent_type with no agent_id (P2): still confined.
    const asMain = JSON.parse(payload('Edit', outsideSources))
    delete asMain.agent_id
    assertBlocked(runGuard(project, JSON.stringify(asMain)), 'path', '--agent')
    // An agent_type that isn't a string, or a malformed payload from anyone, still blocks.
    for (const value of [null, 7, ['data-curator'], { id: 'data-curator' }]) {
      assertBlocked(
        runGuard(
          project,
          payload('Edit', outsideSources, { agent_type: value })
        ),
        'payload',
        JSON.stringify(value)
      )
    }
    assertBlocked(
      runGuard(project, JSON.stringify({ tool_name: 'Edit', tool_input: {} })),
      'payload',
      'main session, no file_path'
    )
  })
})

test('D12: the exact settings command decides the same way from another directory', () => {
  withProject(
    ({ project, elsewhere }) => {
      const main = JSON.parse(
        payload('Edit', path.join(project, 'scripts/workflow.mjs'))
      )
      delete main.agent_type
      assert.equal(runHook(project, JSON.stringify(main), elsewhere).status, 0)
      const curator = runHook(
        project,
        payload('Edit', path.join(project, 'scripts/workflow.mjs')),
        elsewhere
      )
      assert.equal(curator.status, 2)
      assert.match(curator.stderr, /guard-writes: blocked/)
    },
    { copyGuard: true }
  )
})
