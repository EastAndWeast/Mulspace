import { NEW_TAB_URL, type HistoryEntry, type MultabItem, type SearchHistoryEntry, type Tab } from '@wb/contracts'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  extractSearchQueryFromInput,
  extractSearchQueryFromUrl,
  HistoryService,
  isRecordableHistoryUrl,
  normalizeHistoryUrl,
  sanitizeSearchQuery,
} from '../history-service.js'
import {
  buildLocalOmniboxSuggestions,
  isEligibleForRemoteSuggest,
  parseRemoteSuggestions,
  queryOmniboxSuggestions,
} from '../omnibox-service.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('HistoryService URL helpers', () => {
  it('filters out internal/non-HTTP URLs and strips empty hashes', () => {
    expect(isRecordableHistoryUrl('https://github.com/EastAndWeast/Mulspace')).toBe(true)
    expect(isRecordableHistoryUrl('http://localhost:3000/app')).toBe(true)
    expect(isRecordableHistoryUrl('wb://newtab')).toBe(false)
    expect(isRecordableHistoryUrl('http://mulspace.internal/proceed-unsafe?token=1')).toBe(false)
    expect(isRecordableHistoryUrl('data:text/html,hello')).toBe(false)
    expect(isRecordableHistoryUrl('file:///Users/test/a.html')).toBe(false)

    expect(normalizeHistoryUrl('https://example.com/page#')).toBe('https://example.com/page')
    expect(normalizeHistoryUrl('https://example.com/page#section')).toBe(
      'https://example.com/page#section',
    )
  })
})

describe('HistoryService persistence and isolation', () => {
  it('records visits, deduplicates rapid events within 2s, updates metadata, and persists across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-history-test-'))
    tempDirs.push(dir)

    const service1 = new HistoryService(dir, 5)
    const first = await service1.recordVisit('ws_1', {
      url: 'https://github.com/EastAndWeast/Mulspace',
      title: 'https://github.com/EastAndWeast/Mulspace',
      visitedAt: 10_000,
    })
    expect(first).not.toBeNull()
    expect(first!.visitCount).toBe(1)

    // Within 2s window: same visit does not increment visitCount
    const rapid = await service1.recordVisit('ws_1', {
      url: 'https://github.com/EastAndWeast/Mulspace#',
      title: 'Mulspace Repo',
      visitedAt: 11_200,
    })
    expect(rapid!.visitCount).toBe(1)
    expect(rapid!.title).toBe('Mulspace Repo')

    // After 2s window: increments visitCount
    const revisit = await service1.recordVisit('ws_1', {
      url: 'https://github.com/EastAndWeast/Mulspace',
      visitedAt: 15_000,
    })
    expect(revisit!.visitCount).toBe(2)

    await service1.updateMetadata('ws_1', 'https://github.com/EastAndWeast/Mulspace', {
      faviconUrl: 'https://github.com/favicon.ico',
    })

    await service1.recordVisit('ws_1', {
      url: 'https://www.baidu.com/s?wd=mulspace',
      title: 'mulspace - 百度搜索',
      visitedAt: 16_000,
    })
    // Workspace 2 stays isolated
    await service1.recordVisit('ws_2', {
      url: 'https://docs.example.com/',
      title: 'Docs',
      visitedAt: 17_000,
    })

    await service1.flushAll()

    const service2 = new HistoryService(dir, 5)
    const ws1All = await service2.list('ws_1')
    expect(ws1All.map((e) => e.url)).toEqual([
      'https://www.baidu.com/s?wd=mulspace',
      'https://github.com/EastAndWeast/Mulspace',
    ])
    expect(ws1All[1]!.faviconUrl).toBe('https://github.com/favicon.ico')
    expect(ws1All[1]!.visitCount).toBe(2)

    // Token search filters by title & url
    const filtered = await service2.list('ws_1', 'mulspace github')
    expect(filtered).toHaveLength(1)
    expect(filtered[0]!.title).toBe('Mulspace Repo')

    // Single delete & workspace clear
    await service2.deleteEntry('ws_1', ws1All[0]!.id)
    expect((await service2.list('ws_1')).map((e) => e.url)).toEqual([
      'https://github.com/EastAndWeast/Mulspace',
    ])

    await service2.clearWorkspace('ws_1')
    expect(await service2.list('ws_1')).toEqual([])
    expect(await service2.list('ws_2')).toHaveLength(1)
  })

  it('evicts oldest entries when exceeding workspace cap', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-history-cap-'))
    tempDirs.push(dir)

    const service = new HistoryService(dir, 3)
    for (let i = 1; i <= 5; i++) {
      await service.recordVisit('ws_cap', {
        url: `https://example.com/${i}`,
        title: `Page ${i}`,
        visitedAt: i * 10_000,
      })
    }

    const list = await service.list('ws_cap')
    expect(list.map((e) => e.url)).toEqual([
      'https://example.com/5',
      'https://example.com/4',
      'https://example.com/3',
    ])
  })

  it('caps URLs at 2048 chars and titles at 512 chars, coalesces same-tab in-page navs, and enforces 0600 mode', async () => {
    const { stat, writeFile } = await import('node:fs/promises')
    const dir = await mkdtemp(join(tmpdir(), 'wb-history-sec-'))
    tempDirs.push(dir)

    const service = new HistoryService(dir, 100)
    const hugeQuery = 'a'.repeat(5000)
    const hugeTitle = 'T'.repeat(900)
    const recorded = await service.recordVisit('ws_sec', {
      url: `https://example.com/start?q=${hugeQuery}`,
      title: hugeTitle,
      tabId: 'tab_1',
      inPage: false,
    })
    expect(recorded).toBeTruthy()
    expect(recorded!.url.length).toBe(2048)
    expect(recorded!.title.length).toBe(512)

    // Same-tab pushState / in-page updates coalesce into one entry rather than creating bloat
    for (let i = 0; i < 10; i++) {
      await service.recordVisit('ws_sec', {
        url: `https://example.com/step-${i}?q=${'b'.repeat(4000)}`,
        title: `Step ${i}`,
        tabId: 'tab_1',
        inPage: true,
      })
    }
    const entries = await service.list('ws_sec')
    expect(entries).toHaveLength(1)
    expect(entries[0]!.url).toContain('https://example.com/step-9')
    expect(entries[0]!.url.length).toBe(2048)

    await service.flushAll()
    const st = await stat(join(dir, 'history-ws_sec.json'))
    expect(st.mode & 0o777).toBe(0o600)

    // Legacy bloated files are truncated on load as well
    const legacyService = new HistoryService(dir, 100)
    await writeFile(
      join(dir, 'history-ws_legacy.json'),
      JSON.stringify({
        schemaVersion: 1,
        workspaceId: 'ws_legacy',
        entries: [
          {
            id: 'old_1',
            workspaceId: 'ws_legacy',
            url: `https://legacy.example.com/?x=${'z'.repeat(10_000)}`,
            title: 'L'.repeat(1000),
            visitCount: 1,
            lastVisitedAt: 1000,
            firstVisitedAt: 1000,
          },
        ],
      }),
      'utf8',
    )
    const sanitized = await legacyService.list('ws_legacy')
    expect(sanitized[0]!.url.length).toBe(2048)
    expect(sanitized[0]!.title.length).toBe(512)
  })
})

describe('omnibox-service recommendations & privacy guards', () => {
  const now = Date.now()
  const sampleHistory: HistoryEntry[] = [
    {
      id: 'h1',
      workspaceId: 'ws_1',
      url: 'https://github.com/EastAndWeast/Mulspace',
      title: 'Mulspace GitHub',
      visitCount: 8,
      lastVisitedAt: now - 5 * 60_000,
      firstVisitedAt: now - 86_400_000,
    },
    {
      id: 'h2',
      workspaceId: 'ws_1',
      url: 'https://news.ycombinator.com/',
      title: 'Hacker News',
      visitCount: 2,
      lastVisitedAt: now - 30 * 60_000,
      firstVisitedAt: now - 30 * 60_000,
    },
  ]

  const sampleBookmarks: MultabItem[] = [
    {
      id: 'b1',
      categoryId: 'cat_1',
      title: 'Mulspace Repo Bookmark',
      url: 'https://github.com/EastAndWeast/Mulspace',
      pinned: true,
      order: 0,
      createdAt: now - 10_000,
      updatedAt: now - 10_000,
    },
    {
      id: 'b2',
      categoryId: 'cat_1',
      title: '百度',
      url: 'https://www.baidu.com/',
      pinned: false,
      order: 1,
      createdAt: now - 20_000,
      updatedAt: now - 20_000,
    },
  ]

  const sampleTabs: Tab[] = [
    {
      id: 'tab_active',
      workspaceId: 'ws_1',
      url: NEW_TAB_URL,
      title: '新标签页',
      state: 'active',
      pinned: false,
      muted: false,
      audible: false,
      canGoBack: false,
      canGoForward: false,
      loading: false,
      aiBusy: false,
      lockedFromDiscard: false,
      lastActiveAt: now,
    },
    {
      id: 'tab_other',
      workspaceId: 'ws_1',
      url: 'https://translate.google.com/',
      title: 'Google 翻译',
      state: 'frozen',
      pinned: false,
      muted: false,
      audible: false,
      canGoBack: false,
      canGoForward: false,
      loading: false,
      aiBusy: false,
      lockedFromDiscard: false,
      lastActiveAt: now - 60_000,
    },
  ]

  it('returns deduplicated recent history + bookmarks for empty query', () => {
    const items = buildLocalOmniboxSuggestions({
      query: '',
      history: sampleHistory,
      bookmarks: sampleBookmarks,
      openTabs: sampleTabs,
      activeTabId: 'tab_active',
    })

    // GitHub entry is in both history and bookmarks -> merged once as bookmark
    expect(items.map((i) => i.url)).toEqual([
      'https://github.com/EastAndWeast/Mulspace',
      'https://news.ycombinator.com/',
      'https://www.baidu.com/',
    ])
    expect(items[0]!.kind).toBe('bookmark')
    expect(items[1]!.kind).toBe('history')
    expect(items[1]!.historyEntryId).toBe('h2')
  })

  it('builds URL primary action, matching open-tab, bookmark, and history suggestions for typed input', () => {
    const urlSuggestions = buildLocalOmniboxSuggestions({
      query: 'github.com',
      history: sampleHistory,
      bookmarks: sampleBookmarks,
      openTabs: sampleTabs,
      activeTabId: 'tab_active',
      searchEngineId: 'baidu',
    })
    expect(urlSuggestions[0]!.kind).toBe('url')
    expect(urlSuggestions[0]!.url).toBe('https://github.com')

    const tabMatchSuggestions = buildLocalOmniboxSuggestions({
      query: '翻译',
      history: sampleHistory,
      bookmarks: sampleBookmarks,
      openTabs: sampleTabs,
      activeTabId: 'tab_active',
      searchEngineId: 'baidu',
    })
    expect(tabMatchSuggestions[0]!.kind).toBe('search')
    expect(tabMatchSuggestions.some((s) => s.kind === 'open-tab' && s.tabId === 'tab_other')).toBe(
      true,
    )
  })

  it('protects private queries and URLs from remote suggestion requests', () => {
    expect(isEligibleForRemoteSuggest('天气预报')).toBe(true)
    expect(isEligibleForRemoteSuggest('https://internal.corp/secret')).toBe(false)
    expect(isEligibleForRemoteSuggest('localhost:8080')).toBe(false)
    expect(isEligibleForRemoteSuggest('user@example.com')).toBe(false)
    expect(isEligibleForRemoteSuggest('token=abc123456')).toBe(false)
  })

  it('parses Baidu sugrec and OpenSearch suggestion payloads cleanly', () => {
    expect(
      parseRemoteSuggestions(
        {
          q: '电子',
          g: [{ q: '电子' }, { q: 'Electron 教程' }, { q: 'electron 教程' }, { q: '电子邮件' }],
        },
        '电子',
      ),
    ).toEqual(['Electron 教程', '电子邮件'])

    expect(
      parseRemoteSuggestions(['typescript', ['typescript', 'TypeScript 文档', 'TypeScript playground']], 'typescript'),
    ).toEqual(['TypeScript 文档', 'TypeScript playground'])
  })

  it('merges mocked remote search suggestions with local results without duplicates', async () => {
    const fakeFetch = async () =>
      new Response(JSON.stringify({ g: [{ q: 'Mulspace' }, { q: 'Mulspace 浏览器' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })

    const results = await queryOmniboxSuggestions({
      query: 'Mulspace',
      history: sampleHistory,
      bookmarks: sampleBookmarks,
      openTabs: sampleTabs,
      activeTabId: 'tab_active',
      searchEngineId: 'baidu',
      includeRemote: true,
      fetchFn: fakeFetch,
    })

    expect(results[0]!.kind).toBe('search')
    expect(results.some((r) => r.kind === 'bookmark')).toBe(true)
    expect(results.some((r) => r.kind === 'remote-search' && r.query === 'Mulspace 浏览器')).toBe(
      true,
    )
    // Exact duplicate of the typed query should be excluded
    expect(results.filter((r) => r.kind === 'remote-search' && r.query === 'Mulspace')).toHaveLength(
      0,
    )
  })

  it('extracts and persists workspace-isolated local search history with 0o600 permissions', async () => {
    expect(sanitizeSearchQuery('  electron\u0000  updater  ')).toBe('electron updater')
    expect(sanitizeSearchQuery('token=secret_value')).toBeNull()
    expect(extractSearchQueryFromUrl('https://www.baidu.com/s?wd=Mulspace%20%E6%B5%8F%E8%A7%88%E5%99%A8')).toEqual({
      query: 'Mulspace 浏览器',
      engineId: 'baidu',
    })
    expect(extractSearchQueryFromUrl('https://www.google.com/search?q=playwright+cdp')).toEqual({
      query: 'playwright cdp',
      engineId: 'google',
    })
    expect(extractSearchQueryFromUrl('https://github.com/EastAndWeast/Mulspace')).toBeNull()
    expect(extractSearchQueryFromInput('本地搜索 测试', 'baidu')).toEqual({
      query: '本地搜索 测试',
      engineId: 'baidu',
    })
    expect(extractSearchQueryFromInput('https://example.com/about', 'baidu')).toBeNull()

    const dir = await mkdtemp(join(tmpdir(), 'wb-search-history-test-'))
    tempDirs.push(dir)

    const s1 = new HistoryService(dir, 50, 10)
    const r1 = await s1.recordSearch('ws_1', {
      query: 'Mulspace 更新',
      engineId: 'baidu',
      searchedAt: 10_000,
    })
    expect(r1?.searchCount).toBe(1)

    // Case-insensitive deduplication within 2s does not bump count
    const r2 = await s1.recordSearch('ws_1', {
      query: 'mulspace 更新',
      engineId: 'bing',
      searchedAt: 11_000,
    })
    expect(r2?.searchCount).toBe(1)
    expect(r2?.engineId).toBe('bing')

    // Re-searching after 2s increments count and updates timestamp
    const r3 = await s1.recordSearch('ws_1', {
      query: 'Mulspace 更新',
      engineId: 'baidu',
      searchedAt: 15_000,
    })
    expect(r3?.searchCount).toBe(2)

    await s1.recordSearch('ws_1', {
      query: 'TypeScript 教程',
      engineId: 'google',
      searchedAt: 16_000,
    })
    await s1.recordSearch('ws_2', {
      query: 'ws2 secret query',
      engineId: 'baidu',
      searchedAt: 17_000,
    })
    await s1.flushAll()

    const fileStat = await stat(join(dir, 'history-ws_1.json'))
    expect(fileStat.mode & 0o777).toBe(0o600)

    const s2 = new HistoryService(dir, 50, 10)
    const ws1Searches = await s2.listSearchHistory('ws_1')
    expect(ws1Searches.map((e) => e.query)).toEqual(['TypeScript 教程', 'Mulspace 更新'])
    expect(ws1Searches[1]?.searchCount).toBe(2)
    expect((await s2.listSearchHistory('ws_1', 'mulspace')).map((e) => e.query)).toEqual([
      'Mulspace 更新',
    ])
    expect((await s2.listSearchHistory('ws_2')).map((e) => e.query)).toEqual(['ws2 secret query'])

    await s2.deleteSearchEntry('ws_1', ws1Searches[0]!.id)
    expect((await s2.listSearchHistory('ws_1')).map((e) => e.query)).toEqual(['Mulspace 更新'])

    // clearSearchHistory removes only search history and preserves URL history
    await s2.recordVisit('ws_1', { url: 'https://example.com', visitedAt: 20_000 })
    await s2.clearSearchHistory('ws_1')
    expect(await s2.listSearchHistory('ws_1')).toEqual([])
    expect((await s2.list('ws_1')).map((e) => e.url)).toEqual(['https://example.com/'])

    // clearWorkspace wipes both
    await s2.recordSearch('ws_1', { query: 'after clear', searchedAt: 21_000 })
    await s2.clearWorkspace('ws_1')
    expect(await s2.listSearchHistory('ws_1')).toEqual([])
    expect(await s2.list('ws_1')).toEqual([])
  })

  it('surfaces search-history suggestions in omnibox on empty and prefix queries without remote duplicates', async () => {
    const now = Date.now()
    const searchHistory: SearchHistoryEntry[] = [
      {
        id: 'sh1',
        workspaceId: 'ws_1',
        query: 'Mulspace 下载',
        engineId: 'baidu',
        searchCount: 3,
        lastSearchedAt: now - 10_000,
        firstSearchedAt: now - 100_000,
      },
      {
        id: 'sh2',
        workspaceId: 'ws_1',
        query: 'TypeScript 配置',
        engineId: 'google',
        searchCount: 1,
        lastSearchedAt: now - 20_000,
        firstSearchedAt: now - 20_000,
      },
    ]

    const emptyResults = buildLocalOmniboxSuggestions({
      query: '',
      history: sampleHistory,
      searchHistory,
      bookmarks: sampleBookmarks,
      openTabs: sampleTabs,
      activeTabId: 'tab_active',
    })
    expect(emptyResults[0]).toMatchObject({
      kind: 'search-history',
      title: 'Mulspace 下载',
      searchHistoryEntryId: 'sh1',
      badge: '搜索记录',
    })
    expect(emptyResults[1]).toMatchObject({
      kind: 'search-history',
      title: 'TypeScript 配置',
      searchHistoryEntryId: 'sh2',
    })

    const fakeFetch = async () =>
      new Response(JSON.stringify({ g: [{ q: 'Mulspace 下载' }, { q: 'Mulspace 插件' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })

    const merged = await queryOmniboxSuggestions({
      query: 'Mulspace',
      history: sampleHistory,
      searchHistory,
      bookmarks: sampleBookmarks,
      openTabs: sampleTabs,
      activeTabId: 'tab_active',
      searchEngineId: 'baidu',
      includeRemote: true,
      fetchFn: fakeFetch,
    })

    expect(merged.some((s) => s.kind === 'search-history' && s.query === 'Mulspace 下载')).toBe(true)
    expect(merged.some((s) => s.kind === 'remote-search' && s.query === 'Mulspace 插件')).toBe(true)
    // Duplicate remote suggestion matching local search history should be deduplicated
    expect(merged.filter((s) => s.query === 'Mulspace 下载')).toHaveLength(1)
  })
})
