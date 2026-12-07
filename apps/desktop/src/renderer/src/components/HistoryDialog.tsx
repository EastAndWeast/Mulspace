import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  getSearchEngineOption,
  type HistoryEntry,
  type SearchHistoryEntry,
  type Workspace,
} from '@wb/contracts'
import { Badge, Button, Dialog, IconButton, Input } from '@wb/ui-kit'
import { Clock, ExternalLink, Globe, Search, Trash2, X } from 'lucide-react'
import { useWorkspaceIconUrl } from '../hooks/useWorkspaceIconUrl.js'

export interface HistoryDialogProps {
  open: boolean
  workspace: Workspace
  onClose: () => void
  onNavigate: (url: string) => void
  onOpenInNewTab: (url: string) => void
  onToast?: (message: string) => void
}

interface HistoryGroup {
  label: string
  items: HistoryEntry[]
}

function getDayBucketLabel(timestamp: number, todayStart: number, yesterdayStart: number): string {
  if (timestamp >= todayStart) return '今天'
  if (timestamp >= yesterdayStart) return '昨天'
  return '更早'
}

function formatVisitTime(timestamp: number, todayStart: number): string {
  const d = new Date(timestamp)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (timestamp >= todayStart) {
    return `${hh}:${mm}`
  }
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}

function HistoryFavicon({
  workspaceId,
  url,
  faviconUrl,
}: {
  workspaceId: string
  url: string
  faviconUrl?: string
}) {
  const [failed, setFailed] = useState(false)
  const resolvedFaviconUrl = useWorkspaceIconUrl(workspaceId, faviconUrl)
  if (resolvedFaviconUrl && !failed) {
    return (
      <img
        className="wb-history-item__favicon"
        src={resolvedFaviconUrl}
        alt=""
        onError={() => setFailed(true)}
      />
    )
  }
  return <Globe size={14} strokeWidth={1.7} aria-label={url} />
}

export function HistoryDialog({
  open,
  workspace,
  onClose,
  onNavigate,
  onOpenInNewTab,
  onToast,
}: HistoryDialogProps) {
  const [activeTab, setActiveTab] = useState<'pages' | 'searches'>('pages')
  const [searchQuery, setSearchQuery] = useState('')
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [searchEntries, setSearchEntries] = useState<SearchHistoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  const loadHistory = useCallback(
    async (query: string) => {
      setLoading(true)
      try {
        const [pageList, searchList] = await Promise.all([
          window.browserApi.listHistory(workspace.id, query, 300),
          window.browserApi.listSearchHistory(workspace.id, query, 200),
        ])
        setEntries(pageList)
        setSearchEntries(searchList)
      } finally {
        setLoading(false)
      }
    },
    [workspace.id],
  )

  useEffect(() => {
    if (!open) {
      setConfirmClear(false)
      return
    }
    const timer = window.setTimeout(() => {
      void loadHistory(searchQuery)
    }, searchQuery ? 100 : 0)
    return () => window.clearTimeout(timer)
  }, [open, searchQuery, loadHistory])

  const { groups, searchGroups, todayStart } = useMemo(() => {
    const now = new Date()
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const yesterdayMidnight = todayMidnight - 86_400_000

    const buckets: Record<string, HistoryEntry[]> = {
      今天: [],
      昨天: [],
      更早: [],
    }
    for (const entry of entries) {
      const label = getDayBucketLabel(entry.lastVisitedAt, todayMidnight, yesterdayMidnight)
      buckets[label]!.push(entry)
    }

    const result: HistoryGroup[] = []
    for (const label of ['今天', '昨天', '更早']) {
      if (buckets[label]!.length > 0) {
        result.push({ label, items: buckets[label]! })
      }
    }

    const searchBuckets: Record<string, SearchHistoryEntry[]> = {
      今天: [],
      昨天: [],
      更早: [],
    }
    for (const entry of searchEntries) {
      const label = getDayBucketLabel(entry.lastSearchedAt, todayMidnight, yesterdayMidnight)
      searchBuckets[label]!.push(entry)
    }
    const searchResult: Array<{ label: string; items: SearchHistoryEntry[] }> = []
    for (const label of ['今天', '昨天', '更早']) {
      if (searchBuckets[label]!.length > 0) {
        searchResult.push({ label, items: searchBuckets[label]! })
      }
    }

    return { groups: result, searchGroups: searchResult, todayStart: todayMidnight }
  }, [entries, searchEntries])

  const handleDelete = async (entryId: string): Promise<void> => {
    await window.browserApi.deleteHistoryEntry(workspace.id, entryId)
    setEntries((prev) => prev.filter((item) => item.id !== entryId))
  }

  const handleDeleteSearch = async (entryId: string): Promise<void> => {
    await window.browserApi.deleteSearchHistoryEntry(workspace.id, entryId)
    setSearchEntries((prev) => prev.filter((item) => item.id !== entryId))
  }

  const handleClearAll = async (): Promise<void> => {
    if (activeTab === 'searches') {
      await window.browserApi.clearSearchHistory(workspace.id)
      setSearchEntries([])
      setConfirmClear(false)
      onToast?.(`已清空工作区「${workspace.name}」的搜索记录`)
      return
    }
    await window.browserApi.clearHistory(workspace.id)
    setEntries([])
    setSearchEntries([])
    setConfirmClear(false)
    onToast?.(`已清空工作区「${workspace.name}」的浏览历史`)
  }

  const currentCount = activeTab === 'searches' ? searchEntries.length : entries.length

  return (
    <Dialog
      open={open}
      title={`浏览历史 · ${workspace.name}`}
      backdropClassName="wb-dialog-backdrop--wide"
      onClose={onClose}
      footer={
        <>
          {currentCount > 0 ? (
            confirmClear ? (
              <div className="wb-history-confirm">
                <span>
                  {activeTab === 'searches'
                    ? '确认清空该工作区的全部搜索记录？'
                    : '确认清空该工作区的全部历史记录？'}
                </span>
                <Button variant="text" onClick={() => setConfirmClear(false)}>
                  取消
                </Button>
                <Button variant="tonal" onClick={() => void handleClearAll()}>
                  确认清空
                </Button>
              </div>
            ) : (
              <Button variant="text" onClick={() => setConfirmClear(true)}>
                <Trash2 size={13} />
                {activeTab === 'searches' ? '清空当前工作区搜索记录' : '清空当前工作区历史'}
              </Button>
            )
          ) : null}
          <Button variant="filled" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <div className="wb-history-toolbar">
        <div className="wb-segmented wb-segmented--two" role="tablist" aria-label="历史分类">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pages'}
            className={`wb-segmented__item ${activeTab === 'pages' ? 'wb-segmented__item--active' : ''}`}
            onClick={() => {
              setActiveTab('pages')
              setConfirmClear(false)
            }}
          >
            网页历史
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'searches'}
            className={`wb-segmented__item ${activeTab === 'searches' ? 'wb-segmented__item--active' : ''}`}
            onClick={() => {
              setActiveTab('searches')
              setConfirmClear(false)
            }}
          >
            搜索记录 ({searchEntries.length})
          </button>
        </div>

        <div className="wb-history-search">
          <Search size={14} className="wb-history-search__icon" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              activeTab === 'searches' ? '筛选本地搜索关键词…' : '搜索历史网页标题或网址…'
            }
            aria-label={activeTab === 'searches' ? '筛选搜索记录' : '搜索历史记录'}
          />
        </div>
      </div>

      {activeTab === 'searches' ? (
        loading && searchEntries.length === 0 ? (
          <div className="wb-dl-empty">
            <Clock size={22} strokeWidth={1.6} />
            <strong>正在加载搜索记录…</strong>
          </div>
        ) : searchGroups.length === 0 ? (
          <div className="wb-dl-empty">
            <Search size={22} strokeWidth={1.6} />
            <strong>{searchQuery.trim() ? '未找到匹配的搜索记录' : '当前工作区暂无本地搜索记录'}</strong>
            <span>通过地址栏或新标签页搜索关键词后，搜索记录会自动保存在当前工作区本地。</span>
          </div>
        ) : (
          <div className="wb-history-groups">
            {searchGroups.map((group) => (
              <section key={group.label} className="wb-history-group">
                <div className="wb-history-group__title">{group.label}</div>
                <div className="wb-history-list">
                  {group.items.map((entry) => {
                    const engineLabel = entry.engineId
                      ? getSearchEngineOption(entry.engineId).shortLabel
                      : null
                    return (
                      <div key={entry.id} className="wb-history-item">
                        <button
                          type="button"
                          className="wb-history-item__main"
                          onClick={() => {
                            onNavigate(entry.query)
                            onClose()
                          }}
                        >
                          <span className="wb-history-item__icon" aria-hidden="true">
                            <Search size={14} strokeWidth={1.7} />
                          </span>
                          <div className="wb-history-item__text">
                            <span className="wb-history-item__title">{entry.query}</span>
                            <span className="wb-history-item__url">
                              {engineLabel ? `${engineLabel} 搜索` : '本地搜索记录'}
                            </span>
                          </div>
                        </button>
                        <div className="wb-history-item__meta">
                          {entry.searchCount > 1 ? <Badge>{entry.searchCount} 次</Badge> : null}
                          <span className="wb-history-item__time">
                            {formatVisitTime(entry.lastSearchedAt, todayStart)}
                          </span>
                          <IconButton
                            title="删除此条搜索记录"
                            onClick={() => void handleDeleteSearch(entry.id)}
                          >
                            <X size={13} />
                          </IconButton>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        )
      ) : loading && entries.length === 0 ? (
        <div className="wb-dl-empty">
          <Clock size={22} strokeWidth={1.6} />
          <strong>正在加载浏览历史…</strong>
        </div>
      ) : groups.length === 0 ? (
        <div className="wb-dl-empty">
          <Clock size={22} strokeWidth={1.6} />
          <strong>{searchQuery.trim() ? '未找到匹配的历史记录' : '当前工作区暂无浏览历史'}</strong>
          <span>历史记录按工作区独立保存，访问任意网页后会自动出现在这里与地址栏推荐中。</span>
        </div>
      ) : (
        <div className="wb-history-groups">
          {groups.map((group) => (
            <section key={group.label} className="wb-history-group">
              <div className="wb-history-group__title">{group.label}</div>
              <div className="wb-history-list">
                {group.items.map((entry) => (
                  <div key={entry.id} className="wb-history-item">
                    <button
                      type="button"
                      className="wb-history-item__main"
                      onClick={() => {
                        onNavigate(entry.url)
                        onClose()
                      }}
                    >
                      <span className="wb-history-item__icon" aria-hidden="true">
                        <HistoryFavicon
                          workspaceId={workspace.id}
                          url={entry.url}
                          faviconUrl={entry.faviconUrl}
                        />
                      </span>
                      <div className="wb-history-item__text">
                        <span className="wb-history-item__title">{entry.title}</span>
                        <span className="wb-history-item__url">{entry.url}</span>
                      </div>
                    </button>
                    <div className="wb-history-item__meta">
                      {entry.visitCount > 1 ? <Badge>{entry.visitCount} 次</Badge> : null}
                      <span className="wb-history-item__time">
                        {formatVisitTime(entry.lastVisitedAt, todayStart)}
                      </span>
                      <IconButton
                        title="在新标签页打开"
                        onClick={() => {
                          onOpenInNewTab(entry.url)
                          onClose()
                        }}
                      >
                        <ExternalLink size={13} />
                      </IconButton>
                      <IconButton
                        title="删除此条记录"
                        onClick={() => void handleDelete(entry.id)}
                      >
                        <X size={13} />
                      </IconButton>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </Dialog>
  )
}
