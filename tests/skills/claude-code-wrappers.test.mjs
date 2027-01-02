// Tests for scripts/build-claude-code.mjs (Claude Code wrappers). Node's built-in runner, no
// dependencies: part of `npm run test:skills`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CITING_RULE } from '../../scripts/workflow.mjs'
import {
  compare,
  render,
  write,
  validateConfig,
  splitFrontmatter,
  referencedSkills,
  GUARD_HOOK_COMMAND,
  COMPLETION_HOOK_COMMAND,
  WORKFLOW_ALLOWED_TOOLS
} from '../../scripts/build-claude-code.mjs'

const SKILL = `---
name: demo-check
description: Demo check: runs a script.
license: Apache-2.0
compatibility: Node 18+. Offline.
---

# Demo check

Run \`node skills/demo-check/scripts/demo.mjs <input>\`.
`
const AGENT =
  '# Demo agent\n\nUses `skills/demo-check/SKILL.md` and nothing else.\n'

function fixture(overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-wrappers-'))
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  put('agents/AGENTS.md', '# agents\n')
  put('agents/demo.md', AGENT)
  put('skills/demo-check/SKILL.md', SKILL)
  put('skills/demo-check/scripts/demo.mjs', 'export {}\n')
  const config = {
    version: 1,
    skillPrefix: 'fidb-',
    agents: {
      demo: {
        description: 'Demo reviewer used by the wrapper tests.',
        model: 'sonnet',
        effort: 'medium',
        tools: ['Read', 'Bash'],
        color: 'blue'
      }
    },
    skills: {
      'demo-check': {
        allowedTools: ['Bash(node skills/demo-check/scripts/demo.mjs *)']
      }
    },
    ...overrides
  }
  put('integrations/claude-code/config.json', JSON.stringify(config))
  return { root, put, config }
}

const cleanup = (root) => fs.rmSync(root, { recursive: true, force: true })

test('generates a subagent with model, effort, tools, preloaded prefixed skills and the verbatim prompt', () => {
  const { root } = fixture()
  try {
    const { outputs } = render(root)
    const agent = outputs.get('.claude/agents/demo.md')
    assert.match(agent, /^---\nname: demo\n/)
    assert.match(agent, /\nmodel: sonnet\n/)
    assert.match(agent, /\neffort: medium\n/)
    assert.match(agent, /\ntools: Read, Bash\n/)
    assert.match(agent, /\ndisallowedTools: WebFetch, WebSearch\n/)
    assert.match(agent, /\nskills:\n {2}- fidb-demo-check\n/)
    assert.match(agent, /\nomitClaudeMd: true\n/)
    assert.match(agent, /cannot edit or create files/)
    assert.ok(agent.endsWith(AGENT), 'the neutral prompt is included verbatim')
  } finally {
    cleanup(root)
  }
})

test('generates a prefixed skill copy with a quoted description and pre-approved script', () => {
  const { root } = fixture()
  try {
    const skill = render(root).outputs.get(
      '.claude/skills/fidb-demo-check/SKILL.md'
    )
    const { fields, body } = splitFrontmatter(skill)
    assert.equal(fields.name, 'fidb-demo-check')
    assert.equal(fields.description, 'Demo check: runs a script.')
    assert.match(
      skill,
      /allowed-tools:\n {2}- "Bash\(node skills\/demo-check\/scripts\/demo\.mjs \*\)"/
    )
    assert.ok(body.includes('# Demo check'))
  } finally {
    cleanup(root)
  }
})

test('--check passes after a build, then catches a stale file, a missing file and an unknown skill', () => {
  const { root, put } = fixture()
  try {
    write(root)
    let result = compare(root)
    assert.deepEqual(
      [result.stale, result.missing, result.unknown],
      [[], [], []]
    )
    fs.appendFileSync(path.join(root, '.claude/agents/demo.md'), 'hand edit\n')
    put('.claude/skills/rogue/SKILL.md', '---\nname: rogue\n---\n')
    fs.rmSync(path.join(root, '.claude/skills/fidb-demo-check/SKILL.md'))
    result = compare(root)
    assert.deepEqual(result.stale, ['.claude/agents/demo.md'])
    assert.deepEqual(result.missing, [
      '.claude/skills/fidb-demo-check/SKILL.md'
    ])
    assert.deepEqual(result.unknown, ['.claude/skills/rogue/SKILL.md'])
  } finally {
    cleanup(root)
  }
})

test('a source change makes the wrapper stale until rebuilt', () => {
  const { root, put } = fixture()
  try {
    write(root)
    put('agents/demo.md', `${AGENT}\nNew rule.\n`)
    assert.deepEqual(compare(root).stale, ['.claude/agents/demo.md'])
    write(root)
    assert.deepEqual(compare(root).stale, [])
  } finally {
    cleanup(root)
  }
})

test('config rules: no web tools, edit tools only for data-curator, valid model and effort, every agent configured', () => {
  const { root, config } = fixture()
  try {
    const bad = structuredClone(config)
    bad.agents.demo.tools = ['Read', 'WebFetch', 'Edit']
    bad.agents.demo.model = 'gpt-9'
    bad.agents.demo.effort = 'extreme'
    const problems = validateConfig(bad, root).join('\n')
    assert.match(problems, /tool WebFetch is not allowed/)
    assert.match(problems, /Edit is reserved for data-curator/)
    assert.match(problems, /model must be one of/)
    assert.match(problems, /effort must be one of/)
    fs.writeFileSync(path.join(root, 'agents/extra.md'), '# Extra\n')
    assert.match(
      validateConfig(config, root).join('\n'),
      /agents\/extra\.md has no entry/
    )
  } finally {
    cleanup(root)
  }
})

test("an allowed tool must run one of the skill's own scripts", () => {
  const { root, config } = fixture()
  try {
    const bad = structuredClone(config)
    bad.skills['demo-check'].allowedTools = ['Bash(curl *)']
    assert.match(
      validateConfig(bad, root).join('\n'),
      /must be Bash\(node skills\/demo-check\/scripts/
    )
  } finally {
    cleanup(root)
  }
})

test('an agent id that is not a plain name is rejected before any file is read or written', () => {
  const { root, config, put } = fixture()
  try {
    put('README.md', '# outside the agents folder\n')
    for (const id of ['../README', '../../escape', 'Demo', 'demo/nested', '']) {
      const bad = structuredClone(config)
      bad.agents = { [id]: config.agents.demo }
      assert.match(
        validateConfig(bad, root).join('\n'),
        /invalid id/,
        `id ${JSON.stringify(id)}`
      )
      put('integrations/claude-code/config.json', JSON.stringify(bad))
      assert.throws(() => write(root), /invalid id/)
    }
    assert.equal(fs.existsSync(path.join(root, '.claude')), false)
    assert.equal(
      fs.readFileSync(path.join(root, 'README.md'), 'utf-8'),
      '# outside the agents folder\n'
    )
  } finally {
    cleanup(root)
  }
})

test('an agent that references an unconfigured skill fails the build', () => {
  const { root, put } = fixture()
  try {
    put('agents/demo.md', `${AGENT}Also \`skills/missing/SKILL.md\`.\n`)
    assert.throws(() => render(root), /skills\/missing\/SKILL\.md/)
  } finally {
    cleanup(root)
  }
})

test('referencedSkills keeps first-seen order without duplicates', () => {
  assert.deepEqual(
    referencedSkills('skills/b/SKILL.md skills/a/SKILL.md skills/b/SKILL.md'),
    ['b', 'a']
  )
})

const GUARD_BLOCK = [
  'hooks:',
  '  PreToolUse:',
  "    - matcher: 'Edit|Write'",
  '      hooks:',
  '        - type: command',
  `          command: 'node "$CLAUDE_PROJECT_DIR/scripts/guard-writes.mjs" || exit 2'`
].join('\n')

test('the write guard hook appears only for agents with Edit or Write, with the fail-closed command', () => {
  assert.equal(
    GUARD_HOOK_COMMAND,
    'node "$CLAUDE_PROJECT_DIR/scripts/guard-writes.mjs" || exit 2'
  )
  const { root, put, config } = fixture()
  try {
    put(
      'agents/data-curator.md',
      '# Curator\n\nUses `skills/demo-check/SKILL.md`.\n'
    )
    const withCurator = structuredClone(config)
    withCurator.agents['data-curator'] = {
      description: 'Curator used by the wrapper tests, with edit tools.',
      model: 'sonnet',
      effort: 'medium',
      tools: ['Read', 'Bash', 'Edit', 'Write'],
      color: 'purple'
    }
    put('integrations/claude-code/config.json', JSON.stringify(withCurator))
    const { outputs } = render(root)
    const curator = outputs.get('.claude/agents/data-curator.md')
    const frontmatter = curator.split('\n---\n')[0]
    assert.ok(
      frontmatter.includes(`\n${GUARD_BLOCK}`),
      'guard hook in frontmatter'
    )
    assert.equal(
      curator.split('guard-writes.mjs" || exit 2').length,
      2,
      'exactly one hook command'
    )
    assert.match(curator, /That hook runs only in a \*\*trusted\*\* folder/)
    assert.match(
      curator,
      /In an untrusted folder .* use the default permission mode/
    )
    const demo = outputs.get('.claude/agents/demo.md')
    assert.doesNotMatch(demo, /guard-writes|PreToolUse|trusted/)
  } finally {
    cleanup(root)
  }
})

test('the committed wrappers carry the guard hook for data-curator and no other agent', () => {
  const root = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../..'
  )
  const dir = path.join(root, '.claude/agents')
  for (const name of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, name), 'utf-8')
    const frontmatter = text.split('\n---\n')[0]
    const tools = /\ntools: (.*)\n/.exec(frontmatter)[1].split(', ')
    const edits = tools.includes('Edit') || tools.includes('Write')
    assert.equal(frontmatter.includes(`\n${GUARD_BLOCK}`), edits, name)
    assert.equal(edits, name === 'data-curator.md', name)
  }
})

const STOP_BLOCK = [
  '  Stop:',
  '    - hooks:',
  '        - type: command',
  `          command: 'node "$CLAUDE_PROJECT_DIR/scripts/workflow.mjs" hook'`
].join('\n')

test('0.5 D11: every agent gets the record-mode completion hook as a frontmatter Stop hook', () => {
  assert.equal(
    COMPLETION_HOOK_COMMAND,
    'node "$CLAUDE_PROJECT_DIR/scripts/workflow.mjs" hook'
  )
  const root = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../..'
  )
  const dir = path.join(root, '.claude/agents')
  const names = fs.readdirSync(dir)
  assert.equal(names.length, 6)
  for (const name of names) {
    const frontmatter = fs
      .readFileSync(path.join(dir, name), 'utf-8')
      .split('\n---\n')[0]
    const edits = name === 'data-curator.md'
    const expected = edits
      ? `\n${GUARD_BLOCK}\n${STOP_BLOCK}`
      : `\nhooks:\n${STOP_BLOCK}`
    assert.ok(frontmatter.endsWith(expected), name)
    // Record mode never blocks: no `|| exit 2` on the completion hook, and one Stop hook.
    assert.equal(frontmatter.split('workflow.mjs" hook').length, 2, name)
    assert.doesNotMatch(frontmatter, /SubagentStop/, name)
  }
})

test('AC 9: /fidb-wf-data-change and /fidb-wf-data-fix are generated, typed only, with exactly four allowed rules', () => {
  assert.deepEqual(WORKFLOW_ALLOWED_TOOLS, [
    'Bash(node scripts/workflow.mjs plan *)',
    'Bash(node scripts/workflow.mjs status *)',
    'Bash(node scripts/workflow.mjs check *)',
    'Bash(node scripts/workflow.mjs gates *)'
  ])
  const root = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../..'
  )
  const { outputs } = render(root)
  for (const id of ['data-change', 'data-fix']) {
    const file = `.claude/skills/fidb-wf-${id}/SKILL.md`
    const text = outputs.get(file)
    assert.ok(text, file)
    assert.equal(fs.readFileSync(path.join(root, file), 'utf-8'), text)
    const frontmatter = text.split('\n---\n')[0]
    assert.match(frontmatter, new RegExp(`\nname: fidb-wf-${id}\n`))
    assert.match(frontmatter, /\ndisable-model-invocation: true\n/)
    const rules = [...frontmatter.matchAll(/^ {2}- "(.*)"$/gm)].map(
      (match) => match[1]
    )
    assert.deepEqual(rules, WORKFLOW_ALLOWED_TOOLS, id)
    assert.doesNotMatch(frontmatter, /start \*|run-scripts \*|confirm|finish/)
    assert.match(text, new RegExp(`workflow.mjs start ${id} --base`))
    assert.match(text, /gates <run id>/)
  }
  assert.match(
    outputs.get('.claude/skills/fidb-wf-data-fix/SKILL.md'),
    /--targets <ids>[\s\S]*subagent_type` `data-curator`/
  )
})

test('each /fidb-wf-* procedure checks for Grep and Glob and prints the citing rule once', () => {
  const root = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../..'
  )
  const { outputs } = render(root)
  for (const id of ['data-change', 'data-fix']) {
    const text = outputs.get(`.claude/skills/fidb-wf-${id}/SKILL.md`)
    assert.equal(text.split(CITING_RULE).length - 1, 1, id)
    assert.ok(text.includes(`\`\`\`text\n${CITING_RULE}\n\`\`\``), id)
    assert.match(text, /it ends with the citing rule below/)
    assert.match(
      text,
      /\*\*Prerequisite: Grep and Glob\.\*\*[^\n]*claude --tools "Task,Bash,Read,Edit,Write,Grep,Glob,Skill,ToolSearch"/
    )
    assert.match(
      text,
      /and scripts\/workflow\.mjs|, scripts\/workflow\.mjs and /
    )
  }
})

test('a workflow entry must name a workflow in workflows.json, with a short description', () => {
  const { root, put, config } = fixture()
  try {
    put(
      'workflows/workflows.json',
      JSON.stringify({ workflows: [{ id: 'demo-flow', steps: [] }] })
    )
    const bad = structuredClone(config)
    bad.workflows = {
      'no-such-flow': { description: 'A workflow that does not exist.' },
      'demo-flow': { description: 'short', extra: true },
      '../x': { description: 'An id that is not a plain name.' }
    }
    const problems = validateConfig(bad, root)
    assert.ok(problems.some((p) => /no-such-flow: not defined/.test(p)))
    assert.ok(problems.some((p) => /demo-flow: description/.test(p)))
    assert.ok(problems.some((p) => /demo-flow: unknown field extra/.test(p)))
    assert.ok(problems.some((p) => /"\.\.\/x": invalid id/.test(p)))
  } finally {
    cleanup(root)
  }
})
