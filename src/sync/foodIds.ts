/**
 * Canonical food ids are `<provider>:<externalId>` (for example `fdc:2706337`,
 * `additional-ingredients:ing_apple`).
 *
 * Before v2 the tracked ingredient source stored bare ids (`ing_apple`). Those
 * providers are listed here so stored data and lookups written against the old
 * ids keep working.
 */
const LEGACY_BARE_ID_PROVIDERS = new Set(['additional-ingredients'])

export function toFoodId(provider: string, externalId: string): string {
  return `${provider}:${externalId}`
}

export function isNamespacedFoodId(id: string): boolean {
  return id.includes(':')
}

/**
 * Returns the canonical id for a stored item that may predate namespacing.
 * Ids that are already namespaced are returned unchanged.
 */
export function migrateLegacyFoodId(item: {
  id: string
  provider: string
  externalId?: string
}): string {
  if (isNamespacedFoodId(item.id)) return item.id
  if (!LEGACY_BARE_ID_PROVIDERS.has(item.provider)) return item.id
  return toFoodId(item.provider, item.externalId ?? item.id)
}

/**
 * True when `id` is an old bare id that refers to `item`. Used so that
 * `findFoodById('ing_apple')` still resolves after the move to namespaced ids.
 */
export function matchesLegacyFoodId(
  item: { provider: string; externalId?: string },
  id: string
): boolean {
  return (
    !isNamespacedFoodId(id) &&
    LEGACY_BARE_ID_PROVIDERS.has(item.provider) &&
    item.externalId === id
  )
}
