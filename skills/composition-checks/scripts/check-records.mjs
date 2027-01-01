#!/usr/bin/env node
/**
 * Skill: composition-checks (skills/composition-checks/SKILL.md).
 *
 * Deterministic quality checks for food records. The agents run this first and build on its
 * output instead of doing the arithmetic themselves. No dependencies, Node 18+, no network,
 * no environment variables; it reads the input path and writes only to stdout or to --out,
 * which must resolve inside <working directory>/reports/ (missing folders there are created).
 *
 * Usage:
 *   node skills/composition-checks/scripts/check-records.mjs <input> [--format json|text] [--out <file>] [--no-fail]
 *
 * <input> is one of:
 *   - a store directory with index.json and shards/ (e.g. database/fdc)
 *   - a shard file or any JSON array of stored records (StoredFoodItem or FoodRecord shape)
 *   - the tracked source document (database/sources/additional-ingredients.json)
 *
 * Exit code: 1 if any error was found (unless --no-fail), 2 for bad input or a refused --out,
 * else 0.
 *
 * Energy thresholds mirror validateAdditionalIngredientSourceDocument in
 * src/sync/additionalIngredientsSource.ts (15 % and 35 % of the stated energy, with 10 and
 * 20 kcal floors). The estimate differs in one case, on purpose: when fibre exceeds
 * carbohydrate, the carbohydrate value is read as available carbohydrate (it cannot include
 * the fibre), while the validator subtracts fibre and floors at 0. The two can then disagree
 * on energy for that record; this check reports the convention error instead.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const TOOL_VERSION = '1.1.0'

/**
 * Skill scripts write only under <working directory>/reports/. Resolves `out` against `cwd`
 * and returns the real path to write, or throws. The nearest existing ancestor of the target
 * is resolved with realpath, so `..` and symlinks (dangling ones too) can't lead outside.
 * `reports` itself must be a real folder of the working directory, not a link elsewhere.
 * Shared with outlier-screen and citation-check.
 */
export function resolveOutPath(out, cwd = process.cwd()) {
  const refuse = (why) =>
    new Error(
      `--out ${JSON.stringify(out)} refused: skill scripts write only inside <working directory>/reports/ (${why}).`
    )
  if (typeof out !== 'string' || out === '') throw refuse('no path given')
  const root = path.join(fs.realpathSync(cwd), 'reports')
  const target = path.resolve(cwd, out)
  let existing = target
  const missing = []
  for (;;) {
    let stat
    try {
      stat = fs.lstatSync(existing)
    } catch {
      stat = null
    }
    if (stat) break
    const parent = path.dirname(existing)
    if (parent === existing) throw refuse('no existing folder above it')
    missing.unshift(path.basename(existing))
    existing = parent
  }
  let real
  try {
    real = fs.realpathSync(existing)
  } catch {
    throw refuse('it goes through a broken link')
  }
  const resolved = path.join(real, ...missing)
  const relative = path.relative(root, resolved)
  if (
    relative === '' ||
    relative.startsWith('..') ||
    path.isAbsolute(relative)
  ) {
    throw refuse('it resolves outside reports/')
  }
  if (missing.length === 0 && !fs.statSync(resolved).isFile()) {
    throw refuse('it is not a file')
  }
  return resolved
}

/** Writes `text` to a path from resolveOutPath, creating missing folders under reports/. */
export function writeOut(resolved, text) {
  fs.mkdirSync(path.dirname(resolved), { recursive: true })
  fs.writeFileSync(resolved, text)
}

const N = {
  protein: '203',
  fat: '204',
  carbs: '205',
  ash: '207',
  energy: '208',
  alcohol: '221',
  water: '255',
  sugars: '269',
  fibre: '291',
  calcium: '301',
  iron: '303',
  magnesium: '304',
  phosphorus: '305',
  potassium: '306',
  sodium: '307',
  zinc: '309',
  copper: '312',
  selenium: '317',
  retinol: '319',
  vitaminA_RAE: '320',
  betaCarotene: '321',
  alphaCarotene: '322',
  vitaminE: '323',
  vitaminD2: '325',
  vitaminD3: '326',
  vitaminD: '328',
  betaCryptoxanthin: '334',
  vitaminC: '401',
  folateTotal: '417',
  vitaminB12: '418',
  folicAcid: '431',
  folateFood: '432',
  folateDFE: '435',
  cholesterol: '601',
  transFat: '605',
  sfa: '606',
  mufa: '645',
  pufa: '646'
}

const CORE = [
  N.energy,
  N.protein,
  N.carbs,
  N.fat,
  N.fibre,
  N.sugars,
  N.sfa,
  N.sodium
]

/** Canonical FDC unit per nutrient number. */
const EXPECTED_UNIT = {
  [N.protein]: 'G',
  [N.fat]: 'G',
  [N.carbs]: 'G',
  [N.ash]: 'G',
  [N.energy]: 'KCAL',
  [N.alcohol]: 'G',
  [N.water]: 'G',
  [N.sugars]: 'G',
  [N.fibre]: 'G',
  [N.calcium]: 'MG',
  [N.iron]: 'MG',
  [N.magnesium]: 'MG',
  [N.phosphorus]: 'MG',
  [N.potassium]: 'MG',
  [N.sodium]: 'MG',
  [N.zinc]: 'MG',
  [N.copper]: 'MG',
  [N.selenium]: 'UG',
  [N.retinol]: 'UG',
  [N.vitaminA_RAE]: 'UG',
  [N.betaCarotene]: 'UG',
  [N.alphaCarotene]: 'UG',
  [N.vitaminE]: 'MG',
  [N.vitaminD]: 'UG',
  [N.betaCryptoxanthin]: 'UG',
  [N.vitaminC]: 'MG',
  [N.folateTotal]: 'UG',
  [N.vitaminB12]: 'UG',
  [N.folicAcid]: 'UG',
  [N.folateFood]: 'UG',
  [N.folateDFE]: 'UG',
  [N.cholesterol]: 'MG',
  [N.transFat]: 'G',
  [N.sfa]: 'G',
  [N.mufa]: 'G',
  [N.pufa]: 'G'
}

/**
 * Generous per-100 g ceilings for ordinary foods (not supplements). Above the ceiling is a
 * warning (rare but possible, check the source); above 10x is an error (almost always a unit
 * slip such as mg entered as µg).
 */
const CEILING = {
  [N.sodium]: 40000,
  [N.potassium]: 20000,
  [N.calcium]: 4000,
  [N.iron]: 150,
  [N.magnesium]: 1500,
  [N.phosphorus]: 3000,
  [N.zinc]: 100,
  [N.copper]: 30,
  [N.selenium]: 2000,
  [N.retinol]: 35000,
  [N.vitaminA_RAE]: 35000,
  [N.betaCarotene]: 60000,
  [N.vitaminE]: 200,
  [N.vitaminD]: 300,
  [N.vitaminC]: 3000,
  [N.folateTotal]: 3000,
  [N.vitaminB12]: 120,
  [N.cholesterol]: 3500
}

const SFA_PARTS = [
  '607',
  '608',
  '609',
  '610',
  '611',
  '612',
  '613',
  '614',
  '615'
]
const MUFA_PARTS = ['617', '626', '628', '630']
const PUFA_PARTS = ['618', '619', '620', '621', '627', '629', '631']

const SUB_COMPONENT_TOLERANCE_G = 0.5
const MAX_MACRO_SUM_G = 105
const MAX_ENERGY_KCAL = 900
const ENERGY_WARNING = { ratio: 0.15, minKcal: 10 }
const ENERGY_ERROR = { ratio: 0.35, minKcal: 20 }

/** Tracked-source field → nutrient number, unit and name. */
const SOURCE_FIELDS = [
  ['caloriesPer100g', N.energy, 'KCAL', 'Energy'],
  ['proteinPer100g', N.protein, 'G', 'Protein'],
  ['carbsPer100g', N.carbs, 'G', 'Carbohydrate, by difference'],
  ['fatPer100g', N.fat, 'G', 'Total lipid (fat)'],
  ['fiberPer100g', N.fibre, 'G', 'Fiber, total dietary'],
  ['sugarPer100g', N.sugars, 'G', 'Total Sugars'],
  ['saturatedFatPer100g', N.sfa, 'G', 'Fatty acids, total saturated'],
  ['sodiumPer100g', N.sodium, 'MG', 'Sodium, Na']
]

/** Foods whose values change a lot with state, so the name must say raw, cooked, etc. */
const STATE_SENSITIVE =
  /\b(rice|pasta|noodles?|quinoa|oats?|lentils?|beans?|chickpeas?|peas|potato(es)?|chicken|beef|pork|lamb|turkey|mince|minced|steak|salmon|tuna|cod|fish|prawns?|shrimps?|sausages?|burger|patty|bacon|ham)\b/i
const STATE_WORDS =
  /\b(raw|uncooked|cooked|boiled|roasted|roast|grilled|fried|baked|steamed|poached|stewed|braised|microwaved|toasted|dried|dry|canned|tinned|drained|frozen|fresh|smoked|cured)\b/i

const STARCHY =
  /\b(rice|pasta|spaghetti|macaroni|noodles?|quinoa|couscous|bulgur|oats?|barley|buckwheat|millet|lentils?|beans?|chickpeas?|split peas)\b/i
const COOKED_WORDS = /\b(cooked|boiled|steamed|simmered|prepared)\b/i
const DRY_WORDS = /\b(dry|dried|raw|uncooked)\b/i

const COMPOSITE =
  /\b(pizza|pie|sandwich|burger|curry|lasagne|lasagna|stew|soup|salad|side|mix|mixed|restaurant|takeaway|meal)\b/i

/** Name keyword → allergen tag values that satisfy it. */
const ALLERGEN_HINTS = [
  [
    /\b(wheat|bread|wrap|tortilla|pasta|flour|pizza|pie|couscous|barley|rye|spelt)\b/i,
    ['gluten', 'wheat', 'cereals-containing-gluten']
  ],
  [
    /\b(?<!(almond|soy|soya|oat|rice|coconut|cashew|hazelnut|pea|hemp|plant|nut)[\s-])(milk|yoghurt|yogurt|cheese|cream|butter|whey|casein)\b/i,
    ['milk', 'dairy', 'lactose']
  ],
  [/\beggs?\b/i, ['egg', 'eggs']],
  [
    /\b(almonds?|walnuts?|hazelnuts?|cashews?|pecans?|pistachios?|macadamias?|brazil nuts?)\b/i,
    ['nuts', 'tree-nuts', 'treenuts']
  ],
  [/\bpeanuts?\b/i, ['peanuts', 'peanut']],
  [/\b(soy|soya|tofu|tempeh|edamame)\b/i, ['soy', 'soya', 'soybeans']],
  [/\b(sesame|tahini|hummus)\b/i, ['sesame']],
  [
    /\b(prawns?|shrimps?|crab|lobster|crayfish|langoustine)\b/i,
    ['crustaceans', 'shellfish']
  ],
  [
    /\b(mussels?|clams?|oysters?|scallops?|squid|octopus|abalone|snails?)\b/i,
    ['molluscs', 'mollusks', 'shellfish']
  ],
  [
    /\b(salmon|tuna|cod|haddock|sardines?|mackerel|anchov(y|ies)|trout|fish)\b/i,
    ['fish']
  ],
  [/\bmustard\b/i, ['mustard']],
  [/\bceler(y|iac)\b/i, ['celery']]
]

// ---------------------------------------------------------------------------- input

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'))
}

export function loadRecords(input) {
  const stat = fs.statSync(input)
  if (stat.isDirectory()) {
    const indexFile = path.join(input, 'index.json')
    if (!fs.existsSync(indexFile)) {
      throw new Error(`${input} has no index.json`)
    }
    const index = readJson(indexFile)
    return index.shards.flatMap(({ shard }) =>
      readJson(path.join(input, 'shards', shard)).map(normaliseStored)
    )
  }
  const doc = readJson(input)
  if (Array.isArray(doc)) return doc.map(normaliseStored)
  if (doc && Array.isArray(doc.ingredients)) {
    return doc.ingredients.map((ingredient) =>
      normaliseSourceIngredient(ingredient, doc.meta)
    )
  }
  if (doc && Array.isArray(doc.foods)) return doc.foods.map(normaliseStored)
  if (doc && Array.isArray(doc.records)) return doc.records.map(normaliseStored)
  throw new Error(
    'Unrecognised input: expected a store directory, an array of records, or a source document'
  )
}

function normaliseStored(food) {
  const nutrients = new Map()
  const list = food.foodNutrients ?? food.nutrients ?? []
  for (const nutrient of list) {
    const number = String(nutrient.number ?? nutrient.id ?? nutrient.name)
    const amount =
      nutrient.amount !== undefined ? nutrient.amount : nutrient.value
    nutrients.set(number, {
      amount: amount === undefined ? null : amount,
      unit: String(nutrient.unitName ?? 'unit').toUpperCase(),
      name: nutrient.name ?? number
    })
  }
  return {
    id: food.id ?? String(food.externalId ?? 'unknown'),
    name: food.description ?? food.name ?? '',
    provider: food.provider ?? null,
    dataType: food.dataType ?? null,
    provenance: food.provenance ?? null,
    tags: food.tags ?? [],
    nutrients
  }
}

function normaliseSourceIngredient(ingredient, meta) {
  const nutrients = new Map()
  for (const [field, number, unit, name] of SOURCE_FIELDS) {
    const value = ingredient[field]
    nutrients.set(number, {
      amount: typeof value === 'number' ? value : null,
      unit,
      name
    })
  }
  const tags = []
  if (ingredient.category) tags.push(`category:${ingredient.category}`)
  for (const allergen of ingredient.allergens ?? []) {
    tags.push(`allergen:${allergen}`)
  }
  return {
    id: `additional-ingredients:${ingredient.id}`,
    name: ingredient.name ?? '',
    provider: 'additional-ingredients',
    dataType: 'Additional ingredient',
    provenance: meta?.source ?? null,
    tags,
    nutrients
  }
}

// ---------------------------------------------------------------------------- checks

const ANIMAL =
  /\b(chicken|beef|pork|lamb|turkey|duck|veal|venison|antelope|ostrich|mince|minced|steak|ribeye|loin|ham|bacon|sausages?|burger|patty|meat|salmon|tuna|cod|fish|prawns?|shrimps?|crab|lobster|abalone|mussels?|clams?|oysters?|eggs?|milk|yoghurt|yogurt|cheese|cream|butter|whey)\b/i
const PLANT_WORDS =
  /\b(plant|vegan|almond|soy|soya|oat|rice|coconut|cashew|pea|bean|lentil|tofu)\b/i
const PLAIN_MUSCLE =
  /\b(chicken|beef|pork|lamb|turkey|duck|veal|venison|mince|minced|steak|ribeye|loin|salmon|tuna|cod|fish|prawns?|shrimps?)\b/i
const PROCESSED =
  /\b(sausages?|burger|patty|ham|bacon|mix|mixed|peri|bbq|breaded|marinated|coated|nuggets?)\b/i
const PURE_FAT = /\b(oil|lard|ghee|dripping|tallow)\b/i

/**
 * Nutrients that cannot exist (or are negligible by nature) in this food, so a stored 0 is
 * correct and needs no review. Kept deliberately narrow.
 */
function structuralZeros(record) {
  const zeros = new Set()
  const name = record.name
  const animal = ANIMAL.test(name) && !PLANT_WORDS.test(name)
  // Processed meats can contain fillers (rusk, breadcrumb, starch) that carry fibre.
  if (animal && !PROCESSED.test(name)) zeros.add(N.fibre)
  if (animal && PLAIN_MUSCLE.test(name) && !PROCESSED.test(name)) {
    zeros.add(N.carbs)
    zeros.add(N.sugars)
  }
  const fat = amountOf(record, N.fat)
  if (PURE_FAT.test(name) && fat !== null && fat >= 99) {
    for (const number of [N.protein, N.carbs, N.fibre, N.sugars])
      zeros.add(number)
  }
  if (!animal) zeros.add(N.cholesterol)
  return zeros
}

const round1 = (value) => Math.round(value * 10) / 10

function amountOf(record, number) {
  const entry = record.nutrients.get(number)
  return entry && typeof entry.amount === 'number' ? entry.amount : null
}

function allKnown(...values) {
  return values.every((value) => typeof value === 'number')
}

function sumKnown(record, numbers) {
  const values = numbers
    .map((number) => amountOf(record, number))
    .filter((value) => value !== null)
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0)
}

function exceedsEnergy(limit, delta, stated) {
  return delta > Math.max(limit.ratio * stated, limit.minKcal)
}

export function checkRecord(record, add) {
  const id = record.id
  const nameOf = (number) => record.nutrients.get(number)?.name ?? number
  const get = (number) => amountOf(record, number)

  // Units
  for (const [number, entry] of record.nutrients) {
    const expected = EXPECTED_UNIT[number]
    if (expected && entry.unit !== expected) {
      add({
        target: id,
        field: number,
        severity: 'error',
        category: 'unit',
        observed: entry.unit,
        expected,
        evidence: `${nameOf(number)} is stored in ${entry.unit}; the canonical unit is ${expected}.`,
        recommendation:
          'Convert the value at import (keep the original unit in provenance) or fix the mapping.',
        confidence: 'high'
      })
    }
  }

  // Negatives, mass ceilings
  for (const [number, entry] of record.nutrients) {
    if (typeof entry.amount !== 'number') continue
    if (entry.amount < 0) {
      add({
        target: id,
        field: number,
        severity: 'error',
        category: 'mass_balance',
        observed: entry.amount,
        expected: '>= 0',
        evidence: `${nameOf(number)} is negative.`,
        recommendation:
          'Negative amounts are impossible; check the source or the by-difference calculation.',
        confidence: 'high'
      })
    } else if (entry.unit === 'G' && entry.amount > 100) {
      add({
        target: id,
        field: number,
        severity: 'error',
        category: 'mass_balance',
        observed: entry.amount,
        expected: '<= 100',
        evidence: `${nameOf(number)} is ${entry.amount} g per 100 g.`,
        recommendation:
          'A component cannot weigh more than the food. Check basis (dry weight? per serving?) and units.',
        confidence: 'high'
      })
    }
  }

  const energy = get(N.energy)
  const protein = get(N.protein)
  const fat = get(N.fat)
  const carbs = get(N.carbs)
  const fibre = get(N.fibre)
  const sugars = get(N.sugars)
  const alcohol = get(N.alcohol) ?? 0

  if (energy !== null && energy > MAX_ENERGY_KCAL) {
    add({
      target: id,
      field: N.energy,
      severity: 'error',
      category: 'energy',
      observed: energy,
      expected: `<= ${MAX_ENERGY_KCAL}`,
      evidence:
        'Pure fat is about 900 kcal per 100 g; nothing edible is denser. kJ entered as kcal?',
      recommendation: 'Check the unit (1 kcal = 4.184 kJ) and the basis.',
      confidence: 'high'
    })
  }

  // Proximate sums
  if (allKnown(protein, fat, carbs)) {
    const macroSum = protein + fat + carbs + alcohol
    if (macroSum > MAX_MACRO_SUM_G) {
      add({
        target: id,
        field: 'record',
        severity: 'error',
        category: 'mass_balance',
        observed: round1(macroSum),
        expected: `<= ${MAX_MACRO_SUM_G}`,
        evidence: `protein + fat + carbohydrate + alcohol = ${round1(macroSum)} g per 100 g.`,
        recommendation:
          'Components exceed the food mass; a value is on the wrong basis or in the wrong unit.',
        confidence: 'high'
      })
    }
    const water = get(N.water)
    const ash = get(N.ash)
    if (allKnown(water, ash)) {
      const total = macroSum + water + ash
      if (total > MAX_MACRO_SUM_G || total < 90) {
        add({
          target: id,
          field: 'record',
          severity: total > MAX_MACRO_SUM_G ? 'error' : 'warning',
          category: 'mass_balance',
          observed: round1(total),
          expected: '90–105',
          evidence: `water + protein + fat + carbohydrate + alcohol + ash = ${round1(total)} g per 100 g.`,
          recommendation:
            'The proximates should add to about 100 g. Check which value is off and its basis.',
          confidence: 'medium'
        })
      }
    }
  }

  // Sub-components
  if (allKnown(sugars, carbs) && sugars > carbs + SUB_COMPONENT_TOLERANCE_G) {
    add({
      target: id,
      field: N.sugars,
      severity: 'error',
      category: 'sub_component',
      observed: sugars,
      expected: `<= ${carbs}`,
      evidence: `Total sugars (${sugars} g) exceed carbohydrate (${carbs} g).`,
      recommendation: 'Sugars are part of carbohydrate; one value is wrong.',
      confidence: 'high'
    })
  }
  if (allKnown(fibre, carbs) && fibre > carbs + SUB_COMPONENT_TOLERANCE_G) {
    add({
      target: id,
      field: N.carbs,
      severity: 'error',
      category: 'convention',
      observed: carbs,
      expected: `>= ${fibre} (fibre is inside carbohydrate by difference)`,
      evidence: `Fibre (${fibre} g) exceeds carbohydrate (${carbs} g). Nutrient 205 is carbohydrate by difference, which includes fibre, so this carbohydrate value is probably "available carbohydrate" (UK/EU convention) stored under the wrong definition.`,
      recommendation:
        'Confirm the source convention. Store by-difference carbohydrate under 205, or record the convention explicitly; apps computing net carbs would get a negative value.',
      confidence: 'high',
      handoff: 'food-chemist'
    })
  }
  const sfa = get(N.sfa)
  if (allKnown(sfa, fat) && sfa > fat + SUB_COMPONENT_TOLERANCE_G) {
    add({
      target: id,
      field: N.sfa,
      severity: 'error',
      category: 'sub_component',
      observed: sfa,
      expected: `<= ${fat}`,
      evidence: `Saturated fat (${sfa} g) exceeds total fat (${fat} g).`,
      recommendation:
        'Saturated fat is part of total lipid; one value is wrong.',
      confidence: 'high'
    })
  }
  const mufa = get(N.mufa)
  const pufa = get(N.pufa)
  if (allKnown(sfa, mufa, pufa, fat)) {
    const fattyAcids = sfa + mufa + pufa + (get(N.transFat) ?? 0)
    if (fattyAcids > fat + SUB_COMPONENT_TOLERANCE_G) {
      add({
        target: id,
        field: 'fatty_acids',
        severity: 'error',
        category: 'sub_component',
        observed: round1(fattyAcids),
        expected: `< ${fat}`,
        evidence: `SFA + MUFA + PUFA (+ trans) = ${round1(fattyAcids)} g, above total lipid ${fat} g. Fatty acids are normally about 80–95 % of total lipid.`,
        recommendation:
          'Check the fatty acid values and whether they are per 100 g food or per 100 g fat.',
        confidence: 'high'
      })
    } else if (fat >= 3 && fattyAcids / fat < 0.6) {
      add({
        target: id,
        field: 'fatty_acids',
        severity: 'warning',
        category: 'sub_component',
        observed: round1(fattyAcids),
        expected: `about ${round1(fat * 0.8)}–${round1(fat * 0.95)}`,
        evidence: `Fatty acids are ${Math.round((100 * fattyAcids) / fat)} % of total lipid; usually about 80–95 %.`,
        recommendation:
          'A class total may be missing or undercounted; check the source.',
        confidence: 'medium'
      })
    }
  }
  for (const [total, parts, label] of [
    [N.sfa, SFA_PARTS, 'saturated'],
    [N.mufa, MUFA_PARTS, 'monounsaturated'],
    [N.pufa, PUFA_PARTS, 'polyunsaturated']
  ]) {
    const totalValue = get(total)
    const partsSum = sumKnown(record, parts)
    if (
      totalValue !== null &&
      partsSum !== null &&
      partsSum > totalValue + SUB_COMPONENT_TOLERANCE_G
    ) {
      add({
        target: id,
        field: total,
        severity: 'error',
        category: 'sub_component',
        observed: totalValue,
        expected: `>= ${round1(partsSum)}`,
        evidence: `Individual ${label} fatty acids add up to ${round1(partsSum)} g, above their class total ${totalValue} g.`,
        recommendation: 'One of the individual or total values is wrong.',
        confidence: 'high'
      })
    }
  }

  // Energy against macros (same thresholds as the repo validator)
  if (allKnown(energy, protein, fat, carbs)) {
    const fibreValue = fibre ?? 0
    const availableConvention = fibreValue > carbs
    const availableCarbs = availableConvention
      ? carbs
      : Math.max(carbs - fibreValue, 0)
    const estimated =
      4 * protein + 4 * availableCarbs + 2 * fibreValue + 9 * fat + 7 * alcohol
    const delta = Math.abs(estimated - energy)
    if (exceedsEnergy(ENERGY_WARNING, delta, energy)) {
      const severity = exceedsEnergy(ENERGY_ERROR, delta, energy)
        ? 'error'
        : 'warning'
      add({
        target: id,
        field: N.energy,
        severity,
        category: 'energy',
        observed: energy,
        expected: `about ${Math.round(estimated)}`,
        evidence: `4×${protein} protein + 4×${round1(availableCarbs)} available carbohydrate + 2×${fibreValue} fibre + 9×${fat} fat${alcohol ? ` + 7×${alcohol} alcohol` : ''} = ${Math.round(estimated)} kcal; stated ${energy}, a gap of ${Math.round(delta)} kcal (${Math.round((100 * delta) / Math.max(energy, 1))} % of the stated value).`,
        recommendation:
          'Check against the source. Legitimate causes: specific Atwater factors, polyols, organic acids, or a different carbohydrate convention. Document the cause or fix the value.',
        confidence: severity === 'error' ? 'high' : 'medium',
        handoff: 'food-chemist'
      })
    }
  }

  // Micronutrient ceilings (unit slips)
  for (const [number, ceiling] of Object.entries(CEILING)) {
    const value = get(number)
    if (value === null || value <= ceiling) continue
    const error = value > ceiling * 10
    add({
      target: id,
      field: number,
      severity: error ? 'error' : 'warning',
      category: 'unit',
      observed: value,
      expected: `<= ${ceiling} ${EXPECTED_UNIT[number]}`,
      evidence: `${nameOf(number)} is ${value} ${EXPECTED_UNIT[number]} per 100 g, above the ceiling for ordinary foods${error ? ' by more than 10x, which almost always means a unit slip (mg/µg, IU/µg)' : ''}.`,
      recommendation: error
        ? 'Check the unit and the source value.'
        : 'Possible for a few foods (organ meats, fish liver oils, dried herbs, fortified or supplement products); confirm with the source.',
      confidence: error ? 'high' : 'low'
    })
  }

  // Derived vitamin consistency
  const rae = get(N.vitaminA_RAE)
  const retinol = get(N.retinol)
  const betaCarotene = get(N.betaCarotene)
  if (allKnown(rae, retinol, betaCarotene)) {
    const expected =
      retinol +
      betaCarotene / 12 +
      ((get(N.alphaCarotene) ?? 0) + (get(N.betaCryptoxanthin) ?? 0)) / 24
    if (Math.abs(expected - rae) > Math.max(0.2 * expected, 5)) {
      add({
        target: id,
        field: N.vitaminA_RAE,
        severity: 'warning',
        category: 'micronutrient',
        observed: rae,
        expected: `about ${round1(expected)}`,
        evidence: `RAE = retinol + β-carotene/12 + (α-carotene + β-cryptoxanthin)/24 = ${round1(expected)} µg.`,
        recommendation:
          'Check whether RAE, retinol or the carotenoids are in the wrong unit or from different samples.',
        confidence: 'medium'
      })
    }
  }
  const dfe = get(N.folateDFE)
  const foodFolate = get(N.folateFood)
  const folicAcid = get(N.folicAcid)
  if (allKnown(dfe, foodFolate, folicAcid)) {
    const expected = foodFolate + 1.7 * folicAcid
    if (Math.abs(expected - dfe) > Math.max(0.15 * expected, 5)) {
      add({
        target: id,
        field: N.folateDFE,
        severity: 'warning',
        category: 'micronutrient',
        observed: dfe,
        expected: `about ${round1(expected)}`,
        evidence: `DFE = food folate + 1.7 × folic acid = ${round1(expected)} µg.`,
        recommendation: 'Check the folate forms and units.',
        confidence: 'medium'
      })
    }
  }
  const folateTotal = get(N.folateTotal)
  if (allKnown(folateTotal, foodFolate, folicAcid)) {
    const expected = foodFolate + folicAcid
    if (Math.abs(expected - folateTotal) > Math.max(0.15 * expected, 5)) {
      add({
        target: id,
        field: N.folateTotal,
        severity: 'warning',
        category: 'micronutrient',
        observed: folateTotal,
        expected: `about ${round1(expected)}`,
        evidence: `Total folate should be about food folate + folic acid = ${round1(expected)} µg.`,
        recommendation: 'Check the folate forms and units.',
        confidence: 'medium'
      })
    }
  }
  const vitaminD = get(N.vitaminD)
  const d2 = get(N.vitaminD2)
  const d3 = get(N.vitaminD3)
  if (allKnown(vitaminD, d2, d3)) {
    const expected = d2 + d3
    if (Math.abs(expected - vitaminD) > Math.max(0.15 * expected, 0.5)) {
      add({
        target: id,
        field: N.vitaminD,
        severity: 'warning',
        category: 'micronutrient',
        observed: vitaminD,
        expected: `about ${round1(expected)}`,
        evidence: `Vitamin D (D2 + D3) should equal D2 + D3 = ${round1(expected)} µg. 1 µg = 40 IU.`,
        recommendation: 'Check for IU stored as µg.',
        confidence: 'medium'
      })
    }
  }

  // Nutrients plants cannot make (heuristic on the name, so a warning, not an error)
  const looksPlant = !ANIMAL.test(record.name) || PLANT_WORDS.test(record.name)
  if (looksPlant) {
    for (const [number, label, note] of [
      [
        N.cholesterol,
        'Cholesterol',
        'plants make phytosterols, not cholesterol'
      ],
      [
        N.vitaminB12,
        'Vitamin B12',
        'plants do not make B12; exceptions are fortified products and some algae or fermented foods'
      ],
      [
        N.retinol,
        'Retinol',
        'plants carry provitamin A carotenoids, not preformed retinol'
      ]
    ]) {
      const value = get(number)
      if (value !== null && value > 0) {
        add({
          target: id,
          field: number,
          severity: 'warning',
          category: 'plausibility',
          observed: value,
          expected: '0 (structural) unless fortified or animal-derived',
          evidence: `${label} is ${value} in what looks like a plant food: ${note}.`,
          recommendation:
            'If fortified, make it a separate record with the market and fortificant; otherwise the value is wrong.',
          confidence: 'medium',
          handoff: 'nutrition-scientist'
        })
      }
    }
  }

  // Core coverage
  const missingCore = CORE.filter((number) => get(number) === null)
  if (missingCore.length > 0) {
    add({
      target: id,
      field: missingCore.join(','),
      severity: 'warning',
      category: 'coverage',
      observed: null,
      expected: 'all 8 core nutrients known',
      evidence: `Unknown or absent core nutrients: ${missingCore.join(', ')}. The project guarantees the core 8.`,
      recommendation:
        'Fill from a reference source with provenance, or keep null and flag the record.',
      confidence: 'high'
    })
  }

  // Zeros that must be justified (structural zeros are accepted)
  const structural = structuralZeros(record)
  const zeros = [...record.nutrients]
    .filter(([number, entry]) => entry.amount === 0 && !structural.has(number))
    .map(([number]) => number)
  if (zeros.length > 0) {
    add({
      target: id,
      field: zeros.join(','),
      severity: 'info',
      category: 'null_vs_zero',
      observed: 0,
      expected: 'measured or structural zero, else null',
      evidence: `${zeros.length} stored zero(s): ${zeros.join(', ')}. A zero must be measured (or below detection, with the limit) or structural (cannot exist in this food); an unanalysed value must be null.`,
      recommendation:
        'Confirm each zero against the source; replace unknowns with null.',
      confidence: 'low',
      handoff: 'nutrition-scientist'
    })
  }

  // Naming and scope
  if (STATE_SENSITIVE.test(record.name) && !STATE_WORDS.test(record.name)) {
    add({
      target: id,
      field: 'name',
      severity: 'warning',
      category: 'state',
      observed: record.name,
      expected:
        'state in the name (raw, cooked, boiled, roasted, canned, drained, dried...)',
      evidence:
        'Values for this food change a lot with state (dry grains and legumes roughly 2.5–3x cooked; meat and fish roughly 1.2–1.5x from water and fat loss); the name does not say which.',
      recommendation:
        'Add the state to the name, and split into raw and cooked records when both are needed.',
      confidence: 'medium',
      handoff: 'dietitian'
    })
  }
  // Grains, pasta and legumes: cooked is roughly 100–200 kcal per 100 g, dry roughly 300–400
  if (STARCHY.test(record.name) && energy !== null) {
    const saysCooked = COOKED_WORDS.test(record.name)
    const saysDry = DRY_WORDS.test(record.name)
    if (
      (saysCooked && energy > 250) ||
      (saysDry && !saysCooked && energy < 250)
    ) {
      add({
        target: id,
        field: 'name',
        severity: 'warning',
        category: 'state',
        observed: `${record.name}: ${energy} kcal`,
        expected: saysCooked
          ? 'about 100–200 kcal per 100 g when cooked'
          : 'about 300–400 kcal per 100 g when dry',
        evidence: saysCooked
          ? `Named as cooked, but ${energy} kcal per 100 g is in the range of the dry food; the values may be raw values under a cooked name.`
          : `Named as dry, but ${energy} kcal per 100 g is in the range of the cooked food.`,
        recommendation:
          'Check the values against a reference record for this exact state; fix the name or replace the values.',
        confidence: 'medium',
        handoff: 'food-chemist'
      })
    }
  }
  if (COMPOSITE.test(record.name)) {
    add({
      target: id,
      field: 'name',
      severity: 'info',
      category: 'scope',
      observed: record.name,
      expected: 'a basic ingredient',
      evidence:
        'Looks like a dish or composite product; recipes and products are a separate area of the project.',
      recommendation:
        'Move it to the recipes/products area or mark it as a composite with its source.',
      confidence: 'low',
      handoff: 'dietitian'
    })
  }

  // Allergen hints
  const allergenTags = new Set(
    record.tags
      .filter((tag) => String(tag).startsWith('allergen:'))
      .map((tag) => String(tag).slice('allergen:'.length).toLowerCase())
  )
  for (const [pattern, accepted] of ALLERGEN_HINTS) {
    if (!pattern.test(record.name)) continue
    if (accepted.some((tag) => allergenTags.has(tag))) continue
    if (record.provider === 'fdc') continue
    add({
      target: id,
      field: 'tags',
      severity: 'error',
      category: 'allergen',
      observed: [...allergenTags],
      expected: `allergen:${accepted[0]}`,
      evidence: `The name "${record.name}" indicates ${accepted[0]}, but no matching allergen tag is present.`,
      recommendation:
        'Add the allergen tag, or document why it does not apply (for example a certified gluten-free product).',
      confidence: 'medium',
      handoff: 'dietitian'
    })
  }

  // Provenance
  if (record.provider !== 'fdc' && !record.provenance) {
    add({
      target: id,
      field: 'provenance',
      severity: 'warning',
      category: 'provenance',
      observed: null,
      expected: 'source name, version and record id',
      evidence: 'No provenance for a non-reference record.',
      recommendation: 'Record where the values came from.',
      confidence: 'high'
    })
  }
}

function checkDuplicates(records, add) {
  const byName = new Map()
  const byVector = new Map()
  for (const record of records) {
    const name = record.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
    if (name) byName.set(name, [...(byName.get(name) ?? []), record.id])
    const vector = CORE.map((number) => amountOf(record, number))
    if (vector.every((value) => value !== null) && vector.some(Boolean)) {
      const key = vector.join('|')
      byVector.set(key, [...(byVector.get(key) ?? []), record.id])
    }
  }
  for (const ids of byName.values()) {
    if (ids.length > 1) {
      add({
        target: ids.join(','),
        field: 'name',
        severity: 'warning',
        category: 'duplicate',
        observed: ids.length,
        expected: 1,
        evidence: 'Same normalised name on several records.',
        recommendation:
          'Link them to one canonical ingredient, or make the names say how they differ.',
        confidence: 'medium'
      })
    }
  }
  for (const ids of byVector.values()) {
    if (ids.length > 1) {
      add({
        target: ids.join(','),
        field: 'record',
        severity: 'warning',
        category: 'duplicate',
        observed: ids.length,
        expected: 1,
        evidence:
          'Identical core nutrient vectors on different records: copied or borrowed values.',
        recommendation:
          'Confirm they are the same food, or replace the borrowed values with the right source.',
        confidence: 'medium'
      })
    }
  }
}

function gradeCeiling(record, findings) {
  const own = findings.filter((finding) =>
    finding.target.split(',').includes(record.id)
  )
  if (own.some((finding) => finding.severity === 'error')) {
    return { grade: 'D', reason: 'fails at least one error check' }
  }
  const estimated =
    record.dataType === 'Additional ingredient' ||
    record.dataType === 'Branded' ||
    /chat|estimate|ai\b/i.test(record.provenance ?? '')
  if (estimated) {
    return {
      grade: 'C',
      reason:
        'estimated or label-derived values; ceiling C until replaced by a reference source'
    }
  }
  if (own.some((finding) => finding.severity === 'warning')) {
    return { grade: 'B', reason: 'reference source with warnings to resolve' }
  }
  return {
    grade: 'A',
    reason:
      'passes every automated check; A also needs a verified reference source'
  }
}

export function checkRecords(records, scope = 'records') {
  const findings = []
  const add = (finding) => {
    findings.push({
      id: `DC-${String(findings.length + 1).padStart(3, '0')}`,
      handoff: null,
      sources: [],
      ...finding
    })
  }
  for (const record of records) checkRecord(record, add)
  checkDuplicates(records, add)
  const count = (severity) =>
    findings.filter((finding) => finding.severity === severity).length
  const errors = count('error')
  const warnings = count('warning')
  return {
    agent: 'deterministic-checks',
    promptVersion: TOOL_VERSION,
    scope,
    capabilities: { fileAccess: true, codeExecution: true, webAccess: false },
    summary: {
      records: records.length,
      errors,
      warnings,
      info: count('info'),
      verdict:
        errors > 0 ? 'fail' : warnings > 0 ? 'pass_with_warnings' : 'pass'
    },
    findings,
    recordGrades: records.map((record) => ({
      target: record.id,
      ...gradeCeiling(record, findings)
    })),
    openQuestions: []
  }
}

// ---------------------------------------------------------------------------- CLI

function formatText(report) {
  const lines = [
    `Scope: ${report.scope}`,
    `Records: ${report.summary.records}  errors: ${report.summary.errors}  warnings: ${report.summary.warnings}  info: ${report.summary.info}  verdict: ${report.summary.verdict}`,
    ''
  ]
  for (const severity of ['error', 'warning', 'info']) {
    const items = report.findings.filter(
      (finding) => finding.severity === severity
    )
    if (items.length === 0) continue
    lines.push(`${severity.toUpperCase()} (${items.length})`)
    for (const finding of items) {
      lines.push(
        `  ${finding.id} ${finding.target} [${finding.field}] ${finding.category}: ${finding.evidence}`
      )
    }
    lines.push('')
  }
  const grades = {}
  for (const { grade } of report.recordGrades)
    grades[grade] = (grades[grade] ?? 0) + 1
  lines.push(
    `Grade ceilings: ${['A', 'B', 'C', 'D'].map((grade) => `${grade} ${grades[grade] ?? 0}`).join(', ')}`
  )
  return lines.join('\n')
}

function main(argv) {
  const args = argv.slice(2)
  const option = (name) => {
    const index = args.indexOf(name)
    return index >= 0 ? args[index + 1] : undefined
  }
  const valueIndexes = new Set(
    ['--format', '--out']
      .map((name) => args.indexOf(name))
      .filter((index) => index >= 0)
      .map((index) => index + 1)
  )
  const input = args.find(
    (arg, index) => !arg.startsWith('--') && !valueIndexes.has(index)
  )
  const usage =
    'Usage: node skills/composition-checks/scripts/check-records.mjs <input> [--format json|text] [--out <file>] [--no-fail]'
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
    report = checkRecords(loadRecords(input), input)
  } catch (error) {
    console.error(`Cannot check ${input}: ${error.message}`)
    return 2
  }
  const format = option('--format') ?? 'text'
  const output =
    format === 'json' ? JSON.stringify(report, null, 2) : formatText(report)
  if (outPath) writeOut(outPath, `${output}\n`)
  else console.log(output)
  return report.summary.errors > 0 && !args.includes('--no-fail') ? 1 : 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv)
}
