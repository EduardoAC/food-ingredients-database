import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'
import { loadLocalFoods } from '../../src/local'
import {
  createFdcDataSourceAdapter,
  createJsonShardedDatabaseAdapter,
  FDC_LIST_RESULT_LIMIT,
  FdcOrderingError,
  FdcPagingLimitError,
  runFoodSync
} from '../../src/sync'
import { server } from '../msw/server'

const LIST_URL = 'https://api.nal.usda.gov/fdc/v1/foods/list'
const silentLogger = { log: () => {}, error: () => {} }

function food(fdcId: number) {
  return {
    fdcId,
    description: `Food ${fdcId}`,
    dataType: 'SR Legacy',
    foodNutrients: [
      { number: '208', name: 'Energy', amount: 1, unitName: 'KCAL' }
    ]
  }
}

// Mimics the live API: its default order is not by id (high ids first), and
// it only sorts when asked with sortBy=fdcId.
function useFakeFdcList(ids: number[]) {
  const requests: URL[] = []
  server.use(
    http.get(LIST_URL, ({ request }) => {
      const url = new URL(request.url)
      requests.push(url)
      const sorted =
        url.searchParams.get('sortBy') === 'fdcId' &&
        url.searchParams.get('sortOrder') === 'asc'
      const ordered = sorted
        ? [...ids].sort((a, b) => a - b)
        : [...ids].sort((a, b) => b - a)
      const pageSize = Number(url.searchParams.get('pageSize'))
      const pageNumber = Number(url.searchParams.get('pageNumber'))
      const page = ordered.slice(
        (pageNumber - 1) * pageSize,
        pageNumber * pageSize
      )
      return HttpResponse.json(page.map(food))
    })
  )
  return requests
}

describe('FDC adapter paging', () => {
  test('a multi-page sync imports every food, none skipped', async () => {
    const ids = [900, 120, 455, 37, 2706337, 167512, 5000, 61]
    const requests = useFakeFdcList(ids)
    const baseDir = await mkdtemp(path.join(tmpdir(), 'food-fdc-'))

    const result = await runFoodSync(
      {
        dataSource: createFdcDataSourceAdapter(),
        database: createJsonShardedDatabaseAdapter({ baseDir })
      },
      { pageSize: 3, logger: silentLogger }
    )

    const stored = await loadLocalFoods({ baseDir })
    expect(
      stored.map((item) => Number(item.externalId)).sort((a, b) => a - b)
    ).toEqual([...ids].sort((a, b) => a - b))
    expect(result.lastExternalId).toBe('2706337')
    expect(result.totalImported).toBe(ids.length)
    const state = await createJsonShardedDatabaseAdapter({
      baseDir
    }).readSyncState('fdc')
    expect(state?.totalImported).toBe(ids.length)
    expect(requests.map((url) => url.searchParams.get('pageNumber'))).toEqual([
      '1',
      '2',
      '3'
    ])
  })

  test('requests the reference data types by default, or the ones given', async () => {
    const requests = useFakeFdcList([1])

    await createFdcDataSourceAdapter().fetchBatch({ pageSize: 5 })
    await createFdcDataSourceAdapter({ dataTypes: ['Branded'] }).fetchBatch({
      pageSize: 5
    })

    expect(requests[0].searchParams.getAll('dataType')).toEqual([
      'Foundation',
      'SR Legacy',
      'Survey (FNDDS)'
    ])
    expect(requests[1].searchParams.getAll('dataType')).toEqual(['Branded'])
  })

  test('a repeat run only adds foods above the stored watermark', async () => {
    useFakeFdcList([10, 30, 20, 40])

    const batch = await createFdcDataSourceAdapter().fetchBatch({
      pageSize: 10,
      lastExternalId: '20'
    })

    expect(batch.foods.map((item) => item.externalId)).toEqual(['30', '40'])
    expect(batch.lastExternalId).toBe('40')
  })

  test('stops instead of skipping when a page is not in id order', async () => {
    server.use(http.get(LIST_URL, () => HttpResponse.json([food(9), food(3)])))

    await expect(
      createFdcDataSourceAdapter().fetchBatch({ pageSize: 2 })
    ).rejects.toBeInstanceOf(FdcOrderingError)
  })

  test('fails clearly instead of requesting past the API result limit', async () => {
    const pageSize = 200
    const firstPageOverLimit = FDC_LIST_RESULT_LIMIT / pageSize + 1

    // No handler is needed: the adapter must not send this request at all
    // (MSW is set to error on unhandled requests).
    await expect(
      createFdcDataSourceAdapter({ dataTypes: ['Branded'] }).fetchBatch({
        pageSize,
        cursor: { page: firstPageOverLimit },
        lastExternalId: '1965609'
      })
    ).rejects.toThrow(FdcPagingLimitError)
  })
})

describe('FDC adapter nutrient mapping', () => {
  test('keeps a missing amount as null instead of a measured-looking zero', async () => {
    server.use(
      http.get(LIST_URL, () =>
        HttpResponse.json([
          {
            fdcId: 11,
            description: 'Food 11',
            dataType: 'Foundation',
            foodNutrients: [
              { number: '208', name: 'Energy', amount: 0, unitName: 'KCAL' },
              { number: '203', name: 'Protein', unitName: 'G' }
            ]
          }
        ])
      )
    )

    const batch = await createFdcDataSourceAdapter().fetchBatch({
      pageSize: 10
    })
    const nutrients = batch.foods[0].nutrients

    expect(nutrients.find((n) => n.number === '208')?.value).toBe(0)
    expect(nutrients.find((n) => n.number === '203')?.value).toBeNull()
  })
})
