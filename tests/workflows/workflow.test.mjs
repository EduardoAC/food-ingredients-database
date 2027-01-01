// Tests for scripts/workflow.mjs (R3, R5, AC 3, N6). Node's built-in runner, no dependencies:
// part of `npm run test:skills`. Every test works in a mkdtemp copy of the files the runner
// needs, never in this checkout.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateWhen, parseWhen, whenFlags } from '../../scripts/workflow.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const FIXTURES = path.join(ROOT, 'tests/fixtures/workflows')
const REPORT = fs.readFileSync(
  path.join(FIXTURES, 'agent-reports/food-chemist-2.md'),
  'utf-8'
)
const SOURCE = 'database/sources/additional-ingredients.json'
const FLAG_NAMES = [
  'nutrientsChanged',
  'zerosChanged',
  'namesOrTagsChanged',
  'compositesInvolved',
  'newSource'
]
const FLAG_SETS = {
  'nutrients-only': { nutrientsChanged: true },
  none: {},
  'names-only': { namesOrTagsChanged: true },
  all: Object.fromEntries(FLAG_NAMES.map((name) => [name, true]))
}
const flagsFor = (set) =>
  Object.fromEntries(FLAG_NAMES.map((name) => [name, set[name] === true]))

/** A throwaway repository with what the runner reads. */
function makeCopy() {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-'))
  )
  const copy = (relative) =>
    fs.cpSync(path.join(ROOT, relative), path.join(dir, relative), {
      recursive: true
    })
  for (const relative of [
    'workflows/workflows.json',
    'agents',
    'skills',
    'docs/context',
    'database/AGENTS.md',
    SOURCE,
    'scripts/workflow.mjs',
    'scripts/route-change.mjs'
  ]) {
    copy(relative)
  }
  // The fixture report is a real food-chemist 0.1.1 output: match its agent card.
  const card = path.join(dir, 'agents/food-chemist.md')
  fs.writeFileSync(
    card,
    fs
      .readFileSync(card, 'utf-8')
      .replace(/^\| Version {6}\| \d+\.\d+\.\d+ /m, '| Version      | 0.1.1 ')
  )
  for (const [name, set] of Object.entries(FLAG_SETS)) {
    fs.writeFileSync(
      path.join(dir, `flags-${name}.json`),
      JSON.stringify({ workflows: ['data-change'], flags: flagsFor(set) })
    )
  }
  const run = (...args) =>
    spawnSync(process.execPath, ['scripts/workflow.mjs', ...args], {
      cwd: dir,
      encoding: 'utf-8'
    })
  const readRun = (id) =>
    JSON.parse(
      fs.readFileSync(path.join(dir, 'reports/runs', id, 'run.json'), 'utf-8')
    )
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true })
  return { dir, run, readRun, cleanup }
}

/** start + run-scripts with the AC 2 flags; returns the run id. */
function startedRun(copy) {
  const started = copy.run(
    'start',
    'data-change',
    '--base',
    '32c57b8',
    '--flags',
    'flags-nutrients-only.json'
  )
  assert.equal(started.status, 0, started.stderr)
  const id = started.stdout.trim()
  const scripts = copy.run('run-scripts', id)
  assert.equal(scripts.status, 0, scripts.stderr)
  return id
}

const statuses = (run) =>
  Object.fromEntries(run.steps.map((step) => [step.id, step.status]))

test('when expressions parse, evaluate and list their flags', () => {
  assert.deepEqual(whenFlags('a || (b && !c)').sort(), ['a', 'b', 'c'])
  assert.equal(evaluateWhen('a || b', { a: false, b: true }), true)
  assert.equal(evaluateWhen('!(a && b)', { a: true, b: true }), false)
  assert.throws(() => parseWhen('a ||'))
  assert.throws(() => parseWhen('a b'))
  assert.throws(() => parseWhen('a | b'))
})

for (const name of Object.keys(FLAG_SETS)) {
  test(`plan data-change matches its snapshot: ${name}`, () => {
    const copy = makeCopy()
    try {
      const result = copy.run(
        'plan',
        'data-change',
        '--flags',
        `flags-${name}.json`
      )
      assert.equal(result.status, 0, result.stderr)
      const snapshot = fs.readFileSync(
        path.join(FIXTURES, 'plans', `${name}.json`),
        'utf-8'
      )
      assert.deepEqual(JSON.parse(result.stdout), JSON.parse(snapshot))
      // Same input, same bytes.
      assert.equal(
        copy.run('plan', 'data-change', '--flags', `flags-${name}.json`).stdout,
        result.stdout
      )
    } finally {
      copy.cleanup()
    }
  })
}

test('the plan shows the parallel review group', () => {
  const copy = makeCopy()
  try {
    const all = JSON.parse(
      copy.run('plan', 'data-change', '--flags', 'flags-all.json').stdout
    )
    assert.deepEqual(all.parallelGroups, {
      review: ['nutrition-scientist', 'dietitian', 'formulation-scientist']
    })
    const none = JSON.parse(
      copy.run('plan', 'data-change', '--flags', 'flags-none.json').stdout
    )
    assert.deepEqual(none.parallelGroups, {})
    assert.deepEqual(
      none.steps
        .filter((step) => step.status === 'skipped')
        .map((step) => step.id),
      ['nutrition-scientist', 'dietitian', 'formulation-scientist']
    )
  } finally {
    copy.cleanup()
  }
})

test('AC 3: after start and run-scripts the script step is done, agents and the maintainer step pending', () => {
  const copy = makeCopy()
  try {
    const id = startedRun(copy)
    assert.equal(
      fs.readFileSync(path.join(copy.dir, 'reports/runs/ACTIVE'), 'utf-8'),
      `${id}\n`
    )
    const run = copy.readRun(id)
    assert.deepEqual(statuses(run), {
      'run-scripts': 'done',
      'food-chemist': 'pending',
      'nutrition-scientist': 'pending',
      dietitian: 'skipped',
      'formulation-scientist': 'skipped',
      check: 'pending',
      gates: 'pending',
      sync: 'pending'
    })
    assert.match(
      run.steps.find((step) => step.id === 'dietitian').reason,
      /when .* is false/
    )
    assert.equal(run.base, '32c57b8')
    assert.ok(/^[0-9a-f]{64}$/.test(run.inputs[SOURCE]))
    const scriptStep = run.steps.find((step) => step.id === 'run-scripts')
    assert.deepEqual(Object.keys(scriptStep.outputHashes).sort(), [
      `reports/runs/${id}/scripts/composition-checks.json`,
      `reports/runs/${id}/scripts/outlier-screen.json`
    ])
    const status = copy.run('status', id)
    assert.equal(status.status, 0)
    assert.match(status.stdout, /dietitian\s+skipped\s+when/)
  } finally {
    copy.cleanup()
  }
})

test('a second start while a run is active is refused', () => {
  const copy = makeCopy()
  try {
    const id = startedRun(copy)
    const again = copy.run(
      'start',
      'data-change',
      '--base',
      '32c57b8',
      '--flags',
      'flags-none.json'
    )
    assert.equal(again.status, 1)
    assert.match(again.stderr, new RegExp(`Run ${id} is active`))
    assert.equal(fs.readdirSync(path.join(copy.dir, 'reports/runs')).length, 2)
  } finally {
    copy.cleanup()
  }
})

function checkWith(copy, id, text, name = 'report.md') {
  fs.writeFileSync(path.join(copy.dir, name), text)
  return copy.run('check', id, 'food-chemist', name)
}

test('check passes the real food-chemist report and records it', () => {
  const copy = makeCopy()
  try {
    const id = startedRun(copy)
    const result = checkWith(copy, id, REPORT)
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const step = copy
      .readRun(id)
      .steps.find((item) => item.id === 'food-chemist')
    assert.equal(step.status, 'done')
    assert.equal(step.check.passed, true)
    assert.equal(step.check.citation.errors, 0)
    assert.equal(step.check.report.path, 'report.md')
  } finally {
    copy.cleanup()
  }
})

test('check fails a wrong agent, a wrong version, a nonexistent id and an id with the wrong target', () => {
  const copy = makeCopy()
  try {
    const id = startedRun(copy)
    const cases = [
      [
        REPORT.replace('"agent": "food-chemist"', '"agent": "dietitian"'),
        /agent is "dietitian", expected food-chemist/
      ],
      [
        REPORT.replace('"promptVersion": "0.1.1"', '"promptVersion": "0.1.0"'),
        /promptVersion is "0\.1\.0", the agent card says 0\.1\.1/
      ],
      [REPORT.replaceAll('DC-036', 'DC-999'), /citation check: \d+ error/],
      // DC-008 exists, but for ing_chickpeas, not for the rashers finding that cites it.
      [REPORT.replaceAll('DC-036', 'DC-008'), /citation check: \d+ error/]
    ]
    for (const [text, problem] of cases) {
      assert.notEqual(text, REPORT)
      const result = checkWith(copy, id, text)
      assert.equal(result.status, 1, result.stdout)
      assert.match(result.stdout, problem)
      assert.equal(
        copy.readRun(id).steps.find((item) => item.id === 'food-chemist')
          .status,
        'failed'
      )
    }
    const wrongTarget = checkWith(
      copy,
      id,
      REPORT.replaceAll('DC-036', 'DC-008')
    )
    assert.match(wrongTarget.stdout, /DC-008/)
    // A passing check afterwards clears the failure.
    assert.equal(checkWith(copy, id, REPORT).status, 0)
  } finally {
    copy.cleanup()
  }
})

test('check and gates fail after an input changes', () => {
  const copy = makeCopy()
  try {
    const id = startedRun(copy)
    assert.equal(checkWith(copy, id, REPORT).status, 0)
    const source = path.join(copy.dir, SOURCE)
    fs.writeFileSync(
      source,
      fs
        .readFileSync(source, 'utf-8')
        .replace('"carbsPer100g": 12.0', '"carbsPer100g": 12.5')
    )
    const checked = checkWith(copy, id, REPORT)
    assert.equal(checked.status, 1)
    assert.match(checked.stdout, /inputs changed since start: rerun/)
    const gated = copy.run('gates', id)
    assert.equal(gated.status, 1)
    assert.match(gated.stdout, /blocked: inputs changed since start: rerun/)
    const gatesFile = JSON.parse(
      fs.readFileSync(
        path.join(copy.dir, 'reports/runs', id, 'gates.json'),
        'utf-8'
      )
    )
    assert.equal(gatesFile.verdict, 'blocked')
  } finally {
    copy.cleanup()
  }
})

test('gates block pending agents and open domain errors; confirm and finish work on a blocked run', () => {
  const copy = makeCopy()
  try {
    const id = startedRun(copy)
    assert.equal(checkWith(copy, id, REPORT).status, 0)
    const gated = copy.run('gates', id)
    assert.equal(gated.status, 1)
    assert.match(gated.stdout, /blocked: food-chemist: 1 open domain error/)
    assert.match(gated.stdout, /blocked: nutrition-scientist is pending/)
    let run = copy.readRun(id)
    assert.equal(run.steps.find((step) => step.id === 'gates').status, 'failed')
    assert.equal(run.steps.find((step) => step.id === 'sync').status, 'pending')

    const confirmed = copy.run('confirm', id, 'sync', '--by', 'Test Maintainer')
    assert.equal(confirmed.status, 0, confirmed.stderr)
    run = copy.readRun(id)
    const sync = run.steps.find((step) => step.id === 'sync')
    assert.equal(sync.status, 'done')
    assert.equal(sync.confirmedBy, 'Test Maintainer')
    assert.equal(sync.gatesVerdictAtConfirm, 'blocked')
    assert.equal(copy.run('confirm', id, 'food-chemist', '--by', 'x').status, 2)
    assert.equal(copy.run('confirm', id, 'sync', '--by', '<script>').status, 2)

    const finished = copy.run('finish', id)
    assert.equal(finished.status, 0, finished.stderr)
    assert.ok(!fs.existsSync(path.join(copy.dir, 'reports/runs/ACTIVE')))
    assert.ok(copy.readRun(id).finishedAt)
  } finally {
    copy.cleanup()
  }
})

test('check, gates, status and finish refuse a run given as .., an absolute path elsewhere, or a symlinked run folder', () => {
  const copy = makeCopy()
  const outside = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-outside-'))
  )
  try {
    const id = startedRun(copy)
    const runs = path.join(copy.dir, 'reports/runs')
    // A run-shaped folder outside, linked in under a valid run id, and a link to the real run.
    const fake = path.join(outside, '20270101T000000Z-data-change')
    fs.cpSync(path.join(runs, id), fake, { recursive: true })
    fs.symlinkSync(fake, path.join(runs, '20270101T000001Z-data-change'))
    fs.symlinkSync(
      path.join(runs, id),
      path.join(runs, '20270101T000002Z-data-change')
    )
    const before = fs.readFileSync(path.join(fake, 'run.json'), 'utf-8')
    const realBefore = fs.readFileSync(path.join(runs, id, 'run.json'), 'utf-8')
    const bad = [
      '..',
      '../..',
      `reports/runs/${id}/..`,
      'reports',
      outside,
      fake,
      '20270101T000001Z-data-change',
      'reports/runs/20270101T000001Z-data-change',
      '20270101T000002Z-data-change',
      path.join(runs, '20270101T000002Z-data-change'),
      ''
    ]
    for (const value of bad) {
      for (const args of [
        ['check', value, 'food-chemist', 'x.md'],
        ['gates', value],
        ['status', value],
        ['finish', value]
      ]) {
        const result = copy.run(...args)
        assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`)
        assert.match(result.stderr, /directly under reports\/runs\//)
      }
    }
    assert.equal(fs.readFileSync(path.join(fake, 'run.json'), 'utf-8'), before)
    assert.equal(
      fs.readFileSync(path.join(runs, id, 'run.json'), 'utf-8'),
      realBefore
    )
    assert.ok(!fs.existsSync(path.join(fake, 'gates.json')))
    assert.ok(fs.existsSync(path.join(runs, 'ACTIVE')))
    // The real run still works by id and by its path.
    assert.equal(copy.run('status', id).status, 0)
    assert.equal(copy.run('status', `reports/runs/${id}`).status, 0)
  } finally {
    copy.cleanup()
    fs.rmSync(outside, { recursive: true, force: true })
  }
})
