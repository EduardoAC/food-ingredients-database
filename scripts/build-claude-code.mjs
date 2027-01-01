#!/usr/bin/env node
/**
 * Generates the Claude Code wrappers from the provider-neutral sources.
 *
 * Sources of truth (edit these):
 *   agents/<id>.md                     the agent prompt (any provider)
 *   skills/<name>/SKILL.md             the skill (any provider)
 *   integrations/claude-code/config.json  Claude-only choices: model, effort, tools, colour
 *
 * Generated (never edit by hand):
 *   .claude/agents/<id>.md                 Claude Code subagent: frontmatter + short adapter note + source prompt
 *   .claude/skills/<prefix><name>/SKILL.md Claude Code project skill: frontmatter + adapter note + source body
 *
 * An agent's skills are read from its own source file (every `skills/<name>/SKILL.md` it
 * references), so the list lives in one place. Skill names get a project prefix because a
 * personal skill in ~/.claude/skills/ with the same name would take precedence over a project
 * skill.
 *
 * Usage (from the repository root):
 *   node scripts/build-claude-code.mjs           write every generated file that is out of date
 *   node scripts/build-claude-code.mjs --check   report stale, missing or unknown files; exit 1; write nothing
 *   node scripts/build-claude-code.mjs --root <dir>   operate on another checkout (tests)
 *
 * Node 18+, standard library only, no network, no environment variables.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const GENERATOR = 'scripts/build-claude-code.mjs'
export const CONFIG_PATH = 'integrations/claude-code/config.json'
const MODELS = new Set(['inherit', 'haiku', 'sonnet', 'opus', 'fable'])
const FULL_MODEL_ID = /^claude-[a-z0-9.-]+$/
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const TOOLS = new Set(['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write'])
const EDIT_TOOLS = new Set(['Edit', 'Write'])
/** The only agent allowed to change files (proposed changes to database/sources/). */
const EDITORS = new Set(['data-curator'])
const COLORS = new Set([
  'red',
  'blue',
  'green',
  'yellow',
  'purple',
  'orange',
  'pink',
  'cyan'
])
const DENIED_TOOLS = ['WebFetch', 'WebSearch']
/**
 * PreToolUse write guard for agents that hold Edit or Write (R10, D7). Only exit 2 blocks a
 * PreToolUse call, so `|| exit 2` makes a missing script, a crash or an unset variable block too.
 */
export const GUARD_HOOK_COMMAND =
  'node "$CLAUDE_PROJECT_DIR/scripts/guard-writes.mjs" || exit 2'
export const GUARD_HOOK_LINES = [
  'hooks:',
  '  PreToolUse:',
  "    - matcher: 'Edit|Write'",
  '      hooks:',
  '        - type: command',
  `          command: '${GUARD_HOOK_COMMAND}'`
]
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
const SKILL_REF = /skills\/([a-z0-9-]+)\/SKILL\.md/g
const ALLOWED_TOOL_RULE =
  /^Bash\(node skills\/[a-z0-9-]+\/scripts\/[a-z0-9-]+\.mjs \*\)$/

export class BuildError extends Error {}

function read(root, relative) {
  return fs.readFileSync(path.join(root, relative), 'utf-8')
}

/** Splits `---\nfrontmatter\n---\nbody`; returns top-level scalar fields and the body. */
export function splitFrontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!match) return { fields: {}, body: text }
  const fields = {}
  for (const line of match[1].split('\n')) {
    const top = /^([a-z][a-z0-9-]*):\s*(.*)$/.exec(line)
    if (!top || top[2] === '') continue
    let value = top[2].trim()
    if (
      value.length >= 2 &&
      value[0] === value.at(-1) &&
      `"'`.includes(value[0])
    ) {
      value = value.slice(1, -1)
    }
    fields[top[1]] = value
  }
  return { fields, body: text.slice(match[0].length) }
}

export function referencedSkills(text) {
  const seen = []
  for (const [, name] of text.matchAll(SKILL_REF)) {
    if (!seen.includes(name)) seen.push(name)
  }
  return seen
}

/** YAML double-quoted scalar; JSON string syntax is valid YAML. */
const q = (value) => JSON.stringify(String(value))

export function validateConfig(config, root) {
  const problems = []
  if (config.version !== 1) problems.push('config.version must be 1')
  const prefix = config.skillPrefix
  if (typeof prefix !== 'string' || !/^[a-z0-9]+-$/.test(prefix)) {
    problems.push(
      'skillPrefix must be lowercase letters or digits followed by "-", such as "fidb-"'
    )
  }
  for (const [id, agent] of Object.entries(config.agents ?? {})) {
    // The id becomes a path (agents/<id>.md, .claude/agents/<id>.md): a plain name only, so
    // the generator can never read or write outside those folders.
    if (!SKILL_NAME.test(id)) {
      problems.push(
        `agent ${JSON.stringify(id)}: invalid id (lowercase letters, digits and single hyphens only)`
      )
      continue
    }
    if (!fs.existsSync(path.join(root, 'agents', `${id}.md`)))
      problems.push(`agent ${id}: agents/${id}.md does not exist`)
    const description = String(agent.description ?? '')
    if (description.length < 20 || description.length > 400) {
      problems.push(
        `agent ${id}: description must be 20-400 characters (short descriptions keep every session's context small)`
      )
    }
    if (!(MODELS.has(agent.model) || FULL_MODEL_ID.test(String(agent.model)))) {
      problems.push(
        `agent ${id}: model must be one of ${[...MODELS].join(', ')} or a full model id`
      )
    }
    if (agent.effort !== undefined && !EFFORTS.has(agent.effort)) {
      problems.push(
        `agent ${id}: effort must be one of ${[...EFFORTS].join(', ')}`
      )
    }
    if (!Array.isArray(agent.tools) || agent.tools.length === 0) {
      problems.push(`agent ${id}: tools must be a non-empty list`)
    } else {
      for (const tool of agent.tools) {
        if (!TOOLS.has(tool))
          problems.push(
            `agent ${id}: tool ${tool} is not allowed (allowed: ${[...TOOLS].join(', ')})`
          )
        if (EDIT_TOOLS.has(tool) && !EDITORS.has(id)) {
          problems.push(
            `agent ${id}: ${tool} is reserved for ${[...EDITORS].join(', ')}; review agents are read-only`
          )
        }
      }
    }
    if (agent.color !== undefined && !COLORS.has(agent.color))
      problems.push(`agent ${id}: unknown color ${agent.color}`)
  }
  for (const file of fs.readdirSync(path.join(root, 'agents'))) {
    const id = file.replace(/\.md$/, '')
    if (
      file.endsWith('.md') &&
      file !== 'AGENTS.md' &&
      !(id in (config.agents ?? {}))
    ) {
      problems.push(`agents/${file} has no entry in ${CONFIG_PATH}`)
    }
  }
  for (const [name, skill] of Object.entries(config.skills ?? {})) {
    if (!SKILL_NAME.test(name)) problems.push(`skill ${name}: invalid name`)
    if (!fs.existsSync(path.join(root, 'skills', name, 'SKILL.md')))
      problems.push(`skill ${name}: skills/${name}/SKILL.md does not exist`)
    for (const rule of skill.allowedTools ?? []) {
      if (
        !ALLOWED_TOOL_RULE.test(rule) ||
        !rule.includes(`skills/${name}/scripts/`)
      ) {
        problems.push(
          `skill ${name}: allowed tool ${rule} must be Bash(node skills/${name}/scripts/<script>.mjs *)`
        )
      } else {
        const script = /skills\/[a-z0-9-]+\/scripts\/[a-z0-9-]+\.mjs/.exec(
          rule
        )[0]
        if (!fs.existsSync(path.join(root, script)))
          problems.push(`skill ${name}: ${script} does not exist`)
      }
    }
  }
  for (const entry of fs.readdirSync(path.join(root, 'skills'), {
    withFileTypes: true
  })) {
    if (entry.isDirectory() && !(entry.name in (config.skills ?? {}))) {
      problems.push(`skills/${entry.name} has no entry in ${CONFIG_PATH}`)
    }
  }
  return problems
}

function header(sources) {
  return `<!-- Generated by ${GENERATOR} from ${sources.join(' and ')}. Do not edit: change the sources and run \`npm run build:claude\`. -->`
}

export function renderAgent(id, agent, sourceText, prefix, skillsInConfig) {
  const skills = referencedSkills(sourceText)
  for (const name of skills) {
    if (!skillsInConfig.has(name))
      throw new BuildError(
        `agents/${id}.md references skills/${name}/SKILL.md, which has no entry in ${CONFIG_PATH}`
      )
  }
  const canEdit = agent.tools.some((tool) => EDIT_TOOLS.has(tool))
  const lines = [
    '---',
    `name: ${id}`,
    `description: ${q(agent.description)}`,
    `tools: ${agent.tools.join(', ')}`
  ]
  lines.push(`disallowedTools: ${DENIED_TOOLS.join(', ')}`)
  lines.push(`model: ${agent.model}`)
  if (agent.effort) lines.push(`effort: ${agent.effort}`)
  if (skills.length)
    lines.push('skills:', ...skills.map((name) => `  - ${prefix}${name}`))
  lines.push('omitClaudeMd: true')
  if (agent.color) lines.push(`color: ${agent.color}`)
  if (canEdit) lines.push(...GUARD_HOOK_LINES)
  lines.push('---', '')
  lines.push(header([`agents/${id}.md`, CONFIG_PATH]), '')
  lines.push(
    '> **Running in Claude Code.** This prompt is the same as `agents/' +
      id +
      '.md`; these notes only map its operating envelope onto Claude Code.'
  )
  if (skills.length) {
    lines.push(
      `> - Your skills are already loaded in your context as ${skills.map((name) => `\`${prefix}${name}\``).join(', ')}, identical to the \`skills/<name>/SKILL.md\` files your envelope lists. Don't read them again.`
    )
  }
  lines.push(
    `> - Your tools are ${agent.tools.join(', ')}. Web tools are removed and the project settings deny network commands: you have no network access.`
  )
  if (canEdit) {
    lines.push(
      '> - You can edit files, but your envelope still limits you to proposed changes to `database/sources/*.json` on a branch the maintainer created. Never touch `database/fdc/` or `src/`. A `PreToolUse` hook (`scripts/guard-writes.mjs`) blocks any `Edit` or `Write` outside `database/sources/*.json`.'
    )
    lines.push(
      '> - That hook runs only in a **trusted** folder. In an untrusted folder nothing but your envelope stops an edit elsewhere, so there you (and whoever runs you) should use the default permission mode, where every edit asks first. If you are asked to run in `acceptEdits`, auto or bypass mode in an untrusted folder, say so before editing.'
    )
  } else {
    lines.push(
      '> - You cannot edit or create files. Return your whole report, including the JSON block, as your final message; the caller saves it under `reports/reviews/`.'
    )
  }
  lines.push(
    '> - Project CLAUDE.md files are not loaded for you; read `AGENTS.md` when your envelope says to.',
    ''
  )
  return `${lines.join('\n')}\n${sourceText.replace(/\s*$/, '\n')}`
}

export function renderSkill(name, skill, sourceText, prefix) {
  const { fields, body } = splitFrontmatter(sourceText)
  if (fields.name !== name)
    throw new BuildError(
      `skills/${name}/SKILL.md: frontmatter name must be ${name}`
    )
  if (!fields.description)
    throw new BuildError(`skills/${name}/SKILL.md: description is missing`)
  const lines = [
    '---',
    `name: ${prefix}${name}`,
    `description: ${q(fields.description)}`
  ]
  if (skill.allowedTools?.length)
    lines.push(
      'allowed-tools:',
      ...skill.allowedTools.map((rule) => `  - ${q(rule)}`)
    )
  if (fields.license) lines.push(`license: ${fields.license}`)
  if (fields.compatibility)
    lines.push(`compatibility: ${q(fields.compatibility)}`)
  lines.push(
    'metadata:',
    `  source: ${q(`skills/${name}/SKILL.md`)}`,
    `  generated-by: ${q(GENERATOR)}`,
    '---',
    ''
  )
  lines.push(header([`skills/${name}/SKILL.md`, CONFIG_PATH]), '')
  lines.push(
    `> **Claude Code copy** of \`skills/${name}/SKILL.md\`, prefixed \`${prefix}\` so a personal skill with the same name can't shadow it. Run any command below from the repository root.`,
    ''
  )
  return `${lines.join('\n')}\n${body.replace(/^\s*/, '').replace(/\s*$/, '\n')}`
}

/** Every generated file: relative path → content. */
export function render(root) {
  const config = JSON.parse(read(root, CONFIG_PATH))
  const problems = validateConfig(config, root)
  if (problems.length)
    throw new BuildError(
      `${CONFIG_PATH} is invalid:\n  - ${problems.join('\n  - ')}`
    )
  const prefix = config.skillPrefix
  const skillsInConfig = new Set(Object.keys(config.skills))
  const outputs = new Map()
  for (const [id, agent] of Object.entries(config.agents)) {
    outputs.set(
      `.claude/agents/${id}.md`,
      renderAgent(
        id,
        agent,
        read(root, `agents/${id}.md`),
        prefix,
        skillsInConfig
      )
    )
  }
  for (const [name, skill] of Object.entries(config.skills)) {
    outputs.set(
      `.claude/skills/${prefix}${name}/SKILL.md`,
      renderSkill(name, skill, read(root, `skills/${name}/SKILL.md`), prefix)
    )
  }
  return { outputs, prefix }
}

function listFiles(root, relative) {
  const full = path.join(root, relative)
  if (!fs.existsSync(full)) return []
  const found = []
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const child = `${relative}/${entry.name}`
    if (entry.isSymbolicLink()) found.push(child)
    else if (entry.isDirectory()) found.push(...listFiles(root, child))
    else if (entry.name !== '.DS_Store') found.push(child)
  }
  return found
}

/** Compares generated content with the files on disk. Unknown files in the managed folders are reported. */
export function compare(root) {
  const { outputs } = render(root)
  const stale = []
  const missing = []
  for (const [file, content] of outputs) {
    const full = path.join(root, file)
    if (!fs.existsSync(full)) missing.push(file)
    else if (fs.readFileSync(full, 'utf-8') !== content) stale.push(file)
  }
  const unknown = [
    ...listFiles(root, '.claude/agents'),
    ...listFiles(root, '.claude/skills')
  ].filter((file) => !outputs.has(file))
  return { outputs, stale, missing, unknown }
}

export function write(root) {
  const { outputs, stale, missing, unknown } = compare(root)
  for (const file of [...stale, ...missing]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), outputs.get(file))
  }
  return { written: [...stale, ...missing], unknown }
}

function main(argv) {
  const args = argv.slice(2)
  const rootIndex = args.indexOf('--root')
  const root = path.resolve(
    rootIndex >= 0 ? args[rootIndex + 1] : process.cwd()
  )
  try {
    if (args.includes('--check')) {
      const { stale, missing, unknown } = compare(root)
      const problems = [
        ...stale.map((file) => `out of date: ${file}`),
        ...missing.map((file) => `missing: ${file}`),
        ...unknown.map(
          (file) =>
            `unknown file (not generated from a reviewed source; remove it or add its source): ${file}`
        )
      ]
      if (problems.length) {
        console.log(
          `build-claude-code: FAIL\n  - ${problems.join('\n  - ')}\nRun \`npm run build:claude\` after changing a source; remove unknown files by hand.`
        )
        return 1
      }
      console.log(
        'build-claude-code: OK (Claude Code wrappers match their sources)'
      )
      return 0
    }
    const { written, unknown } = write(root)
    console.log(
      `build-claude-code: ${written.length ? `wrote ${written.join(', ')}` : 'everything up to date'}`
    )
    if (unknown.length) {
      console.log(
        `build-claude-code: unknown files left untouched (review and remove them):\n  - ${unknown.join('\n  - ')}`
      )
      return 1
    }
    return 0
  } catch (error) {
    console.error(`build-claude-code: ${error.message}`)
    return 2
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv)
}
