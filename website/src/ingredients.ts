import './common'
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

const search = document.getElementById('food-search') as HTMLInputElement
const tagSelect = document.getElementById('food-tag') as HTMLSelectElement
const list = document.getElementById('food-list') as HTMLUListElement
const count = document.getElementById('food-count') as HTMLElement
const label = document.getElementById('food-label') as HTMLElement

const params = new URLSearchParams(location.search)
let selected: Food = findFood(params.get('food') ?? '') ?? foods[0]

tagSelect.innerHTML =
  '<option value="">Any tag</option>' +
  allTags()
    .map(
      (tag) =>
        `<option value="${escapeHtml(tag.raw)}">${humanise(tag.kind)}: ${escapeHtml(humanise(tag.value))}</option>`
    )
    .join('')

function matches(food: Food, query: string, tag: string): boolean {
  if (tag && !food.tags?.includes(tag)) return false
  if (!query) return true
  const haystack = `${food.description} ${food.id} ${(food.tags ?? []).join(' ')}`
  return haystack.toLowerCase().includes(query)
}

function select(food: Food, moveFocus = false) {
  selected = food
  renderLabel(label, food)
  const url = new URL(location.href)
  url.searchParams.set('food', food.id)
  history.replaceState(null, '', url)
  for (const button of list.querySelectorAll<HTMLButtonElement>('button'))
    button.setAttribute('aria-pressed', String(button.dataset.id === food.id))
  if (moveFocus && window.matchMedia('(max-width: 52rem)').matches)
    label.scrollIntoView({ block: 'start' })
}

function renderList() {
  const query = search.value.trim().toLowerCase()
  const shown = foods.filter((food) => matches(food, query, tagSelect.value))
  count.textContent =
    shown.length === foods.length
      ? `${foods.length} foods`
      : `${shown.length} of ${foods.length} foods`
  list.innerHTML = shown.length
    ? shown
        .map((food) => {
          const energy = nutrient(food, '208')?.amount
          return `<li><button type="button" data-id="${escapeHtml(food.id)}" aria-pressed="${food.id === selected.id}"><span class="food-name">${escapeHtml(food.description)}</span><span class="result-value">${
            energy == null ? 'not measured' : `${formatAmount(energy)} kcal`
          }</span></button></li>`
        })
        .join('')
    : '<li class="empty">No food matches. Clear the search or pick another tag.</li>'
}

list.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
    'button[data-id]'
  )
  const food = button?.dataset.id ? findFood(button.dataset.id) : undefined
  if (food) select(food, true)
})
search.addEventListener('input', renderList)
tagSelect.addEventListener('change', renderList)

renderList()
select(selected)
