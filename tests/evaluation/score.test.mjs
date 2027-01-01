// Tests for the benchmark scorer. Node's built-in test runner, no dependencies:
// `npm run test:skills`. Not picked up by vitest, whose include pattern is tests/**/*.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MAX_FIELDS,
  MAX_TARGETS,
  score
} from '../../evaluation/benchmark/score.mjs'
import {
  checkRecords,
  loadRecords
} from '../../skills/composition-checks/scripts/check-records.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BENCHMARK = path.join(ROOT, 'evaluation/benchmark')

/** A small key: one seeded defect, one control with an acceptable state warning. */
const KEY = {
  version: 'test',
  cases: [
    {
      benchId: 'b:1',
      kind: 'seeded',
      defect: 'energy slip',
      expected: [
        {
          fields: ['208'],
          categories: ['energy'],
          minSeverity: 'error',
          detectableBy: 'arithmetic'
        }
      ]
    },
    {
      benchId: 'b:2',
      kind: 'control',
      defect: null,
      expected: [],
      acceptable: [{ fields: ['name'], categories: ['state'] }]
    }
  ]
}

const finding = (target, field, severity, category = 'x') => ({
  id: `F-${target}-${field}`,
  target,
  field,
  severity,
  category
})

test('score: an exact finding at the right severity scores 100; lower severity counts half', () => {
  assert.equal(score(KEY, [finding('b:1', '208', 'error')]).score, 100)
  const half = score(KEY, [finding('b:1', '208', 'warning')])
  assert.equal(half.recall, 50)
  assert.equal(half.score, 60)
})

test('score: findings that list too many fields or records earn nothing', () => {
  const fields = ['208', '203', '205', '204'].slice(0, MAX_FIELDS + 1).join(',')
  assert.equal(score(KEY, [finding('b:1', fields, 'error')]).recall, 0)
  const targets = ['b:1', 'b:3', 'b:4'].slice(0, MAX_TARGETS + 1).join(',')
  assert.equal(score(KEY, [finding(targets, '208', 'error')]).recall, 0)
  // A category match is specific on its own.
  assert.equal(
    score(KEY, [finding('b:1', fields, 'error', 'energy')]).recall,
    100
  )
})

test('score: an error on a control is a false positive; an unlisted warning counts half; info and acceptable warnings are free', () => {
  const hit = finding('b:1', '208', 'error')
  assert.equal(score(KEY, [hit, finding('b:2', '208', 'error')]).score, 0)
  assert.equal(score(KEY, [hit, finding('b:2', '208', 'warning')]).score, 50)
  assert.equal(score(KEY, [hit, finding('b:2', '208', 'info')]).score, 100)
  assert.equal(
    score(KEY, [hit, finding('b:2', 'name', 'warning', 'state')]).score,
    100
  )
})

const realKey = () =>
  JSON.parse(fs.readFileSync(path.join(BENCHMARK, 'answer-key.json'), 'utf-8'))
const realInput = () => loadRecords(path.join(BENCHMARK, 'input.json'))

test('score: the composition-checks baseline on the real benchmark is 84', () => {
  const report = checkRecords(realInput())
  assert.equal(score(realKey(), report.findings).score, 84)
})

test('score: a report that flags every record scores far below the baseline', () => {
  const all =
    '208,203,205,204,291,269,606,307,317,418,601,record,tags,name,provenance'
  const records = realInput()
  for (const severity of ['error', 'warning']) {
    const blanket = records.map((record) => finding(record.id, all, severity))
    const perField = records.flatMap((record) =>
      all.split(',').map((field) => finding(record.id, field, severity))
    )
    for (const findings of [blanket, perField]) {
      assert.ok(score(realKey(), findings).score <= 40, severity)
    }
  }
})
