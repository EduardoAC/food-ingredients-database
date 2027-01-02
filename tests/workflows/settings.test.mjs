// Checks the committed Claude Code permission rules (R8, R10): benchmark material and the
// settings file are denied, the older protections are still there, and no allow rule opens
// a way to the benchmark. Also checks the settings write guard (0.5 D12, AC 10) and that the
// workflow sign-off (`confirm`, `finish`) stays an ask rule.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const settingsPath = fileURLToPath(
  new URL('../../.claude/settings.json', import.meta.url)
)
const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
const { allow = [], ask = [], deny = [] } = settings.permissions ?? {}

// A person confirms the sign-off: these stay ask rules, and nothing pre-approves them.
const SIGN_OFF_ASKS = [
  'Bash(node scripts/workflow.mjs confirm *)',
  'Bash(node scripts/workflow.mjs finish *)'
]

const SIGN_OFF_USES = [
  ['Bash', 'node scripts/workflow.mjs confirm run-1'],
  ['Bash', 'node scripts/workflow.mjs finish run-1']
]

const NEW_DENIES = [
  'Read(./evaluation/**)',
  'Read(./reports/benchmark/**)',
  'Edit(./.claude/settings.json)'
]

const EXISTING_DENIES = [
  'WebFetch',
  'WebSearch',
  'Bash(curl *)',
  'Bash(wget *)',
  'Bash(npx skills *)',
  'Bash(gh skill *)',
  'Bash(git push)',
  'Bash(git push *)',
  'Read(./.env)',
  'Read(./.env.*)',
  'Read(./evaluation/benchmark/answer-key.json)',
  'Edit(./database/fdc/**)',
  'Edit(./src/local/bundledShards.ts)',
  'Edit(./third_party/skills.lock.json)',
  'Edit(./.claude/agents/**)',
  'Edit(./.claude/skills/**)'
]

// Tool uses that must never be pre-approved.
const BENCHMARK_USES = [
  ['Read', './evaluation/benchmark/answer-key.json'],
  ['Read', './evaluation/benchmark/input.json'],
  ['Read', 'evaluation/AGENTS.md'],
  ['Read', './reports/benchmark/score.json'],
  ['Grep', './evaluation/benchmark'],
  ['Glob', './evaluation/**'],
  [
    'Bash',
    'node evaluation/benchmark/score.mjs reports/reviews/food-chemist.md'
  ],
  ['Bash', 'node ./evaluation/benchmark/score.mjs fc.md'],
  ['Bash', 'node evaluation/benchmark/build-benchmark.mjs'],
  ['Bash', 'cat evaluation/benchmark/answer-key.json'],
  ['Bash', 'cat reports/benchmark/score.json']
]

function parseRule(rule) {
  const match = /^([A-Za-z]+)(?:\((.*)\))?$/.exec(rule)
  assert.ok(match, `unparseable rule: ${rule}`)
  return { tool: match[1], pattern: match[2] }
}

// A conservative reading of a rule pattern: `*` and `**` match anything, including `/`.
// Over-matching can only make this test stricter.
function patternMatches(pattern, value) {
  if (pattern === undefined) return true
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  const normalise = (v) => v.replace(/^\.\//, '')
  const re = new RegExp(`^${escaped}$`)
  return (
    re.test(value) ||
    re.test(normalise(value)) ||
    new RegExp(`^${normalise(escaped)}$`).test(normalise(value))
  )
}

function ruleMatches(rule, tool, value) {
  const parsed = parseRule(rule)
  if (parsed.tool !== tool) return false
  return patternMatches(parsed.pattern, value)
}

test('deny holds the benchmark and settings-file rules', () => {
  for (const rule of NEW_DENIES)
    assert.ok(deny.includes(rule), `missing deny: ${rule}`)
})

test('deny keeps the existing protections', () => {
  for (const rule of EXISTING_DENIES)
    assert.ok(deny.includes(rule), `missing deny: ${rule}`)
})

test('no allow rule matches benchmark material or the scorer', () => {
  for (const rule of allow) {
    assert.doesNotMatch(
      rule,
      /evaluation|score\.mjs|reports\/benchmark/,
      `allow rule names benchmark material: ${rule}`
    )
    for (const [tool, value] of BENCHMARK_USES) {
      assert.ok(
        !ruleMatches(rule, tool, value),
        `allow rule ${rule} matches ${tool} ${value}`
      )
    }
  }
})

test('ask holds the workflow sign-off rules, and no allow rule pre-approves them', () => {
  for (const rule of SIGN_OFF_ASKS)
    assert.ok(ask.includes(rule), `missing ask: ${rule}`)
  for (const rule of allow) {
    for (const [tool, value] of SIGN_OFF_USES) {
      assert.ok(
        !ruleMatches(rule, tool, value),
        `allow rule ${rule} matches ${tool} ${value}`
      )
    }
  }
})

test('the rule matcher itself catches broad rules', () => {
  assert.ok(
    ruleMatches('Bash(node *)', 'Bash', 'node evaluation/benchmark/score.mjs x')
  )
  assert.ok(
    ruleMatches('Read', 'Read', './evaluation/benchmark/answer-key.json')
  )
  assert.ok(
    ruleMatches(
      'Read(./evaluation/**)',
      'Read',
      './evaluation/benchmark/input.json'
    )
  )
  assert.ok(
    !ruleMatches(
      'Bash(npm run check:claude)',
      'Bash',
      'node evaluation/benchmark/score.mjs x'
    )
  )
})

test('AC 10: the settings guard (0.5 D12) is present and exact, and the only hook', () => {
  assert.deepEqual(settings.hooks, {
    PreToolUse: [
      {
        matcher: 'Edit|Write',
        hooks: [
          {
            type: 'command',
            command:
              'node "$CLAUDE_PROJECT_DIR/scripts/guard-writes.mjs" || exit 2'
          }
        ]
      }
    ]
  })
})
