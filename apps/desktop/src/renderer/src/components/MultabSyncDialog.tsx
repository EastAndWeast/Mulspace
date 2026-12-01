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
      setFeedback(
        `已生成 12 位一次性配对码（含 ${res.categoryCount} 个分组、${res.itemCount} 个网站），在另一台设备输入即可配对`,
      )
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
          ? `配对成功并已开启自动同步！新增 ${res.addedCategories} 个分组 / ${res.addedItems} 个网站`
          : `同步完成：新增 ${res.addedCategories} 个分组 / ${res.addedItems} 个网站，更新 ${res.updatedCategories + res.updatedItems} 项`,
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
      setFeedback(
        totalChanges > 0
          ? `已从云端同步最新更改（新增 ${res.addedItems} 个网站，更新 ${res.updatedItems + res.updatedCategories} 项）`
          : '当前已是最新数据，云端同步成功',
      )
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
      setFeedback('已退出跨设备自动同步（本地书签与分组均完整保留）')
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
        setFeedback(`已从书签 HTML 导入 ${res.addedCategories} 个分组、${res.addedItems} 个网站`)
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
        setFeedback(`已导入 JSON：新增 ${res.addedCategories} 个分组、${res.addedItems} 个网站`)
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
        setFeedback('已导出 Multab 备份 JSON 文件')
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
      title="跨设备自动同步与备份"
      onClose={onClose}
      footer={
        <Button variant="filled" onClick={onClose}>
          完成
        </Button>
      }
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
                  已开启跨设备自动同步{multabState.syncVaultHint ? ` · #${multabState.syncVaultHint}` : ''}
                </div>
                <div className="wb-dialog-card__sub">
                  {multabState.lastSyncedAt
                    ? `上次同步：${new Date(multabState.lastSyncedAt).toLocaleString()} · 更改书签与分组后自动静默同步`
                    : '更改书签与分组后将自动端到端加密并同步到其他设备'}
                </div>
              </div>
            </div>
            <div className="wb-dialog-actions">
              <Button variant="filled" disabled={busy} onClick={() => void handleSyncNow()}>
                <RefreshCw size={14} /> 立即同步
              </Button>
              <Button variant="tonal" disabled={busy} onClick={() => void handleUnpair()}>
                <Unlink size={14} /> 断开同步
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="wb-dialog-card">
        <div className="wb-dialog-card__head">
          <div>
            <div className="wb-dialog-card__title">12 位短码一次性配对同步</div>
            <div className="wb-dialog-card__sub">
              {multabState.syncPaired
                ? '再生成一次 12 位配对码，即可将新电脑加入当前自动同步组（无需注册账号）'
                : '只需输入一次 12 位配对码（XXXX-XXXX-XXXX，自动容错大小写和横线），配对后即自动双向同步'}
            </div>
          </div>
        </div>

        <div className="wb-multab-sync-grid">
          <div className="wb-multab-sync-box">
            <strong>本机生成配对码</strong>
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
                  读取后即焚 · 有效倒计时 {formatCountdown(pushResult.expiresAt, nowTs)}
                </span>
              </>
            ) : (
              <span className="wb-dialog-card__sub">
                {codeExpired
                  ? '配对码已过期或已被使用，请重新生成'
                  : '生成 12 位短码后，可在另一台设备直接输入或复制粘贴'}
              </span>
            )}
            <Button variant="tonal" disabled={busy} onClick={() => void handleGenerateCode()}>
              <RefreshCw size={14} /> {pushResult && !codeExpired ? '重新生成配对码' : '生成配对码'}
            </Button>
          </div>

          <form className="wb-multab-sync-box" onSubmit={(e) => void handlePullCode(e)}>
            <strong>输入另一台设备的配对码</strong>
            <input
              type="text"
              autoComplete="one-time-code"
              className="wb-input wb-multab-code-input"
              value={pairingInput}
              onChange={(e) => setPairingInput(e.target.value)}
              placeholder="输入 12 位配对码（如 ABCD-EFGH-JKLM）"
              aria-label="输入配对码"
            />
            <Button
              type="submit"
              variant="filled"
              disabled={busy || !hasCompletePairingCode(pairingInput)}
            >
              {multabState.syncPaired ? '合并同步组' : '配对并开启自动同步'}
            </Button>
          </form>
        </div>

        <div className="wb-update-hint">
          全程本地 scrypt 密钥派生 + AES-256-GCM 端到端加密，云端仅保存加密密文；本地工作区 Cookie 与密码库不上传云端。
        </div>
      </div>

      <div className="wb-dialog-card">
        <div className="wb-dialog-card__head">
          <div>
            <div className="wb-dialog-card__title">本地书签导入与离线备份</div>
            <div className="wb-dialog-card__sub">
              支持 Chrome / Edge 导出的 bookmarks.html 与 JSON 文件
            </div>
          </div>
        </div>

        <div className="wb-details__actions">
          <Button variant="tonal" disabled={busy} onClick={() => void handleImportHtml()}>
            <Upload size={14} /> 导入 Chrome 书签 HTML
          </Button>
          <Button variant="outlined" disabled={busy} onClick={() => void handleImportJson()}>
            导入 JSON
          </Button>
          <Button variant="outlined" disabled={busy} onClick={() => void handleExportJson()}>
            <Download size={14} /> 导出备份 JSON
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
