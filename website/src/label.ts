// The per-100 g label: the one bold element of the site. It reads like a food label,
// then adds what a printed label leaves out: where each value came from, and which
// values nobody measured (shown as "not measured", never as 0).
import {
  CORE,
  CORE_NUMBERS,
  dateLine,
  escapeHtml,
  formatAmount,
  humanise,
  nutrient,
  sourceName,
  tagsOf,
  unit,
  type Food,
  type Nutrient
} from './data'

function amountCell(n: Nutrient | undefined): string {
  if (!n || n.amount === null)
    return '<span class="not-measured">not measured</span>'
  return `<span class="amount">${formatAmount(n.amount)}<span class="unit"> ${unit(n)}</span></span>`
}

function coreRows(food: Food): string {
  return CORE.map((row) => {
    const n = nutrient(food, row.number)
    const classes = [
      'label-row',
      'sub' in row && row.sub ? 'is-sub' : '',
      row.number === '208' ? 'is-energy' : ''
    ]
      .filter(Boolean)
      .join(' ')
    const name =
      'sub' in row && row.sub
        ? `of which ${row.label.toLowerCase()}`
        : row.label
    return `<div class="${classes}"><dt>${name}</dt><dd>${amountCell(n)}</dd></div>`
  }).join('')
}

function moreRows(food: Food): string {
  const rest = food.foodNutrients
    .filter((n) => !CORE_NUMBERS.has(n.number))
    .sort((a, b) => Number(a.number) - Number(b.number))
  if (rest.length === 0)
    return `<p class="label-gap"><span class="not-measured">Vitamins and minerals are not measured for this record yet.</span> It has the core 8 only.</p>`
  const rows = rest
    .map(
      (n) =>
        `<div class="label-row is-small"><dt>${escapeHtml(n.name)}</dt><dd>${amountCell(n)}</dd></div>`
    )
    .join('')
  return `<details class="label-more"><summary>${rest.length} more nutrients</summary><dl>${rows}</dl></details>`
}

export function renderLabel(target: HTMLElement, food: Food): void {
  const tags = tagsOf(food)
    .map(
      (tag) =>
        `<li><span class="tag-kind">${humanise(tag.kind)}</span> ${escapeHtml(humanise(tag.value))}</li>`
    )
    .join('')
  // Records imported before missing values were kept as null stored them as 0
  // (known issue 6), so their zeros can't be read as measured.
  const zeroNote =
    food.provider === 'fdc' && food.foodNutrients.some((n) => n.amount === 0)
      ? '<p class="label-gap">This record was imported before unknown values were kept empty, so some of its zeros may mean not measured.</p>'
      : ''
  target.innerHTML = `
  <h2 class="label-title">${escapeHtml(food.description)}</h2>
  <p class="label-basis">Amount per 100 g</p>
  <dl class="label-core">${coreRows(food)}</dl>
  ${moreRows(food)}
  ${zeroNote}
  <div class="label-source">
    <p class="label-id"><code>${escapeHtml(food.id)}</code></p>
    <p>${escapeHtml(sourceName(food))}</p>
    ${food.provenance ? `<p>${escapeHtml(food.provenance)}</p>` : ''}
    <p>${escapeHtml(dateLine(food))}</p>
    ${tags ? `<ul class="label-tags" aria-label="Tags">${tags}</ul>` : ''}
  </div>`
  target.setAttribute('aria-label', `Nutrition per 100 g: ${food.description}`)
  target.classList.remove('is-changing')
  // Restart the short change cue; CSS drops it for reduced motion.
  void target.offsetWidth
  target.classList.add('is-changing')
}
