// Build-time content for the site, read from the repository and never written back.
// Pages carry slots such as <!--slot:agents--> that this plugin fills with static HTML,
// so the agents, skills, workflows and roadmap always match what is committed and read
// without JavaScript.
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

const GITHUB = 'https://github.com/EduardoAC/food-ingredients-database'
const NPM = 'https://www.npmjs.com/package/food-ingredients-database'

interface Agent {
  id: string
  title: string
  version: string
  role: string
  produces: string
  handsOffTo: string
  prefix: string
  skills: string[]
}

interface Skill {
  name: string
  description: string
  version: string
}

interface WorkflowStep {
  id: string
  kind: string
  agent?: string
  skills?: string[]
  when?: string
  parallelGroup?: string
}

interface Workflow {
  id: string
  version: string
  description: string
  steps: WorkflowStep[]
}

interface Phase {
  title: string
  body: string
}

const PAGES = [
  { file: 'index.html', label: 'Overview' },
  { file: 'ingredients.html', label: 'Ingredients' },
  { file: 'agents.html', label: 'Agents' },
  { file: 'skills.html', label: 'Skills' },
  { file: 'roadmap.html', label: 'Roadmap' }
]

const FLAG_WORDS: Record<string, string> = {
  nutrientsChanged: 'nutrients changed',
  zerosChanged: 'zeros changed',
  namesOrTagsChanged: 'names or tags changed',
  compositesInvolved: 'composite foods are involved'
}

const STEP_WORDS: Record<string, string> = {
  script: 'Run the skill scripts',
  route: 'Work out which reviews the draft needs',
  check: 'Check every agent report',
  gate: 'Decide the gates',
  maintainer: 'Maintainer runs the sync'
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// Enough Markdown for one-line descriptions: code spans, bold, links, issue numbers.
function inline(markdown: string, docBase = 'docs/context/'): string {
  const codes: string[] = []
  let text = markdown.replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(`<code>${escapeHtml(code)}</code>`)
    return `\uE000${codes.length - 1}\uE000`
  })
  text = escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label: string, href: string) => {
      const url = /^https?:/.test(href)
        ? href
        : `${GITHUB}/blob/main/${path.posix.join(docBase, href)}`
      return `<a href="${url}">${label}</a>`
    })
    .replace(
      /#(\d+)\b/g,
      `<a href="${GITHUB}/blob/main/docs/context/known-issues.md">#$1</a>`
    )
  return text.replace(/\uE000(\d+)\uE000/g, (_, i: string) => codes[Number(i)])
}

function read(repoRoot: string, file: string): string {
  return readFileSync(path.join(repoRoot, file), 'utf8')
}

function cardValue(markdown: string, key: string): string {
  const row = markdown
    .split('\n')
    .find((line) => new RegExp(`^\\|\\s*${key}\\s*\\|`).test(line))
  return row?.split('|')[2]?.trim() ?? ''
}

export function readAgents(repoRoot: string): Agent[] {
  return readdirSync(path.join(repoRoot, 'agents'))
    .filter((file) => file.endsWith('.md') && file !== 'AGENTS.md')
    .sort()
    .map((file) => {
      const md = read(repoRoot, `agents/${file}`)
      const skillsBlock = md.split('### Skills')[1]?.split('\n### ')[0] ?? ''
      const produces = cardValue(md, 'Produces')
      return {
        id: cardValue(md, 'Id').replace(/`/g, ''),
        title: (md.match(/^# (.+?)( agent)?$/m)?.[1] ?? file).trim(),
        version: cardValue(md, 'Version'),
        role: cardValue(md, 'Role'),
        produces,
        handsOffTo: cardValue(md, 'Hands off to'),
        prefix: produces.match(/`([A-Z]{2})-nnn`/)?.[1] ?? '',
        skills: [...skillsBlock.matchAll(/skills\/([a-z-]+)\/SKILL\.md/g)].map(
          (m) => m[1]
        )
      }
    })
}

export function readSkills(repoRoot: string): Skill[] {
  return readdirSync(path.join(repoRoot, 'skills'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((dir) => {
      const md = read(repoRoot, `skills/${dir}/SKILL.md`)
      const front = md.split('---')[1] ?? ''
      return {
        name: front.match(/^name:\s*(.+)$/m)?.[1].trim() ?? dir,
        description: front.match(/^description:\s*(.+)$/m)?.[1].trim() ?? '',
        version: front.match(/^\s+version:\s*'?([^'\n]+)'?$/m)?.[1].trim() ?? ''
      }
    })
}

export function readWorkflows(repoRoot: string): Workflow[] {
  const doc = JSON.parse(read(repoRoot, 'workflows/workflows.json')) as {
    workflows: Workflow[]
  }
  return doc.workflows
}

export function readPhases(repoRoot: string): Phase[] {
  const md = read(repoRoot, 'docs/context/training-dataset-roadmap.md')
  const section = md.split('\n## Phases')[1]?.split('\n## ')[0] ?? ''
  return section
    .split(/\n(?=\d+\. )/)
    .map((item) => item.trim())
    .filter((item) => /^\d+\. /.test(item))
    .map((item) => {
      const flat = item.replace(/^\d+\.\s*/, '').replace(/\s*\n\s*/g, ' ')
      const match = flat.match(/^\*\*(.+?)\*\*\s*(.*)$/)
      // The doc's phases refer to sections above them; the site shows them alone.
      return {
        title: (match?.[1] ?? flat).replace(/\.$/, ''),
        body: (match?.[2] ?? '').replace(/ as above\b/g, '')
      }
    })
}

export function readFoodCounts(repoRoot: string) {
  const dir = path.join(repoRoot, 'database/fdc/shards')
  const records = readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .flatMap(
      (file) =>
        JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as {
          provider: string
        }[]
    )
  return {
    total: records.length,
    fdc: records.filter((r) => r.provider === 'fdc').length,
    tracked: records.filter((r) => r.provider === 'additional-ingredients')
      .length
  }
}

function when(condition: string): string {
  return condition
    .split('||')
    .map((flag) => FLAG_WORDS[flag.trim()] ?? flag.trim())
    .join(' or ')
}

function renderHeader(current: string, version: string): string {
  const links = PAGES.map(
    ({ file, label }) =>
      `<li><a href="${file === 'index.html' ? './' : file}"${
        file === current ? ' aria-current="page"' : ''
      }>${label}</a></li>`
  ).join('')
  return `<header class="site-header">
  <a class="wordmark" href="./">food-ingredients-database</a>
  <nav aria-label="Site">
    <ul class="site-nav">${links}</ul>
  </nav>
  <ul class="site-links">
    <li><a href="${NPM}">npm <span class="version">v${escapeHtml(version)}</span></a></li>
    <li><a href="${GITHUB}">GitHub</a></li>
  </ul>
</header>`
}

function renderFooter(): string {
  return `<footer class="site-footer">
  <p>Code under the <a href="${GITHUB}/blob/main/LICENSE">Apache-2.0 licence</a>. USDA FoodData Central data is in the public domain (CC0). Tracked ingredients are curated in this repository, and each record says where its values came from.</p>
  <p>This site is built from the repository on every change to <code>main</code>. Its code is in <a href="${GITHUB}/tree/main/website">website/</a>.</p>
</footer>`
}

function renderAgents(agents: Agent[]): string {
  const rows = agents
    .map(
      (agent) => `<tr>
  <th scope="row"><a href="${GITHUB}/blob/main/agents/${agent.id}.md">${escapeHtml(agent.title)}</a><span class="cell-note"><code>${agent.prefix}</code> findings, version ${escapeHtml(agent.version)}</span></th>
  <td>${inline(agent.role)}</td>
  <td><ul class="cell-list">${agent.skills.map((skill) => `<li><code>${skill}</code></li>`).join('')}</ul></td>
  <td>${inline(agent.handsOffTo)}</td>
</tr>`
    )
    .join('\n')
  return `<div class="table-wrap"><table>
<thead><tr><th scope="col">Agent</th><th scope="col">What it checks</th><th scope="col">Skills it uses</th><th scope="col">Hands off to</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>`
}

function stepLabel(step: WorkflowStep, agents: Agent[]): string {
  if (step.kind === 'agent') {
    const agent = agents.find((a) => a.id === step.agent)
    return escapeHtml(agent?.title ?? step.agent ?? step.id)
  }
  return STEP_WORDS[step.kind] ?? escapeHtml(step.id)
}

function stepNote(step: WorkflowStep): string {
  if (step.when) return `Only when ${when(step.when)}`
  if (step.kind === 'script' && step.skills)
    return step.skills.map((s) => `<code>${s}</code>`).join(', ')
  return ''
}

// One workflow as an ordered flow. Steps that share a parallel group sit side by side.
function renderFlow(workflow: Workflow, agents: Agent[]): string {
  const groups: WorkflowStep[][] = []
  for (const step of workflow.steps) {
    const last = groups.at(-1)
    if (step.parallelGroup && last?.[0].parallelGroup === step.parallelGroup)
      last.push(step)
    else groups.push([step])
  }
  const items = groups
    .map((group) => {
      const boxes = group
        .map((step) => {
          const note = stepNote(step)
          return `<div class="flow-step${step.kind === 'maintainer' ? ' is-human' : ''}"><span class="flow-name">${stepLabel(step, agents)}</span>${
            note ? `<span class="flow-note">${note}</span>` : ''
          }</div>`
        })
        .join('')
      return group.length > 1
        ? `<li class="flow-row is-parallel"><span class="flow-together">At the same time</span><div class="flow-group">${boxes}</div></li>`
        : `<li class="flow-row">${boxes}</li>`
    })
    .join('\n')
  return `<ol class="flow" aria-label="Steps of the ${workflow.id} workflow">${items}</ol>`
}

function renderPipeline(workflows: Workflow[], agents: Agent[]): string {
  const dataChange = workflows.find((w) => w.id === 'data-change')
  return dataChange ? renderFlow(dataChange, agents) : ''
}

function renderSkills(skills: Skill[], agents: Agent[]): string {
  const rows = skills
    .map((skill) => {
      const users = agents.filter((agent) => agent.skills.includes(skill.name))
      return `<tr>
  <th scope="row"><a href="${GITHUB}/blob/main/skills/${skill.name}/SKILL.md"><code>${skill.name}</code></a><span class="cell-note">version ${escapeHtml(skill.version)}</span></th>
  <td>${inline(skill.description)}</td>
  <td>${users.map((agent) => escapeHtml(agent.title)).join(', ')}</td>
</tr>`
    })
    .join('\n')
  return `<div class="table-wrap"><table>
<thead><tr><th scope="col">Skill</th><th scope="col">What it does</th><th scope="col">Used by</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>`
}

function renderWorkflows(workflows: Workflow[], agents: Agent[]): string {
  return workflows
    .map(
      (
        workflow
      ) => `<section class="workflow" aria-labelledby="wf-${workflow.id}">
  <h3 id="wf-${workflow.id}"><code>${workflow.id}</code> <span class="cell-note">version ${escapeHtml(workflow.version)}</span></h3>
  <p class="measure">${inline(workflow.description)}</p>
  ${renderFlow(workflow, agents)}
</section>`
    )
    .join('\n')
}

function renderPhases(phases: Phase[]): string {
  const items = phases
    .map(
      (phase) =>
        `<li><h3>${inline(phase.title)}</h3><p>${inline(phase.body)}</p></li>`
    )
    .join('\n')
  return `<ol class="phases">${items}</ol>`
}

export function repoContent({ repoRoot }: { repoRoot: string }): Plugin {
  const watched = ['agents', 'skills', 'workflows', 'docs/context'].map((dir) =>
    path.join(repoRoot, dir)
  )
  return {
    name: 'fidb-repo-content',
    configureServer(server) {
      server.watcher.add(watched)
      server.watcher.on('change', (file) => {
        if (watched.some((dir) => file.startsWith(dir)))
          server.ws.send({ type: 'full-reload' })
      })
    },
    transformIndexHtml(html, ctx) {
      const pkg = JSON.parse(read(repoRoot, 'package.json')) as {
        version: string
      }
      const agents = readAgents(repoRoot)
      const skills = readSkills(repoRoot)
      const workflows = readWorkflows(repoRoot)
      const phases = readPhases(repoRoot)
      const current = path.basename(ctx.filename)
      const slots: Record<string, () => string> = {
        header: () => renderHeader(current, pkg.version),
        footer: renderFooter,
        agents: () => renderAgents(agents),
        pipeline: () => renderPipeline(workflows, agents),
        skills: () => renderSkills(skills, agents),
        workflows: () => renderWorkflows(workflows, agents),
        phases: () => renderPhases(phases)
      }
      const foods = readFoodCounts(repoRoot)
      const values: Record<string, string> = {
        version: pkg.version,
        foodCount: String(foods.total),
        fdcCount: String(foods.fdc),
        trackedCount: String(foods.tracked),
        agentCount: String(agents.length),
        skillCount: String(skills.length),
        workflowCount: String(workflows.length),
        phaseCount: String(phases.length)
      }
      return html
        .replace(/<!--slot:([a-z]+)-->/g, (match, name: string) =>
          slots[name] ? slots[name]() : match
        )
        .replace(
          /<!--value:([a-zA-Z]+)-->/g,
          (match, name: string) => values[name] ?? match
        )
    }
  }
}
