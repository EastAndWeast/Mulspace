import type { SearchEngineId } from './search.js'

export type MultabSearchEngineId = SearchEngineId
export type MultabViewMode = 'icons' | 'cards'
export type MultabWallpaperAutoRotate = 'off' | 'newtab' | 'hourly' | 'daily'

export type MultabWidgetId = 'groups' | 'recent' | 'notes'
export type MultabWidgetColSpan = 1 | 2 | 3

export interface MultabWidgetLayout {
  colSpan?: MultabWidgetColSpan
  heightPx?: number
}

export type MultabWidgetLayouts = Partial<Record<MultabWidgetId, MultabWidgetLayout>>

export interface MultabTodoCard {
  id: string
  text: string
  done: boolean
  createdAt: number
  updatedAt: number
}

export interface MultabTodoColumn {
  id: string
  title: string
  color?: string
  items: MultabTodoCard[]
  createdAt: number
  updatedAt: number
}

export const HOME_CATEGORY_ID = 'cat_home'

export type MultabRolePackId = 'general' | 'trade' | 'hotel' | 'qa' | 'product'

export interface MultabRolePackInfo {
  id: MultabRolePackId
  name: string
  subtitle: string
  icon: string
  badge: string
  categories: Array<{
    name: string
    icon: string
    sampleTitles: string[]
    itemCount: number
  }>
}

export interface ApplyMultabRolePacksResult {
  state: MultabState
  addedCategories: number
  addedItems: number
  skippedDuplicates: number
}

export interface CustomPackItemSpec {
  title: string
  url: string
  iconUrl?: string
  iconBg?: string
}

export interface CustomPackCategorySpec {
  name: string
  icon?: string
  items: CustomPackItemSpec[]
}

export interface CustomPackManifest {
  format: 'mulspace-pack'
  schemaVersion: 1
  name: string
  subtitle?: string
  author?: string
  version?: string
  updatedAt?: number
  categories: CustomPackCategorySpec[]
}

export interface ExportCustomPackInput {
  name: string
  subtitle?: string
  author?: string
  categoryIds: string[]
}

export interface MultabPackSubscription {
  id: string
  name: string
  subtitle?: string
  author?: string
  version?: string
  url: string
  categoryCount: number
  itemCount: number
  lastSyncedAt: number
  lastError?: string
}

export interface ApplyCustomPackResult {
  state: MultabState
  packName: string
  addedCategories: number
  addedItems: number
  skippedDuplicates: number
  subscription?: MultabPackSubscription
}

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
  bingDefaultVersion?: number
  wallpaperId?: string
  wallpaperAutoRotate?: MultabWallpaperAutoRotate
  wallpaperLastRotatedAt?: number
  wallpaperCustomFile?: string | null
  notes?: string
  todoColumns?: MultabTodoColumn[]
  widgetLayouts?: MultabWidgetLayouts
  appliedRolePacks?: MultabRolePackId[]
  packSubscriptions?: MultabPackSubscription[]
  roleOnboardingDismissed?: boolean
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
  todoColumns?: MultabTodoColumn[]
  widgetLayouts?: MultabWidgetLayouts
  roleOnboardingDismissed?: boolean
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
