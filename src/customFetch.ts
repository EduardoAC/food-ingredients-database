const API_KEY_PARAM = 'API_KEY'

// Read the key when each request is made, never at build time, so bundles
// never contain it.
function getApiKey(): string {
  return (typeof process !== 'undefined' && process.env.API_KEY) || ''
}

const getUrl = (contextUrl: string): string => {
  const requestUrl = new URL(contextUrl)
  requestUrl.searchParams.append(API_KEY_PARAM, getApiKey())

  return requestUrl.toString()
}

export const customFetch = async <T>(
  url: string,
  options: RequestInit
): Promise<T> => {
  const response = await fetch(getUrl(url), { ...options })
  const data = await response.json()

  return { status: response.status, data, headers: response.headers } as T
}
