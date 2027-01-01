#!/usr/bin/env node
/**
 * Router (REQUIREMENTS.md R2): which workflow a change needs, and the flags that decide its
 * optional steps. Rules only, no judgement, no git: the caller prepares every input.
 *
 * Usage:
 *   node scripts/route-change.mjs --changes <file> --before <dir> [--after <root>] [--workflows <file>]
 *
 *   --changes    `git diff --name-status <base>` output (working tree included)
 *   --before     a folder holding the base versions of the changed source files at their
 *                repository paths (`git show <base>:<path>`)
 *   --after      the folder holding the current versions (default: the working directory)
 *   --workflows  the definitions (default: workflows/workflows.json next to this script)
 *
 * Prints `{ "workflows": [...], "flags": {...} }` with a fixed key order; the same input gives
 * the same bytes. Exit 0 when a workflow matches, 3 when none does (stop and ask a person),
 * 2 for bad input. Node 18+, standard library only, no network.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  checkRecords,
  loadRecords
} from '../skills/composition-checks/scripts/check-records.mjs'

export const KNOWN_FLAGS = [
  'nutrientsChanged',
  'zerosChanged',
  'namesOrTagsChanged',
  'compositesInvolved',
  'newSource'
]
const DEFAULT_WORKFLOWS = fileURLToPath(
  new URL('../workflows/workflows.json', import.meta.url)
)
const SOURCE_FILE = /^database\/sources\/[^/]+\.json$/
const NEW_SOURCE_AREA = /^(database\/sources|src\/providers)\//

export class UsageError extends Error {}

/** A path glob: `*` matches within one folder, `**` across folders. */
export function globToRegExp(glob) {
  let out = ''
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i]
    if (char === '*' && glob[i + 1] === '*') {
      out += '.*'
      i += 1
    } else if (char === '*') out += '[^/]*'
    else if (char === '?') out += '[^/]'
    else out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}

/**
 * Parses `git diff --name-status` lines into `{ status, path }` entries. A rename or copy
 * becomes a deletion of the old path (rename only) and an addition of the new one.
 */
export function parseChanges(text) {
  const changes = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    const code = parts[0].trim()
    const letter = code[0]
    if (!/^[ACDMRTUX]$/.test(letter ?? '') || parts.length < 2) {
      throw new UsageError(`Unreadable change line: ${JSON.stringify(line)}`)
    }
    if (letter === 'R' || letter === 'C') {
      if (parts.length < 3) {
        throw new UsageError(
          `Rename without a new path: ${JSON.stringify(line)}`
        )
      }
      if (letter === 'R') changes.push({ status: 'D', path: parts[1] })
      changes.push({ status: 'A', path: parts[2] })
    } else {
      changes.push({ status: letter, path: parts[1] })
    }
  }
  return changes
}

function loadDefinitions(file) {
  const doc = JSON.parse(fs.readFileSync(file, 'utf-8'))
  if (!Array.isArray(doc?.workflows)) {
    throw new UsageError(`${file} has no workflows array`)
  }
  return doc.workflows
}

/** id → { name, category, allergens, nutrients: Map<key, number|null> } for one file. */
function recordsOf(file) {
  const byId = new Map()
  if (!file || !fs.existsSync(file)) return byId
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
  const rawById = new Map()
  if (Array.isArray(raw?.ingredients)) {
    for (const ingredient of raw.ingredients) {
      rawById.set(`additional-ingredients:${ingredient.id}`, ingredient)
    }
  }
  for (const record of loadRecords(file)) {
    const id = String(record.id)
    const tags = (record.tags ?? []).map(String)
    const nutrients = new Map()
    for (const [number, nutrient] of record.nutrients ?? []) {
      nutrients.set(String(number), nutrient?.amount ?? null)
    }
    // The tracked source also holds vitamins and minerals, which the loader leaves out.
    const ingredient = rawById.get(id)
    for (const group of ['vitamins', 'minerals']) {
      for (const [key, value] of Object.entries(ingredient?.[group] ?? {})) {
        nutrients.set(
          `${group}.${key}`,
          typeof value === 'number' ? value : null
        )
      }
    }
    byId.set(id, {
      record,
      name: record.name ?? '',
      category: tags
        .filter((tag) => tag.startsWith('category:'))
        .sort()
        .join('|'),
      allergens: tags
        .filter((tag) => tag.startsWith('allergen:'))
        .map((tag) => tag.toLowerCase())
        .sort()
        .join('|'),
      nutrients
    })
  }
  return byId
}

const isZeroOrNull = (value) => value === 0 || value === null

/** Compares two versions of one source file and returns the flags it sets. */
function compareFile(beforeFile, afterFile) {
  const before = recordsOf(beforeFile)
  const after = recordsOf(afterFile)
  const flags = {
    nutrientsChanged: false,
    zerosChanged: false,
    namesOrTagsChanged: false,
    changed: []
  }
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort()
  for (const id of ids) {
    const b = before.get(id)
    const a = after.get(id)
    let changed = false
    if (
      (b?.name ?? null) !== (a?.name ?? null) ||
      (b?.category ?? null) !== (a?.category ?? null) ||
      (b?.allergens ?? null) !== (a?.allergens ?? null)
    ) {
      flags.namesOrTagsChanged = true
      changed = true
    }
    const keys = new Set([
      ...(b?.nutrients.keys() ?? []),
      ...(a?.nutrients.keys() ?? [])
    ])
    for (const key of keys) {
      // An absent key counts as null.
      const was = b?.nutrients.has(key) ? b.nutrients.get(key) : null
      const now = a?.nutrients.has(key) ? a.nutrients.get(key) : null
      if (was === now) continue
      flags.nutrientsChanged = true
      changed = true
      if (isZeroOrNull(was) || isZeroOrNull(now)) flags.zerosChanged = true
    }
    if (changed) flags.changed.push((a ?? b).record)
  }
  return flags
}

export function route({ changesText, beforeDir, afterDir, workflows }) {
  const changes = parseChanges(changesText)
  const flags = Object.fromEntries(KNOWN_FLAGS.map((flag) => [flag, false]))
  const changedRecords = []
  for (const { status, path: file } of changes) {
    if (status === 'A' && NEW_SOURCE_AREA.test(file)) flags.newSource = true
    if (!SOURCE_FILE.test(file)) continue
    const beforeFile = path.join(beforeDir, file)
    const afterFile = path.join(afterDir, file)
    if (status !== 'A' && !fs.existsSync(beforeFile)) {
      throw new UsageError(
        `The base version of ${file} is missing from --before (expected ${beforeFile}).`
      )
    }
    if (status !== 'D' && !fs.existsSync(afterFile)) {
      throw new UsageError(
        `The current version of ${file} is missing under --after.`
      )
    }
    const result = compareFile(
      status === 'A' ? null : beforeFile,
      status === 'D' ? null : afterFile
    )
    flags.nutrientsChanged ||= result.nutrientsChanged
    flags.zerosChanged ||= result.zerosChanged
    flags.namesOrTagsChanged ||= result.namesOrTagsChanged
    changedRecords.push(...result.changed)
  }
  if (changedRecords.length) {
    const report = checkRecords(changedRecords, 'changed records')
    flags.compositesInvolved = report.findings.some(
      (finding) => finding.category === 'scope' && finding.field === 'name'
    )
  }
  // A manual workflow (0.5 R13) is started by hand, never picked by the router.
  const matched = workflows
    .filter((workflow) => workflow.trigger?.manual !== true)
    .filter((workflow) =>
      changes.some(
        ({ status, path: file }) =>
          (workflow.trigger?.statuses ?? []).includes(status) &&
          (workflow.trigger?.paths ?? []).some((glob) =>
            globToRegExp(glob).test(file)
          )
      )
    )
    .map((workflow) => workflow.id)
  return { workflows: matched, flags }
}

function main(argv) {
  const args = argv.slice(2)
  const options = new Map()
  for (let i = 0; i < args.length; i += 1) {
    const name = args[i]
    if (!['--changes', '--before', '--after', '--workflows'].includes(name)) {
      console.error(`Unknown argument ${JSON.stringify(name)}.`)
      return 2
    }
    if (args[i + 1] === undefined) {
      console.error(`${name} needs a value.`)
      return 2
    }
    options.set(name, args[i + 1])
    i += 1
  }
  if (!options.has('--changes') || !options.has('--before')) {
    console.error(
      'Usage: node scripts/route-change.mjs --changes <file> --before <dir> [--after <root>] [--workflows <file>]'
    )
    return 2
  }
  let result
  try {
    result = route({
      changesText: fs.readFileSync(options.get('--changes'), 'utf-8'),
      beforeDir: options.get('--before'),
      afterDir: options.get('--after') ?? process.cwd(),
      workflows: loadDefinitions(
        options.get('--workflows') ?? DEFAULT_WORKFLOWS
      )
    })
  } catch (error) {
    console.error(`route-change: ${error.message}`)
    return 2
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  if (result.workflows.length === 0) {
    console.error(
      'route-change: no workflow matches this change; ask a person.'
    )
    return 3
  }
  return 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv)
}
