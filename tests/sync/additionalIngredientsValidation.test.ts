import { describe, expect, test } from 'vitest'
import { validateAdditionalIngredientSourceDocument } from '../../src/sync/additionalIngredientsSource'

// Olive oil-like baseline that passes every check.
function ingredient(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ing_test',
    name: 'Test ingredient',
    caloriesPer100g: 884,
    proteinPer100g: 0,
    carbsPer100g: 0,
    fatPer100g: 100,
    fiberPer100g: 0,
    sugarPer100g: 0,
    saturatedFatPer100g: 14,
    sodiumPer100g: 2,
    vitamins: {},
    minerals: {},
    ...overrides
  }
}

function validate(overrides: Record<string, unknown> = {}) {
  return validateAdditionalIngredientSourceDocument({
    ingredients: [ingredient(overrides)]
  })
}

function codes(result: ReturnType<typeof validate>) {
  return result.issues.map((issue) => `${issue.severity}:${issue.code}`)
}

describe('tracked ingredient source validation', () => {
  test('accepts a plausible ingredient with no issues', () => {
    const result = validate()
    expect(result.status).toBe('valid')
    expect(result.issues).toEqual([])
    expect(result.ingredientIndex.has('ing_test')).toBe(true)
  })

  test.each([
    [
      'negative values',
      { proteinPer100g: -1 },
      'ingredient_nutrition_negative'
    ],
    [
      'more than 100 g of a macro',
      { fatPer100g: 120, caloriesPer100g: 900 },
      'ingredient_nutrition_out_of_range'
    ],
    [
      'impossible energy',
      { caloriesPer100g: 1200 },
      'ingredient_nutrition_out_of_range'
    ],
    [
      'macros heavier than the food',
      {
        proteinPer100g: 30,
        carbsPer100g: 40,
        fatPer100g: 40,
        caloriesPer100g: 640,
        saturatedFatPer100g: 5
      },
      'ingredient_macros_exceed_mass'
    ],
    [
      'sugar above carbs',
      { carbsPer100g: 2, sugarPer100g: 5, caloriesPer100g: 892 },
      'ingredient_sugar_exceeds_carbs'
    ],
    [
      'saturated fat above fat',
      { saturatedFatPer100g: 101 },
      'ingredient_saturated_fat_exceeds_fat'
    ],
    [
      'energy far from the macros',
      { caloriesPer100g: 400 },
      'ingredient_energy_mismatch'
    ],
    [
      'micronutrients the importer would drop',
      { vitamins: { c: 10 } },
      'ingredient_micronutrients_unsupported'
    ]
  ])('rejects %s', (_label, overrides, code) => {
    const result = validate(overrides)
    expect(result.status).toBe('invalid')
    expect(codes(result)).toContain(`error:${code}`)
    expect(result.ingredientIndex.has('ing_test')).toBe(false)
  })

  test('warns but accepts energy that is somewhat off the macros', () => {
    const result = validate({ caloriesPer100g: 760 })
    expect(result.status).toBe('valid')
    expect(codes(result)).toEqual(['warning:ingredient_energy_mismatch'])
    expect(result.ingredientIndex.has('ing_test')).toBe(true)
  })

  test('counts fibre at 2 kcal/g so high-fibre vegetables are not flagged', () => {
    // Brussels sprouts: 43 kcal stated; plain 4/4/9 gives 52, fibre-adjusted gives ~44.
    const result = validate({
      caloriesPer100g: 43,
      proteinPer100g: 3.4,
      carbsPer100g: 9,
      fatPer100g: 0.3,
      fiberPer100g: 3.8,
      sugarPer100g: 2.2,
      saturatedFatPer100g: 0.1,
      sodiumPer100g: 25
    })
    expect(result.issues).toEqual([])
  })

  test('warns when the name is missing', () => {
    const result = validate({ name: '' })
    expect(result.status).toBe('valid')
    expect(codes(result)).toEqual(['warning:ingredient_name_missing'])
  })
})
