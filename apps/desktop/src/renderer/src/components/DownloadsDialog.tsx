import { useMemo, useState } from 'react'
import type { DownloadRecord, Workspace } from '@wb/contracts'
import { Badge, Button, Dialog, IconButton } from '@wb/ui-kit'
import {
  CheckCircle2,
  Download,
  FolderOpen,
  Pause,
  Play,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react'

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let idx = 0
  let val = bytes
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return ''
  return `${formatBytes(bytesPerSec)}/s`
}

export function formatEta(remainingBytes: number, speedBytesPerSec: number): string {
  if (remainingBytes <= 0 || speedBytesPerSec <= 0) return ''
  const secs = Math.ceil(remainingBytes / speedBytesPerSec)
  if (secs < 60) return `剩余 ${secs} 秒`
  const mins = Math.floor(secs / 60)
  const remSecs = secs % 60
  if (mins < 60) return `剩余 ${mins} 分 ${remSecs} 秒`
  const hours = Math.floor(mins / 60)
  return `剩余 ${hours} 小时 ${mins % 60} 分`
}

type DownloadFilter = 'all' | 'active' | 'done'

export interface DownloadsDialogProps {
  open: boolean
  downloads: DownloadRecord[]
  workspaces: Workspace[]
  onClose: () => void
  onPause: (id: string) => Promise<void>
  onResume: (id: string) => Promise<void>
  onCancel: (id: string) => Promise<void>
  onRetry: (id: string) => Promise<void>
  onOpenFile: (id: string) => Promise<void>
  onShowInFolder: (id: string) => Promise<void>
  onRemove: (id: string) => Promise<void>
  onClearCompleted: () => Promise<void>
}

export function DownloadsDialog({
  open,
  downloads,
  workspaces,
  onClose,
  onPause,
  onResume,
  onCancel,
  onRetry,
  onOpenFile,
  onShowInFolder,
  onRemove,
  onClearCompleted,
}: DownloadsDialogProps) {
  const [filter, setFilter] = useState<DownloadFilter>('all')

  const wsNameById = useMemo(
    () => new Map(workspaces.map((w) => [w.id, w.name])),
    [workspaces],
  )

  const activeCount = useMemo(
    () => downloads.filter((d) => d.status === 'progressing' || d.status === 'paused').length,
    [downloads],
  )
  const doneCount = downloads.length - activeCount

  const visibleDownloads = useMemo(() => {
    if (filter === 'active') {
      return downloads.filter((d) => d.status === 'progressing' || d.status === 'paused')
    }
    if (filter === 'done') {
      return downloads.filter((d) => d.status !== 'progressing' && d.status !== 'paused')
    }
    return downloads
  }, [downloads, filter])

  return (
    <Dialog
      open={open}
      title={`下载进度管理${activeCount > 0 ? `（${activeCount} 项进行中）` : ''}`}
      backdropClassName="wb-dialog-backdrop--anchor-top-right wb-dialog-backdrop--wide"
      onClose={onClose}
      footer={
        <>
          {doneCount > 0 ? (
            <Button variant="text" onClick={() => void onClearCompleted()}>
              <Trash2 size={13} />
              清除已完成
            </Button>
          ) : null}
          <Button variant="filled" onClick={onClose}>
            关闭
          </Button>
        </>
      }
    >
      <div className="wb-dl-tabs" role="tablist" aria-label="下载筛选">
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'all'}
          className={`wb-dl-tab ${filter === 'all' ? 'wb-dl-tab--active' : ''}`}
          onClick={() => setFilter('all')}
        >
          全部 ({downloads.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'active'}
          className={`wb-dl-tab ${filter === 'active' ? 'wb-dl-tab--active' : ''}`}
          onClick={() => setFilter('active')}
        >
          进行中 ({activeCount})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'done'}
          className={`wb-dl-tab ${filter === 'done' ? 'wb-dl-tab--active' : ''}`}
          onClick={() => setFilter('done')}
        >
          已完成 ({doneCount})
        </button>
      </div>

      {visibleDownloads.length === 0 ? (
        <div className="wb-dl-empty">
          <Download size={22} strokeWidth={1.6} />
          <strong>{filter === 'active' ? '当前没有正在进行的下载' : '暂无下载任务'}</strong>
          <span>在网页中点击任意下载链接后，所有文件的实时进度、速度与文件操作会集中显示在这里。</span>
        </div>
      ) : (
        <div className="wb-dl-list">
          {visibleDownloads.map((item) => {
            const isActive = item.status === 'progressing' || item.status === 'paused'
            const hasTotal = item.totalBytes > 0
            const pct = hasTotal
              ? Math.min(100, Math.round((item.receivedBytes / item.totalBytes) * 100))
              : 0
            const wsName = wsNameById.get(item.workspaceId)
            const speedText = item.status === 'progressing' ? formatSpeed(item.speedBytesPerSec) : ''
            const etaText =
              item.status === 'progressing' && hasTotal
                ? formatEta(item.totalBytes - item.receivedBytes, item.speedBytesPerSec)
                : ''

            return (
              <div key={item.id} className="wb-dl-item">
                <div className="wb-dl-item__head">
                  <div className="wb-dl-item__title-wrap">
                    <span className="wb-dl-item__name" title={item.savePath || item.url}>
                      {item.fileName}
                    </span>
                    <div className="wb-dl-item__badges">
                      {wsName ? <Badge>{wsName}</Badge> : null}
                      {item.status === 'completed' ? (
                        <Badge tone="primary">已完成</Badge>
                      ) : item.status === 'paused' ? (
                        <Badge>已暂停</Badge>
                      ) : item.status === 'cancelled' ? (
                        <Badge>已取消</Badge>
                      ) : item.status === 'interrupted' ? (
                        <Badge>已中断</Badge>
                      ) : (
                        <Badge tone="primary">{hasTotal ? `${pct}%` : '下载中'}</Badge>
                      )}
                    </div>
                  </div>

                  <div className="wb-dl-item__actions">
                    {item.status === 'progressing' ? (
                      <>
                        <IconButton title="暂停下载" onClick={() => void onPause(item.id)}>
                          <Pause size={13} />
                        </IconButton>
                        <IconButton title="取消下载" onClick={() => void onCancel(item.id)}>
                          <X size={13} />
                        </IconButton>
                      </>
                    ) : null}

                    {item.status === 'paused' ? (
                      <>
                        {item.canResume ? (
                          <IconButton title="继续下载" onClick={() => void onResume(item.id)}>
                            <Play size={13} />
                          </IconButton>
                        ) : null}
                        <IconButton title="取消下载" onClick={() => void onCancel(item.id)}>
                          <X size={13} />
                        </IconButton>
                      </>
                    ) : null}

                    {item.status === 'completed' ? (
                      <>
                        <IconButton title="打开文件" onClick={() => void onOpenFile(item.id)}>
                          <CheckCircle2 size={13} />
                        </IconButton>
                        <IconButton title="在文件夹中显示" onClick={() => void onShowInFolder(item.id)}>
                          <FolderOpen size={13} />
                        </IconButton>
                        <IconButton title="移除记录" onClick={() => void onRemove(item.id)}>
                          <X size={13} />
                        </IconButton>
                      </>
                    ) : null}

                    {item.status === 'cancelled' || item.status === 'interrupted' ? (
                      <>
                        <IconButton title="重新下载" onClick={() => void onRetry(item.id)}>
                          <RotateCw size={13} />
                        </IconButton>
                        <IconButton title="移除记录" onClick={() => void onRemove(item.id)}>
                          <X size={13} />
                        </IconButton>
                      </>
                    ) : null}
                  </div>
                </div>

                {isActive ? (
                  <div className="wb-dl-bar" role="progressbar" aria-valuenow={hasTotal ? pct : undefined} aria-valuemin={0} aria-valuemax={100}>
                    <div
                      className={`wb-dl-bar__fill ${!hasTotal && item.status === 'progressing' ? 'wb-dl-bar__fill--indeterminate' : ''} ${
                        item.status === 'paused' ? 'wb-dl-bar__fill--paused' : ''
                      }`}
                      style={hasTotal ? { width: `${pct}%` } : undefined}
                    />
                  </div>
                ) : null}

                <div className="wb-dl-item__meta">
                  {item.status === 'completed' ? (
                    <span>
                      {formatBytes(item.totalBytes || item.receivedBytes)} · 已保存到下载目录
                    </span>
                  ) : item.status === 'progressing' ? (
                    <span>
                      {formatBytes(item.receivedBytes)}
                      {hasTotal ? ` / ${formatBytes(item.totalBytes)}` : ''}
                      {speedText ? ` · ${speedText}` : ''}
                      {etaText ? ` · ${etaText}` : ''}
                    </span>
                  ) : item.status === 'paused' ? (
                    <span>
                      已下载 {formatBytes(item.receivedBytes)}
                      {hasTotal ? ` / ${formatBytes(item.totalBytes)}` : ''} · 已暂停
                    </span>
                  ) : (
                    <span>{item.url}</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </Dialog>
  )
}
