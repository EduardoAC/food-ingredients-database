// The committed database, read at build time from database/fdc/shards. The site never
// writes it, and it can't import the package at runtime (the read helpers use node:fs),
// so this module does the few lookups the pages need over the same records.

export interface Nutrient {
  number: string
  name: string
  amount: number | null
  unitName: string
}

export interface Food {
  id: string
  provider: string
  externalId: string
  description: string
  dataType?: string
  publicationDate?: string
  lastUpdated?: string
  provenance?: string
  tags?: string[]
  foodNutrients: Nutrient[]
}

const shards = import.meta.glob<Food[]>('../../database/fdc/shards/*.json', {
  eager: true,
  import: 'default'
})

export const foods: Food[] = Object.keys(shards)
  .sort()
  .flatMap((key) => shards[key])
  .sort((a, b) => a.description.localeCompare(b.description, 'en'))

const byId = new Map(foods.map((food) => [food.id, food]))

export function findFood(id: string): Food | undefined {
  return byId.get(id) ?? byId.get(`additional-ingredients:${id}`)
}

// The core 8, in the order a food label lists them. `sub` rows are "of which".
export const CORE = [
  { number: '208', label: 'Energy' },
  { number: '204', label: 'Fat' },
  { number: '606', label: 'Saturates', sub: true },
  { number: '205', label: 'Carbohydrate' },
  { number: '269', label: 'Sugars', sub: true },
  { number: '291', label: 'Fibre' },
  { number: '203', label: 'Protein' },
  { number: '307', label: 'Sodium' }
] as const

export const CORE_NUMBERS = new Set<string>(CORE.map((row) => row.number))

const UNITS: Record<string, string> = {
  KCAL: 'kcal',
  KJ: 'kJ',
  G: 'g',
  MG: 'mg',
  UG: 'µg',
  IU: 'IU'
}

export function unit(nutrient: Pick<Nutrient, 'unitName'>): string {
  return UNITS[nutrient.unitName.toUpperCase()] ?? nutrient.unitName
}

export function nutrient(food: Food, number: string): Nutrient | undefined {
  return food.foodNutrients.find((n) => n.number === number)
}

export function formatAmount(amount: number): string {
  const digits = amount >= 100 ? 0 : amount >= 10 ? 1 : amount >= 1 ? 2 : 3
  return amount.toLocaleString('en-GB', { maximumFractionDigits: digits })
}

export function sourceName(food: Food): string {
  if (food.provider === 'fdc')
    return `USDA FoodData Central, ${food.dataType ?? 'unknown data type'}`
  if (food.provider === 'additional-ingredients')
    return 'Tracked ingredient, curated in this repository'
  return food.provider
}

export function dateLine(food: Food): string {
  if (food.provider === 'fdc' && food.publicationDate)
    return `Published by USDA on ${food.publicationDate}`
  const updated = food.lastUpdated?.slice(0, 10) ?? food.publicationDate
  return updated ? `Last updated on ${updated}` : 'No date recorded'
}

export interface Tag {
  raw: string
  kind: string
  value: string
}

export function tagsOf(food: Food): Tag[] {
  return (food.tags ?? []).map((raw) => {
    const [kind, ...rest] = raw.split(':')
    return {
      raw,
      kind: rest.length ? kind : 'tag',
      value: rest.join(':') || kind
    }
  })
}

export function allTags(): Tag[] {
  const seen = new Map<string, Tag>()
  for (const food of foods)
    for (const tag of tagsOf(food)) seen.set(tag.raw, tag)
  return [...seen.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.value.localeCompare(b.value)
  )
}

export function humanise(value: string): string {
  const words = value.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
