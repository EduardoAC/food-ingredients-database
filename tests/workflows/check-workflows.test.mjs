// Tests for scripts/check-workflows.mjs (R6). Node's built-in runner, no dependencies: part
// of `npm run test:skills`. Each failing fixture is the committed workflows.json with one
// change, written to a mkdtemp folder and checked with --file; this checkout is only read.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkDefinitions } from '../../scripts/check-workflows.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (relative) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, relative), 'utf-8'))
const DOC = read('workflows/workflows.json')
const LOCK = read('third_party/skills.lock.json')

const clone = () => structuredClone(DOC)
const workflow = (doc) => doc.workflows[0]
const step = (doc, id) => workflow(doc).steps.find((item) => item.id === id)

function runCli(doc) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-workflows-'))
  try {
    const file = path.join(dir, 'workflows.json')
    fs.writeFileSync(file, JSON.stringify(doc))
    return spawnSync(
      process.execPath,
      ['scripts/check-workflows.mjs', '--file', file],
      { cwd: ROOT, encoding: 'utf-8' }
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('the committed definitions pass', () => {
  assert.deepEqual(checkDefinitions(DOC, { root: ROOT, lock: LOCK }), [])
  const result = spawnSync(process.execPath, ['scripts/check-workflows.mjs'], {
    cwd: ROOT,
    encoding: 'utf-8'
  })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /check-workflows: OK/)
})

test('no committed workflow declares a write to database/fdc/ (AC 5)', () => {
  for (const item of DOC.workflows) {
    for (const entry of item.steps) {
      assert.ok(!String(entry.output).startsWith('database/fdc'), entry.id)
    }
  }
})

/** One failing fixture per R6 rule: [name, change, expected problem]. */
const FIXTURES = [
  [
    'wrong file shape',
    (doc) => {
      delete workflow(doc).budget
      workflow(doc).steps[0].kind = 'shell'
    },
    /budget must hold agentRuns|kind must be one of/
  ],
  [
    'unknown field',
    (doc) => {
      step(doc, 'food-chemist').command = 'rm -rf /'
    },
    /unknown field "command"/
  ],
  [
    'duplicated workflow id',
    (doc) => {
      doc.workflows.push(structuredClone(workflow(doc)))
    },
    /duplicate workflow id/
  ],
  [
    'duplicated step id',
    (doc) => {
      step(doc, 'dietitian').id = 'nutrition-scientist'
    },
    /duplicate step id/
  ],
  [
    'when uses an unknown flag',
    (doc) => {
      step(doc, 'dietitian').when = 'namesOrTagsChanged || allergensChanged'
    },
    /when uses unknown flag allergensChanged/
  ],
  [
    'unknown agent',
    (doc) => {
      step(doc, 'dietitian').agent = 'chef'
    },
    /unknown agent "chef"/
  ],
  [
    'skill missing from the agent envelope',
    (doc) => {
      step(doc, 'dietitian').skills = ['composition-checks', 'outlier-screen']
    },
    /skill outlier-screen is not in dietitian's envelope/
  ],
  [
    'skill missing from the lock',
    (doc) => {
      step(doc, 'run-scripts').skills = ['composition-checks', 'web-search']
    },
    /skill web-search is not in the lock/
  ],
  [
    'input that is neither an earlier step nor a repo path',
    (doc) => {
      step(doc, 'food-chemist').inputs = ['database/sources/missing.json']
    },
    /input database\/sources\/missing\.json is not an earlier step or an existing repo path/
  ],
  [
    'input from a later step',
    (doc) => {
      step(doc, 'food-chemist').inputs.push('gates')
    },
    /input gates is not an earlier step/
  ],
  [
    'output outside reports/runs/',
    (doc) => {
      step(doc, 'food-chemist').output = 'database/fdc/shards/0000.json'
    },
    /output "database\/fdc\/shards\/0000\.json" is outside reports\/runs\/\{run\}\//
  ],
  [
    'database/sources output from an agent other than data-curator',
    (doc) => {
      step(doc, 'dietitian').output =
        'database/sources/additional-ingredients.json'
    },
    /is outside reports\/runs\/\{run\}\/ \(only data-curator/
  ],
  [
    'benchmark input',
    (doc) => {
      step(doc, 'food-chemist').inputs.push('evaluation/benchmark/input.json')
      step(doc, 'dietitian').inputs.push('reports/benchmark/food-chemist.md')
    },
    /input evaluation\/benchmark\/input\.json is benchmark material/
  ],
  [
    'agent steps exceed the budget',
    (doc) => {
      workflow(doc).budget.agentRuns = 3
    },
    /4 agent steps exceed budget\.agentRuns \(3\)/
  ],
  [
    'trigger names no path',
    (doc) => {
      workflow(doc).trigger.paths = []
    },
    /trigger names no path/
  ]
]

for (const [name, change, expected] of FIXTURES) {
  test(`fails: ${name}`, () => {
    const doc = clone()
    change(doc)
    const problems = checkDefinitions(doc, { root: ROOT, lock: LOCK })
    assert.ok(
      problems.some((problem) => expected.test(problem)),
      `expected ${expected}, got:\n${problems.join('\n')}`
    )
    const result = runCli(doc)
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.match(result.stdout, expected)
  })
}

test('the benchmark rule covers reports/benchmark/ too', () => {
  const doc = clone()
  step(doc, 'dietitian').inputs.push('reports/benchmark/food-chemist.md')
  const problems = checkDefinitions(doc, { root: ROOT, lock: LOCK })
  assert.ok(
    problems.some((problem) =>
      /reports\/benchmark\/food-chemist\.md is benchmark material/.test(problem)
    )
  )
})

test('data-curator may declare database/sources/*.json as its output', () => {
  const doc = clone()
  const curator = {
    id: 'draft',
    kind: 'agent',
    agent: 'data-curator',
    skills: ['source-review'],
    inputs: ['database/sources/additional-ingredients.json'],
    output: 'database/sources/additional-ingredients.json',
    report: 'reports/runs/{run}/draft.md',
    brief: 'Draft the change.'
  }
  workflow(doc).steps.splice(1, 0, curator)
  workflow(doc).budget.agentRuns = 5
  assert.deepEqual(checkDefinitions(doc, { root: ROOT, lock: LOCK }), [])
  delete curator.report
  assert.ok(
    checkDefinitions(doc, { root: ROOT, lock: LOCK }).some((problem) =>
      problem.includes('needs a report file inside reports/runs/{run}/')
    )
  )
  curator.report = 'reports/runs/{run}/draft.md'
  curator.output = 'database/sources/../../scripts/x.json'
  assert.ok(checkDefinitions(doc, { root: ROOT, lock: LOCK }).length > 0)
})

test('an unreadable file or an unknown option exits 2', () => {
  const missing = spawnSync(
    process.execPath,
    ['scripts/check-workflows.mjs', '--file', 'no/such/workflows.json'],
    { cwd: ROOT, encoding: 'utf-8' }
  )
  assert.equal(missing.status, 2)
  const option = spawnSync(
    process.execPath,
    ['scripts/check-workflows.mjs', '--fix'],
    { cwd: ROOT, encoding: 'utf-8' }
  )
  assert.equal(option.status, 2)
})

// ----------------------------------------------------------- data-fix (0.5 R13, manual triggers)

const fix = (doc) => doc.workflows.find((item) => item.id === 'data-fix')
const fixStep = (doc, id) => fix(doc).steps.find((item) => item.id === id)
const problemsOf = (doc) => checkDefinitions(doc, { root: ROOT, lock: LOCK })

test('data-fix is manual, drafts first, routes before every when, and passes', () => {
  const doc = clone()
  assert.deepEqual(fix(doc).trigger, { manual: true })
  assert.deepEqual(
    fix(doc)
      .steps.map((item) => item.id)
      .slice(0, 3),
    ['draft', 'route', 'run-scripts']
  )
  assert.equal(fixStep(doc, 'draft').agent, 'data-curator')
  assert.ok(fixStep(doc, 'draft').inputs.includes('reference/fdc/'))
  assert.match(
    fixStep(doc, 'sync').brief,
    /mealCoverageDatabase\.test\.ts green/
  )
  assert.match(
    fixStep(doc, 'sync').brief,
    /never a reason to widen the tolerance/
  )
  assert.deepEqual(problemsOf(doc), [])
})

const FIX_FIXTURES = [
  [
    'a manual trigger with paths',
    (doc) => {
      fix(doc).trigger.paths = ['database/sources/*.json']
    },
    /a manual trigger is exactly \{ "manual": true \}/
  ],
  [
    'a manual trigger that is false',
    (doc) => {
      fix(doc).trigger.manual = false
    },
    /a manual trigger is exactly/
  ],
  [
    'a manual workflow with no draft step',
    (doc) => {
      delete fixStep(doc, 'draft').output
      fixStep(doc, 'draft').output = 'reports/runs/{run}/draft.md'
      delete fixStep(doc, 'draft').report
    },
    /a manual workflow needs a data-curator step that drafts a source file/
  ],
  [
    'two route steps',
    (doc) => {
      fix(doc).steps.splice(2, 0, {
        ...fixStep(doc, 'route'),
        id: 'route-again'
      })
    },
    /one route step at most/
  ],
  [
    'a route step after a step with a when',
    (doc) => {
      const steps = fix(doc).steps
      const route = steps.splice(1, 1)[0]
      route.inputs = ['draft']
      steps.splice(
        steps.findIndex((item) => item.id === 'nutrition-scientist') + 1,
        0,
        route
      )
    },
    /the route step must come before every step with a when/
  ],
  [
    'a route step with no draft before it',
    (doc) => {
      workflow(doc).steps.splice(0, 0, {
        id: 'route',
        kind: 'route',
        output: 'reports/runs/{run}/run.json',
        brief: 'Route.'
      })
    },
    /a route step needs an earlier data-curator step/
  ],
  [
    "the reference store as another agent's input",
    (doc) => {
      fixStep(doc, 'food-chemist').inputs.push('reference/fdc/')
    },
    /only data-curator takes reference\/fdc\/ as an input/
  ],
  [
    'a report field on a step that drafts nothing',
    (doc) => {
      fixStep(doc, 'food-chemist').report = 'reports/runs/{run}/x.md'
    },
    /only a step that drafts a source file has a report field/
  ]
]

for (const [name, change, expected] of FIX_FIXTURES) {
  test(`check-workflows fails: ${name}`, () => {
    const doc = clone()
    change(doc)
    const problems = problemsOf(doc)
    assert.ok(
      problems.some((problem) => expected.test(problem)),
      problems.join('\n')
    )
    const result = runCli(doc)
    assert.equal(result.status, 1)
  })
}
