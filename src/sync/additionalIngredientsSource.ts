import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toFoodId } from './foodIds'
import type { FoodRecord, NutrientRecord } from './ports'

export const ADDITIONAL_INGREDIENTS_PROVIDER_ID = 'additional-ingredients'

/**
 * Bumped whenever the source-to-record mapping changes (ids, fields), so the
 * content hash changes and the next sync re-imports every ingredient.
 */
export const ADDITIONAL_INGREDIENTS_MAPPING_VERSION = 2

/** Canonical food id for a tracked-source ingredient id (`ing_apple` → `additional-ingredients:ing_apple`). */
export function toAdditionalIngredientFoodId(ingredientId: string) {
  return toFoodId(ADDITIONAL_INGREDIENTS_PROVIDER_ID, ingredientId)
}

const DEFAULT_SOURCE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../database/sources/additional-ingredients.json'
)

export const ADDITIONAL_INGREDIENT_NUTRIENTS = Object.freeze([
  {
    mealField: 'kcal',
    sourceField: 'caloriesPer100g',
    nutrientNumber: '208',
    nutrientName: 'Energy',
    unitName: 'KCAL'
  },
  {
    mealField: 'proteinG',
    sourceField: 'proteinPer100g',
    nutrientNumber: '203',
    nutrientName: 'Protein',
    unitName: 'G'
  },
  {
    mealField: 'carbsG',
    sourceField: 'carbsPer100g',
    nutrientNumber: '205',
    nutrientName: 'Carbohydrate, by difference',
    unitName: 'G'
  },
  {
    mealField: 'fatG',
    sourceField: 'fatPer100g',
    nutrientNumber: '204',
    nutrientName: 'Total lipid (fat)',
    unitName: 'G'
  },
  {
    mealField: 'fiberG',
    sourceField: 'fiberPer100g',
    nutrientNumber: '291',
    nutrientName: 'Fiber, total dietary',
    unitName: 'G'
  },
  {
    mealField: 'sugarG',
    sourceField: 'sugarPer100g',
    nutrientNumber: '269',
    nutrientName: 'Total Sugars',
    unitName: 'G'
  },
  {
    mealField: 'saturatedFatG',
    sourceField: 'saturatedFatPer100g',
    nutrientNumber: '606',
    nutrientName: 'Fatty acids, total saturated',
    unitName: 'G'
  },
  {
    mealField: 'sodiumMg',
    sourceField: 'sodiumPer100g',
    nutrientNumber: '307',
    nutrientName: 'Sodium, Na',
    unitName: 'MG'
  }
] as const)

export const ADDITIONAL_INGREDIENT_NUTRIENT_NUMBER_MAPPING = Object.freeze(
  Object.fromEntries(
    ADDITIONAL_INGREDIENT_NUTRIENTS.map((definition) => [
      definition.mealField,
      definition.nutrientNumber
    ])
  )
)

type AdditionalIngredientNutrientField =
  (typeof ADDITIONAL_INGREDIENT_NUTRIENTS)[number]['sourceField']

type AdditionalIngredientMealField =
  (typeof ADDITIONAL_INGREDIENT_NUTRIENTS)[number]['mealField']

export interface AdditionalIngredientSourceMeta {
  generatedAt?: string
  source?: string
  count?: number
  units?: {
    nutritionBasis?: string
  }
}

export interface AdditionalIngredientRecord {
  id: string
  name?: string
  category?: string
  caloriesPer100g: number
  proteinPer100g: number
  carbsPer100g: number
  fatPer100g: number
  fiberPer100g: number
  sugarPer100g: number
  saturatedFatPer100g: number
  sodiumPer100g: number
  vitamins?: Record<string, unknown>
  minerals?: Record<string, unknown>
  allergens?: string[]
  isCustom?: boolean
  createdAt?: string
  updatedAt?: string
}

export interface AdditionalIngredientSourceDocument {
  meta?: AdditionalIngredientSourceMeta
  ingredients?: AdditionalIngredientRecord[]
}

export interface AdditionalIngredientValidationIssue {
  code: string
  message: string
  /** `error` makes the source invalid and drops the ingredient; `warning` is reported only. */
  severity: 'error' | 'warning'
  ingredientId?: string
  ingredientIndex?: number
  invalidFields?: string[]
}

export interface AdditionalIngredientValidationResult {
  status: 'valid' | 'invalid'
  issues: AdditionalIngredientValidationIssue[]
  ingredientIndex: Map<string, AdditionalIngredientRecord>
  totalIngredientRecords: number
}

export class AdditionalIngredientSourceError extends Error {
  readonly code: string
  readonly sourcePath: string
  readonly issues: AdditionalIngredientValidationIssue[]

  constructor(
    code: string,
    message: string,
    sourcePath: string,
    issues: AdditionalIngredientValidationIssue[] = []
  ) {
    super(message)
    this.name = 'AdditionalIngredientSourceError'
    this.code = code
    this.sourcePath = sourcePath
    this.issues = issues
  }
}

function createIssue(
  code: string,
  message: string,
  extra: Partial<AdditionalIngredientValidationIssue> = {}
): AdditionalIngredientValidationIssue {
  return {
    code,
    message,
    severity: 'error',
    ...extra
  }
}

/** Slack for rounding when comparing a sub-component with its total (g per 100 g). */
const SUB_COMPONENT_TOLERANCE_G = 0.5
const MAX_GRAMS_PER_100G = 100
/** Protein + carbohydrate + fat can't exceed the food's own mass (small slack for rounding). */
const MAX_MACRO_SUM_G = 105
/** Pure fat is ~900 kcal per 100 g; nothing edible is denser. */
const MAX_ENERGY_KCAL = 900
/** Pure salt is ~38,760 mg sodium per 100 g. */
const MAX_SODIUM_MG = 40000
const ENERGY_WARNING = { ratio: 0.15, minKcal: 10 }
const ENERGY_ERROR = { ratio: 0.35, minKcal: 20 }

const MASS_FIELDS = [
  'proteinPer100g',
  'carbsPer100g',
  'fatPer100g',
  'fiberPer100g',
  'sugarPer100g',
  'saturatedFatPer100g'
] as const

function hasEntries(value: unknown) {
  return (
    !!value &&
    typeof value === 'object' &&
    Object.keys(value as Record<string, unknown>).length > 0
  )
}

/**
 * Atwater estimate with fibre at 2 kcal/g. Carbohydrate is assumed to be "by
 * difference" (fibre included), so fibre is taken out of it first.
 */
export function estimateEnergyKcal(ingredient: AdditionalIngredientRecord) {
  const fibre = ingredient.fiberPer100g
  const availableCarbs = Math.max(ingredient.carbsPer100g - fibre, 0)
  return (
    4 * ingredient.proteinPer100g +
    4 * availableCarbs +
    2 * fibre +
    9 * ingredient.fatPer100g
  )
}

function round1(value: number) {
  return Math.round(value * 10) / 10
}

function checkNutritionPlausibility(
  ingredient: AdditionalIngredientRecord,
  index: number
): AdditionalIngredientValidationIssue[] {
  const issues: AdditionalIngredientValidationIssue[] = []
  const ingredientId = ingredient.id
  const at = { ingredientId, ingredientIndex: index }

  const negative = ADDITIONAL_INGREDIENT_NUTRIENTS.map(
    ({ sourceField }) => sourceField
  ).filter((field) => ingredient[field] < 0)
  if (negative.length > 0) {
    issues.push(
      createIssue(
        'ingredient_nutrition_negative',
        `Ingredient "${ingredientId}" has negative values for: ${negative.join(', ')}.`,
        { ...at, invalidFields: negative }
      )
    )
  }

  const outOfRange: string[] = MASS_FIELDS.filter(
    (field) => ingredient[field] > MAX_GRAMS_PER_100G
  )
  if (ingredient.caloriesPer100g > MAX_ENERGY_KCAL) {
    outOfRange.push('caloriesPer100g')
  }
  if (ingredient.sodiumPer100g > MAX_SODIUM_MG) {
    outOfRange.push('sodiumPer100g')
  }
  if (outOfRange.length > 0) {
    issues.push(
      createIssue(
        'ingredient_nutrition_out_of_range',
        `Ingredient "${ingredientId}" has values no food can have per 100 g for: ${outOfRange.join(', ')}.`,
        { ...at, invalidFields: outOfRange }
      )
    )
  }

  const macroSum =
    ingredient.proteinPer100g + ingredient.carbsPer100g + ingredient.fatPer100g
  if (macroSum > MAX_MACRO_SUM_G) {
    issues.push(
      createIssue(
        'ingredient_macros_exceed_mass',
        `Ingredient "${ingredientId}" has protein + carbs + fat of ${round1(macroSum)} g per 100 g.`,
        {
          ...at,
          invalidFields: ['proteinPer100g', 'carbsPer100g', 'fatPer100g']
        }
      )
    )
  }

  if (
    ingredient.sugarPer100g >
    ingredient.carbsPer100g + SUB_COMPONENT_TOLERANCE_G
  ) {
    issues.push(
      createIssue(
        'ingredient_sugar_exceeds_carbs',
        `Ingredient "${ingredientId}" has more sugar (${ingredient.sugarPer100g} g) than carbohydrate (${ingredient.carbsPer100g} g).`,
        { ...at, invalidFields: ['sugarPer100g', 'carbsPer100g'] }
      )
    )
  }

  if (
    ingredient.saturatedFatPer100g >
    ingredient.fatPer100g + SUB_COMPONENT_TOLERANCE_G
  ) {
    issues.push(
      createIssue(
        'ingredient_saturated_fat_exceeds_fat',
        `Ingredient "${ingredientId}" has more saturated fat (${ingredient.saturatedFatPer100g} g) than total fat (${ingredient.fatPer100g} g).`,
        { ...at, invalidFields: ['saturatedFatPer100g', 'fatPer100g'] }
      )
    )
  }

  const estimated = estimateEnergyKcal(ingredient)
  const stated = ingredient.caloriesPer100g
  const delta = Math.abs(estimated - stated)
  const exceeds = (limit: { ratio: number; minKcal: number }) =>
    delta > Math.max(limit.ratio * stated, limit.minKcal)
  if (exceeds(ENERGY_WARNING)) {
    const severity = exceeds(ENERGY_ERROR) ? 'error' : 'warning'
    issues.push(
      createIssue(
        'ingredient_energy_mismatch',
        `Ingredient "${ingredientId}" states ${stated} kcal per 100 g, but its macros give about ${Math.round(estimated)} kcal.`,
        {
          ...at,
          severity,
          invalidFields: ['caloriesPer100g']
        }
      )
    )
  }

  if (hasEntries(ingredient.vitamins) || hasEntries(ingredient.minerals)) {
    issues.push(
      createIssue(
        'ingredient_micronutrients_unsupported',
        `Ingredient "${ingredientId}" has vitamins or minerals, which the importer does not read yet; they would be dropped.`,
        { ...at, invalidFields: ['vitamins', 'minerals'] }
      )
    )
  }

  if (typeof ingredient.name !== 'string' || ingredient.name.trim() === '') {
    issues.push(
      createIssue(
        'ingredient_name_missing',
        `Ingredient "${ingredientId}" has no name; its id is used instead.`,
        { ...at, severity: 'warning' }
      )
    )
  }

  return issues
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function normaliseSourcePath(sourcePath?: string) {
  return sourcePath ? path.resolve(sourcePath) : DEFAULT_SOURCE_PATH
}

function validateIngredientRecord(
  ingredient: unknown,
  ingredientIndex: Map<string, AdditionalIngredientRecord>,
  index: number
) {
  if (
    !ingredient ||
    typeof ingredient !== 'object' ||
    Array.isArray(ingredient)
  ) {
    return [
      createIssue(
        'ingredient_record_invalid',
        'Ingredient entry must be an object.',
        {
          ingredientIndex: index
        }
      )
    ]
  }

  const issues: AdditionalIngredientValidationIssue[] = []
  const typedIngredient = ingredient as Record<string, unknown>
  const ingredientId =
    typeof typedIngredient.id === 'string' ? typedIngredient.id.trim() : ''

  if (!ingredientId) {
    issues.push(
      createIssue('ingredient_id_missing', 'Ingredient id is required.', {
        ingredientIndex: index
      })
    )
    return issues
  }

  if (ingredientIndex.has(ingredientId)) {
    issues.push(
      createIssue(
        'ingredient_id_duplicate',
        `Ingredient id "${ingredientId}" appears more than once in the ingredient source.`,
        {
          ingredientId,
          ingredientIndex: index
        }
      )
    )
    return issues
  }

  const invalidFields = ADDITIONAL_INGREDIENT_NUTRIENTS.map(
    ({ sourceField }) => sourceField
  ).filter((fieldName) => !isFiniteNumber(typedIngredient[fieldName]))

  if (invalidFields.length > 0) {
    issues.push(
      createIssue(
        'ingredient_nutrition_invalid',
        `Ingredient "${ingredientId}" is missing valid per-100g numeric values for: ${invalidFields.join(', ')}.`,
        {
          ingredientId,
          ingredientIndex: index,
          invalidFields: [...invalidFields]
        }
      )
    )
    return issues
  }

  const record: AdditionalIngredientRecord = {
    ...(ingredient as AdditionalIngredientRecord),
    id: ingredientId
  }
  issues.push(...checkNutritionPlausibility(record, index))

  if (!issues.some((issue) => issue.severity === 'error')) {
    ingredientIndex.set(ingredientId, record)
  }

  return issues
}

export function resolveAdditionalIngredientSourcePath(sourcePath?: string) {
  return normaliseSourcePath(sourcePath)
}

export async function readAdditionalIngredientSourceDocument(
  sourcePath?: string
) {
  const resolvedPath = normaliseSourcePath(sourcePath)

  let raw: string
  try {
    raw = await fs.readFile(resolvedPath, 'utf-8')
  } catch (error) {
    throw new AdditionalIngredientSourceError(
      'read_failed',
      `Failed to read ingredient source file at ${resolvedPath}: ${
        (error as Error).message
      }`,
      resolvedPath
    )
  }

  try {
    return {
      sourcePath: resolvedPath,
      document: JSON.parse(raw) as AdditionalIngredientSourceDocument
    }
  } catch (error) {
    throw new AdditionalIngredientSourceError(
      'json_parse_failed',
      `Failed to parse ingredient source JSON at ${resolvedPath}: ${
        (error as Error).message
      }`,
      resolvedPath
    )
  }
}

export function validateAdditionalIngredientSourceDocument(
  document: unknown
): AdditionalIngredientValidationResult {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    return {
      status: 'invalid',
      issues: [
        createIssue(
          'ingredient_source_invalid',
          'Ingredient source must be a JSON object with an "ingredients" array.'
        )
      ],
      ingredientIndex: new Map(),
      totalIngredientRecords: 0
    }
  }

  const typedDocument = document as AdditionalIngredientSourceDocument

  if (!Array.isArray(typedDocument.ingredients)) {
    return {
      status: 'invalid',
      issues: [
        createIssue(
          'ingredient_source_invalid',
          'Ingredient source must contain an "ingredients" array.'
        )
      ],
      ingredientIndex: new Map(),
      totalIngredientRecords: 0
    }
  }

  const ingredientIndex = new Map<string, AdditionalIngredientRecord>()
  const issues = typedDocument.ingredients.flatMap((ingredient, index) =>
    validateIngredientRecord(ingredient, ingredientIndex, index)
  )

  return {
    status: issues.some((issue) => issue.severity === 'error')
      ? 'invalid'
      : 'valid',
    issues,
    ingredientIndex,
    totalIngredientRecords: typedDocument.ingredients.length
  }
}

function createNutrients(
  ingredient: AdditionalIngredientRecord
): NutrientRecord[] {
  return ADDITIONAL_INGREDIENT_NUTRIENTS.map((definition) => ({
    id: definition.nutrientNumber,
    number: definition.nutrientNumber,
    name: definition.nutrientName,
    unitName: definition.unitName,
    value: ingredient[definition.sourceField]
  }))
}

export function createAdditionalIngredientFoodRecord(
  ingredient: AdditionalIngredientRecord,
  meta?: AdditionalIngredientSourceMeta
): FoodRecord {
  const allergens = Array.isArray(ingredient.allergens)
    ? ingredient.allergens.map((allergen) => `allergen:${allergen}`)
    : []
  const tags = [
    ingredient.category ? `category:${ingredient.category}` : null,
    ...allergens
  ].filter((tag): tag is string => Boolean(tag))

  return {
    id: toAdditionalIngredientFoodId(ingredient.id),
    externalId: ingredient.id,
    provider: ADDITIONAL_INGREDIENTS_PROVIDER_ID,
    name:
      typeof ingredient.name === 'string' && ingredient.name.trim().length > 0
        ? ingredient.name.trim()
        : ingredient.id,
    dataType: 'Additional ingredient',
    publicationDate:
      typeof ingredient.updatedAt === 'string'
        ? ingredient.updatedAt.slice(0, 10)
        : undefined,
    lastUpdated:
      typeof ingredient.updatedAt === 'string'
        ? ingredient.updatedAt
        : undefined,
    createdAt:
      typeof ingredient.createdAt === 'string'
        ? ingredient.createdAt
        : undefined,
    isCustom:
      typeof ingredient.isCustom === 'boolean'
        ? ingredient.isCustom
        : undefined,
    provenance: typeof meta?.source === 'string' ? meta.source : undefined,
    nutrients: createNutrients(ingredient),
    tags
  }
}

export function createAdditionalIngredientFoodRecords(
  ingredients: Iterable<AdditionalIngredientRecord>,
  meta?: AdditionalIngredientSourceMeta
) {
  return Array.from(ingredients, (ingredient) =>
    createAdditionalIngredientFoodRecord(ingredient, meta)
  )
}

export function createAdditionalIngredientSourceHash(
  document: AdditionalIngredientSourceDocument
) {
  return createHash('sha256')
    .update(`mapping:${ADDITIONAL_INGREDIENTS_MAPPING_VERSION}\n`)
    .update(JSON.stringify(document))
    .digest('hex')
}

export async function loadValidatedAdditionalIngredientSource(
  options: {
    sourcePath?: string
  } = {}
) {
  const { sourcePath, document } = await readAdditionalIngredientSourceDocument(
    options.sourcePath
  )
  const validation = validateAdditionalIngredientSourceDocument(document)

  if (validation.status !== 'valid') {
    throw new AdditionalIngredientSourceError(
      'invalid_source',
      `Ingredient source at ${sourcePath} is invalid: ${validation.issues
        .filter((issue) => issue.severity === 'error')
        .map((issue) => issue.message)
        .join(' ')}`,
      sourcePath,
      validation.issues
    )
  }

  return {
    sourcePath,
    document,
    validation,
    sourceHash: createAdditionalIngredientSourceHash(document)
  }
}

export function getAdditionalIngredientSourceFieldForMealField(
  mealField: AdditionalIngredientMealField
) {
  const match = ADDITIONAL_INGREDIENT_NUTRIENTS.find(
    (definition) => definition.mealField === mealField
  )
  return match?.sourceField
}

export function getAdditionalIngredientNutrientNumberForMealField(
  mealField: AdditionalIngredientMealField
) {
  return ADDITIONAL_INGREDIENT_NUTRIENT_NUMBER_MAPPING[mealField]
}

export type { AdditionalIngredientMealField, AdditionalIngredientNutrientField }
