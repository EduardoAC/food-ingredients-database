#!/usr/bin/env node
/**
 * Static check of the workflow definitions (REQUIREMENTS.md R6). Run from the repository
 * root: `npm run check:workflows`, or
 *   node scripts/check-workflows.mjs [--file <workflows.json>]
 *
 * Fails (exit 1, one line per problem) when:
 *   - the file shape is wrong, an id is duplicated, or a `when` uses an unknown flag
 *   - a step names an unknown agent, or a skill missing from that agent's envelope or the lock
 *   - an input isn't an earlier step's id or an existing repo path
 *   - a step declares an output outside reports/runs/{run}/ (data-curator may also declare
 *     database/sources/*.json). Real enforcement stays in the settings and envelopes.
 *   - a step has an input under evaluation/ or reports/benchmark/
 *   - agent steps exceed the budget, or a trigger names no path or no change status (a manual
 *     trigger, `{ "manual": true }`, stands in for both: the router never picks it, 0.5 R13)
 *   - a route step is missing its draft, comes twice, or comes after a step with a `when`
 *   - reference/fdc/ is an input of anything but a data-curator step, or a data-curator step
 *     that drafts a source file has no `report` inside reports/runs/{run}/
 *
 * Agents and their skills come from third_party/skills.lock.json (the `agents` section lists
 * each agent's envelope skills). Reads only; writes nothing. Exit 2 on bad usage or a file it
 * can't read. Node 18+, standard library only.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { KNOWN_FLAGS, globToRegExp } from './route-change.mjs'
import {
  CURATOR_OUTPUT,
  REFERENCE_INPUT,
  SCRIPT_SKILLS,
  STEP_KINDS,
  curatorOutputs,
  whenFlags
} from './workflow.mjs'

export const LOCK_FILE = 'third_party/skills.lock.json'
export const DEFAULT_FILE = 'workflows/workflows.json'
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SEMVER = /^\d+\.\d+\.\d+$/
const STATUSES = new Set(['A', 'M', 'D', 'R', 'C'])
const HOOK_MODES = new Set(['record', 'block'])
const STOP_ON = new Set(['any-failure'])
const RUN_OUTPUT =
  /^reports\/runs\/\{run\}\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]*$/
const BENCHMARK_INPUT = /^(?:evaluation|reports\/benchmark)(?:\/|$)/
const TOP_KEYS = new Set(['$comment', 'version', 'workflows'])
const WORKFLOW_KEYS = new Set([
  'id',
  'version',
  'description',
  'trigger',
  'flags',
  'steps',
  'stopOn',
  'budget',
  'hookMode'
])
const STEP_KEYS = new Set([
  'id',
  'kind',
  'agent',
  'skills',
  'inputs',
  'output',
  'when',
  'parallelGroup',
  'brief',
  'report'
])

const isObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const isStringArray = (value) =>
  Array.isArray(value) &&
  value.every((item) => typeof item === 'string' && item)
const nonNegativeInt = (value) => Number.isInteger(value) && value >= 0

/** A repo path: relative, forward slashes, no empty, `.` or `..` segments. */
function isCleanRepoPath(value) {
  if (typeof value !== 'string' || !value || value.startsWith('/')) return false
  if (value.includes('\\') || value.includes('\0')) return false
  return value
    .replace(/\/$/, '')
    .split('/')
    .every((part) => part && part !== '.' && part !== '..')
}

function existsInRepo(root, relative) {
  const realRoot = fs.realpathSync(root)
  const full = path.join(realRoot, relative)
  let stat
  try {
    stat = fs.lstatSync(full)
  } catch {
    return false
  }
  if (stat.isSymbolicLink()) return false
  const real = fs.realpathSync(full)
  return (
    real.startsWith(realRoot + path.sep) &&
    (stat.isFile() || stat.isDirectory())
  )
}

function unknownKeys(object, allowed, where, problems) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key))
      problems.push(`${where}: unknown field ${JSON.stringify(key)}`)
  }
}

/** Checks one parsed workflows document; returns the problems, empty when it passes. */
export function checkDefinitions(doc, { root = process.cwd(), lock } = {}) {
  const problems = []
  if (!isObject(doc)) return ['the file must hold a JSON object']
  unknownKeys(doc, TOP_KEYS, 'file', problems)
  if (doc.version !== 1) problems.push('file: version must be 1')
  if (!Array.isArray(doc.workflows) || doc.workflows.length === 0) {
    problems.push('file: workflows must be a non-empty array')
    return problems
  }
  const lockedSkills = new Set(Object.keys(lock?.skills ?? {}))
  const lockedAgents = lock?.agents ?? {}
  const workflowIds = new Set()

  doc.workflows.forEach((workflow, index) => {
    if (!isObject(workflow)) {
      problems.push(`workflows[${index}] must be an object`)
      return
    }
    const name = ID.test(workflow.id ?? '')
      ? workflow.id
      : `workflows[${index}]`
    const at = (where) => `${name}: ${where}`
    unknownKeys(workflow, WORKFLOW_KEYS, name, problems)
    if (!ID.test(workflow.id ?? '')) problems.push(at('id must be kebab-case'))
    else if (workflowIds.has(workflow.id))
      problems.push(at('duplicate workflow id'))
    else workflowIds.add(workflow.id)
    if (!SEMVER.test(workflow.version ?? ''))
      problems.push(at('version must be x.y.z'))
    if (
      typeof workflow.description !== 'string' ||
      !workflow.description.trim()
    ) {
      problems.push(at('description is required'))
    }

    // Trigger: the router picks a workflow only through it.
    const trigger = workflow.trigger
    if (isObject(trigger) && 'manual' in trigger) {
      if (trigger.manual !== true || Object.keys(trigger).length !== 1) {
        problems.push(
          at('a manual trigger is exactly { "manual": true }, with no paths')
        )
      }
      if (!workflow.steps?.some?.((step) => curatorOutputs(step).length)) {
        problems.push(
          at(
            'a manual workflow needs a data-curator step that drafts a source file'
          )
        )
      }
    } else if (!isObject(trigger)) {
      problems.push(at('trigger must be an object with paths and statuses'))
    } else {
      unknownKeys(
        trigger,
        new Set(['paths', 'statuses']),
        at('trigger'),
        problems
      )
      if (!isStringArray(trigger.paths) || trigger.paths.length === 0) {
        problems.push(
          at('trigger names no path, so no change can reach this workflow')
        )
      } else {
        for (const glob of trigger.paths) {
          if (!isCleanRepoPath(glob)) {
            problems.push(
              at(`trigger path ${JSON.stringify(glob)} is not a repo path`)
            )
          } else {
            try {
              globToRegExp(glob)
            } catch {
              problems.push(
                at(`trigger path ${JSON.stringify(glob)} is not a valid glob`)
              )
            }
          }
        }
      }
      if (!isStringArray(trigger.statuses) || trigger.statuses.length === 0) {
        problems.push(at('trigger names no change status'))
      } else {
        for (const status of trigger.statuses) {
          if (!STATUSES.has(status)) {
            problems.push(
              at(
                `trigger status ${JSON.stringify(status)} is not A, M, D, R or C`
              )
            )
          }
        }
      }
    }

    // Flags: only those the router computes.
    const flags = new Set()
    if (!isStringArray(workflow.flags))
      problems.push(at('flags must be an array of names'))
    else {
      for (const flag of workflow.flags) {
        if (flags.has(flag)) problems.push(at(`duplicate flag ${flag}`))
        flags.add(flag)
        if (!KNOWN_FLAGS.includes(flag)) {
          problems.push(at(`flag ${flag} is not computed by route-change.mjs`))
        }
      }
    }
    if (workflow.stopOn !== undefined && !STOP_ON.has(workflow.stopOn)) {
      problems.push(at('stopOn must be "any-failure"'))
    }
    if (workflow.hookMode !== undefined && !HOOK_MODES.has(workflow.hookMode)) {
      problems.push(at('hookMode must be "record" or "block"'))
    }
    const budget = workflow.budget
    if (
      !isObject(budget) ||
      !nonNegativeInt(budget.agentRuns) ||
      !nonNegativeInt(budget.hookRetries)
    ) {
      problems.push(
        at(
          'budget must hold agentRuns and hookRetries (whole numbers, 0 or more)'
        )
      )
    } else {
      unknownKeys(
        budget,
        new Set(['agentRuns', 'hookRetries']),
        at('budget'),
        problems
      )
    }

    if (!Array.isArray(workflow.steps) || workflow.steps.length === 0) {
      problems.push(at('steps must be a non-empty array'))
      return
    }
    const earlier = new Set()
    const stepIds = new Set()
    let agentSteps = 0
    let routeSeen = false
    let drafted = false
    let whenSeen = false
    workflow.steps.forEach((step, stepIndex) => {
      if (!isObject(step)) {
        problems.push(at(`steps[${stepIndex}] must be an object`))
        return
      }
      const stepName = ID.test(step.id ?? '') ? step.id : `steps[${stepIndex}]`
      const sat = (where) => at(`step ${stepName}: ${where}`)
      unknownKeys(step, STEP_KEYS, at(`step ${stepName}`), problems)
      if (!ID.test(step.id ?? '')) problems.push(sat('id must be kebab-case'))
      else if (stepIds.has(step.id)) problems.push(sat('duplicate step id'))
      if (!STEP_KINDS.has(step.kind)) {
        problems.push(sat(`kind must be one of ${[...STEP_KINDS].join(', ')}`))
      }
      if (typeof step.brief !== 'string' || !step.brief.trim()) {
        problems.push(sat('brief is required'))
      }
      if (step.parallelGroup !== undefined) {
        if (!ID.test(step.parallelGroup))
          problems.push(sat('parallelGroup must be kebab-case'))
        if (step.kind !== 'agent')
          problems.push(sat('only agent steps run in a parallelGroup'))
      }
      if (step.kind === 'route') {
        if (routeSeen)
          problems.push(sat('a workflow has one route step at most'))
        if (!drafted) {
          problems.push(
            sat(
              'a route step needs an earlier data-curator step that drafts a source file'
            )
          )
        }
        if (whenSeen) {
          problems.push(
            sat('the route step must come before every step with a when')
          )
        }
        if ((step.skills ?? []).length)
          problems.push(sat('a route step runs no skill'))
        routeSeen = true
      }
      if (curatorOutputs(step).length) drafted = true
      if (step.when !== undefined) {
        whenSeen = true
        try {
          for (const flag of whenFlags(step.when)) {
            if (!flags.has(flag))
              problems.push(sat(`when uses unknown flag ${flag}`))
          }
        } catch (error) {
          problems.push(sat(error.message))
        }
      }

      // Agent and skills.
      const skills = step.skills ?? []
      if (!isStringArray(skills))
        problems.push(sat('skills must be an array of skill ids'))
      if (step.kind === 'agent') {
        agentSteps += 1
        const agentFile = `agents/${step.agent}.md`
        if (
          typeof step.agent !== 'string' ||
          !ID.test(step.agent) ||
          !lockedAgents[agentFile] ||
          !existsInRepo(root, agentFile)
        ) {
          problems.push(sat(`unknown agent ${JSON.stringify(step.agent)}`))
        } else if (isStringArray(skills)) {
          const envelope = new Set(lockedAgents[agentFile].skills ?? [])
          for (const skill of skills) {
            if (!envelope.has(skill)) {
              problems.push(
                sat(`skill ${skill} is not in ${step.agent}'s envelope`)
              )
            }
          }
        }
      } else if (step.agent !== undefined) {
        problems.push(sat('only agent steps name an agent'))
      }
      if (isStringArray(skills)) {
        for (const skill of skills) {
          if (!lockedSkills.has(skill))
            problems.push(sat(`skill ${skill} is not in the lock`))
          else if (step.kind === 'script' && !SCRIPT_SKILLS[skill]) {
            problems.push(sat(`skill ${skill} has no script the runner knows`))
          }
        }
      }

      // Inputs.
      if (step.inputs !== undefined && !isStringArray(step.inputs)) {
        problems.push(sat('inputs must be an array of step ids or repo paths'))
      } else {
        const repoInputs = []
        for (const input of step.inputs ?? []) {
          if (earlier.has(input)) continue
          if (input === REFERENCE_INPUT) {
            // The gitignored store: fingerprinted at start, never hashed or required here.
            if (step.kind !== 'agent' || step.agent !== 'data-curator') {
              problems.push(
                sat(`only data-curator takes ${REFERENCE_INPUT} as an input`)
              )
            }
            continue
          }
          if (BENCHMARK_INPUT.test(input.replace(/^\.\//, ''))) {
            problems.push(
              sat(
                `input ${input} is benchmark material (evaluation/, reports/benchmark/)`
              )
            )
          } else if (
            stepIds.has(input) ||
            workflow.steps.some((other) => other?.id === input)
          ) {
            problems.push(sat(`input ${input} is not an earlier step`))
          } else if (!isCleanRepoPath(input) || !existsInRepo(root, input)) {
            problems.push(
              sat(
                `input ${input} is not an earlier step or an existing repo path`
              )
            )
          } else repoInputs.push(input)
        }
        if (step.kind === 'script' && repoInputs.length !== 1) {
          problems.push(sat('a script step takes exactly one repo path input'))
        }
      }

      // Output: declared inside the run directory.
      if (typeof step.output !== 'string') {
        problems.push(sat('output is required'))
      } else if (RUN_OUTPUT.test(step.output) && isCleanRepoPath(step.output)) {
        if (step.kind === 'script' && !step.output.endsWith('/')) {
          problems.push(sat('a script step outputs a folder (end it with /)'))
        }
      } else if (
        !(
          step.kind === 'agent' &&
          step.agent === 'data-curator' &&
          CURATOR_OUTPUT.test(step.output)
        )
      ) {
        problems.push(
          sat(
            `output ${JSON.stringify(step.output)} is outside reports/runs/{run}/` +
              ' (only data-curator may also declare database/sources/*.json)'
          )
        )
      }

      // A draft step writes the source file, so its report needs its own path.
      if (curatorOutputs(step).length) {
        if (
          typeof step.report !== 'string' ||
          !RUN_OUTPUT.test(step.report) ||
          !isCleanRepoPath(step.report) ||
          step.report.endsWith('/')
        ) {
          problems.push(
            sat(
              'a step that drafts a source file needs a report file inside reports/runs/{run}/'
            )
          )
        }
      } else if (step.report !== undefined) {
        problems.push(
          sat('only a step that drafts a source file has a report field')
        )
      }

      if (ID.test(step.id ?? '')) {
        stepIds.add(step.id)
        earlier.add(step.id)
      }
    })
    if (nonNegativeInt(budget?.agentRuns) && agentSteps > budget.agentRuns) {
      problems.push(
        at(
          `${agentSteps} agent steps exceed budget.agentRuns (${budget.agentRuns})`
        )
      )
    }
  })
  return problems
}

export function main(argv, root = process.cwd()) {
  const args = argv.slice(2)
  let file = DEFAULT_FILE
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--file' && args[i + 1]) {
      file = args[i + 1]
      i += 1
    } else {
      console.error(
        'Usage: node scripts/check-workflows.mjs [--file <workflows.json>]'
      )
      return 2
    }
  }
  let doc
  let lock
  try {
    doc = JSON.parse(fs.readFileSync(path.resolve(root, file), 'utf-8'))
  } catch (error) {
    console.error(`check-workflows: cannot read ${file}: ${error.message}`)
    return 2
  }
  try {
    lock = JSON.parse(fs.readFileSync(path.join(root, LOCK_FILE), 'utf-8'))
  } catch (error) {
    console.error(`check-workflows: cannot read ${LOCK_FILE}: ${error.message}`)
    return 2
  }
  const problems = checkDefinitions(doc, { root, lock })
  if (problems.length) {
    console.log(
      `check-workflows: FAIL (${problems.length} problem${problems.length === 1 ? '' : 's'})`
    )
    for (const problem of problems) console.log(`  - ${problem}`)
    return 1
  }
  const steps = doc.workflows.reduce(
    (sum, workflow) => sum + workflow.steps.length,
    0
  )
  console.log(
    `check-workflows: OK (${doc.workflows.length} workflow(s), ${steps} steps)`
  )
  return 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv)
}
