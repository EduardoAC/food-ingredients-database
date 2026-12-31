import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { customFetch } from '../../src/customFetch'
import { createFdcDataSourceAdapter } from '../../src/sync'
import { loadEnvFile } from '../../src/env'
import { server } from '../msw/server'

const LIST_URL = 'https://api.nal.usda.gov/fdc/v1/foods/list'
const ORIGINAL_ENV = {
  API_KEY: process.env.API_KEY,
  FDC_API_KEY: process.env.FDC_API_KEY
}

describe('FDC API key handling', () => {
  beforeEach(() => {
    delete process.env.API_KEY
    delete process.env.FDC_API_KEY
  })

  afterEach(() => {
    for (const [name, value] of Object.entries(ORIGINAL_ENV)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })

  test('sends the key per request as a header, never in the URL or logs', async () => {
    const seen: { key: string | null; url: string }[] = []
    server.use(
      http.get(LIST_URL, ({ request }) => {
        seen.push({ key: request.headers.get('x-api-key'), url: request.url })
        return HttpResponse.json([])
      })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    process.env.API_KEY = 'generic-key'
    await customFetch(LIST_URL, { method: 'GET' })
    process.env.FDC_API_KEY = 'fdc-key'
    await customFetch(LIST_URL, { method: 'GET' })

    expect(seen.map(({ key }) => key)).toEqual(['generic-key', 'fdc-key'])
    expect(seen.every(({ url }) => !/key/i.test(url))).toBe(true)
    expect(log).not.toHaveBeenCalled()
  })

  test('the FDC adapter reports a rejected key clearly', async () => {
    server.use(
      http.get(LIST_URL, () =>
        HttpResponse.json(
          {
            error: {
              code: 'API_KEY_INVALID',
              message: 'An invalid api_key was supplied.'
            }
          },
          { status: 403 }
        )
      )
    )
    process.env.API_KEY = 'unrelated-shell-key'

    await expect(
      createFdcDataSourceAdapter().fetchBatch({ pageSize: 5 })
    ).rejects.toThrow(/HTTP 403\) API_KEY_INVALID.*Set FDC_API_KEY/)
  })

  test('loadEnvFile fills unset variables from .env without overriding', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'food-env-'))
    const envPath = path.join(dir, '.env')
    await writeFile(
      envPath,
      '# comment\nAPI_KEY="from-file"\nFOOD_ENV_TEST_OTHER=plain # note\n'
    )

    loadEnvFile(envPath)
    expect(process.env.API_KEY).toBe('from-file')
    expect(process.env.FOOD_ENV_TEST_OTHER).toBe('plain')

    process.env.API_KEY = 'already-set'
    loadEnvFile(envPath)
    expect(process.env.API_KEY).toBe('already-set')

    loadEnvFile(path.join(dir, 'missing.env'))
    delete process.env.FOOD_ENV_TEST_OTHER
  })
})
