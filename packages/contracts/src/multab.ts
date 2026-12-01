import type { SearchEngineId } from './search.js'

export type MultabSearchEngineId = SearchEngineId
export type MultabViewMode = 'icons' | 'cards'
export type MultabWallpaperAutoRotate = 'off' | 'newtab' | 'hourly' | 'daily'

export interface WallpaperPresetInfo {
  id: string
  name: string
  source: 'builtin' | 'bing' | 'custom'
  imageUrl?: string
  cssBackground?: string
  credit?: string
}

export interface MultabWallpaperGallery {
  bingWallpapers: WallpaperPresetInfo[]
  customWallpaperDataUrl: string | null
}

export interface MultabCategory {
  id: string
  name: string
  icon: string
  order: number
  createdAt: number
  updatedAt: number
  deletedAt?: number
}

export interface MultabItem {
  id: string
  categoryId: string
  title: string
  url: string
  iconUrl?: string
  iconBg?: string
  pinned?: boolean
  pinnedOrder?: number
  order: number
  createdAt: number
  updatedAt: number
  deletedAt?: number
}

export interface MultabSyncVaultRecord {
  vaultId: string
  vaultKey: string
  revision: number
  pairedAt: number
}

export interface MultabState {
  schemaVersion: 1
  searchEngine: MultabSearchEngineId
  viewMode?: MultabViewMode
  widgetsHidden?: boolean
  wallpaperEnabled?: boolean
  bingWallpaperEnabled?: boolean
  wallpaperId?: string
  wallpaperAutoRotate?: MultabWallpaperAutoRotate
  wallpaperLastRotatedAt?: number
  wallpaperCustomFile?: string | null
  notes?: string
  syncRelayUrl?: string
  lastSyncedAt?: number
  syncVault?: MultabSyncVaultRecord | null
  syncPaired?: boolean
  syncPairedAt?: number
  syncVaultHint?: string
  categories: MultabCategory[]
  items: MultabItem[]
}

export interface SaveMultabCategoryInput {
  id?: string
  name: string
  icon?: string
}

export interface SaveMultabItemInput {
  id?: string
  categoryId: string
  title: string
  url: string
  iconUrl?: string
  iconBg?: string
  pinned?: boolean
}

export interface MultabPrefsPatch {
  searchEngine?: MultabSearchEngineId
  viewMode?: MultabViewMode
  widgetsHidden?: boolean
  wallpaperEnabled?: boolean
  bingWallpaperEnabled?: boolean
  wallpaperId?: string
  wallpaperAutoRotate?: MultabWallpaperAutoRotate
  wallpaperLastRotatedAt?: number
  wallpaperCustomFile?: string | null
  notes?: string
  syncRelayUrl?: string
}

export interface MultabSiteMetadata {
  url: string
  title?: string
  iconUrl?: string
}

export interface MultabSyncPushResult {
  code: string
  slotId: string
  pairingToken: string
  expiresAt: number
  categoryCount: number
  itemCount: number
}

export interface MultabSyncPullResult {
  addedCategories: number
  updatedCategories: number
  addedItems: number
  updatedItems: number
  paired?: boolean
  state: MultabState
}

export interface MultabVaultSyncResult {
  synced: boolean
  pushed: boolean
  addedCategories: number
  updatedCategories: number
  addedItems: number
  updatedItems: number
  state: MultabState
}

export interface MultabImportResult {
  addedCategories: number
  addedItems: number
  state: MultabState
}
