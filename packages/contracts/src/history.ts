import type { SearchEngineId } from './search.js'
import type { ThemeMode } from './theme.js'
import type { TabId, WorkspaceId } from './workspace.js'

export interface HistoryEntry {
  id: string
  workspaceId: WorkspaceId
  url: string
  title: string
  faviconUrl?: string
  visitCount: number
  lastVisitedAt: number
  firstVisitedAt: number
}

export interface SearchHistoryEntry {
  id: string
  workspaceId: WorkspaceId
  query: string
  engineId?: SearchEngineId
  searchCount: number
  lastSearchedAt: number
  firstSearchedAt: number
}

export type OmniboxSuggestionKind =
  | 'url'
  | 'search'
  | 'search-history'
  | 'history'
  | 'bookmark'
  | 'open-tab'
  | 'remote-search'

export interface OmniboxSuggestion {
  id: string
  kind: OmniboxSuggestionKind
  title: string
  subtitle?: string
  url?: string
  query?: string
  faviconUrl?: string
  tabId?: TabId
  historyEntryId?: string
  searchHistoryEntryId?: string
  badge?: string
}

export interface OmniboxPopupAnchor {
  x: number
  y: number
  width: number
}

export interface OmniboxPopupTheme {
  themeId: string
  themeMode: ThemeMode
  seedColorOverride?: string
}

export interface OmniboxPopupState {
  open: boolean
  query: string
  selectedIndex: number
  suggestions: OmniboxSuggestion[]
  theme?: OmniboxPopupTheme
  workspaceId?: WorkspaceId
}

export interface OmniboxPopupUpdateInput extends OmniboxPopupState {
  anchor?: OmniboxPopupAnchor
}

export type OmniboxPopupAction =
  | { type: 'select'; suggestion: OmniboxSuggestion }
  | { type: 'delete-history'; entryId: string; workspaceId: WorkspaceId }
  | { type: 'history-deleted'; entryId: string }
  | { type: 'delete-search-history'; entryId: string; workspaceId: WorkspaceId }
  | { type: 'search-history-deleted'; entryId: string }
  | { type: 'open-history' }
  | { type: 'close' }
