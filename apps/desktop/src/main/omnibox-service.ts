import {
  DEFAULT_SEARCH_ENGINE_ID,
  NEW_TAB_URL,
  SEARCH_ENGINE_OPTIONS,
  type HistoryEntry,
  type MultabItem,
  type OmniboxSuggestion,
  type SearchEngineId,
  type SearchHistoryEntry,
  type Tab,
  type TabId,
} from '@wb/contracts'
import { normalizeHistoryUrl } from './history-service.js'
import {
  isAllowedOmniboxExternalProtocolUrl,
  normalizeNavigationInput,
  parseExternalProtocolUrl,
} from './url-security.js'

const SENSITIVE_QUERY_PATTERN = /\b(?:password|token|secret|key)\s*=/i

export type OmniboxFetchFn = (url: string, init?: RequestInit) => Promise<Response>

export interface BuildLocalOmniboxOptions {
  query: string
  history: HistoryEntry[]
  searchHistory?: SearchHistoryEntry[]
  bookmarks: MultabItem[]
  openTabs: Tab[]
  activeTabId?: TabId | null
  searchEngineId?: SearchEngineId
  limit?: number
}

export interface QueryOmniboxOptions extends BuildLocalOmniboxOptions {
  includeRemote?: boolean
  fetchFn?: OmniboxFetchFn
  remoteTimeoutMs?: number
}

/** Returns true when raw input looks like a navigable URL, host, or local address rather than a search query. */
export function looksLikeNavigationUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) return true
  if (/^localhost(:\d+)?(\/.*)?$/i.test(trimmed)) return true
  if (/^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(trimmed)) return true
  return !trimmed.includes(' ') && trimmed.includes('.')
}

/** Ensures private/sensitive queries and URLs are never sent to remote search suggestion endpoints. */
export function isEligibleForRemoteSuggest(query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed || trimmed.length > 120) return false
  if (looksLikeNavigationUrl(trimmed)) return false
  if (trimmed.includes('@')) return false
  if (SENSITIVE_QUERY_PATTERN.test(trimmed)) return false
  return true
}

/** Extracts normalized remote search suggestions from Baidu sugrec or OpenSearch JSON responses. */
export function parseRemoteSuggestions(
  payload: unknown,
  originalQuery: string,
  limit = 5,
): string[] {
  const candidates: string[] = []
  if (Array.isArray(payload) && Array.isArray(payload[1])) {
    for (const item of payload[1]) {
      if (typeof item === 'string') candidates.push(item)
    }
  } else if (payload && typeof payload === 'object' && Array.isArray((payload as { g?: unknown[] }).g)) {
    for (const entry of (payload as { g: unknown[] }).g) {
      if (entry && typeof entry === 'object' && typeof (entry as { q?: unknown }).q === 'string') {
        candidates.push((entry as { q: string }).q)
      }
    }
  }

  const base = originalQuery.trim().toLowerCase()
  const seen = new Set<string>([base])
  const results: string[] = []
  for (const raw of candidates) {
    const clean = raw.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    results.push(clean)
    if (results.length >= limit) break
  }
  return results
}

function getSearchEngineLabel(engineId: SearchEngineId): string {
  return SEARCH_ENGINE_OPTIONS.find((opt) => opt.id === engineId)?.shortLabel ?? '百度'
}

function buildRemoteSuggestUrl(query: string, engineId: SearchEngineId): string {
  const encoded = encodeURIComponent(query)
  switch (engineId) {
    case 'bing':
    case 'github':
      return `https://api.bing.com/osjson.aspx?query=${encoded}`
    case 'google':
      return `https://suggestqueries.google.com/complete/search?client=firefox&q=${encoded}`
    case 'duckduckgo':
      return `https://duckduckgo.com/ac/?q=${encoded}&type=list`
    case 'baidu':
    case 'sogou':
    case 'so360':
    default:
      return `https://www.baidu.com/sugrec?prod=pc&wd=${encoded}`
  }
}

function normalizeComparableUrl(rawUrl: string): string {
  return normalizeHistoryUrl(rawUrl) ?? rawUrl.trim()
}

function scoreFrecency(entry: Pick<HistoryEntry, 'visitCount' | 'lastVisitedAt'>, now: number): number {
  const ageHours = Math.max(0, (now - entry.lastVisitedAt) / 3_600_000)
  const recencyBoost = 100 / (1 + ageHours / 12)
  const visitBoost = Math.min(80, Math.log2(Math.max(1, entry.visitCount) + 1) * 18)
  return recencyBoost + visitBoost
}

function scoreTextMatch(
  tokens: string[],
  title: string,
  url: string,
): number {
  const lowerTitle = title.toLowerCase()
  const lowerUrl = url.toLowerCase()
  let hostAndPath = lowerUrl
  let hostname = ''
  try {
    const parsed = new URL(url)
    hostname = parsed.hostname.toLowerCase()
    hostAndPath = `${hostname}${parsed.pathname}${parsed.search}`.toLowerCase()
  } catch {
    // Keep raw lowerUrl
  }

  for (const tok of tokens) {
    if (!lowerTitle.includes(tok) && !lowerUrl.includes(tok)) {
      return -1
    }
  }

  const fullQuery = tokens.join(' ')
  let score = 10
  if (hostname.startsWith(fullQuery) || hostAndPath.startsWith(fullQuery)) {
    score += 120
  } else if (hostname.includes(fullQuery)) {
    score += 75
  }
  if (lowerTitle.startsWith(fullQuery)) {
    score += 95
  } else if (lowerTitle.includes(fullQuery)) {
    score += 50
  }
  if (lowerUrl.startsWith(fullQuery)) {
    score += 110
  }
  return score
}

/** Builds instant local omnibox suggestions from open tabs, search history, Multab bookmarks, and workspace history. */
export function buildLocalOmniboxSuggestions(options: BuildLocalOmniboxOptions): OmniboxSuggestion[] {
  const {
    query,
    history,
    searchHistory = [],
    bookmarks,
    openTabs,
    activeTabId,
    searchEngineId = DEFAULT_SEARCH_ENGINE_ID,
    limit = 8,
  } = options

  const trimmed = query.trim()
  const activeBookmarks = bookmarks.filter((item) => !item.deletedAt && Boolean(item.url))
  const bookmarkByUrl = new Map<string, MultabItem>()
  for (const bm of activeBookmarks) {
    bookmarkByUrl.set(normalizeComparableUrl(bm.url), bm)
  }

  const now = Date.now()

  if (!trimmed) {
    const results: OmniboxSuggestion[] = []
    const seenUrls = new Set<string>()
    const seenSearchQueries = new Set<string>()

    const recentSearches = [...searchHistory]
      .sort((a, b) => b.lastSearchedAt - a.lastSearchedAt)
      .slice(0, 3)
    for (const entry of recentSearches) {
      const qKey = entry.query.trim().toLowerCase()
      if (!qKey || seenSearchQueries.has(qKey)) continue
      seenSearchQueries.add(qKey)
      results.push({
        id: `sh:${entry.id}`,
        kind: 'search-history',
        title: entry.query,
        subtitle: '最近搜索',
        query: entry.query,
        searchHistoryEntryId: entry.id,
        badge: '搜索记录',
      })
      if (results.length >= limit) return results
    }

    const rankedHistory = [...history].sort((a, b) => scoreFrecency(b, now) - scoreFrecency(a, now))
    for (const entry of rankedHistory) {
      const key = normalizeComparableUrl(entry.url)
      if (seenUrls.has(key)) continue
      seenUrls.add(key)

      const matchedBm = bookmarkByUrl.get(key)
      if (matchedBm) {
        results.push({
          id: `bm:${matchedBm.id}`,
          kind: 'bookmark',
          title: matchedBm.title || entry.title || entry.url,
          subtitle: entry.url,
          url: entry.url,
          faviconUrl: entry.faviconUrl ?? matchedBm.iconUrl,
          badge: '书签',
        })
      } else {
        results.push({
          id: `hist:${entry.id}`,
          kind: 'history',
          title: entry.title || entry.url,
          subtitle: entry.url,
          url: entry.url,
          faviconUrl: entry.faviconUrl,
          historyEntryId: entry.id,
          badge: '历史',
        })
      }
      if (results.length >= limit) return results
    }

    const sortedBookmarks = [...activeBookmarks].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
    for (const bm of sortedBookmarks) {
      const key = normalizeComparableUrl(bm.url)
      if (seenUrls.has(key)) continue
      seenUrls.add(key)
      results.push({
        id: `bm:${bm.id}`,
        kind: 'bookmark',
        title: bm.title || bm.url,
        subtitle: bm.url,
        url: bm.url,
        faviconUrl: bm.iconUrl,
        badge: '书签',
      })
      if (results.length >= limit) break
    }
    return results
  }

  const results: OmniboxSuggestion[] = []
  const seenUrls = new Set<string>()
  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean)

  // Row 0: Primary URL navigation or Search action
  if (looksLikeNavigationUrl(trimmed)) {
    const externalParsed = isAllowedOmniboxExternalProtocolUrl(trimmed)
      ? parseExternalProtocolUrl(trimmed)
      : null
    if (externalParsed) {
      results.push({
        id: 'primary:url',
        kind: 'url',
        title: trimmed,
        subtitle: `打开外部应用 (${externalParsed.scheme}://)`,
        url: externalParsed.url,
        badge: '外部应用',
      })
      seenUrls.add(normalizeComparableUrl(externalParsed.url))
    } else {
      try {
        const resolvedUrl = normalizeNavigationInput(trimmed, searchEngineId)
        results.push({
          id: 'primary:url',
          kind: 'url',
          title: trimmed,
          subtitle: resolvedUrl,
          url: resolvedUrl,
          badge: '前往网址',
        })
        seenUrls.add(normalizeComparableUrl(resolvedUrl))
      } catch {
        results.push({
          id: 'primary:search',
          kind: 'search',
          title: trimmed,
          subtitle: `使用 ${getSearchEngineLabel(searchEngineId)} 搜索`,
          query: trimmed,
          badge: '搜索',
        })
      }
    }
  } else {
    results.push({
      id: 'primary:search',
      kind: 'search',
      title: trimmed,
      subtitle: `使用 ${getSearchEngineLabel(searchEngineId)} 搜索`,
      query: trimmed,
      badge: '搜索',
    })
  }

  // Matching local search history entries
  const lowerTrimmed = trimmed.toLowerCase()
  const matchingSearches = searchHistory
    .filter((entry) => {
      const lower = entry.query.trim().toLowerCase()
      if (!lower || lower === lowerTrimmed) return false
      return tokens.every((tok) => lower.includes(tok))
    })
    .map((entry) => {
      const lower = entry.query.trim().toLowerCase()
      const ageHours = Math.max(0, (now - entry.lastSearchedAt) / 3_600_000)
      const recencyScore = 60 / (1 + ageHours / 24)
      const countScore = Math.min(40, Math.log2(Math.max(1, entry.searchCount) + 1) * 12)
      const prefixScore = lower.startsWith(lowerTrimmed) ? 100 : 25
      return {
        entry,
        score: prefixScore + recencyScore + countScore,
      }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)

  for (const { entry } of matchingSearches) {
    if (results.length >= limit) return results
    results.push({
      id: `sh:${entry.id}`,
      kind: 'search-history',
      title: entry.query,
      subtitle: '最近搜索',
      query: entry.query,
      searchHistoryEntryId: entry.id,
      badge: '搜索记录',
    })
  }

  // Matching open tabs (excluding current active tab and internal newtab/data URLs)
  const matchingTabs = openTabs
    .filter((tab) => {
      if (tab.id === activeTabId) return false
      if (!tab.url || tab.url === NEW_TAB_URL || tab.url.startsWith('data:')) return false
      return scoreTextMatch(tokens, tab.title || '', tab.url) > 0
    })
    .map((tab) => ({
      tab,
      score: scoreTextMatch(tokens, tab.title || '', tab.url),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)

  for (const { tab } of matchingTabs) {
    const key = normalizeComparableUrl(tab.url)
    seenUrls.add(key)
    results.push({
      id: `tab:${tab.id}`,
      kind: 'open-tab',
      title: tab.title || tab.url,
      subtitle: tab.url,
      url: tab.url,
      faviconUrl: tab.faviconUrl,
      tabId: tab.id,
      badge: '切换标签',
    })
    if (results.length >= limit) return results
  }

  // Rank bookmarks + workspace history together by match relevance & frecency
  interface ScoredCandidate {
    score: number
    key: string
    suggestion: OmniboxSuggestion
  }
  const candidateByUrl = new Map<string, ScoredCandidate>()

  for (const bm of activeBookmarks) {
    const key = normalizeComparableUrl(bm.url)
    if (seenUrls.has(key)) continue
    const matchScore = scoreTextMatch(tokens, bm.title || '', bm.url)
    if (matchScore < 0) continue
    const bonus = bm.pinned ? 20 : 12
    candidateByUrl.set(key, {
      score: matchScore + bonus,
      key,
      suggestion: {
        id: `bm:${bm.id}`,
        kind: 'bookmark',
        title: bm.title || bm.url,
        subtitle: bm.url,
        url: bm.url,
        faviconUrl: bm.iconUrl,
        badge: '书签',
      },
    })
  }

  for (const entry of history) {
    const key = normalizeComparableUrl(entry.url)
    if (seenUrls.has(key)) continue
    const matchScore = scoreTextMatch(tokens, entry.title || '', entry.url)
    if (matchScore < 0) continue
    const totalScore = matchScore + scoreFrecency(entry, now) * 0.4
    const existing = candidateByUrl.get(key)
    if (existing) {
      // Preserve bookmark kind/badge while boosting rank using visit frecency
      existing.score = Math.max(existing.score, totalScore + 8)
      continue
    }
    candidateByUrl.set(key, {
      score: totalScore,
      key,
      suggestion: {
        id: `hist:${entry.id}`,
        kind: 'history',
        title: entry.title || entry.url,
        subtitle: entry.url,
        url: entry.url,
        faviconUrl: entry.faviconUrl,
        historyEntryId: entry.id,
        badge: '历史',
      },
    })
  }

  const ranked = [...candidateByUrl.values()].sort((a, b) => b.score - a.score)
  for (const item of ranked) {
    results.push(item.suggestion)
    if (results.length >= limit) break
  }

  return results
}

/** Fetches remote autocomplete search suggestions respecting privacy guards and timeout limits. */
export async function fetchRemoteSearchSuggestions(
  query: string,
  searchEngineId: SearchEngineId = DEFAULT_SEARCH_ENGINE_ID,
  fetchFn: OmniboxFetchFn = fetch,
  timeoutMs = 1800,
): Promise<string[]> {
  if (!isEligibleForRemoteSuggest(query)) return []
  const trimmed = query.trim()
  const endpoint = buildRemoteSuggestUrl(trimmed, searchEngineId)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(endpoint, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json, text/plain, */*' },
    })
    if (!res.ok) return []
    const payload = (await res.json()) as unknown
    return parseRemoteSuggestions(payload, trimmed, 5)
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

/** Orchestrates local + optional live remote suggestions and returns up to 10 items. */
export async function queryOmniboxSuggestions(
  options: QueryOmniboxOptions,
): Promise<OmniboxSuggestion[]> {
  const { includeRemote = false, fetchFn, remoteTimeoutMs = 1800, ...localOpts } = options
  const searchEngineId = options.searchEngineId ?? DEFAULT_SEARCH_ENGINE_ID
  const trimmed = options.query.trim()

  const localLimit = includeRemote && isEligibleForRemoteSuggest(trimmed) ? 6 : (options.limit ?? 8)
  const local = buildLocalOmniboxSuggestions({
    ...localOpts,
    limit: localLimit,
  })

  if (!includeRemote || !isEligibleForRemoteSuggest(trimmed)) {
    return local
  }

  const remoteQueries = await fetchRemoteSearchSuggestions(
    trimmed,
    searchEngineId,
    fetchFn,
    remoteTimeoutMs,
  )
  if (remoteQueries.length === 0) return local

  const engineLabel = getSearchEngineLabel(searchEngineId)
  const existingQueries = new Set<string>([trimmed.toLowerCase()])
  for (const item of local) {
    if (item.query) existingQueries.add(item.query.toLowerCase())
  }

  const merged = [...local]
  for (let i = 0; i < remoteQueries.length && merged.length < 10; i++) {
    const suggestionQuery = remoteQueries[i]!
    const lower = suggestionQuery.toLowerCase()
    if (existingQueries.has(lower)) continue
    existingQueries.add(lower)
    merged.push({
      id: `remote:${i}:${suggestionQuery}`,
      kind: 'remote-search',
      title: suggestionQuery,
      subtitle: `${engineLabel} 搜索建议`,
      query: suggestionQuery,
      badge: '搜索建议',
    })
  }
  return merged
}
