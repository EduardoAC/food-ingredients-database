#!/usr/bin/env node
/**
 * Scores agent output on the benchmark against the answer key.
 *
 * Usage (from the repo root):
 *   node evaluation/benchmark/score.mjs <output> [<output> ...] [--json]
 *
 * Each <output> is an agent's answer: a JSON file in the shared output contract, or a text or
 * Markdown file that ends with a fenced json block (the last block with a `findings` array is
 * used). Several outputs are merged and scored as one panel; score each alone to compare agents.
 *
 * Scoring:
 *   - A defect is found when a finding targets its record, names one of its fields or
 *     categories, and has at least the required severity. Right record and topic but a lower
 *     severity counts half. Only specific findings count: at most MAX_TARGETS records and, to
 *     match by field, at most MAX_FIELDS fields. A finding that lists everything finds nothing.
 *   - On a control record, an error is a false positive, and a warning counts half unless it
 *     is on the control's `acceptable` list. Info never counts.
 *   - Score = (80 × recall + 20) × (1 − false-positive rate over controls), out of 100, so a
 *     report that flags everything scores near 0 instead of near the baseline.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const RANK = { info: 0, warning: 1, error: 2 }
export const MAX_TARGETS = 2
export const MAX_FIELDS = 3
const KEY_FILE = path.join(
  process.cwd(),
  'evaluation/benchmark/answer-key.json'
)

export function extractReport(text) {
  const trimmed = text.trim()
  try {
    const parsed = JSON.parse(trimmed)
    if (Array.isArray(parsed?.findings)) return parsed
  } catch {
    // not plain JSON; look for fenced blocks
  }
  const blocks = [...trimmed.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map(
    (match) => match[1]
  )
  for (const block of blocks.reverse()) {
    try {
      const parsed = JSON.parse(block)
      if (Array.isArray(parsed?.findings)) return parsed
    } catch {
      // try the previous block
    }
  }
  throw new Error('no JSON report with a findings array')
}

const targetsOf = (finding) =>
  String(finding.target ?? '')
    .split(/[,\s]+/)
    .filter(Boolean)

const fieldsOf = (finding) =>
  String(finding.field ?? '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter(Boolean)

/** Whether a finding is about this expectation (record and field or category). */
function about(finding, benchId, expectation) {
  if (!targetsOf(finding).includes(benchId)) return false
  const fields = fieldsOf(finding)
  const category = String(finding.category ?? '').toLowerCase()
  return (
    expectation.fields.some((field) => fields.includes(field.toLowerCase())) ||
    expectation.categories.includes(category)
  )
}

/** Like `about`, but only for specific findings: few records, and few fields to match on. */
function matches(finding, benchId, expectation) {
  const targets = targetsOf(finding)
  if (targets.length > MAX_TARGETS || !targets.includes(benchId)) return false
  const fields = fieldsOf(finding)
  const category = String(finding.category ?? '').toLowerCase()
  return (
    (fields.length <= MAX_FIELDS &&
      expectation.fields.some((field) =>
        fields.includes(field.toLowerCase())
      )) ||
    expectation.categories.includes(category)
  )
}

export function score(key, findings) {
  const rows = []
  let credit = 0
  let total = 0
  const byMethod = {}
  for (const testCase of key.cases) {
    for (const expectation of testCase.expected) {
      total += 1
      const hits = findings.filter((finding) =>
        matches(finding, testCase.benchId, expectation)
      )
      const best = hits.reduce(
        (max, finding) => Math.max(max, RANK[finding.severity] ?? -1),
        -1
      )
      const needed = RANK[expectation.minSeverity]
      const value = best >= needed ? 1 : best >= 0 ? 0.5 : 0
      credit += value
      const method = expectation.detectableBy
      byMethod[method] ??= { credit: 0, total: 0 }
      byMethod[method].credit += value
      byMethod[method].total += 1
      rows.push({
        benchId: testCase.benchId,
        kind: testCase.kind,
        defect: testCase.defect,
        detectableBy: method,
        needed: expectation.minSeverity,
        got: best >= 0 ? Object.keys(RANK)[best] : 'missed',
        credit: value
      })
    }
  }
  const controls = key.cases.filter((testCase) => testCase.kind === 'control')
  const falsePositives = []
  const weight = new Map()
  for (const control of controls) {
    for (const finding of findings) {
      if (!targetsOf(finding).includes(control.benchId)) continue
      let value = 0
      if (finding.severity === 'error') value = 1
      else if (
        finding.severity === 'warning' &&
        !(control.acceptable ?? []).some((entry) =>
          about(finding, control.benchId, entry)
        )
      )
        value = 0.5
      if (value === 0) continue
      falsePositives.push({ benchId: control.benchId, finding, value })
      weight.set(
        control.benchId,
        Math.max(weight.get(control.benchId) ?? 0, value)
      )
    }
  }
  const recall = total ? credit / total : 0
  const fpWeight = [...weight.values()].reduce((a, b) => a + b, 0)
  const fpRate = controls.length ? fpWeight / controls.length : 0
  return {
    benchmarkVersion: key.version,
    score: Math.round((80 * recall + 20) * (1 - fpRate)),
    recall: Math.round(recall * 1000) / 10,
    byMethod: Object.fromEntries(
      Object.entries(byMethod).map(([method, { credit: c, total: t }]) => [
        method,
        `${c}/${t}`
      ])
    ),
    falsePositiveControls: `${fpWeight}/${controls.length}`,
    rows,
    falsePositives: falsePositives.map(({ benchId, finding, value }) => ({
      benchId,
      weight: value,
      id: finding.id,
      field: finding.field,
      category: finding.category,
      evidence: finding.evidence
    }))
  }
}

function main(argv) {
  const args = argv.slice(2)
  const files = args.filter((arg) => !arg.startsWith('--'))
  if (files.length === 0) {
    console.error(
      'Usage: node evaluation/benchmark/score.mjs <output> [<output> ...] [--json]'
    )
    return 2
  }
  const key = JSON.parse(fs.readFileSync(KEY_FILE, 'utf-8'))
  const findings = []
  for (const file of files) {
    try {
      findings.push(...extractReport(fs.readFileSync(file, 'utf-8')).findings)
    } catch (error) {
      console.error(`${file}: ${error.message}`)
      return 2
    }
  }
  const result = score(key, findings)
  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
    return 0
  }
  console.log(`Score: ${result.score}/100`)
  console.log(
    `Recall: ${result.recall} %  (arithmetic ${result.byMethod.arithmetic ?? '0/0'}, judgement ${result.byMethod.judgement ?? '0/0'})`
  )
  console.log(
    `False positives on controls: ${result.falsePositiveControls} (error 1, unlisted warning 0.5)`
  )
  console.log('')
  for (const row of result.rows) {
    const mark = row.credit === 1 ? 'PASS' : row.credit > 0 ? 'HALF' : 'MISS'
    console.log(
      `${mark}  ${row.benchId}  ${row.detectableBy.padEnd(10)}  need ${row.needed.padEnd(7)} got ${row.got.padEnd(7)}  ${row.defect}`
    )
  }
  for (const fp of result.falsePositives) {
    console.log(
      `FP    ${fp.benchId}  ${fp.weight}  ${fp.category}: ${fp.evidence}`
    )
  }
  return 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv)
}
