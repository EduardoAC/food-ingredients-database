import {
  AbridgedFoodItem,
  AbridgedFoodNutrient,
  GetFoodsListDataTypeItem
} from '../../../api/model'
import { getFoodsList } from '../../../api/fdc/fdc'
import {
  DataSourceAdapter,
  FoodRecord,
  NutrientRecord,
  SyncBatch,
  SyncRequest
} from '../../ports'

export type FdcDataType = GetFoodsListDataTypeItem

export interface FdcAdapterOptions {
  pageLimit?: number
  /**
   * FDC data types to sync. Defaults to the reference data types
   * (Foundation, SR Legacy, Survey (FNDDS)), about 14k foods. Branded has far
   * more foods than the list endpoint can return (see FDC_LIST_RESULT_LIMIT).
   */
  dataTypes?: readonly FdcDataType[]
}

const PROVIDER = 'fdc'

export const DEFAULT_FDC_DATA_TYPES: readonly FdcDataType[] = Object.freeze([
  'Foundation',
  'SR Legacy',
  'Survey (FNDDS)'
])

/**
 * `/foods/list` rejects requests where pageSize * pageNumber exceeds this
 * (HTTP 400 "exceeded upper search results limit"), so a single listing can
 * never reach more than the first 100,000 foods in id order.
 */
export const FDC_LIST_RESULT_LIMIT = 100_000

export class FdcPagingLimitError extends Error {
  constructor(dataTypes: readonly string[], lastExternalId?: string) {
    super(
      `FDC /foods/list returns at most ${FDC_LIST_RESULT_LIMIT} results per query, and ` +
        `[${dataTypes.join(', ')}] has more. Foods after fdcId ${lastExternalId ?? 'n/a'} ` +
        'were not fetched. Sync fewer data types, or use the FDC bulk downloads for Branded foods.'
    )
    this.name = 'FdcPagingLimitError'
  }
}

export class FdcOrderingError extends Error {
  constructor(pageNumber: number) {
    super(
      `FDC page ${pageNumber} is not sorted by ascending fdcId. The sync watermark ` +
        'relies on that order, so stopping instead of skipping foods.'
    )
    this.name = 'FdcOrderingError'
  }
}

export class FdcRequestError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, body: unknown) {
    const error = (body as { error?: { code?: string; message?: string } })
      ?.error
    const detail = error?.code
      ? `${error.code}: ${error.message ?? ''}`.trim()
      : 'response body was not a list of foods'
    const hint =
      error?.code === 'API_KEY_INVALID' || error?.code === 'API_KEY_MISSING'
        ? ' Set FDC_API_KEY (in the environment or .env). An unrelated API_KEY exported in your shell is used otherwise.'
        : ''
    super(`FDC request failed (HTTP ${status}) ${detail}.${hint}`)
    this.name = 'FdcRequestError'
    this.status = status
    this.code = error?.code
  }
}

function mapNutrient(nutrient: AbridgedFoodNutrient): NutrientRecord {
  const nutrientNumber = nutrient.number
  return {
    id: nutrient.number?.toString() ?? nutrient.name ?? 'unknown',
    number:
      nutrientNumber !== undefined ? nutrientNumber.toString() : undefined,
    name: nutrient.name ?? 'Unknown',
    unitName: nutrient.unitName ?? 'unit',
    value: nutrient.amount ?? null
  }
}

function mapFood(item: AbridgedFoodItem): FoodRecord {
  return {
    id: `${PROVIDER}:${item.fdcId}`,
    externalId: item.fdcId?.toString() ?? '',
    provider: PROVIDER,
    name: item.description ?? 'Unknown food',
    dataType: item.dataType,
    brandOwner: item.brandOwner,
    foodCode: item.foodCode?.toString(),
    publicationDate: item.publicationDate,
    nutrients: (item.foodNutrients ?? []).map(mapNutrient)
  }
}

export class FdcDataSourceAdapter implements DataSourceAdapter {
  readonly provider = PROVIDER
  private readonly pageLimit?: number
  private readonly dataTypes: readonly FdcDataType[]

  constructor(options: FdcAdapterOptions = {}) {
    this.pageLimit = options.pageLimit
    this.dataTypes =
      options.dataTypes && options.dataTypes.length > 0
        ? [...options.dataTypes]
        : DEFAULT_FDC_DATA_TYPES
  }

  async fetchBatch(request: SyncRequest): Promise<SyncBatch> {
    const pageNumber = request.cursor?.page ?? 1

    if (this.pageLimit && pageNumber > this.pageLimit) {
      return { foods: [], hasMore: false }
    }

    if (pageNumber * request.pageSize > FDC_LIST_RESULT_LIMIT) {
      throw new FdcPagingLimitError(this.dataTypes, request.lastExternalId)
    }

    // Ascending fdcId order is what makes the lastExternalId watermark safe:
    // without it the API's default order skips every lower id on later pages.
    const response = await getFoodsList({
      pageNumber,
      pageSize: request.pageSize,
      sortBy: 'fdcId',
      sortOrder: 'asc',
      dataType: [...this.dataTypes]
    })

    if (response.status !== 200 || !Array.isArray(response.data)) {
      throw new FdcRequestError(response.status, response.data)
    }

    const items = response.data
    const isAscending = items.every(
      (item, index) =>
        index === 0 || Number(item.fdcId) > Number(items[index - 1].fdcId)
    )
    if (!isAscending) {
      throw new FdcOrderingError(pageNumber)
    }

    const records = items.map(mapFood)

    const lastExternalIdNumeric = request.lastExternalId
      ? Number(request.lastExternalId)
      : 0

    const filtered = records.filter((record) => {
      if (!record.externalId) return false
      const numericId = Number(record.externalId)
      return numericId > lastExternalIdNumeric
    })

    const highestInBatch = filtered.reduce((max, record) => {
      const numericId = Number(record.externalId)
      return Number.isNaN(numericId) ? max : Math.max(max, numericId)
    }, lastExternalIdNumeric)

    const reachedLimit = this.pageLimit ? pageNumber >= this.pageLimit : false

    const hasMore = !reachedLimit && items.length === request.pageSize

    const nextCursor = hasMore ? { page: pageNumber + 1 } : undefined

    return {
      foods: filtered,
      hasMore,
      cursor: nextCursor,
      lastExternalId:
        highestInBatch > lastExternalIdNumeric
          ? String(highestInBatch)
          : request.lastExternalId
    }
  }
}

export function createFdcDataSourceAdapter(
  options: FdcAdapterOptions = {}
): DataSourceAdapter {
  return new FdcDataSourceAdapter(options)
}
