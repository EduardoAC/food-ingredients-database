#!/usr/bin/env node
/**
 * Workflow runner (REQUIREMENTS.md R3, R5). Plans a workflow from workflows/workflows.json,
 * records a run, runs its script steps, checks agent reports, decides the gates and records
 * maintainer steps. No model calls, no git, no network.
 *
 * Run from the repository root:
 *   node scripts/workflow.mjs plan <workflow> --flags <file>
 *   node scripts/workflow.mjs start <workflow> --base <sha> --flags <file>
 *   node scripts/workflow.mjs run-scripts <run>
 *   node scripts/workflow.mjs check <run> <step> <report>
 *   node scripts/workflow.mjs gates <run>
 *   node scripts/workflow.mjs status <run>
 *   node scripts/workflow.mjs confirm <run> <step> --by <name>
 *   node scripts/workflow.mjs finish <run>
 *   node scripts/workflow.mjs reference-status [--format text|json]
 *
 * <run> is a run id, or a path whose real path is a folder directly under reports/runs/
 * holding run.json. Anything else exits 2 before anything is read or written (N6).
 *
 * The reference store (0.5 R11) is reference/fdc/, gitignored and synced by the maintainer. It
 * is only read: reference-status reports it, start records its fingerprint in run.json, check
 * passes its ids to citation-check (a verified fdc:<id> counts only if the store holds it) and
 * fails, like gates, if the fingerprint changed since start.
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
  'agent',
  'check',
  'gate',
  'maintainer'
])
export const SCRIPT_OUTPUT_DIR = 'scripts'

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

/** The paths a step's output stands for when another step takes it as input. */
function outputPaths(step, runId) {
  if (step.kind === 'script') return Object.values(scriptOutputs(step, runId))
  return step.output ? [fill(step.output, runId)] : []
}

/**
 * Resolves every step for a flag set: run or skip (with the reason), inputs by path, the
 * commands it runs or the command that completes it.
 */
export function resolvePlan(workflow, flags, runId = '{run}') {
  const byId = new Map()
  const steps = []
  for (const step of workflow.steps) {
    const runs = step.when ? evaluateWhen(step.when, flags) : true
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
    } else if (step.kind === 'agent') {
      resolved.report = fill(step.output, runId)
      resolved.brief = step.brief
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

export function plan(root, workflowId, flagsFile) {
  const workflow = findWorkflow(root, workflowId)
  return resolvePlan(workflow, readFlags(flagsFile, workflow))
}

export function start(root, workflowId, base, flagsFile, now = new Date()) {
  if (!/^[0-9a-f]{7,40}$/.test(base ?? '')) {
    throw new WorkflowError(
      '--base must be a commit sha (7 to 40 hex characters).'
    )
  }
  const workflow = findWorkflow(root, workflowId)
  const flags = readFlags(flagsFile, workflow)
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
  const resolved = resolvePlan(workflow, flags, runId)
  const inputs = {}
  for (const step of workflow.steps) {
    for (const input of step.inputs ?? []) {
      if (isStepRef(workflow, input)) continue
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
    startedAt: now.toISOString(),
    inputs,
    reference: referenceFingerprint(root),
    steps: resolved.steps
  }
  fs.mkdirSync(dir)
  writeRun({ runFile: path.join(dir, 'run.json') }, run)
  fs.writeFileSync(active, `${runId}\n`)
  return run
}

export function runScripts(root, runArg) {
  const location = resolveRun(root, runArg)
  const run = readRun(location)
  const workflow = findWorkflow(root, run.workflow.id)
  const changed = changedInputs(root, run)
  const results = []
  for (const step of run.steps) {
    if (step.kind !== 'script' || step.status === 'skipped') continue
    if (changed.length) {
      step.status = 'failed'
      step.reason = 'inputs changed since start: rerun'
      results.push(step)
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

/** R5: validates one agent report for one step and records the result in run.json. */
export function check(root, runArg, stepId, reportFile) {
  const location = resolveRun(root, runArg)
  const run = readRun(location)
  const step = run.steps.find((item) => item.id === stepId)
  if (!step || step.kind !== 'agent') {
    throw new WorkflowError(
      `${JSON.stringify(stepId)} is not an agent step of this run.`
    )
  }
  if (step.status === 'skipped') {
    throw new WorkflowError(`Step ${stepId} is skipped: ${step.reason}.`, 1)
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

  const problems = []
  for (const upstream of step.after ?? []) {
    const other = run.steps.find((item) => item.id === upstream)
    if (other && other.status !== 'done' && other.status !== 'skipped') {
      problems.push(`upstream step ${upstream} is ${other.status}`)
    }
  }
  const changed = changedInputs(root, run)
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
  let citation = { errors: 0, warnings: 0, findings: [] }
  try {
    report = extractReport(fs.readFileSync(realReport, 'utf-8'))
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
    const repoInputs = step.inputs.filter((input) => input in run.inputs)
    const findingFiles = scriptStepOutputs(run).map((file) =>
      path.join(root, file)
    )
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
        target: finding.target,
        field: finding.field,
        evidence: finding.evidence
      }))
    }
    if (citation.errors) {
      problems.push(`citation check: ${citation.errors} error(s)`)
    }
    if (!findingFiles.length)
      problems.push('run-scripts has recorded no outputs')
  }

  const passed = problems.length === 0
  step.check = {
    passed,
    problems,
    citation,
    fdcCited,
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

export function gates(root, runArg) {
  const location = resolveRun(root, runArg)
  const run = readRun(location)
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
  let gateStep = null
  for (const step of run.steps) {
    if (step.kind === 'gate') {
      gateStep = step
      break
    }
    if (step.kind === 'script') {
      if (step.status !== 'done') blocking.push(`${step.id} is ${step.status}`)
      else if (changedOutputs(root, step).length) {
        blocking.push(`script outputs of ${step.id} changed since run-scripts`)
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
      if (errors) blocking.push(`${step.id}: ${errors} open domain error(s)`)
      if (warnings) conditions.push(`${step.id}: ${warnings} domain warning(s)`)
      if (step.check.citation.warnings) {
        conditions.push(
          `${step.id}: ${step.check.citation.warnings} citation warning(s)`
        )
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
  node scripts/workflow.mjs plan <workflow> --flags <file>
  node scripts/workflow.mjs start <workflow> --base <sha> --flags <file>
  node scripts/workflow.mjs run-scripts <run>
  node scripts/workflow.mjs check <run> <step> <report>
  node scripts/workflow.mjs gates <run>
  node scripts/workflow.mjs status <run>
  node scripts/workflow.mjs confirm <run> <step> --by <name>
  node scripts/workflow.mjs finish <run>
  node scripts/workflow.mjs reference-status [--format text|json]`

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
  }
  return lines.map((line) => line.trimEnd()).join('\n')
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
        if (!options['--flags']) throw new WorkflowError(USAGE)
        console.log(
          JSON.stringify(plan(root, positional[0], options['--flags']), null, 2)
        )
        return 0
      }
      case 'start': {
        const { positional, options } = parseArgs(rest, ['--base', '--flags'])
        need(positional, 1)
        if (!options['--flags'] || !options['--base'])
          throw new WorkflowError(USAGE)
        const run = start(
          root,
          positional[0],
          options['--base'],
          options['--flags']
        )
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
  process.exitCode = main(process.argv)
}
