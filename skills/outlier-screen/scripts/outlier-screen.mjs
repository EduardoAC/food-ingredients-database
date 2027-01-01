#!/usr/bin/env node
/**
 * Skill: outlier-screen (skills/outlier-screen/SKILL.md).
 *
 * Flags nutrient values that are far from similar foods, using a robust modified z-score
 * (median and median absolute deviation), which a few bad values cannot drag around the way a
 * mean and standard deviation can. An outlier is a question for a reviewer, not a verdict:
 * some foods really are extreme (salt, oils, organ meats).
 *
 * No package dependencies, Node 18+, no network, no environment variables. Reads the input path
 * and writes only to stdout or to --out, which must resolve inside <working directory>/reports/
 * (a refused --out exits 2 and writes nothing). Requires the composition-checks skill (its record
 * loader and --out check); the lock declares this under requiresSkills.
 *
 * Usage:
 *   node skills/outlier-screen/scripts/outlier-screen.mjs <input> [--group category|dataType|none]
 *        [--min-group 5] [--threshold 3.5] [--format json|text] [--out <file>]
 *
 * <input> accepts the same forms as composition-checks (store directory, shard or record array,
 * or the tracked source document).
 */
import { pathToFileURL } from 'node:url'
import {
  loadRecords,
  resolveOutPath,
  writeOut
} from '../../composition-checks/scripts/check-records.mjs'

export const TOOL_VERSION = '1.1.0'

/** Nutrients screened by default: the core 8, where every record has values. */
export const DEFAULT_NUTRIENTS = {
  208: 'Energy (kcal)',
  203: 'Protein (g)',
  205: 'Carbohydrate, by difference (g)',
  204: 'Total lipid (g)',
  291: 'Fibre (g)',
  269: 'Total sugars (g)',
  606: 'Saturated fat (g)',
  307: 'Sodium (mg)'
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2
}

/**
 * Modified z-score (Iglewicz and Hoaglin): 0.6745 × (x − median) / MAD. When the MAD is 0
 * (half the group shares one value), fall back to the mean absolute deviation scaled by
 * 1.253314; when that is 0 too, nothing can be called an outlier.
 */
export function robustScores(values) {
  const center = median(values)
  const deviations = values.map((value) => Math.abs(value - center))
  const mad = median(deviations)
  if (mad > 0) {
    return {
      center,
      spread: mad,
      method: 'MAD',
      scores: values.map((value) => (0.6745 * (value - center)) / mad)
    }
  }
  const meanAbsolute = deviations.reduce((a, b) => a + b, 0) / values.length
  if (meanAbsolute > 0) {
    const scale = 1.253314 * meanAbsolute
    return {
      center,
      spread: meanAbsolute,
      method: 'meanAD',
      scores: values.map((value) => (value - center) / scale)
    }
  }
  return { center, spread: 0, method: 'none', scores: values.map(() => 0) }
}

function groupOf(record, mode) {
  if (mode === 'none') return 'all'
  if (mode === 'dataType') return record.dataType ?? 'unknown'
  const tag = record.tags.find((value) => String(value).startsWith('category:'))
  return tag
    ? String(tag).slice('category:'.length)
    : (record.dataType ?? 'unknown')
}

const round = (value, digits = 2) =>
  Math.round(value * 10 ** digits) / 10 ** digits

export function screen(records, options = {}) {
  const mode = options.group ?? 'category'
  const minGroup = options.minGroup ?? 5
  const threshold = options.threshold ?? 3.5
  const nutrients = options.nutrients ?? DEFAULT_NUTRIENTS

  const groups = new Map()
  for (const record of records) {
    const key = groupOf(record, mode)
    groups.set(key, [...(groups.get(key) ?? []), record])
  }

  const findings = []
  const skipped = []
  for (const [group, members] of groups) {
    for (const [number, label] of Object.entries(nutrients)) {
      const known = members
        .map((record) => ({
          record,
          value: record.nutrients.get(number)?.amount
        }))
        .filter(({ value }) => typeof value === 'number')
      if (known.length < minGroup) {
        skipped.push({ group, nutrient: number, n: known.length })
        continue
      }
      const { center, spread, method, scores } = robustScores(
        known.map(({ value }) => value)
      )
      known.forEach(({ record, value }, index) => {
        const score = scores[index]
        if (Math.abs(score) <= threshold) return
        findings.push({
          id: `OS-${String(findings.length + 1).padStart(3, '0')}`,
          target: record.id,
          field: number,
          severity: 'warning',
          category: 'variability',
          observed: value,
          expected: `near the "${group}" median ${round(center)} (n=${known.length})`,
          evidence: `${label} ${value} is ${score > 0 ? 'above' : 'below'} the "${group}" group: robust z = ${round(score, 1)} (median ${round(center)}, ${method} ${round(spread)}, threshold ±${threshold}).`,
          sources: [],
          recommendation:
            'Check the value against its source. Outliers can be real (dense or salted foods, a different state or basis) or errors (unit, decimal, basis, wrong food). If real, say why; if the group is too mixed, regroup.',
          confidence: Math.abs(score) > threshold * 2 ? 'medium' : 'low',
          handoff: 'food-chemist'
        })
      })
    }
  }
  return {
    agent: 'outlier-screen',
    promptVersion: TOOL_VERSION,
    scope: options.scope ?? 'records',
    capabilities: { fileAccess: true, codeExecution: true, webAccess: false },
    settings: { group: mode, minGroup, threshold },
    summary: {
      records: records.length,
      groups: groups.size,
      errors: 0,
      warnings: findings.length,
      info: 0,
      verdict: findings.length ? 'pass_with_warnings' : 'pass'
    },
    findings,
    skipped,
    openQuestions: []
  }
}

function main(argv) {
  const args = argv.slice(2)
  const option = (name) => {
    const index = args.indexOf(name)
    return index >= 0 ? args[index + 1] : undefined
  }
  const values = new Set(
    ['--group', '--min-group', '--threshold', '--format', '--out'].map(option)
  )
  const input = args.find((arg) => !arg.startsWith('--') && !values.has(arg))
  const usage =
    'Usage: node skills/outlier-screen/scripts/outlier-screen.mjs <input> [--group category|dataType|none] [--min-group 5] [--threshold 3.5] [--format json|text] [--out <file>]'
  if (!input) {
    console.error(usage)
    return 2
  }
  let outPath
  if (args.includes('--out')) {
    try {
      outPath = resolveOutPath(option('--out'))
    } catch (error) {
      console.error(`${error.message}\n${usage}`)
      return 2
    }
  }
  let report
  try {
    report = screen(loadRecords(input), {
      scope: input,
      group: option('--group') ?? 'category',
      minGroup: Number(option('--min-group') ?? 5),
      threshold: Number(option('--threshold') ?? 3.5)
    })
  } catch (error) {
    console.error(`Cannot screen ${input}: ${error.message}`)
    return 2
  }
  const text = [
    `Scope: ${report.scope}  records: ${report.summary.records}  groups: ${report.summary.groups}  outliers: ${report.findings.length}`,
    ...report.findings.map(
      (finding) =>
        `  ${finding.id} ${finding.target} [${finding.field}] ${finding.evidence}`
    ),
    `Skipped ${report.skipped.length} group × nutrient cells with fewer than ${report.settings.minGroup} values.`
  ].join('\n')
  const output =
    option('--format') === 'json' ? JSON.stringify(report, null, 2) : text
  if (outPath) writeOut(outPath, `${output}\n`)
  else console.log(output)
  return 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv)
}
