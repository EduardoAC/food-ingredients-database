// api.data.gov accepts the key as an `X-Api-Key` header. A header keeps the
// key out of URLs, which end up in logs and error messages.
const API_KEY_HEADER = 'X-Api-Key'

/**
 * Returns the FDC key, read when each request is made (never at build time,
 * so bundles never contain it). `FDC_API_KEY` wins; the generic `API_KEY` is
 * still accepted for older setups, but it often clashes with other tools'
 * keys already exported in the shell.
 */
export function getFdcApiKey(): string {
  if (typeof process === 'undefined') return ''
  return process.env.FDC_API_KEY || process.env.API_KEY || ''
}

export const customFetch = async <T>(
  url: string,
  options: RequestInit
): Promise<T> => {
  const headers = new Headers(options.headers)
  const apiKey = getFdcApiKey()
  if (apiKey) headers.set(API_KEY_HEADER, apiKey)

  const response = await fetch(url, { ...options, headers })
  const text = await response.text()
  let data: unknown = text
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    // Non-JSON body (for example an HTML gateway error): keep the raw text.
  }

  return { status: response.status, data, headers: response.headers } as T
}
