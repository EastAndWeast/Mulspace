import { useCallback, useEffect, useMemo, useState } from 'react'
import type { HistoryEntry, Workspace } from '@wb/contracts'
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
  const [searchQuery, setSearchQuery] = useState('')
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  const loadHistory = useCallback(
    async (query: string) => {
      setLoading(true)
      try {
        const list = await window.browserApi.listHistory(workspace.id, query, 300)
        setEntries(list)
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

  const { groups, todayStart } = useMemo(() => {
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
    return { groups: result, todayStart: todayMidnight }
  }, [entries])

  const handleDelete = async (entryId: string): Promise<void> => {
    await window.browserApi.deleteHistoryEntry(workspace.id, entryId)
    setEntries((prev) => prev.filter((item) => item.id !== entryId))
  }

  const handleClearAll = async (): Promise<void> => {
    await window.browserApi.clearHistory(workspace.id)
    setEntries([])
    setConfirmClear(false)
    onToast?.(`已清空工作区「${workspace.name}」的浏览历史`)
  }

  return (
    <Dialog
      open={open}
      title={`浏览历史 · ${workspace.name}`}
      backdropClassName="wb-dialog-backdrop--wide"
      onClose={onClose}
      footer={
        <>
          {entries.length > 0 ? (
            confirmClear ? (
              <div className="wb-history-confirm">
                <span>确认清空该工作区的全部历史记录？</span>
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
                清空当前工作区历史
              </Button>
            )
          ) : null}
          <Button variant="filled" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <div className="wb-history-search">
        <Search size={14} className="wb-history-search__icon" />
        <Input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="搜索历史网页标题或网址…"
          aria-label="搜索历史记录"
        />
      </div>

      {loading && entries.length === 0 ? (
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
