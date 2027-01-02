import './common'
import mealsDocument from '../../tests/fixtures/meal-coverage/meals.json'
import {
  allTags,
  escapeHtml,
  findFood,
  foods,
  formatAmount,
  humanise,
  nutrient,
  type Food
} from './data'
import { renderLabel } from './label'

interface Meal {
  id: string
  name: string
  nutrition: Record<string, number>
  ingredients: { ingredientId: string; amountG: number }[]
}

const meals = (mealsDocument as { meals: Meal[] }).meals

const COLUMNS = [
  { number: '208', key: 'kcal', label: 'Energy', unit: 'kcal' },
  { number: '203', key: 'proteinG', label: 'Protein', unit: 'g' },
  { number: '205', key: 'carbsG', label: 'Carbs', unit: 'g' },
  { number: '204', key: 'fatG', label: 'Fat', unit: 'g' }
] as const

function foodLink(food: Food): string {
  return `ingredients.html?food=${encodeURIComponent(food.id)}`
}

function $(id: string): HTMLElement {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing #${id}`)
  return element
}

function options(
  select: HTMLSelectElement,
  items: [string, string][],
  selected: string
) {
  select.innerHTML = items
    .map(
      ([value, label]) =>
        `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`
    )
    .join('')
}

// The hero label, with a picker for any of the foods.
function heroLabel() {
  const select = $('hero-food') as HTMLSelectElement
  const label = $('hero-label')
  const start = 'additional-ingredients:ing_avocado'
  options(
    select,
    foods.map((food) => [food.id, food.description]),
    findFood(start) ? start : foods[0].id
  )
  const show = () => {
    const food = findFood(select.value)
    if (food) renderLabel(label, food)
  }
  select.addEventListener('change', show)
  show()
}

// Use 1: total a recipe from its ingredients, scaled from per 100 g.
function recipeTotals() {
  const select = $('meal-select') as HTMLSelectElement
  const body = $('meal-rows')
  const foot = $('meal-totals')
  options(
    select,
    meals.map((meal) => [meal.id, meal.name]),
    meals[0].id
  )
  const cell = (value: number | null, unitName: string) =>
    value === null
      ? '<td class="num"><span class="not-measured">missing</span></td>'
      : `<td class="num">${formatAmount(value)} <span class="unit">${unitName}</span></td>`

  const show = () => {
    const meal = meals.find((m) => m.id === select.value) ?? meals[0]
    const totals = COLUMNS.map(() => 0 as number | null)
    body.innerHTML = meal.ingredients
      .map(({ ingredientId, amountG }) => {
        const food = findFood(ingredientId)
        const values = COLUMNS.map((column) => {
          const amount = food ? nutrient(food, column.number)?.amount : null
          return amount == null ? null : (amount * amountG) / 100
        })
        values.forEach((value, i) => {
          const total = totals[i]
          totals[i] = value === null || total === null ? null : total + value
        })
        const name = food
          ? `<a href="${foodLink(food)}">${escapeHtml(food.description)}</a>`
          : `<code>${escapeHtml(ingredientId)}</code> (not in the database)`
        return `<tr><th scope="row">${name}</th><td class="num">${amountG} <span class="unit">g</span></td>${values
          .map((value, i) => cell(value, COLUMNS[i].unit))
          .join('')}</tr>`
      })
      .join('')
    foot.innerHTML = `<tr class="is-total"><th scope="row">Total</th><td></td>${totals
      .map((value, i) => cell(value, COLUMNS[i].unit))
      .join('')}</tr>
      <tr class="is-stated"><th scope="row">Stated in the meal</th><td></td>${COLUMNS.map(
        (column) => cell(meal.nutrition[column.key] ?? null, column.unit)
      ).join('')}</tr>`
  }
  select.addEventListener('change', show)
  show()
}

// Use 2: filter by tag.
function tagFilter() {
  const chips = $('tag-chips')
  const results = $('tag-results')
  const code = $('tag-code')
  const tags = allTags().filter((tag) => tag.kind !== 'tag')
  let current =
    tags.find((tag) => tag.raw === 'allergen:nuts')?.raw ?? tags[0]?.raw
  const groups = [
    { kind: 'allergen', label: 'Allergens' },
    { kind: 'category', label: 'Categories' }
  ]
  chips.innerHTML = groups
    .map(({ kind, label }) => {
      const items = tags
        .filter((tag) => tag.kind === kind)
        .map(
          (tag) =>
            `<li><button type="button" class="chip" data-tag="${escapeHtml(tag.raw)}" aria-pressed="false">${escapeHtml(humanise(tag.value))}</button></li>`
        )
        .join('')
      return items
        ? `<div class="chip-group"><p class="chip-label" id="chips-${kind}">${label}</p><ul class="chips" aria-labelledby="chips-${kind}">${items}</ul></div>`
        : ''
    })
    .join('')
  const show = () => {
    for (const button of chips.querySelectorAll<HTMLButtonElement>('button'))
      button.setAttribute(
        'aria-pressed',
        String(button.dataset.tag === current)
      )
    const matches = foods.filter((food) => food.tags?.includes(current))
    code.textContent = `const matches = foods.filter((food) =>\n  food.tags?.includes('${current}')\n)`
    results.innerHTML = matches.length
      ? matches
          .map((food) => {
            const energy = nutrient(food, '208')?.amount
            return `<li><a href="${foodLink(food)}">${escapeHtml(food.description)}</a><span class="result-value">${
              energy == null
                ? 'energy not measured'
                : `${formatAmount(energy)} kcal`
            }</span></li>`
          })
          .join('')
      : '<li>No food has this tag yet.</li>'
    $('tag-count').textContent = `${matches.length} of ${foods.length} foods`
  }
  chips.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
      'button[data-tag]'
    )
    if (!button?.dataset.tag) return
    current = button.dataset.tag
    show()
  })
  show()
}

// Use 3: look a food up by its id and see the record an app gets back.
function lookup() {
  const select = $('lookup-select') as HTMLSelectElement
  const code = $('lookup-code')
  const output = $('lookup-output')
  const start = 'additional-ingredients:ing_salmon'
  options(
    select,
    foods.map((food) => [food.id, food.id]),
    findFood(start) ? start : foods[0].id
  )
  const show = () => {
    const food = findFood(select.value)
    if (!food) return
    code.textContent = `const food = await findFoodById(\n  '${food.id}'\n)`
    const shown = food.foodNutrients.slice(0, 2)
    const record = {
      id: food.id,
      description: food.description,
      provider: food.provider,
      ...(food.provenance ? { provenance: food.provenance } : {}),
      ...(food.tags?.length ? { tags: food.tags } : {}),
      foodNutrients: shown
    }
    const more = food.foodNutrients.length - shown.length
    output.textContent =
      JSON.stringify(record, null, 2) +
      (more > 0 ? `\n// and ${more} more nutrients in foodNutrients` : '')
  }
  select.addEventListener('change', show)
  show()
}

heroLabel()
recipeTotals()
tagFilter()
lookup()
