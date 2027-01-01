#!/usr/bin/env node
/**
 * Skill: citation-check (skills/citation-check/SKILL.md).
 *
 * Offline integrity gate for agent reports in the shared output contract. It catches
 * fabricated or unsupported references before a finding can change the database:
 *   - every source names itself and gives an identifier or a location
 *   - identifiers are well formed (DOI, PMID, FDC id, repo path)
 *   - "verified" is only claimed where the run could have verified it. Agents have no network
 *     access by project policy, so a report that claims web access is an error and its claim
 *     is not trusted; a cited repository file must exist under the repository root
 *   - a finding that proposes a new value carries at least one verified source
 *   - evidence statements carry citations
 *   - the report itself is well formed (ids, targets, severities)
 *
 * It does not resolve identifiers online (no network by project policy); "well formed" is not
 * "exists". No dependencies, Node 18+, no environment variables; reads the given files and
 * writes only to stdout or --out.
 *
 * Usage:
 *   node skills/citation-check/scripts/check-citations.mjs <report> [<report> ...] [--store database/fdc]
 *        [--format json|text] [--out <file>] [--no-fail]
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const TOOL_VERSION = '1.0.0'

const DOI = /^10\.\d{4,9}\/\S+$/i
const PMID = /^\d{1,9}$/
const FDC = /^fdc:\d+$/i
const NAMESPACED = /^[a-z][a-z0-9-]*:[A-Za-z0-9_.-]+$/
const REPO_PATH = /^(database|docs|src|tests|skills|agents|evaluation)\//
const SEVERITIES = new Set(['error', 'warning', 'info'])
const VERIFICATION = new Set(['verified', 'unverified'])
/** Recommendation wording that proposes a concrete replacement value. */
const PROPOSES_VALUE =
  /\b(replace|set|change|correct|update)\b[^.]{0,60}?\b(to|with|by)\b\s*~?\s*\d+(\.\d+)?\s*(g|mg|µg|ug|mcg|kcal|kj|%)?/i

export function extractReport(text) {
  const trimmed = text.trim()
  try {
    const parsed = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object') return parsed
  } catch {
    // fall through to fenced blocks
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
  throw new Error('no JSON report found')
}

function doiOf(value) {
  return String(value ?? '')
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
}

export function classifyIdentifier(id) {
  const value = String(id ?? '').trim()
  if (!value) return 'missing'
  if (DOI.test(doiOf(value))) return 'doi'
  if (/^pmid:\s*\d+$/i.test(value) || PMID.test(value)) return 'pmid'
  if (FDC.test(value)) return 'fdc'
  if (REPO_PATH.test(value)) return 'repo-path'
  if (NAMESPACED.test(value)) return 'namespaced'
  if (/^10\./.test(value)) return 'malformed-doi'
  return 'other'
}

/**
 * True when a cited repository path (optionally with a `#fragment` or `:line` suffix) is a
 * file inside the repository root. Paths that climb out of the root never count.
 */
export function repoFileExists(root, id) {
  const relative = String(id ?? '')
    .trim()
    .replace(/#.*$/, '')
    .replace(/:\d+(-\d+)?$/, '')
  const base = path.resolve(root)
  const full = path.resolve(base, relative)
  if (full !== base && !full.startsWith(base + path.sep)) return false
  try {
    return fs.statSync(full).isFile()
  } catch {
    return false
  }
}

function loadStoreIds(storeDir) {
  if (!storeDir) return null
  const index = JSON.parse(
    fs.readFileSync(path.join(storeDir, 'index.json'), 'utf-8')
  )
  const ids = new Set()
  for (const { shard } of index.shards) {
    for (const food of JSON.parse(
      fs.readFileSync(path.join(storeDir, 'shards', shard), 'utf-8')
    )) {
      ids.add(String(food.id).toLowerCase())
    }
  }
  return ids
}

export function checkReport(report, label, context = {}) {
  const findings = []
  const add = (finding) =>
    findings.push({
      id: `CC-${String(findings.length + 1).padStart(3, '0')}`,
      sources: [],
      handoff: null,
      confidence: 'high',
      ...finding,
      target: `${label}${finding.target ? `#${finding.target}` : ''}`
    })

  if (typeof report.agent !== 'string' || !report.agent) {
    add({
      field: 'agent',
      severity: 'error',
      category: 'contract',
      observed: report.agent ?? null,
      expected: 'agent id',
      evidence: 'The report does not say which agent wrote it.',
      recommendation: 'Set "agent" to the agent id.'
    })
  }
  if (!Array.isArray(report.findings)) {
    add({
      field: 'findings',
      severity: 'error',
      category: 'contract',
      observed: null,
      expected: 'array',
      evidence: 'The report has no findings array.',
      recommendation: 'Emit the shared output contract.'
    })
    return findings
  }
  // Project policy: no agent has network access. A report can't grant itself web access, so
  // the claim is an error and verification is judged as if the run were offline.
  if (report.capabilities?.webAccess === true) {
    add({
      field: 'capabilities.webAccess',
      severity: 'error',
      category: 'verification',
      observed: true,
      expected: false,
      evidence:
        'The report claims web access, but agents run with no network access under project policy. Sources it marks verified are judged as if the run were offline.',
      recommendation:
        'Run the agent offline and mark sources it could not read as unverified. Online verification needs an approved network allowlist first.'
    })
  }
  const webAccess = false
  const seenIds = new Set()

  const checkSource = (source, where) => {
    const name = String(source?.name ?? '').trim()
    const id = source?.id
    const url = String(source?.url ?? '').trim()
    const kind = classifyIdentifier(id)
    if (!name) {
      add({
        target: where,
        field: 'sources.name',
        severity: 'error',
        category: 'citation',
        observed: null,
        expected: 'source name',
        evidence: 'A source has no name.',
        recommendation: 'Name the source (table, database release, paper).'
      })
    }
    if (kind === 'missing' && !url) {
      add({
        target: where,
        field: 'sources.id',
        severity: 'error',
        category: 'citation',
        observed: null,
        expected: 'identifier or URL',
        evidence: `Source "${name || '?'}" has neither an identifier nor a URL, so nobody can check it.`,
        recommendation: 'Give the record id, DOI, PMID or URL.'
      })
    }
    if (kind === 'malformed-doi') {
      add({
        target: where,
        field: 'sources.id',
        severity: 'error',
        category: 'citation',
        observed: id,
        expected: '10.NNNN/suffix',
        evidence: `"${id}" looks like a DOI but is malformed.`,
        recommendation: 'Copy the DOI exactly from the source.'
      })
    }
    const verification = source?.verification
    if (!VERIFICATION.has(verification)) {
      add({
        target: where,
        field: 'sources.verification',
        severity: 'warning',
        category: 'citation',
        observed: verification ?? null,
        expected: 'verified | unverified',
        evidence: `Source "${name || '?'}" does not say whether it was verified.`,
        recommendation:
          'Mark it verified only if it was read in this run; otherwise unverified.'
      })
    }
    if (
      kind === 'repo-path' &&
      context.repoRoot &&
      !repoFileExists(context.repoRoot, id)
    ) {
      add({
        target: where,
        field: 'sources.id',
        severity: 'error',
        category: 'citation',
        observed: id,
        expected: 'a file in this repository',
        evidence: `Source "${name || '?'}" cites ${id}, which is not a file in this repository.`,
        recommendation:
          'Cite the exact path of a file that exists, or remove the source.'
      })
    }
    if (verification === 'verified') {
      const local =
        (kind === 'repo-path' &&
          (!context.repoRoot || repoFileExists(context.repoRoot, id))) ||
        (kind === 'fdc' && context.storeIds?.has(String(id).toLowerCase()))
      if (!webAccess && !local) {
        add({
          target: where,
          field: 'sources.verification',
          severity: 'error',
          category: 'verification',
          observed: 'verified',
          expected: 'unverified',
          evidence: `Source "${name || '?'}" (${id ?? url}) is marked verified, but the run had no web access and the source is not a file or record available locally.`,
          recommendation:
            'Mark it unverified, or verify it in a run that can actually read it.'
        })
      }
    }
    return verification === 'verified'
  }

  report.findings.forEach((finding, index) => {
    const where = finding?.id ?? `findings[${index}]`
    if (!finding?.id) {
      add({
        target: where,
        field: 'id',
        severity: 'warning',
        category: 'contract',
        observed: null,
        expected: 'unique id',
        evidence: 'A finding has no id.',
        recommendation: 'Give every finding an id like FC-001.'
      })
    } else if (seenIds.has(finding.id)) {
      add({
        target: where,
        field: 'id',
        severity: 'error',
        category: 'contract',
        observed: finding.id,
        expected: 'unique id',
        evidence: `Finding id ${finding.id} is used twice.`,
        recommendation: 'Make finding ids unique.'
      })
    }
    seenIds.add(finding?.id)
    if (!String(finding?.target ?? '').trim()) {
      add({
        target: where,
        field: 'target',
        severity: 'error',
        category: 'contract',
        observed: null,
        expected: 'record id',
        evidence: 'A finding has no target record.',
        recommendation: 'Use the exact record id from the input.'
      })
    }
    if (!SEVERITIES.has(finding?.severity)) {
      add({
        target: where,
        field: 'severity',
        severity: 'error',
        category: 'contract',
        observed: finding?.severity ?? null,
        expected: 'error | warning | info',
        evidence: 'Invalid severity.',
        recommendation: 'Use error, warning or info.'
      })
    }
    const sources = Array.isArray(finding?.sources) ? finding.sources : []
    const verified = sources
      .map((source) => checkSource(source, where))
      .some(Boolean)
    if (
      PROPOSES_VALUE.test(String(finding?.recommendation ?? '')) &&
      !verified
    ) {
      add({
        target: where,
        field: 'recommendation',
        severity: 'error',
        category: 'unsourced_value',
        observed: String(finding.recommendation).slice(0, 160),
        expected: 'a verified source for the proposed value',
        evidence:
          'The recommendation proposes a concrete value but no source for it was verified in this run. Values from memory must not enter the database.',
        recommendation:
          'Remove the number and say which source to look it up in, or verify the source and cite it.'
      })
    }
  })

  for (const [index, level] of (Array.isArray(report.evidenceLevels)
    ? report.evidenceLevels
    : []
  ).entries()) {
    const where = `evidenceLevels[${index}]`
    const citations = Array.isArray(level?.citations) ? level.citations : []
    if (citations.length === 0) {
      add({
        target: where,
        field: 'citations',
        severity: 'error',
        category: 'citation',
        observed: null,
        expected: 'at least one citation',
        evidence: `Evidence statement "${String(level?.statement ?? '').slice(0, 80)}" has no citation.`,
        recommendation: 'Cite the evidence or drop the statement.'
      })
    }
    for (const citation of citations) {
      const ref = String(citation?.ref ?? citation?.id ?? '').trim()
      if (!ref) {
        add({
          target: where,
          field: 'citations.ref',
          severity: 'error',
          category: 'citation',
          observed: null,
          expected: 'reference',
          evidence: 'A citation is empty.',
          recommendation: 'Give the reference.'
        })
      } else if (classifyIdentifier(ref) === 'malformed-doi') {
        add({
          target: where,
          field: 'citations.ref',
          severity: 'error',
          category: 'citation',
          observed: ref,
          expected: '10.NNNN/suffix',
          evidence: `"${ref}" looks like a malformed DOI.`,
          recommendation: 'Copy the DOI exactly.'
        })
      }
      if (citation?.verification === 'verified' && !webAccess) {
        add({
          target: where,
          field: 'citations.verification',
          severity: 'error',
          category: 'verification',
          observed: 'verified',
          expected: 'unverified',
          evidence: `Citation "${ref}" is marked verified in a run without web access.`,
          recommendation: 'Mark it unverified.'
        })
      }
    }
  }
  return findings
}

export function checkReports(inputs, context = {}) {
  const findings = []
  for (const { label, report } of inputs) {
    for (const finding of checkReport(report, label, context)) {
      findings.push({
        ...finding,
        id: `CC-${String(findings.length + 1).padStart(3, '0')}`
      })
    }
  }
  const count = (severity) =>
    findings.filter((finding) => finding.severity === severity).length
  return {
    agent: 'citation-check',
    promptVersion: TOOL_VERSION,
    scope: inputs.map(({ label }) => label).join(', '),
    capabilities: { fileAccess: true, codeExecution: true, webAccess: false },
    summary: {
      reports: inputs.length,
      errors: count('error'),
      warnings: count('warning'),
      info: count('info'),
      verdict: count('error')
        ? 'fail'
        : count('warning')
          ? 'pass_with_warnings'
          : 'pass'
    },
    findings,
    openQuestions: []
  }
}

function main(argv) {
  const args = argv.slice(2)
  const option = (name) => {
    const index = args.indexOf(name)
    return index >= 0 ? args[index + 1] : undefined
  }
  const valued = new Set(['--store', '--format', '--out'].map(option))
  const files = args.filter((arg) => !arg.startsWith('--') && !valued.has(arg))
  if (files.length === 0) {
    console.error(
      'Usage: node skills/citation-check/scripts/check-citations.mjs <report> [<report> ...] [--store database/fdc] [--format json|text] [--out <file>] [--no-fail]'
    )
    return 2
  }
  let result
  try {
    const storeIds = loadStoreIds(option('--store'))
    const inputs = files.map((file) => ({
      label: path.basename(file),
      report: extractReport(fs.readFileSync(file, 'utf-8'))
    }))
    result = checkReports(inputs, { storeIds, repoRoot: process.cwd() })
  } catch (error) {
    console.error(`Cannot check: ${error.message}`)
    return 2
  }
  const text = [
    `Reports: ${result.summary.reports}  errors: ${result.summary.errors}  warnings: ${result.summary.warnings}  verdict: ${result.summary.verdict}`,
    ...result.findings.map(
      (finding) =>
        `  ${finding.id} ${finding.severity.toUpperCase()} ${finding.target} [${finding.field}] ${finding.evidence}`
    )
  ].join('\n')
  const output =
    option('--format') === 'json' ? JSON.stringify(result, null, 2) : text
  const out = option('--out')
  if (out) fs.writeFileSync(out, `${output}\n`)
  else console.log(output)
  return result.summary.errors > 0 && !args.includes('--no-fail') ? 1 : 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv)
}
