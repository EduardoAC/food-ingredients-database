import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { customFetch } from '../../src/customFetch'
import { loadEnvFile } from '../../src/env'
import { server } from '../msw/server'

const LIST_URL = 'https://api.nal.usda.gov/fdc/v1/foods/list'
const ORIGINAL_KEY = process.env.API_KEY

describe('FDC API key handling', () => {
  beforeEach(() => {
    delete process.env.API_KEY
  })

  afterEach(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.API_KEY
    else process.env.API_KEY = ORIGINAL_KEY
  })

  test('reads the key at request time and never logs the request URL', async () => {
    const seenKeys: (string | null)[] = []
    server.use(
      http.get(LIST_URL, ({ request }) => {
        seenKeys.push(new URL(request.url).searchParams.get('API_KEY'))
        return HttpResponse.json([])
      })
    )
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    process.env.API_KEY = 'first-key'
    await customFetch(LIST_URL, { method: 'GET' })
    process.env.API_KEY = 'second-key'
    await customFetch(LIST_URL, { method: 'GET' })

    expect(seenKeys).toEqual(['first-key', 'second-key'])
    expect(log).not.toHaveBeenCalled()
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
