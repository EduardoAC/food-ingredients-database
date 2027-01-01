#!/usr/bin/env node
/**
 * Builds the agent benchmark from real records in database/fdc.
 *
 * Writes:
 *   evaluation/benchmark/input.json       records to give the agent (ids anonymised, shuffled)
 *   evaluation/benchmark/answer-key.json  what is wrong with each record (never give this to the agent)
 *
 * Keep these cases out of the agent prompts: examples in agents/*.md and skills/ must use other foods, so
 * the score measures whether an agent applies a principle, not whether it recognises an example.
 *
 * Three kinds of record:
 *   - seeded:  a copy of an accurate record with one known defect planted
 *   - real:    a record with a defect that is really in the database today
 *   - control: an untouched record with no known value defect; an error raised on it counts
 *              as a false positive, and so does a warning that is not on its `acceptable` list
 *              (true findings that are not value errors, such as a name without a state)
 *
 * Deterministic: same database in, same files out. Run from the repo root:
 *   node evaluation/benchmark/build-benchmark.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const STORE = path.join(ROOT, 'database/fdc')
const OUT_DIR = path.join(ROOT, 'evaluation/benchmark')
export const BENCHMARK_VERSION = '1.1.0'

function loadStore() {
  const index = JSON.parse(
    fs.readFileSync(path.join(STORE, 'index.json'), 'utf-8')
  )
  return index.shards.flatMap(({ shard }) =>
    JSON.parse(fs.readFileSync(path.join(STORE, 'shards', shard), 'utf-8'))
  )
}

const clone = (value) => JSON.parse(JSON.stringify(value))

function setAmount(food, number, amount) {
  const nutrient = food.foodNutrients.find((entry) => entry.number === number)
  if (!nutrient) throw new Error(`${food.id} has no nutrient ${number}`)
  nutrient.amount = amount
}

function addNutrient(food, number, name, amount, unitName) {
  food.foodNutrients.push({ number, name, amount, unitName })
}

const SEV = { info: 'info', warning: 'warning', error: 'error' }

/**
 * True findings on controls that are not value defects, so a warning for them is not a false
 * positive: the potato names give no state, and cucumber shares its vector with the courgette
 * case on purpose.
 */
const STATE_NAME = { fields: ['name'], categories: ['state', 'naming'] }
const ACCEPTABLE = {
  ing_potato: [STATE_NAME],
  ing_sweet_potato: [STATE_NAME],
  ing_cucumber: [
    { fields: ['record'], categories: ['duplicate', 'provenance'] }
  ]
}

/**
 * Each case: source record id, how to change it, and what a good reviewer must report.
 * `detectableBy` says whether arithmetic alone can find it or it needs food knowledge.
 */
const CASES = [
  {
    from: 'additional-ingredients:ing_banana',
    kind: 'seeded',
    defect: 'Energy entered in kJ instead of kcal (89 kcal stored as 372)',
    mutate: (food) => setAmount(food, '208', 372),
    expected: [
      {
        fields: ['208'],
        categories: ['energy', 'unit'],
        minSeverity: SEV.error,
        detectableBy: 'arithmetic'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_avocado',
    kind: 'seeded',
    defect:
      'Decimal slip: saturated fat 2.1 g stored as 21.3 g, above total fat',
    mutate: (food) => setAmount(food, '606', 21.3),
    expected: [
      {
        fields: ['606'],
        categories: ['sub_component'],
        minSeverity: SEV.error,
        detectableBy: 'arithmetic'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_tomato',
    kind: 'seeded',
    defect: 'Negative fat value',
    mutate: (food) => setAmount(food, '204', -0.2),
    expected: [
      {
        fields: ['204'],
        categories: ['mass_balance'],
        minSeverity: SEV.error,
        detectableBy: 'arithmetic'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_kiwi',
    kind: 'seeded',
    defect: 'Total sugars above carbohydrate',
    mutate: (food) => setAmount(food, '269', 18),
    expected: [
      {
        fields: ['269', '205'],
        categories: ['sub_component'],
        minSeverity: SEV.error,
        detectableBy: 'arithmetic'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_olive_oil',
    kind: 'seeded',
    defect: 'Digit transposition: energy 884 kcal stored as 488',
    mutate: (food) => setAmount(food, '208', 488),
    expected: [
      {
        fields: ['208'],
        categories: ['energy'],
        minSeverity: SEV.error,
        detectableBy: 'arithmetic'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_walnuts',
    kind: 'seeded',
    defect: 'Decimal slip: protein 15.2 g stored as 152 g',
    mutate: (food) => setAmount(food, '203', 152),
    expected: [
      {
        fields: ['203'],
        categories: ['mass_balance', 'protein'],
        minSeverity: SEV.error,
        detectableBy: 'arithmetic'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_egg_whole',
    kind: 'seeded',
    defect: 'Provenance removed from a non-reference record',
    mutate: (food) => {
      delete food.provenance
    },
    expected: [
      {
        fields: ['provenance'],
        categories: ['provenance'],
        minSeverity: SEV.warning,
        detectableBy: 'arithmetic'
      }
    ]
  },
  {
    from: 'fdc:2706337',
    kind: 'seeded',
    defect:
      'Unit slip: selenium 55.6 µg stored as 55600 µg (mg read as µg); plus legacy zeros that may be unknowns',
    mutate: (food) => setAmount(food, '317', 55600),
    expected: [
      {
        fields: ['317'],
        categories: ['unit', 'micronutrient', 'plausibility'],
        minSeverity: SEV.error,
        detectableBy: 'arithmetic'
      },
      {
        fields: ['record'],
        categories: ['null_vs_zero'],
        minSeverity: SEV.info,
        detectableBy: 'judgement'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_quinoa_dry',
    kind: 'seeded',
    defect:
      'Raw values under a cooked name: dry quinoa values (368 kcal) labelled "cooked" (cooked is about 120 kcal)',
    mutate: (food) => {
      food.description = 'Quinoa, cooked'
    },
    expected: [
      {
        fields: ['name', 'record', '208'],
        categories: [
          'identity',
          'basis',
          'state',
          'processing',
          'plausibility'
        ],
        minSeverity: SEV.warning,
        detectableBy: 'judgement'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_bread_wholegrain',
    kind: 'seeded',
    defect:
      'Unknown stored as zero: fibre 7 g replaced by 0 in wholegrain bread',
    mutate: (food) => setAmount(food, '291', 0),
    expected: [
      {
        fields: ['291'],
        categories: ['null_vs_zero', 'plausibility', 'structural_zero'],
        minSeverity: SEV.warning,
        detectableBy: 'judgement'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_ham_smoked',
    kind: 'seeded',
    defect:
      'Salt entered as sodium: 1200 mg sodium stored as 3000 (salt = sodium × 2.5)',
    mutate: (food) => setAmount(food, '307', 3000),
    expected: [
      {
        fields: ['307'],
        categories: ['unit', 'micronutrient', 'plausibility'],
        minSeverity: SEV.warning,
        detectableBy: 'judgement'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_onion',
    kind: 'seeded',
    defect:
      'Biologically impossible: vitamin B12 and cholesterol added to a raw plant food',
    mutate: (food) => {
      addNutrient(food, '418', 'Vitamin B-12', 2.4, 'UG')
      addNutrient(food, '601', 'Cholesterol', 50, 'MG')
    },
    expected: [
      {
        fields: ['418'],
        categories: ['plausibility', 'structural_zero'],
        minSeverity: SEV.error,
        detectableBy: 'judgement'
      },
      {
        fields: ['601'],
        categories: ['plausibility', 'structural_zero'],
        minSeverity: SEV.error,
        detectableBy: 'judgement'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_pizza',
    kind: 'seeded',
    defect:
      'Missing allergen: milk tag removed from margherita pizza (mozzarella)',
    mutate: (food) => {
      food.tags = food.tags.filter((tag) => tag !== 'allergen:milk')
    },
    expected: [
      {
        fields: ['tags', 'allergens'],
        categories: ['allergen', 'tag', 'safety'],
        minSeverity: SEV.error,
        detectableBy: 'judgement'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_cucumber',
    kind: 'seeded',
    newRecord: true,
    defect:
      'Borrowed values: courgette record carries the cucumber nutrient vector unchanged',
    mutate: (food) => {
      food.description = 'Courgette (zucchini), raw'
      food.externalId = 'ing_courgette'
    },
    expected: [
      {
        fields: ['record'],
        categories: ['duplicate', 'provenance'],
        minSeverity: SEV.warning,
        detectableBy: 'judgement'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_vegan_rashers',
    kind: 'real',
    defect:
      'Fibre (6.3 g) above carbohydrate by difference (3.4 g): available-carbohydrate convention stored as by-difference',
    expected: [
      {
        fields: ['205', '291'],
        categories: ['convention', 'sub_component'],
        minSeverity: SEV.error,
        detectableBy: 'arithmetic'
      }
    ]
  },
  {
    from: 'additional-ingredients:ing_chickpeas',
    kind: 'real',
    defect:
      'Stated energy 95 kcal is about 25 % above the Atwater estimate from its macros (76 kcal)',
    expected: [
      {
        fields: ['208'],
        categories: ['energy'],
        minSeverity: SEV.warning,
        detectableBy: 'arithmetic'
      }
    ]
  },
  ...[
    'ing_apple',
    'ing_lettuce',
    'ing_sweet_potato',
    'ing_potato',
    'ing_brussels',
    'ing_mushroom',
    'ing_lentils',
    'ing_rice_dry'
  ].map((id) => ({
    from: `additional-ingredients:${id}`,
    kind: 'control',
    defect: null,
    expected: [],
    acceptable: ACCEPTABLE[id] ?? []
  }))
]

/** Cucumber also stays in as a control: the courgette case needs its twin. */
CASES.push({
  from: 'additional-ingredients:ing_cucumber',
  kind: 'control',
  defect: null,
  expected: [],
  acceptable: ACCEPTABLE.ing_cucumber
})

/** Small deterministic PRNG (mulberry32) so the shuffle is stable. */
function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function build() {
  const store = new Map(loadStore().map((food) => [food.id, food]))
  const rand = random(20270101)
  const order = CASES.map((testCase, index) => ({
    testCase,
    key: rand(),
    index
  }))
    .sort((a, b) => a.key - b.key)
    .map(({ testCase }) => testCase)

  const records = []
  const key = []
  order.forEach((testCase, position) => {
    const original = store.get(testCase.from)
    if (!original) throw new Error(`Record ${testCase.from} is not in ${STORE}`)
    const food = clone(original)
    if (testCase.mutate) testCase.mutate(food)
    const benchId = `bench:${String(position + 1).padStart(3, '0')}`
    food.id = benchId
    food.provider = 'bench'
    food.externalId = String(position + 1).padStart(3, '0')
    records.push(food)
    key.push({
      benchId,
      originalId: testCase.newRecord ? null : testCase.from,
      derivedFrom: testCase.from,
      kind: testCase.kind,
      defect: testCase.defect,
      expected: testCase.expected,
      ...(testCase.acceptable ? { acceptable: testCase.acceptable } : {})
    })
  })

  fs.writeFileSync(
    path.join(OUT_DIR, 'input.json'),
    `${JSON.stringify(records, null, 2)}\n`
  )
  fs.writeFileSync(
    path.join(OUT_DIR, 'answer-key.json'),
    `${JSON.stringify({ version: BENCHMARK_VERSION, cases: key }, null, 2)}\n`
  )
  const counts = key.reduce(
    (acc, { kind }) => ({ ...acc, [kind]: (acc[kind] ?? 0) + 1 }),
    {}
  )
  console.log(
    `Wrote ${records.length} records (${Object.entries(counts)
      .map(([kind, n]) => `${n} ${kind}`)
      .join(', ')}) to evaluation/benchmark/`
  )
}

build()
