import { useEffect, useState } from 'react'
import type {
  MultabImportResult,
  MultabState,
  MultabSyncPullResult,
  MultabSyncPushResult,
} from '@wb/contracts'
import { Button, Dialog } from '@wb/ui-kit'
import { Check, CheckCircle2, Copy, Download, RefreshCw, Unlink, Upload } from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'

export interface MultabSyncDialogProps {
  open: boolean
  multabState: MultabState
  onClose: () => void
}

function formatCountdown(expiresAt: number, now: number): string {
  const secs = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  const mm = String(Math.floor(secs / 60)).padStart(2, '0')
  const ss = String(secs % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

function hasCompletePairingCode(raw: string): boolean {
  const normalized = raw.replace(/[\s-]+/g, '').toUpperCase()
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/.test(normalized)
}

export function MultabSyncDialog({ open, multabState, onClose }: MultabSyncDialogProps) {
  const [pushResult, setPushResult] = useState<MultabSyncPushResult | null>(null)
  const [nowTs, setNowTs] = useState(() => Date.now())
  const [copied, setCopied] = useState(false)
  const [pairingInput, setPairingInput] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setFeedback(null)
    setCopied(false)
  }, [open])

  useEffect(() => {
    if (!open || !pushResult) return
    setNowTs(Date.now())
    const timer = window.setInterval(() => {
      setNowTs(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [open, pushResult])

  const handleGenerateCode = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setFeedback(null)
    setCopied(false)
    try {
      const res = await window.browserApi.pushMultabSyncCode()
      setPushResult(res)
      setNowTs(Date.now())
      setFeedback(`已生成配对码（${res.categoryCount} 分组 · ${res.itemCount} 网站）`)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePullCode = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
    if (!hasCompletePairingCode(pairingInput)) return
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const res: MultabSyncPullResult = await window.browserApi.pullMultabSyncCode(
        pairingInput.trim(),
      )
      setFeedback(
        res.paired
          ? `配对成功，新增 ${res.addedItems} 个网站`
          : `已同步：新增 ${res.addedItems} 项，更新 ${res.updatedCategories + res.updatedItems} 项`,
      )
      setPairingInput('')
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSyncNow = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const res = await window.browserApi.syncMultabNow()
      const totalChanges =
        res.addedCategories + res.updatedCategories + res.addedItems + res.updatedItems
      setFeedback(totalChanges > 0 ? `同步完成（更新 ${totalChanges} 项）` : '已是最新')
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleUnpair = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      await window.browserApi.unpairMultabSync()
      setPushResult(null)
      setFeedback('已断开跨设备同步')
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleImportHtml = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const res: MultabImportResult | null = await window.browserApi.importMultabBookmarksHtml()
      if (res) {
        setFeedback(`已导入 ${res.addedCategories} 个分组、${res.addedItems} 个网站`)
      }
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleImportJson = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const res = await window.browserApi.importMultabJson()
      if (res) {
        setFeedback(`已导入 ${res.addedCategories} 个分组、${res.addedItems} 个网站`)
      }
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleExportJson = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const ok = await window.browserApi.exportMultabJson()
      if (ok) {
        setFeedback('已导出 JSON 备份')
      }
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const codeExpired = Boolean(pushResult && nowTs >= pushResult.expiresAt)

  return (
    <Dialog
      open={open}
      title="书签同步"
      onClose={onClose}
      backdropClassName="wb-compact-dialog"
    >
      {error ? <div className="wb-multab-error">{error}</div> : null}
      {feedback ? <div className="wb-multab-notice">{feedback}</div> : null}

      {multabState.syncPaired ? (
        <div className="wb-dialog-card wb-multab-sync-status">
          <div className="wb-dialog-card__head">
            <div className="wb-multab-sync-status__lead">
              <CheckCircle2 size={18} />
              <div>
                <div className="wb-dialog-card__title">
                  已连接自动同步{multabState.syncVaultHint ? ` · #${multabState.syncVaultHint}` : ''}
                </div>
                {multabState.lastSyncedAt ? (
                  <div className="wb-dialog-card__sub">
                    上次同步：{new Date(multabState.lastSyncedAt).toLocaleString()}
                  </div>
                ) : null}
              </div>
            </div>
            <div className="wb-dialog-actions">
              <Button variant="filled" disabled={busy} onClick={() => void handleSyncNow()}>
                <RefreshCw size={14} /> 同步
              </Button>
              <Button variant="tonal" disabled={busy} onClick={() => void handleUnpair()}>
                <Unlink size={14} /> 断开
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="wb-multab-sync-grid">
        <div className="wb-multab-sync-box">
          <strong>生成配对码</strong>
          {pushResult && !codeExpired ? (
            <>
              <div className="wb-multab-code-row">
                <code className="wb-multab-code">{pushResult.code}</code>
                <Button
                  variant="text"
                  onClick={() => {
                    void navigator.clipboard?.writeText(pushResult.code)
                    setCopied(true)
                  }}
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copied ? '已复制' : '复制'}</span>
                </Button>
              </div>
              <span className="wb-dialog-card__sub">
                有效倒计时 {formatCountdown(pushResult.expiresAt, nowTs)}
              </span>
            </>
          ) : (
            <span className="wb-dialog-card__sub">
              {codeExpired ? '配对码已失效' : '在另一台设备输入即可配对'}
            </span>
          )}
          <Button variant="tonal" disabled={busy} onClick={() => void handleGenerateCode()}>
            <RefreshCw size={14} /> {pushResult && !codeExpired ? '重新生成' : '生成配对码'}
          </Button>
        </div>

        <form className="wb-multab-sync-box" onSubmit={(e) => void handlePullCode(e)}>
          <strong>输入配对码</strong>
          <input
            type="text"
            autoComplete="one-time-code"
            className="wb-input wb-multab-code-input"
            value={pairingInput}
            onChange={(e) => setPairingInput(e.target.value)}
            placeholder="ABCD-EFGH-JKLM"
            aria-label="输入配对码"
          />
          <Button
            type="submit"
            variant="filled"
            disabled={busy || !hasCompletePairingCode(pairingInput)}
          >
            {multabState.syncPaired ? '合并设备' : '开始配对'}
          </Button>
        </form>
      </div>

      <details className="wb-details">
        <summary>导入 / 导出本地书签</summary>
        <div className="wb-details__body">
          <div className="wb-details__actions">
            <Button variant="tonal" disabled={busy} onClick={() => void handleImportHtml()}>
              <Upload size={14} /> 导入 HTML
            </Button>
            <Button variant="outlined" disabled={busy} onClick={() => void handleImportJson()}>
              导入 JSON
            </Button>
            <Button variant="outlined" disabled={busy} onClick={() => void handleExportJson()}>
              <Download size={14} /> 导出 JSON
            </Button>
          </div>
        </div>
      </details>
    </Dialog>
  )
}
