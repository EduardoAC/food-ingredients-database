// Tests for scripts/route-change.mjs (R2, AC 2). Node's built-in runner, no dependencies:
// part of `npm run test:skills`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  globToRegExp,
  parseChanges,
  route
} from '../../scripts/route-change.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ROUTER = path.join(ROOT, 'scripts/route-change.mjs')
const FIXTURE = path.join(ROOT, 'tests/fixtures/workflows/carb-convention')
const SOURCE = 'database/sources/additional-ingredients.json'
const BASE = JSON.parse(
  fs.readFileSync(path.join(FIXTURE, 'before', SOURCE), 'utf-8')
)

const ALL_FALSE = {
  nutrientsChanged: false,
  zerosChanged: false,
  namesOrTagsChanged: false,
  compositesInvolved: false,
  newSource: false
}

function runRouter(args, cwd = os.tmpdir()) {
  return spawnSync(process.execPath, [ROUTER, ...args], {
    cwd,
    encoding: 'utf-8'
  })
}

/** A temp before/after pair: `edit` changes a copy of the base document. */
function withChange(
  edit,
  { changes = `M\t${SOURCE}\n`, extraAfter = {} } = {}
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-change-'))
  try {
    const put = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      fs.writeFileSync(path.join(dir, file), text)
    }
    put(`before/${SOURCE}`, JSON.stringify(BASE))
    const after = structuredClone(BASE)
    edit(after)
    put(`after/${SOURCE}`, JSON.stringify(after))
    for (const [file, text] of Object.entries(extraAfter))
      put(`after/${file}`, text)
    put('changes.txt', changes)
    const result = runRouter([
      '--changes',
      path.join(dir, 'changes.txt'),
      '--before',
      path.join(dir, 'before'),
      '--after',
      path.join(dir, 'after')
    ])
    return { ...result, json: result.stdout ? JSON.parse(result.stdout) : null }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const record = (doc, id) => doc.ingredients.find((item) => item.id === id)

test('AC 2: the carb-convention fixture routes to data-change with only nutrientsChanged', () => {
  const result = runRouter([
    '--changes',
    path.join(FIXTURE, 'changes.txt'),
    '--before',
    path.join(FIXTURE, 'before'),
    '--after',
    path.join(FIXTURE, 'after')
  ])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), {
    workflows: ['data-change'],
    flags: { ...ALL_FALSE, nutrientsChanged: true }
  })
})

test('the fixture changes only the three carbohydrate values, all non-zero', () => {
  const after = JSON.parse(
    fs.readFileSync(path.join(FIXTURE, 'after', SOURCE), 'utf-8')
  )
  const ids = ['ing_vegan_rashers', 'ing_chickpeas', 'ing_hummus']
  for (const item of after.ingredients) {
    const base = record(BASE, item.id)
    if (ids.includes(item.id)) {
      assert.notEqual(item.carbsPer100g, base.carbsPer100g, item.id)
      assert.ok(item.carbsPer100g > 0)
      assert.deepEqual({ ...item, carbsPer100g: base.carbsPer100g }, base)
    } else {
      assert.deepEqual(item, base, item.id)
    }
  }
})

test('nutrientsChanged: a non-zero value changes', () => {
  const { status, json } = withChange((doc) => {
    record(doc, 'ing_apple').proteinPer100g += 1
  })
  assert.equal(status, 0)
  assert.deepEqual(json.flags, { ...ALL_FALSE, nutrientsChanged: true })
})

test('zerosChanged: a value changes to 0, from 0, to null, or a key goes missing', () => {
  const apple = record(BASE, 'ing_apple')
  const zeroKey = Object.keys(apple).find(
    (key) => key.endsWith('Per100g') && apple[key] === 0
  )
  const cases = [
    (doc) => {
      record(doc, 'ing_apple').fiberPer100g = 0
    },
    (doc) => {
      record(doc, 'ing_apple').fiberPer100g = null
    },
    (doc) => {
      delete record(doc, 'ing_apple').fiberPer100g
    },
    (doc) => {
      record(doc, 'ing_apple').vitamins = { vitaminC: 4.6 }
    }
  ]
  if (zeroKey) {
    cases.push((doc) => {
      record(doc, 'ing_apple')[zeroKey] = 1
    })
  }
  for (const edit of cases) {
    const { json } = withChange(edit)
    assert.equal(json.flags.zerosChanged, true)
    assert.equal(json.flags.nutrientsChanged, true)
    assert.equal(json.flags.namesOrTagsChanged, false)
  }
})

test('namesOrTagsChanged: name, category or allergens change', () => {
  for (const edit of [
    (doc) => {
      record(doc, 'ing_apple').name = 'Apple, raw, with skin'
    },
    (doc) => {
      record(doc, 'ing_apple').category = 'vegetable'
    },
    (doc) => {
      record(doc, 'ing_apple').allergens = ['celery']
    }
  ]) {
    const { json } = withChange(edit)
    assert.deepEqual(json.flags, { ...ALL_FALSE, namesOrTagsChanged: true })
  }
})

test('compositesInvolved: a changed record that composition-checks flags as a composite', () => {
  const { json } = withChange((doc) => {
    record(doc, 'ing_pizza').proteinPer100g += 1
  })
  assert.deepEqual(json.flags, {
    ...ALL_FALSE,
    nutrientsChanged: true,
    compositesInvolved: true
  })
})

test('newSource: an added file under database/sources/ is flagged and routed', () => {
  const added = 'database/sources/new-source.json'
  const { status, json } = withChange(() => {}, {
    changes: `A\t${added}\n`,
    extraAfter: {
      [added]: JSON.stringify({
        meta: { source: 'test' },
        ingredients: [{ ...record(BASE, 'ing_apple'), id: 'ing_new' }]
      })
    }
  })
  assert.equal(status, 0)
  assert.deepEqual(json.workflows, ['data-change'])
  assert.equal(json.flags.newSource, true)
  assert.equal(json.flags.nutrientsChanged, true)
  assert.equal(json.flags.namesOrTagsChanged, true)
})

test('newSource: an added provider flags it without a workflow, so the exit is 3', () => {
  const { status, json } = withChange(() => {}, {
    changes: 'A\tsrc/providers/newProvider.ts\n'
  })
  assert.equal(status, 3)
  assert.deepEqual(json, {
    workflows: [],
    flags: { ...ALL_FALSE, newSource: true }
  })
})

test('no trigger matches: exit 3', () => {
  const { status, stderr, json } = withChange(() => {}, {
    changes: 'M\tsrc/index.ts\nM\tREADME.md\n'
  })
  assert.equal(status, 3)
  assert.match(stderr, /no workflow matches/)
  assert.deepEqual(json.workflows, [])
})

test('bad input exits 2: a missing base version, an unreadable line, a missing option', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'route-change-bad-'))
  try {
    fs.writeFileSync(path.join(dir, 'changes.txt'), `M\t${SOURCE}\n`)
    fs.mkdirSync(path.join(dir, 'before'))
    const missing = runRouter([
      '--changes',
      path.join(dir, 'changes.txt'),
      '--before',
      path.join(dir, 'before'),
      '--after',
      ROOT
    ])
    assert.equal(missing.status, 2)
    assert.match(missing.stderr, /base version .* is missing/)
    fs.writeFileSync(path.join(dir, 'bad.txt'), 'nonsense\n')
    assert.equal(
      runRouter(['--changes', path.join(dir, 'bad.txt'), '--before', dir])
        .status,
      2
    )
    assert.equal(
      runRouter(['--changes', path.join(dir, 'changes.txt')]).status,
      2
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the same input gives identical output bytes', () => {
  const args = [
    '--changes',
    path.join(FIXTURE, 'changes.txt'),
    '--before',
    path.join(FIXTURE, 'before'),
    '--after',
    path.join(FIXTURE, 'after')
  ]
  const first = runRouter(args).stdout
  const second = runRouter(args, ROOT).stdout
  assert.equal(first, second)
  assert.equal(
    first,
    '{\n  "workflows": [\n    "data-change"\n  ],\n  "flags": {\n    "nutrientsChanged": true,\n    "zerosChanged": false,\n    "namesOrTagsChanged": false,\n    "compositesInvolved": false,\n    "newSource": false\n  }\n}\n'
  )
})

test('parseChanges and globToRegExp', () => {
  assert.deepEqual(parseChanges('R087\ta.json\tb.json\nM\tc.json\n'), [
    { status: 'D', path: 'a.json' },
    { status: 'A', path: 'b.json' },
    { status: 'M', path: 'c.json' }
  ])
  assert.ok(
    globToRegExp('database/sources/*.json').test('database/sources/x.json')
  )
  assert.ok(
    !globToRegExp('database/sources/*.json').test('database/sources/a/x.json')
  )
  assert.ok(globToRegExp('src/**').test('src/a/b.ts'))
})

test('a manual workflow (data-fix) is never picked, even for a change its draft would make', () => {
  const definitions = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'workflows/workflows.json'), 'utf-8')
  ).workflows
  assert.ok(definitions.some((item) => item.trigger?.manual === true))
  const picked = route({
    changesText: `M\t${SOURCE}\n`,
    beforeDir: path.join(FIXTURE, 'before'),
    afterDir: path.join(FIXTURE, 'after'),
    workflows: definitions
  })
  assert.deepEqual(picked.workflows, ['data-change'])
  const onlyManual = route({
    changesText: `M\t${SOURCE}\n`,
    beforeDir: path.join(FIXTURE, 'before'),
    afterDir: path.join(FIXTURE, 'after'),
    workflows: [
      {
        id: 'manual',
        trigger: {
          manual: true,
          paths: ['database/sources/*.json'],
          statuses: ['M']
        }
      }
    ]
  })
  assert.deepEqual(onlyManual.workflows, [])
})
