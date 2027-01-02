// Tests for the project's own skill scripts. Runs with Node's built-in test runner, no
// dependencies: `npm run test:skills` (or `node --test tests/skills/`). Not picked up by vitest,
// whose include pattern is tests/**/*.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkRecords,
  loadRecords
} from '../../skills/composition-checks/scripts/check-records.mjs'
import {
  robustScores,
  screen
} from '../../skills/outlier-screen/scripts/outlier-screen.mjs'
import {
  checkReports,
  classifyIdentifier,
  extractReport,
  loadFindingIndex,
  loadInputIds,
  repoFileExists
} from '../../skills/citation-check/scripts/check-citations.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SCRIPTS = {
  checks: path.join(
    ROOT,
    'skills/composition-checks/scripts/check-records.mjs'
  ),
  outliers: path.join(ROOT, 'skills/outlier-screen/scripts/outlier-screen.mjs'),
  citations: path.join(
    ROOT,
    'skills/citation-check/scripts/check-citations.mjs'
  )
}
const run = (script, args) =>
  spawnSync(process.execPath, [script, ...args], { encoding: 'utf-8' })

const nutrient = (number, amount, unitName) => ({
  number,
  name: number,
  amount,
  unitName
})
const CORE_UNITS = {
  208: 'KCAL',
  203: 'G',
  205: 'G',
  204: 'G',
  291: 'G',
  269: 'G',
  606: 'G',
  307: 'MG'
}

function food(id, description, values, extra = {}) {
  return {
    id,
    description,
    provider: 'test',
    dataType: 'Test',
    provenance: 'unit test',
    tags: [],
    foodNutrients: Object.entries(values).map(([number, amount]) =>
      nutrient(number, amount, CORE_UNITS[number] ?? 'G')
    ),
    ...extra
  }
}

function withTempJson(value, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-test-'))
  const file = path.join(dir, 'input.json')
  fs.writeFileSync(file, JSON.stringify(value))
  try {
    return fn(file)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// A consistent raw-fruit-like record: energy 4×1 + 4×(12−2) + 2×2 + 9×0.3 = 50.7
const clean = {
  208: 51,
  203: 1,
  205: 12,
  204: 0.3,
  291: 2,
  269: 8,
  606: 0.05,
  307: 2
}

test('composition-checks: a consistent record has no errors or warnings', () => {
  const report = checkRecords(
    loadRecordsFrom([food('t:clean', 'Test fruit, raw', clean)])
  )
  assert.equal(report.summary.errors, 0)
  assert.equal(report.summary.warnings, 0)
})

test('composition-checks: kJ stored as kcal is an energy error', () => {
  const report = checkRecords(
    loadRecordsFrom([food('t:kj', 'Test fruit, raw', { ...clean, 208: 212 })])
  )
  assert.ok(
    report.findings.some(
      (f) =>
        f.field === '208' && f.category === 'energy' && f.severity === 'error'
    )
  )
})

test('composition-checks: fibre above by-difference carbohydrate is a convention error', () => {
  const report = checkRecords(
    loadRecordsFrom([food('t:conv', 'Test bar', { ...clean, 205: 1, 291: 4 })])
  )
  assert.ok(
    report.findings.some(
      (f) => f.category === 'convention' && f.severity === 'error'
    )
  )
})

test('composition-checks: a 1000x micronutrient slip is a unit error', () => {
  const record = food('t:unit', 'Test fish', clean)
  record.foodNutrients.push(nutrient('317', 40000, 'UG'))
  const report = checkRecords(loadRecordsFrom([record]))
  assert.ok(
    report.findings.some(
      (f) =>
        f.field === '317' && f.category === 'unit' && f.severity === 'error'
    )
  )
})

test('composition-checks: a cooked grain with dry-grain energy is flagged', () => {
  const report = checkRecords(
    loadRecordsFrom([
      food('t:state', 'Barley, cooked', {
        208: 350,
        203: 10,
        205: 75,
        204: 1.5,
        291: 15,
        269: 0.8,
        606: 0.3,
        307: 10
      })
    ])
  )
  assert.ok(
    report.findings.some((f) => f.category === 'state' && f.field === 'name')
  )
})

test('composition-checks: fibre 0 in unprocessed meat is a structural zero and is not flagged', () => {
  const meat = {
    208: 110,
    203: 22,
    205: 0,
    204: 2,
    291: 0,
    269: 0,
    606: 0.6,
    307: 60
  }
  const report = checkRecords(
    loadRecordsFrom([food('t:meat', 'Turkey breast, raw', meat)])
  )
  assert.ok(!report.findings.some((f) => f.category === 'null_vs_zero'))
})

test('composition-checks: a dairy word in a plant drink does not trigger a milk allergen error', () => {
  const report = checkRecords(
    loadRecordsFrom([
      food('t:oat', 'Oat milk, unsweetened', {
        208: 45,
        203: 1,
        205: 7,
        204: 1.5,
        291: 0.8,
        269: 3,
        606: 0.2,
        307: 40
      })
    ])
  )
  assert.ok(!report.findings.some((f) => f.category === 'allergen'))
})

test('composition-checks: reads the tracked-source document shape', () => {
  const doc = {
    meta: { source: 'unit test' },
    ingredients: [
      {
        id: 'ing_x',
        name: 'Test fruit',
        category: 'fruit',
        caloriesPer100g: 51,
        proteinPer100g: 1,
        carbsPer100g: 12,
        fatPer100g: 0.3,
        fiberPer100g: 2,
        sugarPer100g: 8,
        saturatedFatPer100g: 0.05,
        sodiumPer100g: 2,
        allergens: []
      }
    ]
  }
  withTempJson(doc, (file) => {
    const records = loadRecords(file)
    assert.equal(records[0].id, 'additional-ingredients:ing_x')
    assert.equal(records[0].nutrients.get('208').amount, 51)
  })
})

test('outlier-screen: robust scores flag the extreme value and ignore the rest', () => {
  const { scores, method } = robustScores([10, 11, 12, 11, 10, 12, 95])
  assert.equal(method, 'MAD')
  assert.ok(Math.abs(scores[6]) > 3.5)
  assert.ok(scores.slice(0, 6).every((score) => Math.abs(score) <= 3.5))
})

test('outlier-screen: falls back when half the group shares one value, and flags nothing when all are equal', () => {
  assert.equal(robustScores([0, 0, 0, 0, 5]).method, 'meanAD')
  assert.equal(robustScores([3, 3, 3, 3, 3]).method, 'none')
})

test('outlier-screen: groups by category tag and skips small groups', () => {
  const records = []
  for (let i = 0; i < 6; i += 1) {
    records.push(
      food(
        `t:v${i}`,
        `Veg ${i}`,
        { ...clean, 307: 10 + i },
        { tags: ['category:vegetable'] }
      )
    )
  }
  records.push(
    food(
      't:salty',
      'Veg salted',
      { ...clean, 307: 900 },
      { tags: ['category:vegetable'] }
    )
  )
  records.push(food('t:lonely', 'Lonely', clean, { tags: ['category:rare'] }))
  const report = screen(loadRecordsFrom(records))
  assert.ok(
    report.findings.some((f) => f.target === 't:salty' && f.field === '307')
  )
  assert.ok(!report.findings.some((f) => f.target === 't:lonely'))
  assert.ok(report.skipped.some((cell) => cell.group === 'rare'))
})

test('citation-check: identifiers are classified', () => {
  assert.equal(classifyIdentifier('10.1016/j.foodchem.2020.123456'), 'doi')
  assert.equal(classifyIdentifier('https://doi.org/10.1000/xyz'), 'doi')
  assert.equal(classifyIdentifier('10.abc'), 'malformed-doi')
  assert.equal(classifyIdentifier('fdc:171688'), 'fdc')
  assert.equal(classifyIdentifier('database/fdc/shards/0000.json'), 'repo-path')
  assert.equal(classifyIdentifier(''), 'missing')
  assert.equal(classifyIdentifier('DC-034'), 'finding-id')
  for (const id of ['CU-001', 'FC-003', 'NS-010', 'DT-002', 'FS-001', 'QA-001'])
    assert.equal(classifyIdentifier(id), 'agent-finding-id')
})

test('citation-check: an agent finding id as a source is an error of its own, verified or not', () => {
  const report = {
    agent: 'food-chemist',
    capabilities: { webAccess: false },
    findings: [
      finding('FC-001', {
        sources: [
          { name: 'data-curator draft', id: 'CU-001', verification: 'verified' }
        ]
      }),
      finding('FC-002', {
        sources: [
          {
            name: 'nutrition-scientist',
            id: 'NS-004',
            verification: 'unverified'
          }
        ]
      }),
      finding('FC-003', {
        evidence: 'Agrees with the draft (CU-001).',
        sources: [{ name: 'Source file', id: 't:1', verification: 'verified' }]
      })
    ]
  }
  const found = checkReports([{ label: 'r', report }], {
    inputIds: new Set(['t:1'])
  }).findings
  for (const [where, id] of [
    ['FC-001', 'CU-001'],
    ['FC-002', 'NS-004']
  ]) {
    const mine = found.filter((f) => f.target.endsWith(`#${where}`))
    assert.equal(mine.length, 1, JSON.stringify(mine))
    assert.equal(mine[0].severity, 'error')
    assert.equal(mine[0].field, 'sources.id')
    assert.match(
      mine[0].evidence,
      new RegExp(
        `cites ${id}, an agent finding id\\. Agent finding ids \\(CU-, FC-, NS-, DT-, FS-, QA-\\) are never sources: mention them in evidence instead`
      )
    )
  }
  // Mentioned in the evidence, an agent finding id is fine.
  assert.ok(!found.some((f) => f.target.endsWith('#FC-003')))
})

test('citation-check: a proposed value without a verified source is an error', () => {
  const report = {
    agent: 'x',
    capabilities: { webAccess: false },
    findings: [
      {
        id: 'X-1',
        target: 't:1',
        severity: 'error',
        category: 'c',
        sources: [],
        recommendation: 'Replace sodium with 12 mg.'
      }
    ]
  }
  const result = checkReports([{ label: 'r', report }])
  assert.ok(result.findings.some((f) => f.category === 'unsourced_value'))
})

test('citation-check: "verified" without web access is an error unless the source is local', () => {
  const report = {
    agent: 'x',
    capabilities: { webAccess: false },
    findings: [
      {
        id: 'X-1',
        target: 't:1',
        severity: 'info',
        category: 'c',
        sources: [
          { name: 'Paper', id: '10.1000/abc', verification: 'verified' }
        ]
      },
      {
        id: 'X-2',
        target: 't:2',
        severity: 'info',
        category: 'c',
        sources: [{ name: 'Store', id: 'fdc:1', verification: 'verified' }]
      }
    ]
  }
  const result = checkReports([{ label: 'r', report }], {
    storeIds: new Set(['fdc:1'])
  })
  const verification = result.findings.filter(
    (f) => f.category === 'verification'
  )
  assert.equal(verification.length, 1)
  assert.match(verification[0].target, /X-1/)
})

test('citation-check: extracts the last JSON block from a Markdown report', () => {
  const text =
    'Summary\n\n```json\n{"findings": [], "agent": "a"}\n```\n\nMore\n\n```json\n{"findings": [{"id": "Z"}], "agent": "b"}\n```\n'
  assert.equal(extractReport(text).agent, 'b')
})

const has = (report, predicate) => report.findings.some(predicate)
const checkOne = (description, values, extra) =>
  checkRecords(loadRecordsFrom([food('t:1', description, values, extra)]))

test('composition-checks: sugars above carbohydrate and saturated above total fat are errors', () => {
  const report = checkOne('Test fruit, raw', { ...clean, 269: 14, 606: 1 })
  assert.ok(
    has(
      report,
      (f) =>
        f.field === '269' &&
        f.category === 'sub_component' &&
        f.severity === 'error'
    )
  )
  assert.ok(
    has(
      report,
      (f) =>
        f.field === '606' &&
        f.category === 'sub_component' &&
        f.severity === 'error'
    )
  )
})

test('composition-checks: a negative amount is a mass-balance error', () => {
  const report = checkOne('Test fruit, raw', { ...clean, 204: -0.1 })
  assert.ok(
    has(
      report,
      (f) =>
        f.field === '204' &&
        f.category === 'mass_balance' &&
        f.severity === 'error'
    )
  )
})

test('composition-checks: the energy warning uses 15 % of the stated value', () => {
  // Estimate for `clean` is 50.7 kcal. 60 is 9.3 off (below the 10 kcal floor); 62 is 11.3 off.
  assert.ok(
    !has(
      checkOne('Test fruit, raw', { ...clean, 208: 60 }),
      (f) => f.category === 'energy'
    )
  )
  const flagged = checkOne('Test fruit, raw', { ...clean, 208: 62 })
  const finding = flagged.findings.find((f) => f.category === 'energy')
  assert.equal(finding.severity, 'warning')
  assert.match(finding.evidence, /of the stated value/)
})

test('composition-checks: fibre above carbohydrate reads carbohydrate as available, not as a second energy finding', () => {
  // protein 21, carb 3.4, fat 1, fibre 6.3: 4×21 + 4×3.4 + 2×6.3 + 9×1 = 119 kcal, stated 134.
  const report = checkOne('Test plant protein slices', {
    208: 134,
    203: 21,
    205: 3.4,
    204: 1,
    291: 6.3,
    269: 0.5,
    606: 0.2,
    307: 100
  })
  assert.ok(
    has(report, (f) => f.category === 'convention' && f.severity === 'error')
  )
  assert.ok(!has(report, (f) => f.category === 'energy'))
})

test('composition-checks: duplicate names and identical core vectors are flagged', () => {
  const report = checkRecords(
    loadRecordsFrom([
      food('t:a', 'Test fruit, raw', clean),
      food('t:b', 'Test fruit, raw', { ...clean, 307: 3 }),
      food('t:c', 'Other fruit, raw', clean)
    ])
  )
  assert.ok(
    has(
      report,
      (f) =>
        f.category === 'duplicate' &&
        f.field === 'name' &&
        f.target === 't:a,t:b'
    )
  )
  assert.ok(
    has(
      report,
      (f) =>
        f.category === 'duplicate' &&
        f.field === 'record' &&
        f.target === 't:a,t:c'
    )
  )
})

test('composition-checks: provenance is required except for FDC records', () => {
  assert.ok(
    has(
      checkOne('Test fruit, raw', clean, { provenance: null }),
      (f) => f.category === 'provenance'
    )
  )
  const fdc = checkOne('Test fruit, raw', clean, {
    provenance: null,
    provider: 'fdc'
  })
  assert.ok(!has(fdc, (f) => f.category === 'provenance'))
})

test('composition-checks: an allergen named in the food needs its tag', () => {
  const prawns = {
    208: 85,
    203: 20,
    205: 0,
    204: 0.5,
    291: 0,
    269: 0,
    606: 0.1,
    307: 120
  }
  assert.ok(
    has(
      checkOne('Prawns, raw', prawns),
      (f) => f.category === 'allergen' && f.severity === 'error'
    )
  )
  const tagged = checkOne('Prawns, raw', prawns, {
    tags: ['allergen:crustaceans']
  })
  assert.ok(!has(tagged, (f) => f.category === 'allergen'))
})

test('composition-checks: derived vitamins must match their parts', () => {
  const record = food('t:v', 'Test fruit, raw', clean)
  record.foodNutrients.push(
    nutrient('319', 0, 'UG'),
    nutrient('321', 1200, 'UG'),
    nutrient('320', 300, 'UG'), // expected 1200 / 12 = 100
    nutrient('432', 40, 'UG'),
    nutrient('431', 0, 'UG'),
    nutrient('435', 120, 'UG'), // expected 40
    nutrient('325', 0, 'UG'),
    nutrient('326', 1, 'UG'),
    nutrient('328', 40, 'UG') // IU stored as µg
  )
  const report = checkRecords(loadRecordsFrom([record]))
  for (const field of ['320', '435', '328']) {
    assert.ok(
      has(report, (f) => f.field === field && f.category === 'micronutrient'),
      field
    )
  }
})

test('composition-checks: B12 in a food that does not look animal is a plausibility warning', () => {
  const record = food('t:p', 'Test leaf, raw', clean)
  record.foodNutrients.push(nutrient('418', 1.5, 'UG'))
  const report = checkRecords(loadRecordsFrom([record]))
  assert.ok(
    has(
      report,
      (f) =>
        f.field === '418' &&
        f.category === 'plausibility' &&
        f.severity === 'warning'
    )
  )
})

test('composition-checks CLI: exit codes, --no-fail, and options before the input', () => {
  withTempJson(
    [food('t:neg', 'Test fruit, raw', { ...clean, 204: -1 })],
    (file) => {
      assert.equal(run(SCRIPTS.checks, [file]).status, 1)
      assert.equal(run(SCRIPTS.checks, [file, '--no-fail']).status, 0)
      const json = run(SCRIPTS.checks, ['--format', 'json', file, '--no-fail'])
      assert.equal(json.status, 0)
      // Negative fat, and saturated fat now above it.
      assert.equal(JSON.parse(json.stdout).summary.errors, 2)
    }
  )
  assert.equal(run(SCRIPTS.checks, []).status, 2)
  assert.equal(run(SCRIPTS.checks, ['/nonexistent/input.json']).status, 2)
})

test('outlier-screen CLI: writes a JSON report', () => {
  withTempJson([food('t:1', 'Test fruit, raw', clean)], (file) => {
    const result = run(SCRIPTS.outliers, [file, '--format', 'json'])
    assert.equal(result.status, 0)
    assert.equal(JSON.parse(result.stdout).agent, 'outlier-screen')
  })
})

const finding = (id, extra = {}) => ({
  id,
  target: 't:1',
  severity: 'info',
  category: 'c',
  sources: [],
  ...extra
})

test('citation-check: duplicate ids, missing targets and bad severities are contract errors', () => {
  const report = {
    agent: 'x',
    findings: [
      finding('X-1'),
      finding('X-1'),
      finding('X-2', { target: '' }),
      finding('X-3', { severity: 'fatal' })
    ]
  }
  const errors = checkReports([{ label: 'r', report }]).findings.filter(
    (f) => f.category === 'contract'
  )
  assert.deepEqual(errors.map((f) => f.field).sort(), [
    'id',
    'severity',
    'target'
  ])
})

test('citation-check: evidence statements need citations, and citations are never verified offline', () => {
  const report = {
    agent: 'x',
    findings: [],
    evidenceLevels: [
      { statement: 'A', citations: [] },
      {
        statement: 'B',
        citations: [{ ref: '10.1000/abc', verification: 'verified' }]
      },
      {
        statement: 'C',
        citations: [{ ref: '10.abc', verification: 'unverified' }]
      }
    ]
  }
  const fields = checkReports([{ label: 'r', report }]).findings.map(
    (f) => f.field
  )
  assert.ok(fields.includes('citations'))
  assert.ok(fields.includes('citations.verification'))
  assert.ok(fields.includes('citations.ref'))
})

test('citation-check: sources need a name, an identifier, a well-formed DOI and a verification state', () => {
  const report = {
    agent: 'x',
    findings: [
      finding('X-1', {
        sources: [{ id: 'fdc:1', verification: 'unverified' }]
      }),
      finding('X-2', {
        sources: [{ name: 'Nothing', verification: 'unverified' }]
      }),
      finding('X-3', {
        sources: [
          { name: 'Bad DOI', id: '10.12/x y', verification: 'unverified' }
        ]
      }),
      finding('X-4', { sources: [{ name: 'No state', id: 'fdc:1' }] })
    ]
  }
  const found = checkReports([{ label: 'r', report }]).findings
  assert.ok(found.some((f) => f.field === 'sources.name'))
  assert.ok(
    found.some((f) => f.field === 'sources.id' && /neither/.test(f.evidence))
  )
  assert.ok(
    found.some(
      (f) => f.field === 'sources.verification' && f.severity === 'warning'
    )
  )
})

test('citation-check: a report cannot grant itself web access', () => {
  const report = {
    agent: 'x',
    capabilities: { webAccess: true },
    findings: [
      finding('X-1', {
        sources: [
          { name: 'Paper', id: '10.1000/abc', verification: 'verified' }
        ]
      })
    ]
  }
  const found = checkReports([{ label: 'r', report }]).findings
  assert.ok(
    found.some(
      (f) => f.field === 'capabilities.webAccess' && f.severity === 'error'
    )
  )
  assert.ok(
    found.some(
      (f) => f.field === 'sources.verification' && f.severity === 'error'
    )
  )
})

test('citation-check: cited repository files must exist inside the repository', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-root-'))
  try {
    fs.mkdirSync(path.join(root, 'docs'))
    fs.writeFileSync(path.join(root, 'docs/real.md'), '# real\n')
    assert.equal(repoFileExists(root, 'docs/real.md#section'), true)
    assert.equal(repoFileExists(root, 'docs/real.md:12'), true)
    assert.equal(repoFileExists(root, 'docs/missing.md'), false)
    assert.equal(repoFileExists(root, 'docs/../../etc/passwd'), false)
    const report = {
      agent: 'x',
      findings: [
        finding('X-1', {
          sources: [
            { name: 'Real', id: 'docs/real.md', verification: 'verified' }
          ]
        }),
        finding('X-2', {
          sources: [
            { name: 'Made up', id: 'docs/missing.md', verification: 'verified' }
          ]
        })
      ]
    }
    const found = checkReports([{ label: 'r', report }], {
      repoRoot: root
    }).findings
    assert.ok(!found.some((f) => /X-1/.test(f.target)))
    assert.ok(
      found.some((f) => /X-2/.test(f.target) && f.field === 'sources.id')
    )
    assert.ok(
      found.some(
        (f) => /X-2/.test(f.target) && f.field === 'sources.verification'
      )
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('citation-check CLI: exit 1 on errors, 0 with --no-fail', () => {
  const report = { agent: 'x', findings: [finding('X-1'), finding('X-1')] }
  withTempJson(report, (file) => {
    assert.equal(run(SCRIPTS.citations, [file]).status, 1)
    assert.equal(run(SCRIPTS.citations, [file, '--no-fail']).status, 0)
  })
})

// citation-check 1.1.0: input records, script findings and checkable findings.
const sourceDoc = {
  meta: { source: 'unit test' },
  ingredients: [
    {
      id: 'ing_example',
      name: 'Example bean',
      category: 'legume',
      caloriesPer100g: 100
    }
  ]
}
const scriptOutput = {
  agent: 'composition-checks',
  findings: [
    {
      id: 'DC-001',
      target: 'additional-ingredients:ing_example',
      severity: 'warning'
    },
    {
      id: 'OS-002',
      target: 'additional-ingredients:ing_other',
      severity: 'warning'
    }
  ]
}
const citing = (id, extra = {}) =>
  finding(id, { target: 'additional-ingredients:ing_example', ...extra })
const checkWith = (findings, context) =>
  checkReports([{ label: 'r', report: { agent: 'x', findings } }], context)
    .findings
const loadedContext = () => ({
  inputIds: withTempJson(sourceDoc, (file) => loadInputIds([file])),
  findingIndex: withTempJson(scriptOutput, (file) => loadFindingIndex([file]))
})

test('citation-check: an exact input record id verifies, and a bare id fails with the exact id suggested', () => {
  const found = checkWith(
    [
      citing('X-1', {
        sources: [
          {
            name: 'database/sources/additional-ingredients.json',
            id: 'additional-ingredients:ing_example',
            verification: 'verified'
          }
        ]
      }),
      citing('X-2', {
        sources: [
          {
            name: 'database/sources/additional-ingredients.json',
            id: 'ing_example',
            verification: 'verified'
          }
        ]
      })
    ],
    loadedContext()
  )
  assert.ok(!found.some((f) => /X-1/.test(f.target)))
  const miss = found.filter((f) => /X-2/.test(f.target))
  assert.equal(miss.length, 1)
  assert.equal(miss[0].field, 'sources.id')
  assert.equal(miss[0].severity, 'error')
  assert.match(miss[0].recommendation, /additional-ingredients:ing_example/)
})

test('citation-check: a proposed value resting only on its own target record is a warning', () => {
  const own = {
    name: 'database/sources/additional-ingredients.json',
    id: 'additional-ingredients:ing_example',
    verification: 'verified'
  }
  const proposal = {
    severity: 'warning',
    recommendation: 'Set protein (203) to 9.1 g',
    evidence: 'From memory: cooked beans hold about 9 g protein per 100 g.'
  }
  const found = checkWith(
    [
      // Memory value plus its own record: warning, not a pass.
      citing('X-1', { ...proposal, sources: [own] }),
      // Another verified source: passes.
      citing('X-2', {
        ...proposal,
        sources: [
          own,
          {
            name: 'database/fdc/index.json',
            id: 'database/fdc/index.json',
            verification: 'verified'
          }
        ]
      }),
      // No verified source: still an error.
      citing('X-3', {
        ...proposal,
        sources: [{ ...own, verification: 'unverified' }]
      })
    ],
    { ...loadedContext(), repoRoot: ROOT }
  )
  const of = (id) => found.filter((f) => new RegExp(`\\b${id}$`).test(f.target))
  const self = of('X-1')
  assert.equal(self.length, 1, JSON.stringify(self))
  assert.equal(self[0].severity, 'warning')
  assert.equal(self[0].category, 'self_sourced_value')
  assert.match(
    self[0].evidence,
    /^value derived from the record itself: confirm at source/
  )
  assert.deepEqual(of('X-2'), [])
  const none = of('X-3')
  assert.ok(
    none.some(
      (f) => f.category === 'unsourced_value' && f.severity === 'error'
    ),
    JSON.stringify(none)
  )
  assert.ok(!none.some((f) => f.category === 'self_sourced_value'))
})

test('citation-check: a script finding id must exist with the same target', () => {
  const found = checkWith(
    [
      citing('X-1', {
        evidence: 'Builds on DC-001.',
        sources: [
          { name: 'composition-checks', id: 'DC-001', verification: 'verified' }
        ]
      }),
      citing('X-2', { evidence: 'Builds on OS-002.' }),
      citing('X-3', {
        sources: [
          { name: 'composition-checks', id: 'DC-999', verification: 'verified' }
        ]
      })
    ],
    loadedContext()
  )
  assert.ok(!found.some((f) => /X-1/.test(f.target)))
  assert.ok(
    found.some(
      (f) =>
        /X-2/.test(f.target) &&
        f.field === 'findingIds' &&
        f.severity === 'error' &&
        /ing_other/.test(f.evidence)
    )
  )
  assert.ok(
    found.some(
      (f) =>
        /X-3/.test(f.target) &&
        f.field === 'findingIds' &&
        f.severity === 'error' &&
        /not in the given script outputs/.test(f.evidence)
    )
  )
})

test('citation-check: finding ids without --findings give a warning, not an error', () => {
  const found = checkWith([
    citing('X-1', {
      evidence: 'Confirms DC-001.',
      sources: [
        { name: 'composition-checks', id: 'DC-001', verification: 'verified' }
      ]
    })
  ])
  assert.deepEqual(
    found.map((f) => [f.field, f.severity]),
    [['findingIds', 'warning']]
  )
})

test('citation-check: a finding with empty sources and no finding id fails', () => {
  const found = checkWith([
    citing('X-1', { evidence: 'From memory: beans are fibrous.' }),
    citing('X-2', { evidence: 'Confirms DC-001.' })
  ])
  assert.ok(
    found.some(
      (f) =>
        /X-1/.test(f.target) && f.field === 'sources' && f.severity === 'error'
    )
  )
  assert.ok(!found.some((f) => /X-2/.test(f.target) && f.field === 'sources'))
})

test('citation-check: an id-less source still fails, and reports/ paths are not sources', () => {
  const found = checkWith(
    [
      citing('X-1', {
        evidence: 'Confirms DC-001.',
        sources: [{ name: 'A table, from memory', verification: 'unverified' }]
      }),
      citing('X-2', {
        sources: [
          {
            name: 'checks',
            id: 'reports/checks.json',
            verification: 'verified'
          }
        ]
      })
    ],
    loadedContext()
  )
  assert.ok(
    found.some(
      (f) =>
        /X-1/.test(f.target) &&
        f.field === 'sources.id' &&
        /neither/.test(f.evidence)
    )
  )
  const report = found.filter((f) => /X-2/.test(f.target))
  assert.equal(report.length, 1)
  assert.match(report[0].recommendation, /finding ids/)
})

test('citation-check CLI: --input and --findings are repeatable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-cli-'))
  try {
    const write = (name, value) => {
      const file = path.join(dir, name)
      fs.writeFileSync(file, JSON.stringify(value))
      return file
    }
    const input = write('source.json', sourceDoc)
    const checks = write('checks.json', {
      findings: [scriptOutput.findings[0]]
    })
    const outliers = write('outliers.json', {
      findings: [scriptOutput.findings[1]]
    })
    const reportFile = write('report.json', {
      agent: 'x',
      findings: [
        citing('X-1', {
          evidence: 'Builds on DC-001.',
          sources: [
            {
              name: 'source',
              id: 'additional-ingredients:ing_example',
              verification: 'verified'
            }
          ]
        })
      ]
    })
    const args = [
      reportFile,
      '--input',
      input,
      '--findings',
      checks,
      '--findings',
      outliers
    ]
    const result = run(SCRIPTS.citations, [...args, '--format', 'json'])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).summary.verdict, 'pass')
    assert.equal(run(SCRIPTS.citations, [reportFile, '--input']).status, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function loadRecordsFrom(records) {
  return withTempJson(records, (file) => loadRecords(file))
}

// --out containment (R10, W4, D8). Each script runs by absolute path with a fresh mkdtemp
// folder as its working directory, so reports/ is inside it and the repo is never touched.
function listTree(dir) {
  const entries = []
  const walk = (current) => {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name)
      entries.push(path.relative(dir, full))
      const stat = fs.lstatSync(full)
      if (stat.isDirectory() && !stat.isSymbolicLink()) walk(full)
    }
  }
  walk(dir)
  return entries
}

const OUT_REPORT = [
  '```json',
  JSON.stringify({
    agent: 'food-chemist',
    promptVersion: '0.1.1',
    scope: 't:1',
    capabilities: { fileAccess: true, codeExecution: true, webAccess: false },
    summary: { errors: 0, warnings: 0, info: 0, verdict: 'pass' },
    findings: []
  }),
  '```'
].join('\n')

const OUT_SCRIPTS = [
  ['composition-checks', SCRIPTS.checks, (input) => [input, '--no-fail']],
  ['outlier-screen', SCRIPTS.outliers, (input) => [input]],
  [
    'citation-check',
    SCRIPTS.citations,
    (_input, report) => [report, '--no-fail']
  ]
]

function withOutSandbox(fn) {
  const base = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'skills-out-'))
  )
  const cwd = path.join(base, 'work')
  const outside = path.join(base, 'outside')
  const inputs = path.join(base, 'inputs')
  for (const dir of [cwd, outside, inputs]) fs.mkdirSync(dir)
  const input = path.join(inputs, 'records.json')
  fs.writeFileSync(
    input,
    JSON.stringify([food('t:1', 'Test fruit, raw', clean)])
  )
  const report = path.join(inputs, 'report.md')
  fs.writeFileSync(report, OUT_REPORT)
  const runIn = (script, args) =>
    spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf-8' })
  try {
    return fn({ cwd, outside, input, report, runIn })
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
}

for (const [name, script, baseArgs] of OUT_SCRIPTS) {
  test(`${name}: --out under reports/ writes and creates missing folders`, () => {
    withOutSandbox(({ cwd, input, report, runIn }) => {
      const result = runIn(script, [
        ...baseArgs(input, report),
        '--format',
        'json',
        '--out',
        'reports/sub/x.json'
      ])
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, '')
      const written = JSON.parse(
        fs.readFileSync(path.join(cwd, 'reports/sub/x.json'), 'utf-8')
      )
      assert.ok(written.summary)
    })
  })

  test(`${name}: --out outside reports/ is refused with exit 2 and creates nothing`, () => {
    withOutSandbox(({ cwd, outside, input, report, runIn }) => {
      const refused = (out) => {
        const before = listTree(cwd)
        const outsideBefore = listTree(outside)
        const result = runIn(script, [...baseArgs(input, report), '--out', out])
        assert.equal(result.status, 2, `${out}: ${result.stderr}`)
        assert.match(
          result.stderr,
          /write only inside <working directory>\/reports\//
        )
        assert.equal(result.stdout, '')
        assert.deepEqual(listTree(cwd), before, `${out} created something`)
        assert.deepEqual(
          listTree(outside),
          outsideBefore,
          `${out} wrote outside`
        )
      }
      refused('scripts/x.mjs')
      refused('reports/../scripts/x.mjs')
      refused('reports')
      refused(path.join(outside, 'x.json'))
      refused('x.json')
      // Symlink escapes, with reports/ already present.
      fs.mkdirSync(path.join(cwd, 'reports'))
      fs.symlinkSync(outside, path.join(cwd, 'reports/link'))
      refused('reports/link/x.json')
      refused('reports/link/new/x.json')
      fs.symlinkSync(
        path.join(outside, 'dangling.json'),
        path.join(cwd, 'reports/dangling.json')
      )
      refused('reports/dangling.json')
      fs.writeFileSync(path.join(outside, 'target.json'), 'keep')
      fs.symlinkSync(
        path.join(outside, 'target.json'),
        path.join(cwd, 'reports/file-link.json')
      )
      refused('reports/file-link.json')
      assert.equal(
        fs.readFileSync(path.join(outside, 'target.json'), 'utf-8'),
        'keep'
      )
    })
  })

  test(`${name}: a reports/ folder that is a link out of the working directory is refused`, () => {
    withOutSandbox(({ cwd, outside, input, report, runIn }) => {
      fs.symlinkSync(outside, path.join(cwd, 'reports'))
      const result = runIn(script, [
        ...baseArgs(input, report),
        '--out',
        'reports/x.json'
      ])
      assert.equal(result.status, 2, result.stderr)
      assert.deepEqual(listTree(outside), [])
    })
  })
}
