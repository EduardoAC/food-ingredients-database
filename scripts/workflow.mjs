#!/usr/bin/env node
/**
 * Workflow runner (REQUIREMENTS.md R3, R5). Plans a workflow from workflows/workflows.json,
 * records a run, runs its script steps, checks agent reports, decides the gates and records
 * maintainer steps. No model calls, no git, no network.
 *
 * Run from the repository root:
 *   node scripts/workflow.mjs plan <workflow> [--flags <file>]
 *   node scripts/workflow.mjs start <workflow> --base <sha> (--flags <file> | --targets <id,id,...>)
 *   node scripts/workflow.mjs run-scripts <run>
 *   node scripts/workflow.mjs check <run> <step> <report>
 *   node scripts/workflow.mjs gates <run>
 *   node scripts/workflow.mjs status <run>
 *   node scripts/workflow.mjs confirm <run> <step> --by <name>
 *   node scripts/workflow.mjs finish <run>
 *   node scripts/workflow.mjs reference-status [--format text|json]
 *   node scripts/workflow.mjs hook   (the completion hook: SubagentStop payload on stdin)
 *
 * <run> is a run id, or a path whose real path is a folder directly under reports/runs/
 * holding run.json. Anything else exits 2 before anything is read or written (N6).
 *
 * The reference store (0.5 R11) is reference/fdc/, gitignored and synced by the maintainer. It
 * is only read: reference-status reports it, start records its fingerprint in run.json, check
 * passes its ids to citation-check (a verified fdc:<id> counts only if the store holds it) and
 * fails, like gates, if the fingerprint changed since start.
 *
 * A manual workflow (data-fix, 0.5 R13) starts with --targets instead of --flags: its draft
 * step (data-curator) writes the source file, `start` copies the file into
 * reports/runs/<id>/base/, and its route step (run by run-scripts) computes the flags from the
 * base copy against the draft. `check` on a draft step, or on any report with proposedValues,
 * runs the value check (R12): each proposal against its reference record, the draft's diff
 * against the proposals, and one reference record per food. The draft's after hash then
 * becomes the input baseline.
 *
 * --restamp <id,id,...> (data-fix only, every id also a target) lets the draft set updatedAt
 * to the run's start time on those records although their values don't change: for a record
 * whose values changed in an earlier commit that left its updatedAt behind. The maintainer
 * names them, and run.json records them as `restamp`; the runner doesn't read git history.
 *
 * Old errors are conditions, not blockers. `start` (and `run-scripts`, for a run without one)
 * runs each script step's skills on the base copy and records the outputs as run.baseline. The
 * draft's DC-/OS- citations are checked against it, as the draft runs before the scripts.
 * `gates` then blocks only on errors the change introduced: a script error whose skill, check,
 * target and field aren't in the baseline, or an agent error on a field the diff changed (by
 * name or nutrient number), on a record it added, or on the whole record of a record it
 * changed. Every other error is a condition ("pre-existing error, not introduced by this
 * change"). A run without a base copy (data-change) has no baseline: every agent error blocks.
 *
 * `hook` (0.5 R7, D11) is generated as a frontmatter Stop hook of the agents, which Claude
 * Code runs as SubagentStop. In record mode it saves the agent's last message to its step's
 * report path, runs the same check and always exits 0. It reads no transcript.
 *
 * It writes only reports/runs/ACTIVE and files inside reports/runs/<id>/ (run.json,
 * gates.json, and the script outputs through the skill scripts' --out). Every path it writes
 * comes from run.json or from the run id, never from a report. --flags takes the router's
 * output or a plain flags object.
 *
 * Exit codes: 0 done (or ready), 1 refused or failed (a failed check, blocked gates, an active
 * run), 2 bad usage or input. Node 18+, standard library only (node:crypto for hashes).
 */
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { route } from './route-change.mjs'
import {
  checkReport,
  classifyIdentifier,
  extractReport,
  loadFindingIndex,
  loadInputIds
} from '../skills/citation-check/scripts/check-citations.mjs'

export const WORKFLOWS_FILE = 'workflows/workflows.json'
export const RUNS_DIR = 'reports/runs'
export const RUN_ID = /^\d{8}T\d{6}Z-[a-z0-9]+(?:-[a-z0-9]+)*$/
export const STEP_KINDS = new Set([
  'script',
  'route',
  'agent',
  'check',
  'gate',
  'maintainer'
])
export const SCRIPT_OUTPUT_DIR = 'scripts'
/** An input that stands for the reference store: fingerprinted, not hashed (0.5 R11, R13). */
export const REFERENCE_INPUT = 'reference/fdc/'
/** The only files an agent step may declare as its output: data-curator's source drafts. */
export const CURATOR_OUTPUT = /^database\/sources\/[A-Za-z0-9._-]+\.json$/
const TARGET_ID = /^(?:additional-ingredients:)?(ing_[a-z0-9_]+)$/

/**
 * The citing rule, appended to every agent step's brief by `plan` and printed in the generated
 * /fidb-wf-* procedures. One constant, so the two never drift. citation-check enforces it.
 */
export const CITING_RULE = [
  'How to cite (citation-check enforces this; a report that breaks it fails its check):',
  "- As sources, cite only: exact record ids from your inputs (additional-ingredients:ing_example, not ing_example); fdc:<id> ids from the reference store (reference/fdc/); repository paths; and the script finding ids (DC-/OS-) this run's outputs contain, from a finding with the same target.",
  "- Never cite files under reports/, or another agent's finding ids (CU-, FC-, NS-, DT-, FS-, QA-), as sources. Mention those in evidence instead.",
  '- Knowledge from memory goes in evidence, marked "from memory", never as a source.'
].join('\n')

/** An agent step's brief as the plan gives it: the definition's brief, then the citing rule. */
export const agentBrief = (brief) => `${brief}\n\n${CITING_RULE}`
const BASE_DIR = 'base'
const BASELINE_DIR = 'baseline'

/** How a script step runs each skill: `node <args>`, writing JSON to `out`. */
export const SCRIPT_SKILLS = {
  'composition-checks': (input, out) => [
    'skills/composition-checks/scripts/check-records.mjs',
    input,
    '--format',
    'json',
    '--no-fail',
    '--out',
    out
  ],
  'outlier-screen': (input, out) => [
    'skills/outlier-screen/scripts/outlier-screen.mjs',
    input,
    '--format',
    'json',
    '--out',
    out
  ]
}

export class WorkflowError extends Error {
  constructor(message, code = 2) {
    super(message)
    this.code = code
  }
}

// ------------------------------------------------------------------------------ when

const TOKEN = /\s*(\|\||&&|!|\(|\)|[A-Za-z][A-Za-z0-9]*)/y

function tokenize(expression) {
  const tokens = []
  TOKEN.lastIndex = 0
  let index = 0
  while (index < expression.length) {
    if (/^\s*$/.test(expression.slice(index))) break
    TOKEN.lastIndex = index
    const match = TOKEN.exec(expression)
    if (!match) {
      throw new WorkflowError(`when: can't read ${JSON.stringify(expression)}`)
    }
    tokens.push(match[1])
    index = TOKEN.lastIndex
  }
  return tokens
}

/** Parses a `when` expression (flags, `||`, `&&`, `!`, parentheses, true, false). */
export function parseWhen(expression) {
  if (typeof expression !== 'string' || !expression.trim()) {
    throw new WorkflowError('when: empty expression')
  }
  const tokens = tokenize(expression)
  let position = 0
  const peek = () => tokens[position]
  const take = () => tokens[position++]
  const parseOr = () => {
    let node = parseAnd()
    while (peek() === '||') {
      take()
      node = { op: 'or', left: node, right: parseAnd() }
    }
    return node
  }
  const parseAnd = () => {
    let node = parseNot()
    while (peek() === '&&') {
      take()
      node = { op: 'and', left: node, right: parseNot() }
    }
    return node
  }
  const parseNot = () => {
    if (peek() === '!') {
      take()
      return { op: 'not', value: parseNot() }
    }
    const token = take()
    if (token === '(') {
      const node = parseOr()
      if (take() !== ')') {
        throw new WorkflowError(
          `when: missing ) in ${JSON.stringify(expression)}`
        )
      }
      return node
    }
    if (token === 'true' || token === 'false') {
      return { op: 'const', value: token === 'true' }
    }
    if (typeof token === 'string' && /^[A-Za-z]/.test(token)) {
      return { op: 'flag', name: token }
    }
    throw new WorkflowError(
      `when: unexpected ${JSON.stringify(token ?? 'end')}`
    )
  }
  const tree = parseOr()
  if (position !== tokens.length) {
    throw new WorkflowError(
      `when: unexpected ${JSON.stringify(tokens[position])} in ${JSON.stringify(expression)}`
    )
  }
  return tree
}

/** The flag names a `when` expression uses. */
export function whenFlags(expression) {
  const names = new Set()
  const walk = (node) => {
    if (node.op === 'flag') names.add(node.name)
    if (node.left) walk(node.left)
    if (node.right) walk(node.right)
    if (node.value && typeof node.value === 'object') walk(node.value)
  }
  walk(parseWhen(expression))
  return [...names]
}

export function evaluateWhen(expression, flags) {
  const walk = (node) => {
    switch (node.op) {
      case 'or':
        return walk(node.left) || walk(node.right)
      case 'and':
        return walk(node.left) && walk(node.right)
      case 'not':
        return !walk(node.value)
      case 'const':
        return node.value
      default:
        if (typeof flags[node.name] !== 'boolean') {
          throw new WorkflowError(`when: flag ${node.name} has no value`)
        }
        return flags[node.name]
    }
  }
  return walk(parseWhen(expression))
}

// ------------------------------------------------------------------------ definitions

export function loadDefinitions(root) {
  const file = path.join(root, WORKFLOWS_FILE)
  let doc
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch (error) {
    throw new WorkflowError(`Cannot read ${WORKFLOWS_FILE}: ${error.message}`)
  }
  if (!Array.isArray(doc?.workflows)) {
    throw new WorkflowError(`${WORKFLOWS_FILE} has no workflows array`)
  }
  return doc
}

export function findWorkflow(root, id) {
  const workflow = loadDefinitions(root).workflows.find(
    (item) => item.id === id
  )
  if (!workflow)
    throw new WorkflowError(`Unknown workflow ${JSON.stringify(id)}.`)
  return workflow
}

export function readFlags(file, workflow) {
  let doc
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf-8'))
  } catch (error) {
    throw new WorkflowError(`Cannot read --flags ${file}: ${error.message}`)
  }
  const source =
    doc && typeof doc.flags === 'object' && !Array.isArray(doc.flags)
      ? doc.flags
      : doc
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new WorkflowError('--flags must hold a flags object.')
  }
  const flags = {}
  for (const name of workflow.flags ?? []) {
    if (typeof source[name] !== 'boolean') {
      throw new WorkflowError(`--flags: ${name} must be true or false.`)
    }
    flags[name] = source[name]
  }
  for (const name of Object.keys(source)) {
    if (!(workflow.flags ?? []).includes(name)) {
      throw new WorkflowError(
        `--flags: unknown flag ${name} for ${workflow.id}.`
      )
    }
  }
  return flags
}

const isStepRef = (workflow, value) =>
  (workflow.steps ?? []).some((step) => step.id === value)

const fill = (template, runId) => template.replaceAll('{run}', runId)

/** The files a script step writes, one per skill. */
export function scriptOutputs(step, runId) {
  const dir = fill(step.output ?? '', runId).replace(/\/?$/, '/')
  return Object.fromEntries(
    (step.skills ?? []).map((skill) => [skill, `${dir}${skill}.json`])
  )
}

/** The source files an agent step writes (data-curator's draft, 0.5 R13); [] for others. */
export function curatorOutputs(step) {
  return step?.kind === 'agent' &&
    step.agent === 'data-curator' &&
    CURATOR_OUTPUT.test(step.output ?? '')
    ? [step.output]
    : []
}

/** True when the workflow computes its flags in a route step instead of taking --flags. */
export function hasRouteStep(workflow) {
  return (workflow.steps ?? []).some((step) => step.kind === 'route')
}

/** The paths a step's output stands for when another step takes it as input. */
function outputPaths(step, runId) {
  if (step.kind === 'script') return Object.values(scriptOutputs(step, runId))
  if (step.kind === 'route') return []
  if (curatorOutputs(step).length)
    return [step.output, fill(step.report, runId)]
  return step.output ? [fill(step.output, runId)] : []
}

/**
 * Resolves every step for a flag set: run or skip (with the reason), inputs by path, the
 * commands it runs or the command that completes it. With `flags` null (a workflow whose
 * route step computes them), a step with a `when` stays pending until the route step runs.
 */
export function resolvePlan(workflow, flags, runId = '{run}', targets = null) {
  const byId = new Map()
  const steps = []
  const deferred = flags === null
  for (const step of workflow.steps) {
    const runs = step.when && !deferred ? evaluateWhen(step.when, flags) : true
    const inputs = []
    for (const input of step.inputs ?? []) {
      if (isStepRef(workflow, input)) {
        const upstream = byId.get(input)
        if (upstream?.status === 'skipped') continue
        inputs.push(...outputPaths(upstream.definition, runId))
      } else {
        inputs.push(input)
      }
    }
    const repoInputs = (step.inputs ?? []).filter(
      (input) => !isStepRef(workflow, input)
    )
    const resolved = {
      id: step.id,
      kind: step.kind,
      status: runs ? 'pending' : 'skipped',
      ...(runs ? {} : { reason: `when "${step.when}" is false` }),
      ...(deferred && step.when
        ? { reason: `when "${step.when}" waits for the route step` }
        : {}),
      ...(step.agent ? { agent: step.agent } : {}),
      ...(step.parallelGroup ? { parallelGroup: step.parallelGroup } : {}),
      skills: step.skills ?? [],
      inputs: [...new Set(inputs)],
      after: (step.inputs ?? []).filter((input) => isStepRef(workflow, input))
    }
    if (step.kind === 'script') {
      const outputs = scriptOutputs(step, runId)
      resolved.outputs = Object.values(outputs)
      resolved.commands = Object.entries(outputs).flatMap(([skill, out]) =>
        repoInputs.map((input) =>
          ['node', ...SCRIPT_SKILLS[skill](input, out)].join(' ')
        )
      )
    } else if (step.kind === 'route') {
      resolved.completion = `node scripts/workflow.mjs run-scripts ${runId}`
      resolved.brief = step.brief
    } else if (step.kind === 'agent') {
      const writes = curatorOutputs(step)
      resolved.report = fill(writes.length ? step.report : step.output, runId)
      if (writes.length) {
        resolved.writes = writes
        if (targets) resolved.targets = targets
      }
      resolved.workflow = { id: workflow.id, runId, step: step.id }
      resolved.brief = agentBrief(step.brief)
      resolved.completion = `node scripts/workflow.mjs check ${runId} ${step.id} ${resolved.report}`
    } else if (step.kind === 'check') {
      resolved.completion = 'every agent step that runs has a passing check'
    } else if (step.kind === 'gate') {
      resolved.output = fill(step.output, runId)
      resolved.completion = `node scripts/workflow.mjs gates ${runId}`
    } else if (step.kind === 'maintainer') {
      resolved.brief = step.brief
      resolved.completion = `node scripts/workflow.mjs confirm ${runId} ${step.id} --by <name>`
    }
    byId.set(step.id, { ...resolved, definition: step })
    steps.push(resolved)
  }
  const parallelGroups = {}
  for (const step of steps) {
    if (step.parallelGroup && step.status !== 'skipped') {
      ;(parallelGroups[step.parallelGroup] ??= []).push(step.id)
    }
  }
  return {
    workflow: { id: workflow.id, version: workflow.version },
    flags,
    steps,
    parallelGroups
  }
}

// ---------------------------------------------------------------------------- files

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function lstatOrNull(file) {
  try {
    return fs.lstatSync(file)
  } catch {
    return null
  }
}

/** reports/runs as a real folder of the working directory; created when `create`. */
function runsDir(root, { create = false } = {}) {
  const realRoot = fs.realpathSync(root)
  let current = realRoot
  for (const part of RUNS_DIR.split('/')) {
    current = path.join(current, part)
    const stat = lstatOrNull(current)
    if (!stat) {
      if (!create)
        throw new WorkflowError('There is no reports/runs/ folder.', 2)
      fs.mkdirSync(current)
      continue
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new WorkflowError(
        `${path.relative(realRoot, current)} must be a real folder, not a link.`,
        2
      )
    }
  }
  return current
}

/** Accepts a run id, or a path whose real path is a folder directly under reports/runs/. */
export function resolveRun(root, value) {
  const refuse = () =>
    new WorkflowError(
      'The run must be a run id, or a folder directly under reports/runs/ holding run.json.',
      2
    )
  if (typeof value !== 'string' || !value || value.includes('\0'))
    throw refuse()
  let runs
  try {
    runs = runsDir(root)
  } catch {
    throw refuse()
  }
  const candidate = RUN_ID.test(value)
    ? path.join(runs, value)
    : path.resolve(root, value)
  const stat = lstatOrNull(candidate)
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) throw refuse()
  const real = fs.realpathSync(candidate)
  const id = path.basename(real)
  if (path.dirname(real) !== runs || !RUN_ID.test(id)) throw refuse()
  const runFile = path.join(real, 'run.json')
  const runStat = lstatOrNull(runFile)
  if (!runStat || runStat.isSymbolicLink() || !runStat.isFile()) throw refuse()
  return { id, dir: real, runFile, runs }
}

function readRun(location) {
  return JSON.parse(fs.readFileSync(location.runFile, 'utf-8'))
}

function writeRun(location, run) {
  fs.writeFileSync(location.runFile, `${JSON.stringify(run, null, 2)}\n`)
}

function changedInputs(root, run) {
  return Object.entries(run.inputs).filter(([file, hash]) => {
    const full = path.join(root, file)
    return !fs.existsSync(full) || sha256File(full) !== hash
  })
}

function changedOutputs(root, step) {
  return Object.entries(step.outputHashes ?? {}).filter(([file, hash]) => {
    const full = path.join(root, file)
    return !fs.existsSync(full) || sha256File(full) !== hash
  })
}

export function agentCardVersion(root, agent) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(agent)) return null
  const file = path.join(root, 'agents', `${agent}.md`)
  if (!fs.existsSync(file)) return null
  const match = /^\|\s*Version\s*\|\s*([0-9]+\.[0-9]+\.[0-9]+)\s*\|/m.exec(
    fs.readFileSync(file, 'utf-8')
  )
  return match ? match[1] : null
}

// -------------------------------------------------------------------- reference store

/** The local FDC reference store (0.5 D13, R11): synced by the maintainer, gitignored. */
export const REFERENCE_DIR = 'reference/fdc'
export const REFERENCE_PROVIDER = 'fdc'
/** The core 8: tracked-source field, FDC nutrient number and the unit the source file uses. */
export const CORE_NUTRIENTS = [
  { field: 'caloriesPer100g', nutrient: '208', unit: 'kcal' },
  { field: 'proteinPer100g', nutrient: '203', unit: 'g' },
  { field: 'carbsPer100g', nutrient: '205', unit: 'g' },
  { field: 'fatPer100g', nutrient: '204', unit: 'g' },
  { field: 'fiberPer100g', nutrient: '291', unit: 'g' },
  { field: 'sugarPer100g', nutrient: '269', unit: 'g' },
  { field: 'saturatedFatPer100g', nutrient: '606', unit: 'g' },
  { field: 'sodiumPer100g', nutrient: '307', unit: 'mg' }
]
const SHARD_NAME = /^\d{4}\.json$/

/**
 * Reads the reference store under `root`. Returns null when it is absent (no
 * reference/fdc/index.json). A linked reference/ or reference/fdc, a shard name that isn't
 * `NNNN.json` or an unreadable file is bad input: the store is never trusted half-read.
 */
export function loadReferenceStore(root) {
  const realRoot = fs.realpathSync(root)
  let current = realRoot
  for (const part of REFERENCE_DIR.split('/')) {
    current = path.join(current, part)
    const stat = lstatOrNull(current)
    if (!stat) return null
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new WorkflowError(
        `${REFERENCE_DIR} must be a real folder, not a link.`,
        2
      )
    }
  }
  const dir = current
  const indexFile = path.join(dir, 'index.json')
  if (!lstatOrNull(indexFile)) return null
  const readJson = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf-8'))
    } catch (error) {
      throw new WorkflowError(
        `Cannot read ${path.relative(realRoot, file)}: ${error.message}`,
        2
      )
    }
  }
  const index = readJson(indexFile)
  if (!Array.isArray(index?.shards)) {
    throw new WorkflowError(
      `${REFERENCE_DIR}/index.json has no shards list.`,
      2
    )
  }
  const syncStateFile = path.join(dir, 'sync-state.json')
  const syncState = lstatOrNull(syncStateFile) ? readJson(syncStateFile) : null
  const records = new Map()
  const shardHash = crypto.createHash('sha256')
  for (const entry of index.shards) {
    if (typeof entry?.shard !== 'string' || !SHARD_NAME.test(entry.shard)) {
      throw new WorkflowError(
        `${REFERENCE_DIR}/index.json lists a shard that isn't NNNN.json.`,
        2
      )
    }
    const shardFile = path.join(dir, 'shards', entry.shard)
    const bytes = (() => {
      try {
        return fs.readFileSync(shardFile)
      } catch (error) {
        throw new WorkflowError(
          `Cannot read ${REFERENCE_DIR}/shards/${entry.shard}: ${error.message}`,
          2
        )
      }
    })()
    shardHash.update(`${entry.shard}\0`).update(bytes)
    let foods
    try {
      foods = JSON.parse(bytes.toString('utf-8'))
    } catch (error) {
      throw new WorkflowError(
        `Cannot read ${REFERENCE_DIR}/shards/${entry.shard}: ${error.message}`,
        2
      )
    }
    if (!Array.isArray(foods)) {
      throw new WorkflowError(
        `${REFERENCE_DIR}/shards/${entry.shard} is not a list of records.`,
        2
      )
    }
    for (const food of foods) {
      if (typeof food?.id === 'string') records.set(food.id.toLowerCase(), food)
    }
  }
  return {
    dir: REFERENCE_DIR,
    index,
    syncState,
    records,
    fingerprint: {
      dir: REFERENCE_DIR,
      present: true,
      indexSha256: sha256File(indexFile),
      syncStateSha256: syncState === null ? null : sha256File(syncStateFile),
      shardsSha256: shardHash.digest('hex'),
      records: records.size,
      syncedAt: syncState?.[REFERENCE_PROVIDER]?.lastSyncedAt ?? null
    }
  }
}

/** The fingerprint `start` records and `check` and `gates` compare (R11). */
export function referenceFingerprint(root) {
  const store = loadReferenceStore(root)
  return store ? store.fingerprint : { dir: REFERENCE_DIR, present: false }
}

const FINGERPRINT_KEYS = [
  'present',
  'indexSha256',
  'syncStateSha256',
  'shardsSha256',
  'records'
]

/** What differs between the recorded fingerprint and the store now; [] when unchanged. */
export function referenceChanges(recorded, current) {
  if (!recorded || typeof recorded !== 'object')
    return ['no fingerprint recorded']
  return FINGERPRINT_KEYS.filter((key) => recorded[key] !== current[key])
}

/** The amount of `nutrient` in a store record: a number, null (listed, unknown) or undefined. */
export function storeAmount(record, nutrient) {
  const entry = (record?.foodNutrients ?? []).find(
    (item) => String(item?.number) === String(nutrient)
  )
  if (!entry) return undefined
  return typeof entry.amount === 'number' ? entry.amount : null
}

/** reference-status (R11): count, sync date and the core-8 values missing per data type. */
export function referenceStatus(root) {
  const store = loadReferenceStore(root)
  if (!store) {
    throw new WorkflowError(
      `There is no reference store at ${REFERENCE_DIR}/. The maintainer syncs it: npm run sync:foods -- --provider fdc --dataTypes "SR Legacy,Foundation" --dataDir ${REFERENCE_DIR}`,
      1
    )
  }
  const byType = {}
  for (const record of store.records.values()) {
    const type =
      typeof record.dataType === 'string' ? record.dataType : '(none)'
    const entry = (byType[type] ??= {
      records: 0,
      missing: Object.fromEntries(
        CORE_NUTRIENTS.map(({ nutrient }) => [nutrient, 0])
      )
    })
    entry.records += 1
    for (const { nutrient } of CORE_NUTRIENTS) {
      if (typeof storeAmount(record, nutrient) !== 'number')
        entry.missing[nutrient] += 1
    }
  }
  return {
    ...store.fingerprint,
    core: CORE_NUTRIENTS.map(({ field, nutrient, unit }) => ({
      field,
      nutrient,
      unit
    })),
    dataTypes: Object.fromEntries(
      Object.entries(byType).sort(([a], [b]) => a.localeCompare(b))
    )
  }
}

function utcStamp(date = new Date()) {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
}

// ------------------------------------------------------------------------- commands

/** Flags from --flags, or null for a workflow whose route step computes them. */
function flagsFor(workflow, flagsFile, { preview = false } = {}) {
  if (hasRouteStep(workflow)) {
    if (flagsFile && !preview) {
      throw new WorkflowError(
        `${workflow.id} computes its flags in its route step; don't pass --flags.`
      )
    }
    return flagsFile ? readFlags(flagsFile, workflow) : null
  }
  if (!flagsFile) throw new WorkflowError(`${workflow.id} needs --flags.`)
  return readFlags(flagsFile, workflow)
}

export function plan(root, workflowId, flagsFile) {
  const workflow = findWorkflow(root, workflowId)
  return resolvePlan(workflow, flagsFor(workflow, flagsFile, { preview: true }))
}

/** --targets for a manual workflow: full ids of records that exist in its draft files. */
export function parseTargets(root, workflow, value) {
  const manual = workflow.trigger?.manual === true
  if (!manual) {
    if (value !== undefined) {
      throw new WorkflowError(`${workflow.id} takes no --targets.`)
    }
    return null
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new WorkflowError(`${workflow.id} needs --targets <id,id,...>.`)
  }
  const files = workflow.steps.flatMap(curatorOutputs)
  const known = new Set()
  for (const file of files) {
    const provider = path.basename(file, '.json')
    const doc = JSON.parse(fs.readFileSync(path.join(root, file), 'utf-8'))
    for (const ingredient of doc?.ingredients ?? []) {
      known.add(`${provider}:${ingredient.id}`)
    }
  }
  const targets = []
  for (const raw of value.split(',')) {
    const match = TARGET_ID.exec(raw.trim())
    if (!match) {
      throw new WorkflowError(
        `--targets: ${JSON.stringify(raw.trim())} is not a record id (ing_<name>).`
      )
    }
    const id = `additional-ingredients:${match[1]}`
    if (!known.has(id)) {
      throw new WorkflowError(`--targets: ${id} is not in ${files.join(', ')}.`)
    }
    if (!targets.includes(id)) targets.push(id)
  }
  if (targets.length > 20) {
    throw new WorkflowError('--targets: 20 records at most per run.')
  }
  return targets
}

/** --restamp: targets whose updatedAt the draft may set although their values don't change. */
export function parseRestamp(targets, value) {
  if (value === undefined) return null
  if (!targets) throw new WorkflowError('--restamp needs --targets.')
  if (typeof value !== 'string' || !value.trim()) {
    throw new WorkflowError('--restamp needs <id,id,...>.')
  }
  const restamp = []
  for (const raw of value.split(',')) {
    const match = TARGET_ID.exec(raw.trim())
    if (!match) {
      throw new WorkflowError(
        `--restamp: ${JSON.stringify(raw.trim())} is not a record id (ing_<name>).`
      )
    }
    const id = `additional-ingredients:${match[1]}`
    if (!targets.includes(id)) {
      throw new WorkflowError(`--restamp: ${id} is not a target of this run.`)
    }
    if (!restamp.includes(id)) restamp.push(id)
  }
  return restamp
}

export function start(
  root,
  workflowId,
  base,
  { flagsFile, targets: targetsArg, restamp: restampArg } = {},
  now = new Date()
) {
  if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) {
    throw new WorkflowError(
      '--base must be a commit sha (7 to 40 hex characters).'
    )
  }
  const workflow = findWorkflow(root, workflowId)
  const targets = parseTargets(root, workflow, targetsArg)
  const restamp = parseRestamp(targets, restampArg)
  const flags = flagsFor(workflow, flagsFile)
  const reference = referenceFingerprint(root)
  const needsReference = workflow.steps.some((step) =>
    (step.inputs ?? []).includes(REFERENCE_INPUT)
  )
  if (needsReference && !reference.present) {
    throw new WorkflowError(
      `${workflow.id} needs the reference store at ${REFERENCE_DIR}/; check it with node scripts/workflow.mjs reference-status.`,
      1
    )
  }
  const runs = runsDir(root, { create: true })
  const active = path.join(runs, 'ACTIVE')
  if (lstatOrNull(active)) {
    const current = fs.readFileSync(active, 'utf-8').trim()
    throw new WorkflowError(
      `Run ${current} is active. Finish it first (node scripts/workflow.mjs finish ${current}).`,
      1
    )
  }
  const runId = `${utcStamp(now)}-${workflow.id}`
  const dir = path.join(runs, runId)
  if (lstatOrNull(dir)) {
    throw new WorkflowError(
      `Run folder ${runId} already exists; start again.`,
      1
    )
  }
  const resolved = resolvePlan(workflow, flags, runId, targets)
  const inputs = {}
  for (const step of workflow.steps) {
    for (const input of step.inputs ?? []) {
      if (isStepRef(workflow, input) || input === REFERENCE_INPUT) continue
      const full = path.join(root, input)
      if (!fs.existsSync(full)) {
        throw new WorkflowError(`Input ${input} does not exist.`)
      }
      inputs[input] = sha256File(full)
    }
  }
  const run = {
    runId,
    workflow: { id: workflow.id, version: workflow.version },
    base,
    flags,
    ...(targets ? { targets } : {}),
    ...(restamp ? { restamp } : {}),
    startedAt: now.toISOString(),
    inputs,
    inputsAtStart: { ...inputs },
    reference,
    steps: resolved.steps
  }
  fs.mkdirSync(dir)
  // The draft's before version, for route and the diff check (R12); the runner calls no git.
  const drafted = [...new Set(workflow.steps.flatMap(curatorOutputs))]
  if (drafted.length) {
    run.baseCopy = {}
    for (const file of drafted) {
      const copy = path.join(dir, BASE_DIR, file)
      fs.mkdirSync(path.dirname(copy), { recursive: true })
      fs.copyFileSync(path.join(root, file), copy)
      run.baseCopy[file] = {
        path: path.relative(fs.realpathSync(root), copy),
        sha256: sha256File(copy)
      }
    }
  }
  // The scripts on the base copy, so gates can tell old errors from new ones and the draft
  // can cite ids that check can verify (the draft is checked before run-scripts runs).
  if (drafted.length) recordBaseline(root, run, workflow)
  writeRun({ runFile: path.join(dir, 'run.json') }, run)
  fs.writeFileSync(active, `${runId}\n`)
  return run
}

/** The script steps whose one repository input has a base copy: what the baseline reruns. */
function baselineSteps(run, workflow) {
  return workflow.steps.filter((step) => {
    if (step.kind !== 'script') return false
    const repoInputs = (step.inputs ?? []).filter(
      (input) => !isStepRef(workflow, input)
    )
    return repoInputs.length === 1 && run.baseCopy?.[repoInputs[0]]
  })
}

/**
 * Runs each script step's skills on the base copy of its input and records the outputs in
 * run.baseline, under reports/runs/<id>/baseline/<step>/<skill>.json.
 */
function recordBaseline(root, run, workflow) {
  const steps = baselineSteps(run, workflow)
  if (!steps.length) return
  const failures = []
  const outputs = {}
  for (const step of steps) {
    const input = (step.inputs ?? []).find((item) => !isStepRef(workflow, item))
    const base = baseCopyPath(root, run, input)
    if (!base) {
      failures.push(`the base copy of ${input} changed since start`)
      continue
    }
    const relativeBase = run.baseCopy[input].path
    for (const skill of step.skills ?? []) {
      if (!SCRIPT_SKILLS[skill]) {
        failures.push(`${skill}: not a script skill`)
        continue
      }
      const out = `${RUNS_DIR}/${run.runId}/${BASELINE_DIR}/${step.id}/${skill}.json`
      fs.mkdirSync(path.dirname(path.join(root, out)), { recursive: true })
      const result = spawnSync(
        process.execPath,
        SCRIPT_SKILLS[skill](relativeBase, out),
        { cwd: root, encoding: 'utf-8' }
      )
      if (result.status !== 0) {
        failures.push(`${skill} on the base copy exited ${result.status}`)
        continue
      }
      outputs[out] = sha256File(path.join(root, out))
    }
  }
  run.baseline = {
    status: failures.length ? 'failed' : 'done',
    ...(failures.length ? { reason: failures.join('; ') } : {}),
    of: Object.fromEntries(
      Object.entries(run.baseCopy).map(([file, entry]) => [file, entry.sha256])
    ),
    outputHashes: outputs
  }
}

/** Why the recorded baseline can't be used: null when it is done and its outputs unchanged. */
function baselineProblem(root, run) {
  if (!run.baseline) return 'no baseline recorded'
  if (run.baseline.status !== 'done')
    return `the baseline failed: ${run.baseline.reason ?? 'unknown'}`
  if (changedOutputs(root, run.baseline).length)
    return 'the baseline outputs changed since start'
  return null
}

/** The base copy a route step and the diff check compare against; null if it was altered. */
function baseCopyPath(root, run, file) {
  const entry = run.baseCopy?.[file]
  if (!entry) return null
  const full = path.join(root, entry.path)
  if (!fs.existsSync(full) || sha256File(full) !== entry.sha256) return null
  return full
}

/** Runs a route step (0.5 R13): flags from the base copies against the current files. */
function runRoute(root, location, run, workflow, step) {
  const files = Object.keys(run.baseCopy ?? {})
  const changes = []
  for (const file of files) {
    if (!baseCopyPath(root, run, file)) {
      step.status = 'failed'
      step.reason = `the base copy of ${file} changed since start`
      return
    }
    if (sha256File(path.join(root, file)) !== run.baseCopy[file].sha256) {
      changes.push(`M\t${file}`)
    }
  }
  const result = route({
    changesText: changes.join('\n'),
    beforeDir: path.join(location.dir, BASE_DIR),
    afterDir: root,
    workflows: []
  })
  const flags = Object.fromEntries(
    (workflow.flags ?? []).map((name) => [name, result.flags[name] === true])
  )
  run.flags = flags
  step.status = 'done'
  step.flags = flags
  step.changedFiles = changes.map((line) => line.split('\t')[1])
  delete step.reason
  // Later `when` expressions are decided from these flags, not from start.
  const resolved = resolvePlan(workflow, flags, run.runId, run.targets ?? null)
  for (const item of run.steps) {
    if (item.status !== 'pending') continue
    const fresh = resolved.steps.find((other) => other.id === item.id)
    if (!fresh) continue
    item.status = fresh.status
    item.inputs = fresh.inputs
    if (fresh.reason) item.reason = fresh.reason
    else delete item.reason
  }
}

export function runScripts(root, runArg) {
  const location = resolveRun(root, runArg)
  const run = readRun(location)
  const workflow = findWorkflow(root, run.workflow.id)
  const changed = changedInputs(root, run)
  const results = []
  // `start` records the baseline; a run without one (started by an older runner) gets it now.
  if (!run.baseline && baselineSteps(run, workflow).length)
    recordBaseline(root, run, workflow)
  for (const step of run.steps) {
    if (step.kind !== 'script' && step.kind !== 'route') continue
    if (step.status === 'skipped') continue
    if (step.kind === 'route' && step.status === 'done') continue
    const waiting = (step.after ?? []).filter((upstream) => {
      const other = run.steps.find((item) => item.id === upstream)
      return other && other.status !== 'done' && other.status !== 'skipped'
    })
    if (waiting.length) {
      step.reason = `waits for ${waiting.join(', ')}`
      results.push(step)
      break
    }
    if (changed.length) {
      step.status = 'failed'
      step.reason = 'inputs changed since start: rerun'
      results.push(step)
      continue
    }
    if (step.kind === 'route') {
      runRoute(root, location, run, workflow, step)
      results.push(step)
      if (step.status !== 'done') break
      continue
    }
    const definition = workflow.steps.find((item) => item.id === step.id)
    const repoInputs = (definition.inputs ?? []).filter(
      (input) => !isStepRef(workflow, input)
    )
    const outputs = scriptOutputs(definition, run.runId)
    const failures = []
    const outputHashes = {}
    for (const [skill, out] of Object.entries(outputs)) {
      if (!SCRIPT_SKILLS[skill] || repoInputs.length !== 1) {
        failures.push(`${skill}: script steps take one input and a known skill`)
        continue
      }
      const result = spawnSync(
        process.execPath,
        SCRIPT_SKILLS[skill](repoInputs[0], out),
        { cwd: root, encoding: 'utf-8' }
      )
      if (result.status !== 0) {
        failures.push(`${skill} exited ${result.status}`)
        continue
      }
      outputHashes[out] = sha256File(path.join(root, out))
    }
    step.outputHashes = outputHashes
    step.status = failures.length ? 'failed' : 'done'
    if (failures.length) step.reason = failures.join('; ')
    else delete step.reason
    results.push(step)
  }
  writeRun(location, run)
  return { run, results }
}

function scriptStepOutputs(run) {
  return run.steps
    .filter((step) => step.kind === 'script')
    .flatMap((step) => Object.keys(step.outputHashes ?? {}))
}

function baselineOutputs(run) {
  return run.baseline?.status === 'done'
    ? Object.keys(run.baseline.outputHashes ?? {})
    : []
}

/** The script output a baseline file stands for: same step and skill, in the run folder. */
function baselineKey(file) {
  const parts = file.split('/')
  return parts.slice(-2).join('/')
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf-8'))

/** What makes two script errors the same error: skill, check, target and field. */
const errorKey = (skill, finding) =>
  [
    skill,
    finding?.category ?? '',
    String(finding?.target ?? ''),
    String(finding?.field ?? '')
  ].join('\u0000')

/**
 * Script errors in the run's outputs, split into introduced (not in the baseline) and
 * pre-existing. Each item: { step, id, target, field }.
 */
export function scriptErrors(root, run) {
  const known = new Set()
  for (const file of baselineOutputs(run)) {
    const [stepId, name] = baselineKey(file).split('/')
    const skill = path.basename(name, '.json')
    for (const finding of readJson(path.join(root, file)).findings ?? []) {
      if (finding?.severity === 'error')
        known.add(`${stepId}\u0000${errorKey(skill, finding)}`)
    }
  }
  const introduced = []
  const preExisting = []
  for (const step of run.steps) {
    if (step.kind !== 'script' || step.status !== 'done') continue
    for (const file of Object.keys(step.outputHashes ?? {})) {
      const skill = path.basename(file, '.json')
      for (const finding of readJson(path.join(root, file)).findings ?? []) {
        if (finding?.severity !== 'error') continue
        const item = {
          step: step.id,
          id: finding.id,
          target: String(finding.target ?? ''),
          field: String(finding.field ?? '')
        }
        if (known.has(`${step.id}\u0000${errorKey(skill, finding)}`))
          preExisting.push(item)
        else introduced.push(item)
      }
    }
  }
  return { introduced, preExisting }
}

const fullTarget = (value) => {
  const text = String(value ?? '').trim()
  const match = TARGET_ID.exec(text)
  return match ? `additional-ingredients:${match[1]}` : text
}

/**
 * What a drafted run changed, from each base copy against the file now: the fields changed
 * per record and the records added. null when the run has no base copy or one was altered.
 */
export function draftChanges(root, run) {
  const files = Object.keys(run.baseCopy ?? {})
  if (!files.length) return null
  const fields = new Map()
  const added = new Set()
  for (const file of files) {
    const base = baseCopyPath(root, run, file)
    if (!base) return null
    const diff = diffSource(
      readJson(base),
      readJson(path.join(root, file)),
      path.basename(file, '.json')
    )
    for (const change of [...diff.numeric, ...diff.other]) {
      if (change.field === 'record' && change.before === false) {
        added.add(change.target)
        continue
      }
      if (!fields.has(change.target)) fields.set(change.target, new Set())
      fields.get(change.target).add(change.field)
    }
  }
  return { fields, added }
}

/**
 * True when an agent finding is about something the change made: a record it added, a field
 * it changed (by field name or nutrient number), or the whole record (`record`) of a record
 * whose values it changed.
 */
export function introducedByChange(changes, finding) {
  const target = fullTarget(finding?.target)
  if (changes.added.has(target)) return true
  const changed = changes.fields.get(target)
  if (!changed) return false
  const field = String(finding?.field ?? '').trim()
  if (field === 'record') return true
  return [...changed].some((item) => namesFor(item).has(field))
}

const preExistingCondition = (stepId, item) =>
  `${stepId}: pre-existing error, not introduced by this change: ${item.id} on ${item.target}.${item.field}`

// ----------------------------------------------------------------- value check (R12)

/** Allowed derivations (0.5 R4): the store unit, the proposal unit and the arithmetic. */
export const CONVERSIONS = {
  kj_to_kcal: { from: 'kj', to: 'kcal', apply: (amount) => amount / 4.184 },
  salt_to_sodium: {
    from: 'g',
    to: 'mg',
    apply: (amount) => (amount / 2.5) * 1000
  },
  mg_to_ug: { from: 'mg', to: 'ug', apply: (amount) => amount * 1000 },
  ug_to_mg: { from: 'ug', to: 'mg', apply: (amount) => amount / 1000 }
}
const UNITS = new Set(['g', 'mg', 'ug', 'kcal', 'kj'])
const ENERGY_KJ = '268'
const CORE_BY_FIELD = new Map(CORE_NUTRIENTS.map((item) => [item.field, item]))

/** FDC and report units to one spelling: g, mg, ug, kcal, kj; null when unknown. */
export function normaliseUnit(unit) {
  const value = String(unit ?? '')
    .trim()
    .toLowerCase()
    .replace('µ', 'u')
    .replace('μ', 'u')
  return UNITS.has(value) ? value : null
}

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)

/** One record's fields, with plain nested objects (vitamins, minerals) one level down. */
function flatFields(ingredient) {
  const fields = new Map()
  for (const [key, value] of Object.entries(ingredient ?? {})) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [inner, innerValue] of Object.entries(value)) {
        fields.set(`${key}.${inner}`, innerValue)
      }
    } else fields.set(key, value)
  }
  return fields
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/**
 * Compares two versions of a tracked source document. Numeric changes are fields whose new
 * value is a number; every other difference (names, tags, a number removed or set to null, a
 * record added or removed) is a non-numeric change. `meta` is true when the file's meta moved.
 */
export function diffSource(beforeDoc, afterDoc, provider) {
  const index = (doc) =>
    new Map((doc?.ingredients ?? []).map((item) => [String(item.id), item]))
  const before = index(beforeDoc)
  const after = index(afterDoc)
  const numeric = []
  const other = []
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort()
  for (const id of ids) {
    const target = `${provider}:${id}`
    const b = before.get(id)
    const a = after.get(id)
    if (!b || !a)
      other.push({ target, field: 'record', before: !!b, after: !!a })
    const bf = flatFields(b)
    const af = flatFields(a)
    for (const field of [...new Set([...bf.keys(), ...af.keys()])].sort()) {
      if (field === 'id') continue
      const was = bf.get(field)
      const now = af.get(field)
      if (same(was, now)) continue
      if (isNumber(now))
        numeric.push({ target, field, before: was ?? null, after: now })
      else
        other.push({ target, field, before: was ?? null, after: now ?? null })
    }
  }
  return {
    numeric,
    other,
    meta: !same(beforeDoc?.meta ?? null, afterDoc?.meta ?? null)
  }
}

export const UPDATED_AT = 'updatedAt'
const ISO_8601 =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

/**
 * Why an updatedAt change is not allowed, or null: it must be on a record whose values
 * changed or that the run's --restamp names, be ISO 8601, name the same instant as the run's start and be later than before.
 */
export function updatedAtProblem(change, mayStamp, startedAt) {
  if (!mayStamp.has(change.target))
    return 'changed on a record whose values did not change (and not named in --restamp)'
  if (typeof change.after !== 'string' || !ISO_8601.test(change.after))
    return `${JSON.stringify(change.after)} is not an ISO 8601 time with a zone`
  const after = Date.parse(change.after)
  const start = Date.parse(startedAt ?? '')
  if (Number.isNaN(start)) return "the run's start time is unknown"
  if (after !== start)
    return `${change.after} is not the run's start time (${startedAt})`
  const before = Date.parse(change.before ?? '')
  if (!Number.isNaN(before) && after <= before)
    return `${change.after} is not later than the old value ${change.before}`
  return null
}

const afterIds = (draft) =>
  new Set(
    (draft.afterDoc?.ingredients ?? []).map(
      (item) => `${draft.provider}:${item.id}`
    )
  )
const beforeUpdatedAt = (draft, target) =>
  (draft.beforeDoc?.ingredients ?? []).find(
    (item) => `${draft.provider}:${item.id}` === target
  )?.[UPDATED_AT] ?? null

/** The decimals the source text writes for one field of one record (the R12 tolerance). */
export function writtenDecimals(text, externalId, field) {
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const start = new RegExp(`"id"\\s*:\\s*"${escape(externalId)}"`).exec(text)
  if (!start) return null
  const rest = text.slice(start.index + start[0].length)
  const next = /"id"\s*:\s*"/.exec(rest)
  const block = next ? rest.slice(0, next.index) : rest
  const leaf = field.split('.').pop()
  const match = new RegExp(
    `"${escape(leaf)}"\\s*:\\s*-?\\d+(?:\\.(\\d+))?(?:[eE][-+]?\\d+)?`
  ).exec(block)
  if (!match) return null
  return match[1]?.length ?? 0
}

const decimalsOf = (value) => {
  const text = String(value)
  return text.includes('.') && !/e/i.test(text) ? text.split('.')[1].length : 0
}

/** Field names a finding may use to name a change to `field`. */
function namesFor(field) {
  // `record` names only a whole record added or removed, never one field of it.
  const names = new Set([field, field.split('.').pop()])
  const core = CORE_BY_FIELD.get(field)
  if (core) names.add(core.nutrient)
  if (field === 'category' || field === 'allergens') names.add('tags')
  return names
}

/**
 * R12 for one report: each proposal against its store record, then (for a step that drafts a
 * source file) the diff against the proposals, then one reference record per food.
 * Returns { applied, passed, failures, warnings, proposals, sources }.
 */
export function valueCheck({
  report,
  store,
  drafts = [],
  targets = null,
  citationFindings = [],
  startedAt = null,
  restamp = []
}) {
  const proposals = Array.isArray(report?.proposedValues)
    ? report.proposedValues
    : report?.proposedValues === undefined
      ? []
      : null
  const result = {
    applied: drafts.length > 0 || Boolean(proposals?.length),
    passed: true,
    failures: [],
    warnings: [],
    proposals: proposals?.length ?? 0,
    sources: []
  }
  if (!result.applied && proposals !== null) return result
  const fail = (message) => result.failures.push(message)
  if (proposals === null) {
    fail('proposedValues must be an array')
    result.passed = false
    return result
  }
  const findings = Array.isArray(report?.findings) ? report.findings : []
  const verifiedIds = new Set()
  for (const finding of findings) {
    for (const source of Array.isArray(finding?.sources)
      ? finding.sources
      : []) {
      if (
        source?.verification === 'verified' &&
        typeof source.id === 'string'
      ) {
        verifiedIds.add(source.id.trim().toLowerCase())
      }
    }
  }
  const texts = new Map(
    drafts.map((draft) => [draft.provider, draft.afterText])
  )
  const valid = []

  proposals.forEach((proposal, index) => {
    const at = `proposedValues[${index}]`
    const label = `${at} (${proposal?.target ?? '?'} ${proposal?.field ?? '?'})`
    if (
      !proposal ||
      typeof proposal !== 'object' ||
      typeof proposal.target !== 'string' ||
      typeof proposal.field !== 'string' ||
      !isNumber(proposal.value) ||
      typeof proposal.source !== 'string'
    ) {
      fail(`${at}: needs target, field, a numeric value and source`)
      return
    }
    const nutrient = String(proposal.nutrient ?? '')
    const unit = normaliseUnit(proposal.unit)
    if (!/^\d+$/.test(nutrient)) {
      fail(`${label}: nutrient must be an FDC nutrient number`)
      return
    }
    if (!unit) {
      fail(
        `${label}: unit ${JSON.stringify(proposal.unit)} is not g, mg, µg, kcal or kJ`
      )
      return
    }
    // Derivation: copied, or converted by one named rule (0.5 R4).
    let conversion = null
    if (proposal.derivation === 'copied') {
      if (proposal.conversion !== undefined) {
        fail(`${label}: a copied value names no conversion`)
        return
      }
    } else if (proposal.derivation === 'converted') {
      conversion = CONVERSIONS[proposal.conversion]
      if (!conversion) {
        fail(
          `${label}: derivation "converted" needs conversion ${Object.keys(CONVERSIONS).join(', ')}; got ${JSON.stringify(proposal.conversion ?? null)}`
        )
        return
      }
    } else {
      fail(
        `${label}: derivation ${JSON.stringify(proposal.derivation ?? null)} is not allowed (only copied or converted)`
      )
      return
    }
    // Source: a fdc:<id> in the store, verified in a finding, never the record itself.
    const source = proposal.source.trim().toLowerCase()
    if (source === proposal.target.trim().toLowerCase()) {
      fail(
        `${label}: self-sourced: the record being corrected is its own source`
      )
      return
    }
    if (!/^fdc:\d+$/.test(source)) {
      fail(
        `${label}: source ${proposal.source} is not a fdc:<id> in the reference store`
      )
      return
    }
    if (!result.sources.includes(source)) result.sources.push(source)
    if (!verifiedIds.has(source)) {
      fail(
        `${label}: ${source} is not cited as a verified source in any finding`
      )
    }
    const record = store?.records.get(source)
    if (!record) {
      fail(`${label}: ${source} is not in the reference store`)
      return
    }
    // The field is the nutrient it claims to be.
    const core = CORE_BY_FIELD.get(proposal.field)
    if (core) {
      const expectedNutrient =
        proposal.conversion === 'kj_to_kcal' ? ENERGY_KJ : core.nutrient
      if (nutrient !== expectedNutrient || unit !== core.unit) {
        fail(
          `${label}: ${proposal.field} is nutrient ${expectedNutrient} in ${core.unit}, not ${nutrient} in ${unit}`
        )
        return
      }
    }
    // Value agreement: store amount, derived, within half a unit of the last written digit.
    const entry = (record.foodNutrients ?? []).find(
      (item) => String(item?.number) === nutrient
    )
    if (!entry || !isNumber(entry.amount)) {
      fail(`${label}: ${source} has no value for nutrient ${nutrient}`)
      return
    }
    const storeUnit = normaliseUnit(entry.unitName)
    const fromUnit = conversion ? conversion.from : unit
    const toUnit = conversion ? conversion.to : unit
    if (storeUnit !== fromUnit || unit !== toUnit) {
      fail(
        `${label}: ${source} gives nutrient ${nutrient} in ${entry.unitName}; ${proposal.derivation} gives ${unit}`
      )
      return
    }
    const expected = conversion ? conversion.apply(entry.amount) : entry.amount
    const provider = proposal.target.split(':')[0]
    const externalId = proposal.target.split(':').slice(1).join(':')
    const written = texts.has(provider)
      ? writtenDecimals(texts.get(provider), externalId, proposal.field)
      : null
    const decimals = written ?? decimalsOf(proposal.value)
    const tolerance = 0.5 * 10 ** -decimals
    if (Math.abs(proposal.value - expected) > tolerance + 1e-9) {
      fail(
        `${label}: value ${proposal.value} disagrees with ${source} (${Number(expected.toFixed(6))} ${unit}; tolerance ±${tolerance})`
      )
      return
    }
    valid.push({ ...proposal, source, nutrient, unit })
  })

  // The checker's own self-sourcing warning fails a step that proposes values.
  for (const finding of citationFindings) {
    if (finding.category === 'self_sourced_value' && proposals.length) {
      fail(`${finding.id}: value derived from the record itself`)
    }
  }

  // Diff coverage: only for a step that drafts a source file.
  for (const draft of drafts) {
    const diff = diffSource(draft.beforeDoc, draft.afterDoc, draft.provider)
    if (diff.meta)
      fail(`${draft.file}: meta changed; a fix changes records only`)
    const key = (item) => `${item.target}\u0000${item.field}`
    const byKey = new Map()
    for (const proposal of proposals) {
      if (typeof proposal?.target !== 'string') continue
      if (!proposal.target.startsWith(`${draft.provider}:`)) continue
      const list = byKey.get(key(proposal)) ?? []
      list.push(proposal)
      byKey.set(key(proposal), list)
    }
    const changedTargets = new Set([
      ...diff.numeric.map((item) => item.target),
      ...diff.other.map((item) => item.target)
    ])
    if (targets) {
      for (const target of changedTargets) {
        if (!targets.includes(target))
          fail(`${target} changed but is not a target of this run`)
      }
    }
    for (const change of diff.numeric) {
      const matches = (byKey.get(key(change)) ?? []).filter(
        (proposal) => proposal.value === change.after
      )
      if (matches.length === 0) {
        fail(
          `${change.target} ${change.field}: changed ${change.before} → ${change.after} with no proposal`
        )
      } else if ((byKey.get(key(change)) ?? []).length > 1) {
        fail(`${change.target} ${change.field}: more than one proposal`)
      }
    }
    for (const [, list] of byKey) {
      for (const proposal of list) {
        const inDiff = diff.numeric.some(
          (change) =>
            change.target === proposal.target &&
            change.field === proposal.field &&
            change.after === proposal.value
        )
        if (!inDiff) {
          fail(
            `${proposal.target} ${proposal.field}: proposal ${proposal.value} is not in the diff`
          )
        }
      }
    }
    // updatedAt (fix 4): only on a target whose values changed, set to the run's start time.
    const valueChanged = new Set(
      [...diff.numeric, ...diff.other]
        .filter((change) => change.field !== UPDATED_AT)
        .map((change) => change.target)
    )
    const mayStamp = new Set([...valueChanged, ...(restamp ?? [])])
    const stamped = new Set()
    for (const change of diff.other.filter(
      (item) => item.field === UPDATED_AT
    )) {
      stamped.add(change.target)
      const problem = updatedAtProblem(change, mayStamp, startedAt)
      if (problem) fail(`${change.target} updatedAt: ${problem}`)
    }
    for (const target of restamp ?? []) {
      if (!stamped.has(target) && target.startsWith(`${draft.provider}:`))
        result.warnings.push(
          `${target} updatedAt: named in --restamp but not set to the run's start time`
        )
    }
    for (const target of valueChanged) {
      if (!stamped.has(target) && afterIds(draft).has(target))
        result.warnings.push(
          `${target} updatedAt: its values changed but updatedAt still says ${JSON.stringify(beforeUpdatedAt(draft, target))}, not the run's start time`
        )
    }
    for (const change of diff.other) {
      if (change.field === UPDATED_AT) continue
      const names = namesFor(change.field)
      const named = findings.some(
        (finding) =>
          finding?.target === change.target &&
          names.has(String(finding?.field ?? ''))
      )
      if (!named) {
        fail(
          `${change.target} ${change.field}: changed with no finding that names it`
        )
      }
    }

    // One reference record per food (FC-007, FC-010): other parts need a finding each.
    const afterById = new Map(
      (draft.afterDoc?.ingredients ?? []).map((item) => [
        `${draft.provider}:${item.id}`,
        item
      ])
    )
    const proposedTargets = [
      ...new Set(
        valid
          .filter((proposal) =>
            proposal.target.startsWith(`${draft.provider}:`)
          )
          .map((proposal) => proposal.target)
      )
    ]
    for (const target of proposedTargets) {
      const mine = valid.filter(
        (proposal) =>
          proposal.target === target && CORE_BY_FIELD.has(proposal.field)
      )
      const counts = new Map()
      for (const proposal of mine) {
        counts.set(proposal.source, (counts.get(proposal.source) ?? 0) + 1)
      }
      const main = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
      const mainRecord = main ? store?.records.get(main) : null
      const externalId = target.split(':').slice(1).join(':')
      const origin = new Map()
      for (const { field, nutrient } of CORE_NUTRIENTS) {
        const proposal = mine.find((item) => item.field === field)
        if (proposal) {
          origin.set(field, proposal.source)
          continue
        }
        // An unproposed core value belongs to the main record if that record agrees with it.
        const current = afterById.get(target)?.[field]
        const amount = storeAmount(mainRecord, nutrient)
        const decimals =
          writtenDecimals(draft.afterText, externalId, field) ?? 1
        const agrees =
          isNumber(current) &&
          isNumber(amount) &&
          Math.abs(current - amount) <= 0.5 * 10 ** -decimals + 1e-9
        origin.set(field, agrees ? main : 'unchanged')
      }
      for (const [field, from] of origin) {
        if (from === main) continue
        const names = namesFor(field)
        const explained = findings.some(
          (finding) =>
            finding?.target === target &&
            names.has(String(finding?.field ?? ''))
        )
        if (!explained) {
          result.warnings.push(
            `${target} ${field}: ${from === 'unchanged' ? 'keeps its old value' : `comes from ${from}`} while the record's other values come from ${main}, and no finding explains it`
          )
        }
      }
    }
  }
  result.passed = result.failures.length === 0
  return result
}

/** Every fdc:<id> a report cites in its findings' sources, and whether the store holds it. */
export function citedFdcIds(report, storeIds) {
  const ids = new Set()
  for (const finding of Array.isArray(report?.findings)
    ? report.findings
    : []) {
    for (const source of Array.isArray(finding?.sources)
      ? finding.sources
      : []) {
      if (classifyIdentifier(source?.id) === 'fdc')
        ids.add(String(source.id).trim().toLowerCase())
    }
  }
  return [...ids]
    .sort()
    .map((id) => ({ id, inStore: Boolean(storeIds?.has(id)) }))
}

/** True when an agent card's version is 0.2.0 or later: it writes report contract v2. */
export function writesContractV2(version) {
  const [major, minor] = String(version ?? '')
    .split('.')
    .map(Number)
  return major > 0 || minor >= 2
}

/** Contract v2 (R4, R5): workflow, inputs and skillRuns against the step. */
function contractProblems(report, run, step) {
  const problems = []
  const expected = { id: run.workflow.id, runId: run.runId, step: step.id }
  const given = report.workflow
  if (!given || typeof given !== 'object') {
    problems.push('the report has no workflow { id, runId, step }')
  } else if (
    given.id !== expected.id ||
    given.runId !== expected.runId ||
    given.step !== expected.step
  ) {
    problems.push(
      `workflow is ${JSON.stringify({ id: given.id, runId: given.runId, step: given.step })}, expected ${JSON.stringify(expected)}`
    )
  }
  const list = (name) =>
    Array.isArray(report[name]) &&
    report[name].every((item) => typeof item === 'string')
      ? report[name].map((item) => item.trim())
      : null
  const inputs = list('inputs')
  if (!inputs) problems.push('inputs must be an array of paths')
  else {
    const missing = step.inputs.filter((input) => !inputs.includes(input))
    if (missing.length) problems.push(`inputs leaves out ${missing.join(', ')}`)
  }
  const skillRuns = list('skillRuns')
  if (!skillRuns) problems.push('skillRuns must be an array of skill ids')
  else {
    const missing = (step.skills ?? []).filter(
      (skill) => !skillRuns.includes(skill)
    )
    if (missing.length)
      problems.push(`skillRuns leaves out ${missing.join(', ')}`)
  }
  return problems
}

/**
 * R5 and R12 for one report text, without recording anything: the same code serves `check`
 * and the completion hook. Returns { problems, citation, fdcCited, valueCheck, report }.
 */
export function evaluateReport(root, run, step, definition, text) {
  const problems = []
  const drafts = curatorOutputs(definition)
  for (const upstream of step.after ?? []) {
    const other = run.steps.find((item) => item.id === upstream)
    if (other && other.status !== 'done' && other.status !== 'skipped') {
      problems.push(`upstream step ${upstream} is ${other.status}`)
    }
  }
  const changed = changedInputs(root, run).filter(
    ([file]) => !drafts.includes(file)
  )
  if (changed.length) {
    problems.push(
      `inputs changed since start: rerun (${changed.map(([file]) => file).join(', ')})`
    )
  }
  for (const scriptStep of run.steps.filter((item) => item.kind === 'script')) {
    if (changedOutputs(root, scriptStep).length) {
      problems.push(
        `script outputs of ${scriptStep.id} changed since run-scripts`
      )
    }
  }
  const store = loadReferenceStore(root)
  const referenceChanged = referenceChanges(
    run.reference,
    store ? store.fingerprint : { dir: REFERENCE_DIR, present: false }
  )
  if (referenceChanged.length) {
    problems.push(
      `reference store changed since start: rerun (${referenceChanged.join(', ')})`
    )
  }

  let report = null
  let fdcCited = []
  let valueResult = null
  let citation = { errors: 0, warnings: 0, findings: [] }
  try {
    report = extractReport(text)
  } catch (error) {
    problems.push(`no report in the shared output contract (${error.message})`)
  }
  if (report) {
    if (report.agent !== step.agent) {
      problems.push(
        `agent is ${JSON.stringify(report.agent)}, expected ${step.agent}`
      )
    }
    const version = agentCardVersion(root, step.agent)
    if (!version)
      problems.push(`cannot read the agent card version of ${step.agent}`)
    else if (report.promptVersion !== version) {
      problems.push(
        `promptVersion is ${JSON.stringify(report.promptVersion)}, the agent card says ${version}`
      )
    }
    if (version && writesContractV2(version)) {
      problems.push(...contractProblems(report, run, step))
    }
    const repoInputs = step.inputs.filter((input) => input in run.inputs)
    // A draft is checked before run-scripts: its DC-/OS- ids are the baseline's.
    const findingFiles = (
      drafts.length ? baselineOutputs(run) : scriptStepOutputs(run)
    ).map((file) => path.join(root, file))
    if (drafts.length && run.baseline) {
      const problem = baselineProblem(root, run)
      if (problem) problems.push(problem)
    }
    const storeIds = store ? new Set(store.records.keys()) : null
    fdcCited = citedFdcIds(report, storeIds)
    const findings = checkReport(report, step.id, {
      inputIds: loadInputIds(repoInputs.map((file) => path.join(root, file))),
      findingIndex: findingFiles.length ? loadFindingIndex(findingFiles) : null,
      // A verified fdc:<id> counts as local only if the reference store holds it (R11).
      storeIds,
      repoRoot: root
    })
    citation = {
      errors: findings.filter((finding) => finding.severity === 'error').length,
      warnings: findings.filter((finding) => finding.severity === 'warning')
        .length,
      findings: findings.map((finding) => ({
        id: finding.id,
        severity: finding.severity,
        category: finding.category,
        target: finding.target,
        field: finding.field,
        evidence: finding.evidence
      }))
    }
    if (citation.errors) {
      problems.push(`citation check: ${citation.errors} error(s)`)
    }
    // A draft step runs before the scripts; every other agent step needs their outputs.
    if (!findingFiles.length && !drafts.length)
      problems.push('run-scripts has recorded no outputs')

    // R12: proposals against the store, and a draft's diff against the proposals.
    const draftInputs = []
    for (const file of drafts) {
      const basePath = baseCopyPath(root, run, file)
      if (!basePath) {
        problems.push(
          `the base copy of ${file} is missing or changed since start`
        )
        continue
      }
      const afterText = fs.readFileSync(path.join(root, file), 'utf-8')
      let afterDoc
      try {
        afterDoc = JSON.parse(afterText)
      } catch (error) {
        problems.push(
          `${file} is not valid JSON after the draft (${error.message})`
        )
        continue
      }
      draftInputs.push({
        file,
        provider: path.basename(file, '.json'),
        beforeDoc: JSON.parse(fs.readFileSync(basePath, 'utf-8')),
        afterDoc,
        afterText
      })
    }
    valueResult = valueCheck({
      report,
      store,
      drafts: draftInputs,
      targets: run.targets ?? null,
      citationFindings: citation.findings,
      startedAt: run.startedAt,
      restamp: run.restamp ?? []
    })
    if (valueResult.applied) {
      for (const failure of valueResult.failures) {
        problems.push(`value check: ${failure}`)
      }
    }
  }
  return { problems, citation, fdcCited, valueCheck: valueResult, report }
}

/** R5: validates one agent report for one step and records the result in run.json. */
export function check(root, runArg, stepId, reportFile) {
  const location = resolveRun(root, runArg)
  const run = readRun(location)
  const workflow = findWorkflow(root, run.workflow.id)
  const step = run.steps.find((item) => item.id === stepId)
  if (!step || step.kind !== 'agent') {
    throw new WorkflowError(
      `${JSON.stringify(stepId)} is not an agent step of this run.`
    )
  }
  if (step.status === 'skipped') {
    throw new WorkflowError(`Step ${stepId} is skipped: ${step.reason}.`, 1)
  }
  const definition = workflow.steps.find((item) => item.id === stepId)
  const drafts = curatorOutputs(definition)
  if (drafts.length) {
    // The draft's after hash becomes the baseline, so it can't move once later steps ran.
    const index = run.steps.indexOf(step)
    const later = run.steps
      .slice(index + 1)
      .filter((item) => item.kind !== 'maintainer')
      .filter((item) => item.status === 'done' || item.status === 'failed')
    if (later.length) {
      throw new WorkflowError(
        `Step ${stepId} can't be checked again after ${later.map((item) => item.id).join(', ')} ran; start a new run.`,
        1
      )
    }
  }
  const realReport = (() => {
    try {
      return fs.realpathSync(path.resolve(root, reportFile ?? ''))
    } catch {
      throw new WorkflowError(
        `Cannot read the report ${JSON.stringify(reportFile)}.`
      )
    }
  })()
  const realRoot = fs.realpathSync(root)
  for (const denied of ['evaluation', 'reports/benchmark']) {
    const relative = path.relative(path.join(realRoot, denied), realReport)
    if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
      throw new WorkflowError(
        'Reports under evaluation/ or reports/benchmark/ are refused.'
      )
    }
  }

  const {
    problems,
    citation,
    fdcCited,
    valueCheck: values,
    report
  } = evaluateReport(
    root,
    run,
    step,
    definition,
    fs.readFileSync(realReport, 'utf-8')
  )
  if (drafts.length) {
    step.writes = {}
    for (const file of drafts) {
      const after = sha256File(path.join(root, file))
      step.writes[file] = { before: run.inputsAtStart?.[file] ?? null, after }
      run.inputs[file] = after
    }
  }
  const passed = problems.length === 0
  step.check = {
    passed,
    problems,
    citation,
    fdcCited,
    ...(values?.applied ? { valueCheck: values } : {}),
    report: {
      path: path.relative(realRoot, realReport),
      sha256: sha256File(realReport)
    },
    summary: report?.summary ?? null,
    checkedAt: new Date().toISOString()
  }
  step.status = passed ? 'done' : 'failed'
  if (passed) delete step.reason
  else step.reason = problems[0]
  writeRun(location, run)
  return { step, passed }
}

// ----------------------------------------------------------------- completion hook (R7)

/** The agents whose stops the hook looks at: the ones the workflows run. */
export const HOOK_AGENTS = new Set([
  'data-curator',
  'food-chemist',
  'nutrition-scientist',
  'dietitian',
  'formulation-scientist',
  'qa-validator'
])
export const FINDING_ID = /^(DC|OS|FC|NS|DT|FS|QA|CU)-\d{3}$/
const MAX_REASON = 600

/**
 * The reason a blocking hook would give (block mode is increment 3): fixed templates, the
 * step id from run.json and finding ids that match FINDING_ID. Nothing from the report text.
 */
export function hookReason(stepId, problems, citation) {
  const ids = [
    ...new Set(
      (citation?.findings ?? [])
        .map((finding) => String(finding?.evidence ?? ''))
        .flatMap((text) => text.match(/\b[A-Z]{2}-\d{3}\b/g) ?? [])
        .filter((id) => FINDING_ID.test(id))
    )
  ].slice(0, 10)
  const safeStep = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(stepId) ? stepId : 'step'
  const parts = [
    `workflow check failed for ${safeStep}: ${problems.length} problem(s).`,
    ids.length ? `Cited ids to fix: ${ids.join(', ')}.` : '',
    'Run node scripts/workflow.mjs status for the details, fix the report and return it again.'
  ]
  return parts.filter(Boolean).join(' ').slice(0, MAX_REASON)
}

function recordHookEvent(location, run, event) {
  run.hookEvents = [...(run.hookEvents ?? []), event].slice(-50)
  writeRun(location, run)
}

/**
 * SubagentStop hook, record mode (0.5 R7, D11). Reads agent_type, agent_id,
 * last_assistant_message and stop_hook_active from the payload, never the transcripts.
 * No active run, another agent or no pending step for this agent: records nothing. Otherwise
 * saves the message to the step's report path (from run.json) and runs the same check as
 * `check`. Always exits 0: record mode never blocks, and `gates` never relies on the hook.
 * Returns { recorded, outcome } for tests.
 */
export function hook(root, text) {
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    return { recorded: false, outcome: 'no-payload' }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { recorded: false, outcome: 'no-payload' }
  }
  let runs
  try {
    runs = runsDir(root)
  } catch {
    return { recorded: false, outcome: 'no-active-run' }
  }
  const active = path.join(runs, 'ACTIVE')
  const activeStat = lstatOrNull(active)
  if (!activeStat || !activeStat.isFile()) {
    return { recorded: false, outcome: 'no-active-run' }
  }
  let location
  try {
    location = resolveRun(root, fs.readFileSync(active, 'utf-8').trim())
  } catch {
    return { recorded: false, outcome: 'no-active-run' }
  }
  const run = readRun(location)
  const at = new Date().toISOString()
  const agent = payload.agent_type
  const agentId =
    typeof payload.agent_id === 'string' ? payload.agent_id.slice(0, 64) : null
  const base = {
    at,
    agentId,
    stopHookActive: payload.stop_hook_active === true
  }
  if (typeof agent !== 'string' || !agent) {
    // D6: a stop we can't attribute fails the gate, not the hook.
    recordHookEvent(location, run, {
      ...base,
      outcome: 'unverified',
      reason: 'the payload has no agent_type'
    })
    return { recorded: true, outcome: 'unverified' }
  }
  if (!HOOK_AGENTS.has(agent))
    return { recorded: false, outcome: 'other-agent' }
  const candidates = run.steps.filter(
    (step) =>
      step.kind === 'agent' &&
      step.agent === agent &&
      (step.status === 'pending' || step.status === 'failed')
  )
  if (candidates.length === 0) return { recorded: false, outcome: 'no-step' }
  if (candidates.length > 1) {
    recordHookEvent(location, run, {
      ...base,
      agent,
      outcome: 'unverified',
      reason: `more than one step waits for ${agent}`
    })
    return { recorded: true, outcome: 'unverified' }
  }
  const step = candidates[0]
  const message = payload.last_assistant_message
  if (typeof message !== 'string' || !message.trim()) {
    step.status = 'failed'
    step.reason = 'unverified: the hook payload has no last_assistant_message'
    recordHookEvent(location, run, {
      ...base,
      agent,
      step: step.id,
      outcome: 'unverified',
      reason: 'no last_assistant_message'
    })
    return { recorded: true, outcome: 'unverified' }
  }
  // The report path comes from run.json and must sit directly in the run folder.
  const reportPath = path.resolve(root, step.report ?? '')
  if (
    path.dirname(reportPath) !== location.dir ||
    !/^[a-z0-9-]+\.md$/.test(path.basename(reportPath))
  ) {
    recordHookEvent(location, run, {
      ...base,
      agent,
      step: step.id,
      outcome: 'error',
      reason: 'the step has no report path inside the run folder'
    })
    return { recorded: true, outcome: 'error' }
  }
  const existing = lstatOrNull(reportPath)
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    recordHookEvent(location, run, {
      ...base,
      agent,
      step: step.id,
      outcome: 'error',
      reason: 'the report path is not a plain file'
    })
    return { recorded: true, outcome: 'error' }
  }
  fs.writeFileSync(reportPath, message)
  let outcome
  try {
    const { passed } = check(
      root,
      run.runId,
      step.id,
      path.relative(fs.realpathSync(root), reportPath)
    )
    outcome = passed ? 'passed' : 'failed'
  } catch (error) {
    const fresh = readRun(location)
    recordHookEvent(location, fresh, {
      ...base,
      agent,
      step: step.id,
      outcome: 'error',
      reason:
        error instanceof WorkflowError
          ? error.message.slice(0, 200)
          : 'the check crashed'
    })
    return { recorded: true, outcome: 'error' }
  }
  const fresh = readRun(location)
  const checked = fresh.steps.find((item) => item.id === step.id)
  checked.check.by = 'hook'
  checked.hookRuns = (checked.hookRuns ?? 0) + 1
  recordHookEvent(location, fresh, {
    ...base,
    agent,
    step: step.id,
    outcome,
    mode: 'record'
  })
  return { recorded: true, outcome }
}

export function gates(root, runArg) {
  const location = resolveRun(root, runArg)
  const run = readRun(location)
  const workflow = findWorkflow(root, run.workflow.id)
  const blocking = []
  const conditions = []
  const changed = changedInputs(root, run)
  if (changed.length) {
    blocking.push(
      `inputs changed since start: rerun (${changed.map(([file]) => file).join(', ')})`
    )
  }
  const referenceChanged = referenceChanges(
    run.reference,
    referenceFingerprint(root)
  )
  if (referenceChanged.length) {
    blocking.push(
      `reference store changed during the run (${referenceChanged.join(', ')})`
    )
  }
  // D6: a stop the hook couldn't attribute or read fails the gate.
  for (const event of run.hookEvents ?? []) {
    if (event.outcome === 'unverified') {
      blocking.push(`completion hook: unverified stop (${event.reason})`)
    }
  }
  // With a baseline (a drafted run), only errors the change introduced block; the rest are
  // conditions. Without one (data-change), every agent error blocks, as before.
  const drafted = Boolean(run.baseCopy)
  const baselineExpected = drafted && baselineSteps(run, workflow).length > 0
  const baselineIssue = baselineExpected ? baselineProblem(root, run) : null
  if (baselineIssue) blocking.push(`baseline: ${baselineIssue}`)
  const changes = drafted ? draftChanges(root, run) : null
  if (drafted && !changes)
    blocking.push('the base copy is missing or changed since start')
  let gateStep = null
  for (const step of run.steps) {
    if (step.kind === 'gate') {
      gateStep = step
      break
    }
    if (step.kind === 'route') {
      if (step.status !== 'done') blocking.push(`${step.id} is ${step.status}`)
    } else if (step.kind === 'script') {
      if (step.status !== 'done') blocking.push(`${step.id} is ${step.status}`)
      else if (changedOutputs(root, step).length) {
        blocking.push(`script outputs of ${step.id} changed since run-scripts`)
      } else if (baselineExpected && !baselineIssue) {
        const { introduced, preExisting } = scriptErrors(root, run)
        for (const item of introduced.filter((one) => one.step === step.id))
          blocking.push(
            `${step.id}: error introduced by this change: ${item.id} on ${item.target}.${item.field}`
          )
        for (const item of preExisting.filter((one) => one.step === step.id))
          conditions.push(preExistingCondition(step.id, item))
      }
    } else if (step.kind === 'agent') {
      if (step.status === 'skipped') continue
      if (step.status !== 'done') {
        blocking.push(
          `${step.id} is ${step.status}${step.reason ? `: ${step.reason}` : ''}`
        )
        continue
      }
      const reportFile = path.join(root, step.check.report.path)
      if (
        !fs.existsSync(reportFile) ||
        sha256File(reportFile) !== step.check.report.sha256
      ) {
        blocking.push(`${step.id}: the report changed since check`)
        continue
      }
      const errors = step.check.summary?.errors ?? 0
      const warnings = step.check.summary?.warnings ?? 0
      if (changes) {
        // The report is the one check hashed, so its findings are the ones check saw.
        let listed = []
        try {
          const report = extractReport(fs.readFileSync(reportFile, 'utf-8'))
          listed = (Array.isArray(report.findings) ? report.findings : [])
            .filter((finding) => finding?.severity === 'error')
            .map((finding) => ({
              id: String(finding.id ?? '?'),
              target: fullTarget(finding.target),
              field: String(finding.field ?? ''),
              introduced: introducedByChange(changes, finding)
            }))
        } catch {
          blocking.push(`${step.id}: the report can't be read again`)
        }
        for (const item of listed) {
          if (item.introduced)
            blocking.push(
              `${step.id}: error introduced by this change: ${item.id} on ${item.target}.${item.field}`
            )
          else conditions.push(preExistingCondition(step.id, item))
        }
        if (errors > listed.length)
          blocking.push(
            `${step.id}: the summary counts ${errors} error(s), the findings list ${listed.length}`
          )
      } else if (errors)
        blocking.push(`${step.id}: ${errors} open domain error(s)`)
      if (warnings) conditions.push(`${step.id}: ${warnings} domain warning(s)`)
      if (step.check.citation.warnings) {
        conditions.push(
          `${step.id}: ${step.check.citation.warnings} citation warning(s)`
        )
      }
      // A draft is ready only through a passing value check (0.5 R13).
      const definition = workflow.steps.find((item) => item.id === step.id)
      if (
        curatorOutputs(definition).length &&
        step.check.valueCheck?.passed !== true
      ) {
        blocking.push(`${step.id}: the value check (R12) has not passed`)
      }
      for (const warning of step.check.valueCheck?.warnings ?? []) {
        conditions.push(`${step.id}: ${warning}`)
      }
    } else if (step.kind === 'check') {
      const agents = run.steps.filter(
        (item) => item.kind === 'agent' && item.status !== 'skipped'
      )
      const ok = agents.every((item) => item.status === 'done')
      step.status = ok
        ? 'done'
        : agents.some((item) => item.status === 'failed')
          ? 'failed'
          : 'pending'
      if (!ok) blocking.push(`${step.id} is ${step.status}`)
    }
  }
  const verdict = blocking.length
    ? 'blocked'
    : conditions.length
      ? 'ready_with_conditions'
      : 'ready'
  const result = {
    runId: run.runId,
    workflow: run.workflow,
    verdict,
    blocking,
    conditions,
    decidedAt: new Date().toISOString()
  }
  if (gateStep) {
    gateStep.status = verdict === 'blocked' ? 'failed' : 'done'
    if (verdict === 'blocked') gateStep.reason = blocking[0]
    else delete gateStep.reason
    gateStep.verdict = verdict
    gateStep.blocking = blocking
    gateStep.conditions = conditions
    const out = path.join(
      location.dir,
      path.basename(gateStep.output ?? 'gates.json')
    )
    if (path.dirname(out) !== location.dir) {
      throw new WorkflowError('The gate output must be inside the run folder.')
    }
    fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`)
  }
  writeRun(location, run)
  return result
}

export function status(root, runArg) {
  const location = resolveRun(root, runArg)
  return readRun(location)
}

export function confirm(root, runArg, stepId, by) {
  const location = resolveRun(root, runArg)
  const run = readRun(location)
  const step = run.steps.find((item) => item.id === stepId)
  if (!step || step.kind !== 'maintainer') {
    throw new WorkflowError(
      `${JSON.stringify(stepId)} is not a maintainer step of this run.`
    )
  }
  if (typeof by !== 'string' || !/^[\p{L}\p{N} ._@-]{1,64}$/u.test(by)) {
    throw new WorkflowError(
      '--by needs a name (letters, digits, space, . _ @ -; 64 at most).'
    )
  }
  const gateStep = run.steps.find((item) => item.kind === 'gate')
  step.status = 'done'
  delete step.reason
  step.confirmedBy = by
  step.confirmedAt = new Date().toISOString()
  step.gatesVerdictAtConfirm = gateStep?.verdict ?? null
  writeRun(location, run)
  return step
}

export function finish(root, runArg) {
  const location = resolveRun(root, runArg)
  const run = readRun(location)
  const active = path.join(location.runs, 'ACTIVE')
  let removed = false
  if (lstatOrNull(active)) {
    const current = fs.readFileSync(active, 'utf-8').trim()
    if (current === run.runId) {
      fs.rmSync(active)
      removed = true
    }
  }
  run.finishedAt = new Date().toISOString()
  writeRun(location, run)
  return { run, removed }
}

// ---------------------------------------------------------------------------- CLI

const USAGE = `Usage:
  node scripts/workflow.mjs plan <workflow> [--flags <file>]
  node scripts/workflow.mjs start <workflow> --base <sha> (--flags <file> | --targets <id,id,...> [--restamp <id,id,...>])
  node scripts/workflow.mjs run-scripts <run>
  node scripts/workflow.mjs check <run> <step> <report>
  node scripts/workflow.mjs gates <run>
  node scripts/workflow.mjs status <run>
  node scripts/workflow.mjs confirm <run> <step> --by <name>
  node scripts/workflow.mjs finish <run>
  node scripts/workflow.mjs reference-status [--format text|json]
  node scripts/workflow.mjs hook   (SubagentStop payload on stdin; record mode)`

function parseArgs(args, valued) {
  const positional = []
  const options = {}
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg.startsWith('--')) {
      if (!valued.includes(arg))
        throw new WorkflowError(`Unknown option ${arg}.\n${USAGE}`)
      if (args[i + 1] === undefined)
        throw new WorkflowError(`${arg} needs a value.`)
      options[arg] = args[i + 1]
      i += 1
    } else positional.push(arg)
  }
  return { positional, options }
}

function formatStatus(run) {
  const lines = [
    `${run.runId} (${run.workflow.id} ${run.workflow.version})${run.finishedAt ? ' finished' : ''}`
  ]
  for (const step of run.steps) {
    lines.push(
      `  ${step.id.padEnd(22)} ${step.status.padEnd(8)}${step.reason ? ` ${step.reason}` : ''}`
    )
    if (step.kind === 'gate' && step.verdict) {
      lines.push(`    verdict: ${step.verdict}`)
      for (const reason of step.blocking ?? [])
        lines.push(`    blocked: ${reason}`)
      for (const condition of step.conditions ?? [])
        lines.push(`    condition: ${condition}`)
    }
  }
  if (run.baseline) {
    lines.push(
      `  baseline: ${run.baseline.status}${run.baseline.reason ? ` ${run.baseline.reason}` : ''}`
    )
  }
  return lines.map((line) => line.trimEnd()).join('\n')
}

/** Reads the hook payload from stdin; gives up after `ms` (a stop is never held up). */
async function readStdin(ms = 10000) {
  const chunks = []
  let size = 0
  const reading = (async () => {
    for await (const chunk of process.stdin) {
      size += chunk.length
      if (size > 16 * 1024 * 1024) break
      chunks.push(chunk)
    }
  })()
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  try {
    await Promise.race([reading, timeout])
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
  }
  return Buffer.concat(chunks).toString('utf-8')
}

/**
 * `workflow.mjs hook`: record mode, so whatever happens it exits 0 and prints nothing (D11).
 * The project root is CLAUDE_PROJECT_DIR, as the generated command is run from anywhere.
 */
async function mainHook(argv) {
  try {
    if (argv.length !== 3) return 0
    const text = await readStdin()
    hook(path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd()), text)
  } catch {
    // Never block or fail a subagent stop in record mode.
  }
  return 0
}

function formatReferenceStatus(result) {
  const lines = [
    `${result.dir}: ${result.records} records, synced ${result.syncedAt ?? 'unknown (no sync-state.json entry)'}`,
    `  index.json ${result.indexSha256.slice(0, 12)}, sync-state.json ${result.syncStateSha256?.slice(0, 12) ?? 'absent'}, shards ${result.shardsSha256.slice(0, 12)}`
  ]
  for (const [type, entry] of Object.entries(result.dataTypes)) {
    const missing = result.core
      .filter(({ nutrient }) => entry.missing[nutrient] > 0)
      .map(
        ({ field, nutrient }) =>
          `${nutrient} ${field} (${entry.missing[nutrient]})`
      )
    lines.push(
      `  ${type}: ${entry.records} records; core-8 missing: ${missing.length ? missing.join(', ') : 'none'}`
    )
  }
  return lines.join('\n')
}

export function main(argv, root = process.cwd()) {
  const [command, ...rest] = argv.slice(2)
  const need = (positional, count) => {
    if (positional.length !== count) throw new WorkflowError(USAGE)
  }
  try {
    switch (command) {
      case 'plan': {
        const { positional, options } = parseArgs(rest, ['--flags'])
        need(positional, 1)
        console.log(
          JSON.stringify(plan(root, positional[0], options['--flags']), null, 2)
        )
        return 0
      }
      case 'start': {
        const { positional, options } = parseArgs(rest, [
          '--base',
          '--flags',
          '--targets',
          '--restamp'
        ])
        need(positional, 1)
        if (!options['--base']) throw new WorkflowError(USAGE)
        const run = start(root, positional[0], options['--base'], {
          flagsFile: options['--flags'],
          targets: options['--targets'],
          restamp: options['--restamp']
        })
        console.log(run.runId)
        return 0
      }
      case 'run-scripts': {
        const { positional } = parseArgs(rest, [])
        need(positional, 1)
        const { run, results } = runScripts(root, positional[0])
        console.log(formatStatus(run))
        return results.every((step) => step.status === 'done') ? 0 : 1
      }
      case 'check': {
        const { positional } = parseArgs(rest, [])
        need(positional, 3)
        const { step, passed } = check(root, ...positional)
        console.log(
          passed
            ? `check ${step.id}: pass (citation warnings: ${step.check.citation.warnings})`
            : `check ${step.id}: FAIL\n${step.check.problems.map((problem) => `  - ${problem}`).join('\n')}`
        )
        for (const finding of step.check.citation.findings) {
          console.log(
            `  ${finding.id} ${finding.severity} ${finding.target} [${finding.field}] ${finding.evidence}`
          )
        }
        return passed ? 0 : 1
      }
      case 'gates': {
        const { positional } = parseArgs(rest, [])
        need(positional, 1)
        const result = gates(root, positional[0])
        console.log(`gates: ${result.verdict}`)
        for (const reason of result.blocking)
          console.log(`  blocked: ${reason}`)
        for (const condition of result.conditions)
          console.log(`  condition: ${condition}`)
        return result.verdict === 'blocked' ? 1 : 0
      }
      case 'status': {
        const { positional } = parseArgs(rest, [])
        need(positional, 1)
        console.log(formatStatus(status(root, positional[0])))
        return 0
      }
      case 'confirm': {
        const { positional, options } = parseArgs(rest, ['--by'])
        need(positional, 2)
        const step = confirm(
          root,
          positional[0],
          positional[1],
          options['--by']
        )
        console.log(`${step.id}: done, confirmed by ${step.confirmedBy}`)
        return 0
      }
      case 'finish': {
        const { positional } = parseArgs(rest, [])
        need(positional, 1)
        const { run, removed } = finish(root, positional[0])
        console.log(
          `${run.runId}: finished${removed ? ', ACTIVE removed' : ''}`
        )
        return 0
      }
      case 'reference-status': {
        const { positional, options } = parseArgs(rest, ['--format'])
        need(positional, 0)
        const format = options['--format'] ?? 'text'
        if (!['text', 'json'].includes(format)) throw new WorkflowError(USAGE)
        const result = referenceStatus(root)
        console.log(
          format === 'json'
            ? JSON.stringify(result, null, 2)
            : formatReferenceStatus(result)
        )
        return 0
      }
      default:
        throw new WorkflowError(USAGE)
    }
  } catch (error) {
    if (error instanceof WorkflowError) {
      console.error(error.message)
      return error.code
    }
    console.error(`workflow: ${error.message}`)
    return 2
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === 'hook') {
    mainHook(process.argv).then((code) => {
      process.exitCode = code
      process.stdin.destroy()
    })
  } else {
    process.exitCode = main(process.argv)
  }
}
