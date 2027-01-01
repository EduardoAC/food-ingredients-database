export interface NutrientRecord {
  id: string
  number?: string
  name: string
  unitName: string
  /** Amount per 100 g. `null` when the source lists the nutrient without an amount (unknown, not zero). */
  value: number | null
}

export interface FoodRecord {
  id: string
  externalId: string
  provider: string
  name: string
  dataType?: string
  brandOwner?: string
  foodCode?: string
  publicationDate?: string
  lastUpdated?: string
  /** When the provider first created the record (tracked source `createdAt`). */
  createdAt?: string
  /** True for user-defined entries rather than reference foods. */
  isCustom?: boolean
  /** Free-text note on where the values came from (tracked source `meta.source`). */
  provenance?: string
  nutrients: NutrientRecord[]
  tags?: string[]
}

export interface SyncCursor {
  page: number
}

export interface SyncState {
  provider: string
  lastExternalId?: string
  cursor?: SyncCursor
  lastSyncedAt?: string
  totalImported?: number
}

export interface SyncRequest {
  pageSize: number
  cursor?: SyncCursor
  lastExternalId?: string
}

export interface SyncBatch {
  foods: FoodRecord[]
  cursor?: SyncCursor
  hasMore: boolean
  lastExternalId?: string
}

export interface DataSourceAdapter {
  readonly provider: string
  fetchBatch(request: SyncRequest): Promise<SyncBatch>
}

export interface LocalDatabaseAdapter {
  init(): Promise<void>
  upsertFoods(provider: string, foods: FoodRecord[]): Promise<void>
  readSyncState(provider: string): Promise<SyncState | null>
  writeSyncState(state: SyncState): Promise<void>
}

export interface FoodSyncOptions {
  pageSize?: number
  throttleMs?: number
  logger?: Pick<Console, 'log' | 'error'>
}

export interface FoodSyncResult {
  provider: string
  totalImported: number
  lastExternalId?: string
  lastSyncedAt: string
}

export interface FoodSyncDependencies {
  dataSource: DataSourceAdapter
  database: LocalDatabaseAdapter
}
