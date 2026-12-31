import { createFdcDataSourceAdapter, type FdcDataType } from '../sync'
import type { FoodProvider } from './types'

export interface FdcProviderOptions {
  pageLimit?: number
  dataTypes?: readonly FdcDataType[]
}

export const fdcProvider: FoodProvider<FdcProviderOptions> = {
  id: 'fdc',
  label: 'USDA FoodData Central',
  description:
    'US Department of Agriculture FoodData Central. Requires an API key in FDC_API_KEY (or the older API_KEY), from the environment or .env.',
  createAdapter(options) {
    return createFdcDataSourceAdapter({
      pageLimit: options?.pageLimit,
      dataTypes: options?.dataTypes
    })
  }
}
