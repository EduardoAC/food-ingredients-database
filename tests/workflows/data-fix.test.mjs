// Tests for the data-fix workflow and the value check (REQUIREMENTS_0.5 R12, R13, AC 8).
// Node's built-in runner, no dependencies: part of `npm run test:skills`. Every test works in
// a mkdtemp copy with the two-record fixture store (fake ids fdc:9000001 and fdc:9000002),
// never in this checkout. The draft is simulated by editing the copy's source file as text,
// so its number formatting is kept as data-curator's Edit calls keep it.
//
// The draft reports below are built in the test, not captured from a run: they exercise the
// runner's rules one at a time. A real data-curator report comes from the first real
// data-fix run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const FIXTURES = path.join(ROOT, 'tests/fixtures/workflows')
const SOURCE = 'database/sources/additional-ingredients.json'
const SOURCE_FIXTURE = path.join(
  ROOT,
  'tests/fixtures/workflows/sources/additional-ingredients.json'
)
const STORE = 'reference/fdc'
const CHICKPEAS = 'additional-ingredients:ing_chickpeas'
const HUMMUS = 'additional-ingredients:ing_hummus'
const RASHERS = 'additional-ingredients:ing_vegan_rashers'
const TARGETS = 'ing_chickpeas,ing_hummus,ing_vegan_rashers'

/** The fixture store's values, as the source file writes them (one decimal). */
const CHICKPEA_VALUES = {
  caloriesPer100g: ['208', 'kcal', '139.0', 139],
  proteinPer100g: ['203', 'g', '7.1', 7.1],
  carbsPer100g: ['205', 'g', '22.5', 22.5],
  fatPer100g: ['204', 'g', '2.8', 2.8],
  fiberPer100g: ['291', 'g', '6.4', 6.4],
  sugarPer100g: ['269', 'g', '0.4', 0.4],
  saturatedFatPer100g: ['606', 'g', '0.3', 0.3],
  sodiumPer100g: ['307', 'mg', '212.0', 212]
}
/** fdc:9000002 has no 208 (only 957) and a null 269: those two keep their old values. */
const HUMMUS_VALUES = {
  proteinPer100g: ['203', 'g', '7.3', 7.3],
  carbsPer100g: ['205', 'g', '11.2', 11.2],
  fatPer100g: ['204', 'g', '17.1', 17.1],
  fiberPer100g: ['291', 'g', '5.4', 5.4],
  saturatedFatPer100g: ['606', 'g', '2.3', 2.3],
  sodiumPer100g: ['307', 'mg', '379.0', 379]
}

function makeCopy({ store = true } = {}) {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'data-fix-'))
  )
  for (const relative of [
    'workflows/workflows.json',
    'agents',
    'skills',
    'docs/context',
    'database/AGENTS.md',
    'scripts/workflow.mjs',
    'scripts/route-change.mjs'
  ]) {
    fs.cpSync(path.join(ROOT, relative), path.join(dir, relative), {
      recursive: true
    })
  }
  // The tracked source as it was before the first data fix, pinned so the fixture reports
  // and drafts keep matching it when the real file changes.
  fs.cpSync(SOURCE_FIXTURE, path.join(dir, SOURCE))
  if (store) {
    fs.cpSync(path.join(FIXTURES, 'reference-store'), path.join(dir, STORE), {
      recursive: true
    })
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
  const baseText = fs.readFileSync(path.join(dir, SOURCE), 'utf-8')
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true })
  return { dir, run, readRun, baseText, cleanup }
}

/** Sets fields of one record in the source text, keeping the file's formatting. */
function setFields(text, externalId, values) {
  const start = text.indexOf(`"id": "${externalId}"`)
  assert.ok(start >= 0, externalId)
  const end = text.indexOf('"id": "', start + 1)
  let block = text.slice(start, end === -1 ? undefined : end)
  for (const [field, literal] of Object.entries(values)) {
    const pattern = new RegExp(`("${field}": )[^,\\n]+`)
    assert.ok(pattern.test(block), field)
    block = block.replace(pattern, `$1${literal}`)
  }
  return text.slice(0, start) + block + (end === -1 ? '' : text.slice(end))
}

const literals = (values) =>
  Object.fromEntries(
    Object.entries(values).map(([field, [, , literal]]) => [field, literal])
  )

/** updatedAt as data-curator sets it on a record whose values change (fix 4). */
const stamp = (at) => (at ? { updatedAt: JSON.stringify(at) } : {})

/** The run's start time, which the draft writes as updatedAt. */
const startOf = (copy, id) => copy.readRun(id).startedAt

/** The complete, correct draft of the three targets; `at` is the run's start time. */
function draftText(baseText, at = null) {
  return setFields(
    setFields(baseText, 'ing_chickpeas', {
      ...literals(CHICKPEA_VALUES),
      ...stamp(at)
    }),
    'ing_hummus',
    { ...literals(HUMMUS_VALUES), ...stamp(at) }
  )
}

const proposalsFor = (target, values, source) =>
  Object.entries(values).map(([field, [nutrient, unit, , value]]) => ({
    target,
    field,
    nutrient,
    value,
    unit,
    source,
    derivation: 'copied'
  }))

/** A data-curator 0.2.1 report for the correct draft; `edit` changes it per case. */
function draftReport(runId, edit = (report) => report) {
  const verified = (name, id) => ({ name, id, verification: 'verified' })
  const report = {
    agent: 'data-curator',
    promptVersion: '0.2.1',
    scope: `${CHICKPEAS}, ${HUMMUS}, ${RASHERS}`,
    capabilities: { fileAccess: true, codeExecution: true, webAccess: false },
    workflow: { id: 'data-fix', runId, step: 'draft' },
    inputs: [SOURCE, 'reference/fdc/'],
    skillRuns: ['composition-checks', 'outlier-screen'],
    summary: { errors: 0, warnings: 0, info: 4, verdict: 'pass' },
    findings: [
      {
        id: 'CU-001',
        target: CHICKPEAS,
        field: 'record',
        severity: 'info',
        category: 'mapping',
        observed: null,
        expected: null,
        evidence:
          'Same food and state (canned, drained) as the reference record; all eight values copied from it.',
        sources: [
          verified(SOURCE, CHICKPEAS),
          verified('USDA FDC SR Legacy (reference store)', 'fdc:9000001')
        ],
        recommendation: 'Re-import after review.',
        confidence: 'high',
        handoff: 'food-chemist'
      },
      {
        id: 'CU-002',
        target: HUMMUS,
        field: 'record',
        severity: 'info',
        category: 'mapping',
        observed: null,
        expected: null,
        evidence:
          'Same food as the reference record; six values copied from it.',
        sources: [
          verified(SOURCE, HUMMUS),
          verified('USDA FDC Foundation (reference store)', 'fdc:9000002')
        ],
        recommendation: 'Re-import after review.',
        confidence: 'high',
        handoff: 'food-chemist'
      },
      {
        id: 'CU-003',
        target: HUMMUS,
        field: '208',
        severity: 'info',
        category: 'mapping',
        observed: null,
        expected: null,
        evidence:
          'The reference record has no 208 energy value, so caloriesPer100g keeps its old value.',
        sources: [
          verified('USDA FDC Foundation (reference store)', 'fdc:9000002')
        ],
        recommendation: 'Confirm energy at source.',
        confidence: 'medium',
        handoff: null
      },
      {
        id: 'CU-004',
        target: HUMMUS,
        field: 'sugarPer100g',
        severity: 'info',
        category: 'mapping',
        observed: null,
        expected: null,
        evidence:
          'The reference record lists total sugars without an amount, so the field keeps its old value.',
        sources: [
          verified('USDA FDC Foundation (reference store)', 'fdc:9000002')
        ],
        recommendation: 'Confirm sugars at source.',
        confidence: 'medium',
        handoff: null
      },
      {
        id: 'CU-005',
        target: RASHERS,
        field: 'record',
        severity: 'info',
        category: 'needs-source',
        observed: null,
        expected: null,
        evidence:
          'A branded product: no reference record is the same food. Left unchanged.',
        sources: [verified(SOURCE, RASHERS)],
        recommendation:
          'Keep the record unchanged until a source review approves a specific product.',
        confidence: 'high',
        handoff: 'maintainer'
      }
    ],
    proposedValues: [
      ...proposalsFor(CHICKPEAS, CHICKPEA_VALUES, 'fdc:9000001'),
      ...proposalsFor(HUMMUS, HUMMUS_VALUES, 'fdc:9000002')
    ],
    openQuestions: []
  }
  const edited = edit(report) ?? report
  return `# data-curator draft\n\n\`\`\`json\n${JSON.stringify(edited, null, 2)}\n\`\`\`\n`
}

function started(copy, ...extra) {
  const result = copy.run(
    'start',
    'data-fix',
    '--base',
    'bf3561b',
    '--targets',
    TARGETS,
    ...extra
  )
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

/** Writes the source text and the report, then checks the draft step. */
function checkDraft(copy, id, sourceText, reportText) {
  fs.writeFileSync(path.join(copy.dir, SOURCE), sourceText)
  const report = `reports/runs/${id}/draft.md`
  fs.writeFileSync(path.join(copy.dir, report), reportText)
  return copy.run('check', id, 'draft', report)
}

const stepOf = (run, id) => run.steps.find((item) => item.id === id)

test('start data-fix records targets, the base copy and the fingerprint, and defers the flags', () => {
  const copy = makeCopy()
  try {
    const id = started(copy)
    assert.match(id, /-data-fix$/)
    const run = copy.readRun(id)
    assert.deepEqual(run.targets, [CHICKPEAS, HUMMUS, RASHERS])
    assert.equal(run.flags, null)
    assert.equal(run.reference.present, true)
    assert.equal(run.reference.records, 2)
    assert.equal(
      fs.readFileSync(path.join(copy.dir, run.baseCopy[SOURCE].path), 'utf-8'),
      copy.baseText
    )
    assert.equal(run.baseCopy[SOURCE].path, `reports/runs/${id}/base/${SOURCE}`)
    assert.ok(!('reference/fdc/' in run.inputs))
    const draft = stepOf(run, 'draft')
    assert.deepEqual(draft.writes, [SOURCE])
    assert.equal(draft.report, `reports/runs/${id}/draft.md`)
    assert.deepEqual(draft.targets, run.targets)
    assert.deepEqual(draft.workflow, {
      id: 'data-fix',
      runId: id,
      step: 'draft'
    })
    assert.match(
      stepOf(run, 'nutrition-scientist').reason,
      /waits for the route step/
    )
    assert.equal(stepOf(run, 'nutrition-scientist').status, 'pending')
    // run-scripts waits for the draft.
    const early = copy.run('run-scripts', id)
    assert.equal(early.status, 1)
    assert.equal(stepOf(copy.readRun(id), 'route').reason, 'waits for draft')
  } finally {
    copy.cleanup()
  }
})

test('start data-fix refuses bad targets, --flags, and a missing store; data-change refuses --targets', () => {
  const copy = makeCopy()
  try {
    const cases = [
      [['--targets', 'ing_nope'], /is not in database\/sources/],
      [['--targets', 'rm -rf'], /is not a record id/],
      [[], /needs --targets/],
      [['--targets', 'ing_hummus', '--flags', 'x.json'], /don't pass --flags/]
    ]
    for (const [args, message] of cases) {
      const result = copy.run('start', 'data-fix', '--base', 'bf3561b', ...args)
      assert.equal(result.status, 2, args.join(' '))
      assert.match(result.stderr, message)
    }
    fs.writeFileSync(path.join(copy.dir, 'f.json'), '{}')
    const change = copy.run(
      'start',
      'data-change',
      '--base',
      'bf3561b',
      '--targets',
      'ing_hummus'
    )
    assert.equal(change.status, 2)
    assert.match(change.stderr, /takes no --targets/)
    assert.ok(!fs.existsSync(path.join(copy.dir, 'reports/runs/ACTIVE')))
  } finally {
    copy.cleanup()
  }
  const bare = makeCopy({ store: false })
  try {
    const result = bare.run(
      'start',
      'data-fix',
      '--base',
      'bf3561b',
      '--targets',
      'ing_hummus'
    )
    assert.equal(result.status, 1)
    assert.match(result.stderr, /needs the reference store/)
  } finally {
    bare.cleanup()
  }
})

test('a correct draft passes R12, becomes the baseline, and route decides the flags', () => {
  const copy = makeCopy()
  try {
    const id = started(copy)
    const result = checkDraft(
      copy,
      id,
      draftText(copy.baseText, startOf(copy, id)),
      draftReport(id)
    )
    assert.equal(result.status, 0, result.stdout + result.stderr)
    let run = copy.readRun(id)
    const draft = stepOf(run, 'draft')
    assert.equal(draft.status, 'done')
    assert.equal(draft.check.valueCheck.passed, true)
    assert.equal(draft.check.valueCheck.proposals, 14)
    assert.deepEqual(draft.check.valueCheck.warnings, [])
    assert.deepEqual(draft.check.valueCheck.sources.sort(), [
      'fdc:9000001',
      'fdc:9000002'
    ])
    assert.deepEqual(draft.check.fdcCited, [
      { id: 'fdc:9000001', inStore: true },
      { id: 'fdc:9000002', inStore: true }
    ])
    assert.notEqual(draft.writes[SOURCE].before, draft.writes[SOURCE].after)
    assert.equal(run.inputs[SOURCE], draft.writes[SOURCE].after)
    assert.equal(run.inputsAtStart[SOURCE], draft.writes[SOURCE].before)
    // The rashers record is untouched (D15).
    const record = (text) =>
      JSON.parse(text).ingredients.find(
        (item) => item.id === 'ing_vegan_rashers'
      )
    assert.deepEqual(
      record(fs.readFileSync(path.join(copy.dir, SOURCE), 'utf-8')),
      record(copy.baseText)
    )

    const scripts = copy.run('run-scripts', id)
    assert.equal(scripts.status, 0, scripts.stdout + scripts.stderr)
    run = copy.readRun(id)
    assert.equal(stepOf(run, 'route').status, 'done')
    assert.deepEqual(stepOf(run, 'route').changedFiles, [SOURCE])
    assert.equal(run.flags.nutrientsChanged, true)
    assert.equal(run.flags.namesOrTagsChanged, false)
    assert.equal(stepOf(run, 'run-scripts').status, 'done')
    assert.equal(stepOf(run, 'nutrition-scientist').status, 'pending')
    assert.equal(stepOf(run, 'dietitian').status, 'skipped')
    assert.match(stepOf(run, 'dietitian').reason, /is false/)

    // Later checks see the drafted file as the baseline, not as a changed input.
    const gated = copy.run('gates', id)
    assert.equal(gated.status, 1)
    assert.doesNotMatch(gated.stdout, /inputs changed/)
    assert.match(gated.stdout, /blocked: food-chemist is pending/)
    // An edit after the draft still blocks.
    fs.appendFileSync(path.join(copy.dir, SOURCE), '\n')
    assert.match(
      copy.run('gates', id).stdout,
      /blocked: inputs changed since start/
    )
  } finally {
    copy.cleanup()
  }
})

/** AC 8 and the other R12 rules: each case fails the draft step with its message. */
const FAILURES = [
  [
    'AC 8: a proposal that disagrees with its store record',
    (text) => setFields(text, 'ing_chickpeas', { carbsPer100g: '23.5' }),
    (report) => {
      report.proposedValues.find(
        (item) => item.target === CHICKPEAS && item.field === 'carbsPer100g'
      ).value = 23.5
    },
    /value 23\.5 disagrees with fdc:9000001 \(22\.5 g; tolerance ±0\.05\)/
  ],
  [
    'AC 8: a diff value with no proposal',
    (text) => text,
    (report) => {
      report.proposedValues = report.proposedValues.filter(
        (item) => !(item.target === CHICKPEAS && item.field === 'carbsPer100g')
      )
    },
    /ing_chickpeas carbsPer100g: changed 12 → 22\.5 with no proposal/
  ],
  [
    'AC 8: a proposal missing from the diff',
    (text) => setFields(text, 'ing_chickpeas', { carbsPer100g: '12.0' }),
    () => {},
    /ing_chickpeas carbsPer100g: proposal 22\.5 is not in the diff/
  ],
  [
    'AC 8: a self-sourced proposal',
    (text) => text,
    (report) => {
      report.proposedValues[0].source = CHICKPEAS
    },
    /self-sourced: the record being corrected is its own source/
  ],
  [
    'AC 8: a disallowed derivation',
    (text) => text,
    (report) => {
      report.proposedValues[2].derivation = 'by-difference'
    },
    /derivation "by-difference" is not allowed/
  ],
  [
    'a converted value with an unknown rule',
    (text) => text,
    (report) => {
      report.proposedValues[2].derivation = 'converted'
      report.proposedValues[2].conversion = 'average'
    },
    /derivation "converted" needs conversion kj_to_kcal, salt_to_sodium, mg_to_ug, ug_to_mg/
  ],
  [
    'a source that is not in the store',
    (text) => text,
    (report) => {
      for (const item of report.proposedValues) {
        if (item.target === CHICKPEAS) item.source = 'fdc:9000999'
      }
      report.findings[0].sources[1].id = 'fdc:9000999'
    },
    /fdc:9000999 is not in the reference store/
  ],
  [
    'a source that no finding cites as verified',
    (text) => text,
    (report) => {
      report.findings[0].sources[1].verification = 'unverified'
    },
    /fdc:9000001 is not cited as a verified source in any finding/
  ],
  [
    'a field given as the wrong nutrient',
    (text) => text,
    (report) => {
      report.proposedValues[2].nutrient = '204'
    },
    /carbsPer100g is nutrient 205 in g, not 204 in g/
  ],
  [
    'a change to a record that is not a target',
    (text) => setFields(text, 'ing_apple', { proteinPer100g: '0.4' }),
    () => {},
    /additional-ingredients:ing_apple changed but is not a target of this run/
  ],
  [
    'a name change with no finding that names it',
    (text) => text.replace('"name": "Hummus"', '"name": "Hummus, commercial"'),
    () => {},
    /ing_hummus name: changed with no finding that names it/
  ],
  [
    'a report without the contract v2 workflow fields',
    (text) => text,
    (report) => {
      report.workflow.step = 'food-chemist'
      report.skillRuns = ['composition-checks']
      report.inputs = [SOURCE]
    },
    /workflow is .*expected .*"step":"draft"/
  ]
]

for (const [name, source, edit, message] of FAILURES) {
  test(`check fails the draft: ${name}`, () => {
    const copy = makeCopy()
    try {
      const id = started(copy)
      const result = checkDraft(
        copy,
        id,
        source(draftText(copy.baseText, startOf(copy, id))),
        draftReport(id, edit)
      )
      assert.equal(result.status, 1, result.stdout)
      assert.match(result.stdout, message)
      const draft = stepOf(copy.readRun(id), 'draft')
      assert.equal(draft.status, 'failed')
      const gated = copy.run('gates', id)
      assert.equal(gated.status, 1)
      assert.match(gated.stdout, /blocked: draft is failed/)
    } finally {
      copy.cleanup()
    }
  })
}

test('the contract v2 check names the missing inputs and skills', () => {
  const copy = makeCopy()
  try {
    const id = started(copy)
    const result = checkDraft(
      copy,
      id,
      draftText(copy.baseText, startOf(copy, id)),
      draftReport(id, (report) => {
        report.skillRuns = ['composition-checks']
        report.inputs = [SOURCE]
      })
    )
    assert.equal(result.status, 1)
    assert.match(result.stdout, /inputs leaves out reference\/fdc\//)
    assert.match(result.stdout, /skillRuns leaves out outlier-screen/)
  } finally {
    copy.cleanup()
  }
})

test('mixing sources in a record is a warning and a gate condition unless a finding explains it', () => {
  const copy = makeCopy()
  try {
    const id = started(copy)
    const result = checkDraft(
      copy,
      id,
      draftText(copy.baseText, startOf(copy, id)),
      draftReport(id, (report) => {
        report.findings = report.findings.filter(
          (finding) => finding.id !== 'CU-003'
        )
      })
    )
    assert.equal(result.status, 0, result.stdout)
    const draft = stepOf(copy.readRun(id), 'draft')
    assert.deepEqual(draft.check.valueCheck.warnings, [
      `${HUMMUS} caloriesPer100g: keeps its old value while the record's other values come from fdc:9000002, and no finding explains it`
    ])
    assert.match(
      copy.run('gates', id).stdout,
      /condition: draft: .*caloriesPer100g: keeps its old value/
    )
  } finally {
    copy.cleanup()
  }
})

test('the draft cannot be checked again after later steps ran, and its base copy is guarded', () => {
  const copy = makeCopy()
  try {
    const id = started(copy)
    const text = draftText(copy.baseText, startOf(copy, id))
    assert.equal(checkDraft(copy, id, text, draftReport(id)).status, 0)
    assert.equal(copy.run('run-scripts', id).status, 0)
    const again = checkDraft(copy, id, text, draftReport(id))
    assert.equal(again.status, 1)
    assert.match(
      again.stderr,
      /can't be checked again after route, run-scripts ran/
    )
  } finally {
    copy.cleanup()
  }
  const tampered = makeCopy()
  try {
    const id = started(tampered)
    const run = tampered.readRun(id)
    fs.writeFileSync(path.join(tampered.dir, run.baseCopy[SOURCE].path), '{}')
    const result = checkDraft(
      tampered,
      id,
      draftText(tampered.baseText, startOf(tampered, id)),
      draftReport(id)
    )
    assert.equal(result.status, 1)
    assert.match(
      result.stdout,
      /the base copy of .* is missing or changed since start/
    )
  } finally {
    tampered.cleanup()
  }
})

test('plan data-fix without flags shows the deferred steps; with flags it previews them', () => {
  const copy = makeCopy()
  try {
    const deferred = copy.run('plan', 'data-fix')
    assert.equal(deferred.status, 0, deferred.stderr)
    const plan = JSON.parse(deferred.stdout)
    assert.equal(plan.flags, null)
    assert.match(
      plan.steps.find((item) => item.id === 'dietitian').reason,
      /waits for the route step/
    )
    fs.writeFileSync(
      path.join(copy.dir, 'f.json'),
      JSON.stringify({
        nutrientsChanged: true,
        zerosChanged: false,
        namesOrTagsChanged: false,
        compositesInvolved: false,
        newSource: false
      })
    )
    const preview = JSON.parse(
      copy.run('plan', 'data-fix', '--flags', 'f.json').stdout
    )
    assert.equal(
      preview.steps.find((item) => item.id === 'dietitian').status,
      'skipped'
    )
    assert.equal(copy.run('plan', 'data-change').status, 2)
  } finally {
    copy.cleanup()
  }
})

// ------------------------------------------------ baseline: old errors are conditions

/** A reviewer report (contract v2) for one step of the run, with the given findings. */
function reviewReport(copy, id, stepId, findings) {
  const step = stepOf(copy.readRun(id), stepId)
  const count = (severity) =>
    findings.filter((finding) => finding.severity === severity).length
  const report = {
    agent: step.agent,
    promptVersion: '0.2.0',
    scope: `${CHICKPEAS}, ${HUMMUS}, ${RASHERS}`,
    capabilities: { fileAccess: true, codeExecution: true, webAccess: false },
    workflow: { id: 'data-fix', runId: id, step: stepId },
    inputs: step.inputs,
    skillRuns: step.skills,
    summary: {
      errors: count('error'),
      warnings: count('warning'),
      info: count('info'),
      verdict: count('error') ? 'fail' : 'pass'
    },
    findings,
    openQuestions: []
  }
  return `# ${step.agent}\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`
}

const finding = (id, target, field, severity, sources, evidence) => ({
  id,
  target,
  field,
  severity,
  category: 'review',
  observed: null,
  expected: null,
  evidence,
  sources,
  recommendation: 'Review at source.',
  confidence: 'medium',
  handoff: null
})

const inputRecord = (target) => ({
  name: SOURCE,
  id: target,
  verification: 'verified'
})

/** The id a script output gives the error of one check on one target and field. */
function scriptErrorId(copy, file, target, field) {
  const doc = JSON.parse(fs.readFileSync(path.join(copy.dir, file), 'utf-8'))
  const hit = doc.findings.find(
    (item) =>
      item.severity === 'error' &&
      item.target === target &&
      item.field === field
  )
  assert.ok(hit, `${file} has no error on ${target} ${field}`)
  return hit.id
}

/** start, a draft whose rashers finding cites the baseline's DC id, then run-scripts. */
function draftedRun(copy, { draft = draftText, report = (r) => r } = {}) {
  const id = started(copy)
  const baselineFile = `reports/runs/${id}/baseline/run-scripts/composition-checks.json`
  const baselineId = scriptErrorId(copy, baselineFile, RASHERS, '205')
  const checked = checkDraft(
    copy,
    id,
    draft(copy.baseText, startOf(copy, id)),
    draftReport(id, (built) => {
      built.findings.find((item) => item.id === 'CU-005').evidence +=
        ` composition-checks on the base copy flags its carbohydrate convention (${baselineId}).`
      return report(built) ?? built
    })
  )
  const scripts = checked.status === 0 ? copy.run('run-scripts', id) : null
  return { id, baselineId, checked, scripts }
}

test('start records a baseline from the base copy, and the draft can cite its ids', () => {
  const copy = makeCopy()
  try {
    const { id, baselineId, checked, scripts } = draftedRun(copy)
    assert.equal(checked.status, 0, checked.stdout + checked.stderr)
    assert.equal(scripts.status, 0, scripts.stdout + scripts.stderr)
    const run = copy.readRun(id)
    assert.equal(run.baseline.status, 'done')
    assert.equal(run.baseline.of[SOURCE], run.baseCopy[SOURCE].sha256)
    assert.deepEqual(Object.keys(run.baseline.outputHashes).sort(), [
      `reports/runs/${id}/baseline/run-scripts/composition-checks.json`,
      `reports/runs/${id}/baseline/run-scripts/outlier-screen.json`
    ])
    // The cited baseline id is checked, so the old "can't be checked" warning is gone.
    const draft = stepOf(run, 'draft')
    assert.equal(draft.check.citation.errors, 0)
    assert.ok(
      !draft.check.citation.findings.some((item) =>
        /can't be checked/.test(item.evidence)
      ),
      JSON.stringify(draft.check.citation.findings)
    )
    assert.match(baselineId, /^DC-\d{3}$/)
    assert.match(copy.run('status', id).stdout, /baseline: done/)
  } finally {
    copy.cleanup()
  }
})

test('a draft citing an id in neither the baseline nor the run fails its check', () => {
  const copy = makeCopy()
  try {
    const { checked } = draftedRun(copy, {
      report: (built) => {
        built.findings.find((item) => item.id === 'CU-005').evidence +=
          ' See DC-999.'
      }
    })
    assert.equal(checked.status, 1, checked.stdout)
    assert.match(checked.stdout, /citation check: 1 error/)
    assert.match(
      checked.stdout,
      /Cites DC-999, which is not in the given script outputs/
    )
  } finally {
    copy.cleanup()
  }
})

test('run 1 scenario: the pre-existing rashers error (DC-034 in run 1) is a condition, not a block', () => {
  const copy = makeCopy()
  try {
    const { id, baselineId, scripts } = draftedRun(copy)
    assert.equal(scripts.status, 0, scripts.stdout + scripts.stderr)
    const runId = scriptErrorId(
      copy,
      `reports/runs/${id}/scripts/composition-checks.json`,
      RASHERS,
      '205'
    )
    // Ids are positional: the draft removed earlier findings, so the rashers error moved
    // (to DC-034 in run 1). Gates match it to the baseline by check, target and field.
    assert.notEqual(runId, baselineId)
    const cite = (text) => `${text} (${runId}).`
    const reviews = {
      'food-chemist': [
        finding(
          'FC-001',
          RASHERS,
          '205',
          'error',
          [inputRecord(RASHERS)],
          cite('Fibre exceeds carbohydrate by difference')
        ),
        finding(
          'FC-002',
          CHICKPEAS,
          'record',
          'info',
          [inputRecord(CHICKPEAS)],
          'The corrected values match the value check in run.json.'
        )
      ],
      'nutrition-scientist': [
        finding(
          'NS-001',
          RASHERS,
          '205',
          'error',
          [inputRecord(RASHERS)],
          cite('Carbohydrate looks like available carbohydrate')
        )
      ]
    }
    for (const [stepId, findings] of Object.entries(reviews)) {
      const report = `reports/runs/${id}/${stepId}.md`
      fs.writeFileSync(
        path.join(copy.dir, report),
        reviewReport(copy, id, stepId, findings)
      )
      const result = copy.run('check', id, stepId, report)
      assert.equal(result.status, 0, result.stdout + result.stderr)
    }
    const gated = copy.run('gates', id)
    assert.equal(gated.status, 0, gated.stdout)
    assert.match(gated.stdout, /gates: ready_with_conditions/)
    const pre = (step, fid) =>
      `${step}: pre-existing error, not introduced by this change: ${fid} on ${RASHERS}.205`
    const gatesFile = JSON.parse(
      fs.readFileSync(
        path.join(copy.dir, 'reports/runs', id, 'gates.json'),
        'utf-8'
      )
    )
    assert.deepEqual(gatesFile.blocking, [])
    for (const condition of [
      pre('run-scripts', runId),
      pre('food-chemist', 'FC-001'),
      pre('nutrition-scientist', 'NS-001')
    ]) {
      assert.ok(gatesFile.conditions.includes(condition), condition)
      assert.ok(gated.stdout.includes(`condition: ${condition}`), condition)
    }
    const status = copy.run('status', id).stdout
    assert.match(status, /verdict: ready_with_conditions/)
    assert.ok(status.includes(`condition: ${pre('run-scripts', runId)}`))
  } finally {
    copy.cleanup()
  }
})

test('a script error the draft introduces still blocks', () => {
  const copy = makeCopy()
  try {
    // A store whose chickpeas fibre (30 g) exceeds their carbohydrate (22.5 g): copying it
    // passes the value check and gives a convention error the base copy doesn't have.
    const shard = path.join(copy.dir, STORE, 'shards/0000.json')
    const foods = JSON.parse(fs.readFileSync(shard, 'utf-8'))
    foods[0].foodNutrients.find((item) => item.number === '291').amount = 30
    fs.writeFileSync(shard, JSON.stringify(foods, null, 2))
    const values = {
      ...CHICKPEA_VALUES,
      fiberPer100g: ['291', 'g', '30.0', 30]
    }
    const { id, checked, scripts } = draftedRun(copy, {
      draft: (text, at) =>
        setFields(
          setFields(text, 'ing_chickpeas', {
            ...literals(values),
            ...stamp(at)
          }),
          'ing_hummus',
          { ...literals(HUMMUS_VALUES), ...stamp(at) }
        ),
      report: (built) => {
        built.proposedValues = [
          ...proposalsFor(CHICKPEAS, values, 'fdc:9000001'),
          ...proposalsFor(HUMMUS, HUMMUS_VALUES, 'fdc:9000002')
        ]
      }
    })
    assert.equal(checked.status, 0, checked.stdout + checked.stderr)
    assert.equal(scripts.status, 0, scripts.stdout + scripts.stderr)
    const introduced = scriptErrorId(
      copy,
      `reports/runs/${id}/scripts/composition-checks.json`,
      CHICKPEAS,
      '205'
    )
    const gated = copy.run('gates', id)
    assert.equal(gated.status, 1)
    assert.ok(
      gated.stdout.includes(
        `blocked: run-scripts: error introduced by this change: ${introduced} on ${CHICKPEAS}.205`
      ),
      gated.stdout
    )
    // The rashers error is still only a condition.
    assert.match(
      gated.stdout,
      /condition: run-scripts: pre-existing error, not introduced by this change: DC-\d+ on additional-ingredients:ing_vegan_rashers\.205/
    )
  } finally {
    copy.cleanup()
  }
})

test('an agent error on a changed value blocks; one on an unchanged field is a condition', () => {
  const copy = makeCopy()
  try {
    const { id, scripts } = draftedRun(copy)
    assert.equal(scripts.status, 0, scripts.stdout + scripts.stderr)
    const report = `reports/runs/${id}/food-chemist.md`
    fs.writeFileSync(
      path.join(copy.dir, report),
      reviewReport(copy, id, 'food-chemist', [
        finding(
          'FC-001',
          CHICKPEAS,
          'carbsPer100g',
          'error',
          [inputRecord(CHICKPEAS)],
          'The new carbohydrate value is the wrong state.'
        ),
        finding(
          'FC-002',
          CHICKPEAS,
          '205',
          'error',
          [inputRecord(CHICKPEAS)],
          'Carbohydrate again, by nutrient number.'
        ),
        finding(
          'FC-003',
          CHICKPEAS,
          'name',
          'error',
          [inputRecord(CHICKPEAS)],
          'The name does not give the state.'
        )
      ])
    )
    assert.equal(copy.run('check', id, 'food-chemist', report).status, 0)
    const gated = copy.run('gates', id)
    assert.equal(gated.status, 1)
    for (const [fid, field] of [
      ['FC-001', 'carbsPer100g'],
      ['FC-002', '205']
    ]) {
      assert.ok(
        gated.stdout.includes(
          `blocked: food-chemist: error introduced by this change: ${fid} on ${CHICKPEAS}.${field}`
        ),
        gated.stdout
      )
    }
    assert.ok(
      gated.stdout.includes(
        `condition: food-chemist: pre-existing error, not introduced by this change: FC-003 on ${CHICKPEAS}.name`
      ),
      gated.stdout
    )
    assert.doesNotMatch(gated.stdout, /open domain error/)
  } finally {
    copy.cleanup()
  }
})

// ------------------------------------------------- updatedAt on changed records (fix 4)

test('updatedAt set to the run start on each changed record passes, with no warning', () => {
  const copy = makeCopy()
  try {
    const id = started(copy)
    const at = startOf(copy, id)
    const result = checkDraft(
      copy,
      id,
      draftText(copy.baseText, at),
      draftReport(id)
    )
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const draft = stepOf(copy.readRun(id), 'draft')
    assert.deepEqual(draft.check.valueCheck.warnings, [])
    const after = JSON.parse(
      fs.readFileSync(path.join(copy.dir, SOURCE), 'utf-8')
    )
    const stampOf = (ingredientId) =>
      after.ingredients.find((item) => item.id === ingredientId).updatedAt
    assert.equal(stampOf('ing_chickpeas'), at)
    assert.equal(stampOf('ing_hummus'), at)
    assert.equal(stampOf('ing_vegan_rashers'), '2026-01-04T00:00:00+00:00')
  } finally {
    copy.cleanup()
  }
})

const UPDATED_AT_FAILURES = [
  [
    'a time that is not the run start',
    () => {},
    (text, at) =>
      setFields(draftText(text, at), 'ing_chickpeas', {
        updatedAt: JSON.stringify('2027-01-01T12:00:00Z')
      }),
    /ing_chickpeas updatedAt: 2027-01-01T12:00:00Z is not the run's start time/
  ],
  [
    'a record whose values did not change',
    () => {},
    (text, at) =>
      setFields(draftText(text, at), 'ing_vegan_rashers', stamp(at)),
    /ing_vegan_rashers updatedAt: changed on a record whose values did not change/
  ],
  [
    'a time moved backwards',
    // The record's old updatedAt is later than the run, so the run's start moves it back.
    (copy) =>
      fs.writeFileSync(
        path.join(copy.dir, SOURCE),
        setFields(copy.baseText, 'ing_chickpeas', {
          updatedAt: JSON.stringify('2099-01-01T00:00:00+00:00')
        })
      ),
    (text, at) => draftText(text, at),
    /ing_chickpeas updatedAt: .* is not later than the old value 2099-01-01T00:00:00\+00:00/
  ]
]

for (const [name, prepare, draft, message] of UPDATED_AT_FAILURES) {
  test(`check fails the draft: updatedAt on ${name}`, () => {
    const copy = makeCopy()
    try {
      prepare(copy)
      const base = fs.readFileSync(path.join(copy.dir, SOURCE), 'utf-8')
      const id = started(copy)
      const result = checkDraft(
        copy,
        id,
        draft(base, startOf(copy, id)),
        draftReport(id)
      )
      assert.equal(result.status, 1, result.stdout)
      assert.match(result.stdout, message)
    } finally {
      copy.cleanup()
    }
  })
}

test('a changed record left with its old updatedAt is a warning and a gate condition', () => {
  const copy = makeCopy()
  try {
    const id = started(copy)
    const result = checkDraft(
      copy,
      id,
      draftText(copy.baseText),
      draftReport(id)
    )
    assert.equal(result.status, 0, result.stdout)
    const warnings = stepOf(copy.readRun(id), 'draft').check.valueCheck.warnings
    assert.deepEqual(
      warnings.filter((item) => /updatedAt/.test(item)).length,
      2,
      JSON.stringify(warnings)
    )
    assert.match(
      copy.run('gates', id).stdout,
      /condition: draft: additional-ingredients:ing_chickpeas updatedAt: its values changed but updatedAt still says "2026-01-04T00:00:00\+00:00"/
    )
  } finally {
    copy.cleanup()
  }
})

// ------------------------------------------- --restamp: a stamp without a value change

test('start --restamp records the named targets, and refuses a record that is not a target', () => {
  const copy = makeCopy()
  try {
    const id = started(copy, '--restamp', 'ing_vegan_rashers')
    assert.deepEqual(copy.readRun(id).restamp, [RASHERS])
  } finally {
    copy.cleanup()
  }
  const other = makeCopy()
  try {
    const result = other.run(
      'start',
      'data-fix',
      '--base',
      'bf3561b',
      '--targets',
      'ing_chickpeas',
      '--restamp',
      'ing_hummus'
    )
    assert.equal(result.status, 2, result.stdout)
    assert.match(
      result.stderr,
      /--restamp: additional-ingredients:ing_hummus is not a target of this run/
    )
  } finally {
    other.cleanup()
  }
})

test('a record named in --restamp may take the run start as updatedAt with no value change', () => {
  const copy = makeCopy()
  try {
    const id = started(copy, '--restamp', 'ing_vegan_rashers')
    const at = startOf(copy, id)
    const result = checkDraft(
      copy,
      id,
      setFields(draftText(copy.baseText, at), 'ing_vegan_rashers', stamp(at)),
      draftReport(id)
    )
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.deepEqual(
      stepOf(copy.readRun(id), 'draft').check.valueCheck.warnings,
      []
    )
  } finally {
    copy.cleanup()
  }
})

test('--restamp keeps the other updatedAt rules: the run start only, and never backwards', () => {
  const copy = makeCopy()
  try {
    const id = started(copy, '--restamp', 'ing_vegan_rashers')
    const result = checkDraft(
      copy,
      id,
      setFields(
        draftText(copy.baseText, startOf(copy, id)),
        'ing_vegan_rashers',
        {
          updatedAt: JSON.stringify('2027-01-01T12:00:00Z')
        }
      ),
      draftReport(id)
    )
    assert.equal(result.status, 1, result.stdout)
    assert.match(
      result.stdout,
      /ing_vegan_rashers updatedAt: 2027-01-01T12:00:00Z is not the run's start time/
    )
  } finally {
    copy.cleanup()
  }
})

test('a record named in --restamp but left unstamped is a warning', () => {
  const copy = makeCopy()
  try {
    const id = started(copy, '--restamp', 'ing_vegan_rashers')
    const result = checkDraft(
      copy,
      id,
      draftText(copy.baseText, startOf(copy, id)),
      draftReport(id)
    )
    assert.equal(result.status, 0, result.stdout)
    assert.deepEqual(
      stepOf(copy.readRun(id), 'draft').check.valueCheck.warnings,
      [
        `${RASHERS} updatedAt: named in --restamp but not set to the run's start time`
      ]
    )
  } finally {
    copy.cleanup()
  }
})
