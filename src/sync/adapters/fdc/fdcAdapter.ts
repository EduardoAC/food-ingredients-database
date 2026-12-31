import { AbridgedFoodItem, AbridgedFoodNutrient } from '../../../api/model'
import { getFoodsList } from '../../../api/fdc/fdc'
import {
  DataSourceAdapter,
  FoodRecord,
  NutrientRecord,
  SyncBatch,
  SyncRequest
} from '../../ports'

interface FdcAdapterOptions {
  pageLimit?: number
}

const PROVIDER = 'fdc'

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
    value: nutrient.amount ?? 0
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

  constructor(options: FdcAdapterOptions = {}) {
    this.pageLimit = options.pageLimit
  }

  async fetchBatch(request: SyncRequest): Promise<SyncBatch> {
    const pageNumber = request.cursor?.page ?? 1

    if (this.pageLimit && pageNumber > this.pageLimit) {
      return { foods: [], hasMore: false }
    }

    const response = await getFoodsList({
      pageNumber,
      pageSize: request.pageSize
    })

    if (response.status !== 200 || !Array.isArray(response.data)) {
      throw new FdcRequestError(response.status, response.data)
    }

    const items = response.data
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
