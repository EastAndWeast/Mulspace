export type SearchEngineId =
  | 'baidu'
  | 'bing'
  | 'google'
  | 'sogou'
  | 'so360'
  | 'duckduckgo'
  | 'github'

export interface SearchEngineOption {
  id: SearchEngineId
  label: string
  shortLabel: string
  searchUrlTemplate: string
}

export const DEFAULT_SEARCH_ENGINE_ID: SearchEngineId = 'baidu'

export const SEARCH_ENGINE_OPTIONS: readonly SearchEngineOption[] = [
  {
    id: 'baidu',
    label: '百度',
    shortLabel: '百度',
    searchUrlTemplate: 'https://www.baidu.com/s?wd=',
  },
  {
    id: 'bing',
    label: '必应 (Bing)',
    shortLabel: '必应',
    searchUrlTemplate: 'https://www.bing.com/search?q=',
  },
  {
    id: 'google',
    label: 'Google',
    shortLabel: 'Google',
    searchUrlTemplate: 'https://www.google.com/search?q=',
  },
  {
    id: 'sogou',
    label: '搜狗搜索',
    shortLabel: '搜狗',
    searchUrlTemplate: 'https://www.sogou.com/web?query=',
  },
  {
    id: 'so360',
    label: '360 搜索',
    shortLabel: '360',
    searchUrlTemplate: 'https://www.so.com/s?q=',
  },
  {
    id: 'duckduckgo',
    label: 'DuckDuckGo',
    shortLabel: 'DuckDuckGo',
    searchUrlTemplate: 'https://duckduckgo.com/?q=',
  },
  {
    id: 'github',
    label: 'GitHub',
    shortLabel: 'GitHub',
    searchUrlTemplate: 'https://github.com/search?q=',
  },
] as const

const ENGINE_BY_ID = new Map<SearchEngineId, SearchEngineOption>(
  SEARCH_ENGINE_OPTIONS.map((opt) => [opt.id, opt]),
)

export function isValidSearchEngineId(id: unknown): id is SearchEngineId {
  return typeof id === 'string' && ENGINE_BY_ID.has(id as SearchEngineId)
}

export function getSearchEngineOption(id?: string): SearchEngineOption {
  if (isValidSearchEngineId(id)) {
    return ENGINE_BY_ID.get(id)!
  }
  return ENGINE_BY_ID.get(DEFAULT_SEARCH_ENGINE_ID)!
}

export function buildSearchQueryUrl(query: string, engineId?: string): string {
  const engine = getSearchEngineOption(engineId)
  return `${engine.searchUrlTemplate}${encodeURIComponent(query)}`
}
