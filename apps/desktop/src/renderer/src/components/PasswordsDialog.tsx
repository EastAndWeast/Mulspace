import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PasswordVaultStatus, Tab, Workspace } from '@wb/contracts'
import { Badge, Button, Dialog, IconButton, Input } from '@wb/ui-kit'
import { Copy, Eye, EyeOff, KeyRound, Plus, Search, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'
import { ConfirmDialog } from './ConfirmDialog.js'

export interface PasswordsDialogProps {
  open: boolean
  workspace: Workspace
  activeTab: Tab | null
  onClose: () => void
  onFillEntry: (entryId: string) => Promise<void>
  onChanged: () => void
  onToast: (message: string) => void
}

function parseHttpOrigin(rawUrl?: string): { origin: string; host: string; isInsecureHttp: boolean } | null {
  if (!rawUrl) return null
  try {
    const parsed = new URL(rawUrl)
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
      return null
    }
    return {
      origin: parsed.origin,
      host: parsed.host,
      isInsecureHttp: parsed.protocol === 'http:',
    }
  } catch {
    return null
  }
}

export function PasswordsDialog({
  open,
  workspace,
  activeTab,
  onClose,
  onFillEntry,
  onChanged,
  onToast,
}: PasswordsDialogProps) {
  const [status, setStatus] = useState<PasswordVaultStatus | null>(null)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addUsername, setAddUsername] = useState('')
  const [addPassword, setAddPassword] = useState('')
  const [addShowPassword, setAddShowPassword] = useState(false)
  const [revealed, setRevealed] = useState<{ id: string; value: string } | null>(null)
  const [confirmDeleteEntryId, setConfirmDeleteEntryId] = useState<string | null>(null)
  const revealTimerRef = useRef<number | null>(null)

  const clearRevealed = useCallback(() => {
    if (revealTimerRef.current) {
      window.clearTimeout(revealTimerRef.current)
      revealTimerRef.current = null
    }
    setRevealed(null)
  }, [])

  const loadVault = useCallback(async () => {
    try {
      const next = await window.browserApi.listPasswords(workspace.id)
      setStatus(next)
    } catch (err) {
      setError(formatIpcError(err))
    }
  }, [workspace.id])

  useEffect(() => {
    clearRevealed()
    setError(null)
    setAddOpen(false)
    setConfirmDeleteEntryId(null)
    setAddPassword('')
    setAddUsername('')
    setAddShowPassword(false)
    if (!open) return
    void loadVault()
  }, [open, workspace.id, loadVault, clearRevealed])

  useEffect(() => () => clearRevealed(), [clearRevealed])

  const currentOrigin = useMemo(() => parseHttpOrigin(activeTab?.url), [activeTab?.url])

  const matchingEntries = useMemo(() => {
    if (!status || !currentOrigin) return []
    return status.entries.filter((e) => e.origin === currentOrigin.origin)
  }, [status, currentOrigin])

  const filteredEntries = useMemo(() => {
    if (!status) return []
    const q = search.trim().toLowerCase()
    if (!q) return status.entries
    return status.entries.filter(
      (e) =>
        e.host.toLowerCase().includes(q) ||
        e.origin.toLowerCase().includes(q) ||
        e.username.toLowerCase().includes(q) ||
        (e.title ?? '').toLowerCase().includes(q),
    )
  }, [status, search])

  const isCurrentOriginNeverSaved = Boolean(
    currentOrigin && status?.neverSaveOrigins.includes(currentOrigin.origin),
  )

  const handleToggleReveal = async (entryId: string): Promise<void> => {
    if (revealed?.id === entryId) {
      clearRevealed()
      return
    }
    try {
      const secret = await window.browserApi.revealPasswordCredential(workspace.id, entryId)
      if (!secret) {
        onToast('未找到该凭据或当前不可解密')
        return
      }
      clearRevealed()
      setRevealed({ id: entryId, value: secret })
      revealTimerRef.current = window.setTimeout(() => {
        setRevealed(null)
        revealTimerRef.current = null
      }, 15_000)
    } catch (err) {
      setError(formatIpcError(err))
    }
  }

  const handleCopy = async (entryId: string): Promise<void> => {
    const ok = await window.browserApi.copyPasswordCredential(workspace.id, entryId)
    if (ok) {
      onToast('已复制密码，将在 30 秒后自动清空剪贴板')
    } else {
      onToast('复制密码失败')
    }
  }

  const handleDelete = async (entryId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      if (revealed?.id === entryId) clearRevealed()
      const next = await window.browserApi.deletePasswordCredential(workspace.id, entryId)
      setStatus(next)
      onChanged()
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleManualAdd = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!currentOrigin || !addPassword) return
    setBusy(true)
    setError(null)
    try {
      await window.browserApi.savePasswordCredential({
        workspaceId: workspace.id,
        origin: currentOrigin.origin,
        username: addUsername,
        password: addPassword,
        title: activeTab?.title ? activeTab.title.trim().slice(0, 256) : undefined,
      })
      setAddUsername('')
      setAddPassword('')
      setAddShowPassword(false)
      setAddOpen(false)
      await loadVault()
      onChanged()
      onToast(`已将账号密码加密保存到「${workspace.name}」`)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleReenableOrigin = async (origin: string): Promise<void> => {
    setBusy(true)
    try {
      const next = await window.browserApi.removePasswordNeverSaveOrigin(workspace.id, origin)
      setStatus(next)
      onToast('已恢复该网站的密码保存提示')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={`工作区密码库 · ${workspace.name}`}
      backdropClassName="wb-dialog-backdrop--anchor-top-right wb-dialog-backdrop--wide"
      onClose={onClose}
      footer={
        <Button variant="filled" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="wb-pw-security-head">
        <Badge tone="primary">
          <ShieldCheck size={12} style={{ marginRight: 4 }} />
          系统级加密 · 严格隔离于当前工作区
        </Badge>
        <span className="wb-pw-security-note">仅在你点击「填充」后填入当前标签页，不跨空间共享</span>
      </div>

      {status && !status.available ? (
        <div className="wb-multab-error">
          {status.error ?? '当前运行环境系统密钥链加密不可用，出于安全底线已禁止明文落盘保存密码。'}
        </div>
      ) : null}
      {error ? <div className="wb-multab-error">{error}</div> : null}

      {currentOrigin ? (
        <div className="wb-pw-section">
          <div className="wb-pw-section__head">
            <div>
              <strong>当前网站 · 点击填充</strong>
              <span className="wb-pw-origin">{currentOrigin.origin}</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {currentOrigin.isInsecureHttp ? (
                <span className="wb-pw-warn" title="当前站点使用 HTTP 明文连接">
                  <ShieldAlert size={12} />
                  非 HTTPS
                </span>
              ) : null}
              {status?.available ? (
                <Button
                  variant="tonal"
                  onClick={() => setAddOpen((prev) => !prev)}
                >
                  <Plus size={13} />
                  手动添加
                </Button>
              ) : null}
            </div>
          </div>

          {isCurrentOriginNeverSaved ? (
            <div className="wb-pw-never-banner">
              <span>已设置「在此网站不再提示保存密码」</span>
              <Button
                variant="text"
                disabled={busy}
                onClick={() => void handleReenableOrigin(currentOrigin.origin)}
              >
                恢复提示
              </Button>
            </div>
          ) : null}

          {addOpen ? (
            <form className="wb-pw-add-form" onSubmit={(e) => void handleManualAdd(e)}>
              <Input
                value={addUsername}
                onChange={(e) => setAddUsername(e.target.value)}
                placeholder="账号 / 邮箱（可留空）"
                autoComplete="off"
                spellCheck={false}
              />
              <div className="wb-pw-add-form__row">
                <Input
                  type={addShowPassword ? 'text' : 'password'}
                  value={addPassword}
                  onChange={(e) => setAddPassword(e.target.value)}
                  placeholder="输入要加密保存的密码"
                  autoComplete="new-password"
                />
                <IconButton
                  type="button"
                  title={addShowPassword ? '隐藏密码' : '显示密码'}
                  onClick={() => setAddShowPassword((v) => !v)}
                >
                  {addShowPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </IconButton>
                <Button type="submit" variant="filled" disabled={busy || !addPassword}>
                  保存
                </Button>
              </div>
            </form>
          ) : null}

          {matchingEntries.length === 0 ? (
            <div className="wb-pw-empty-origin">
              当前工作区暂无 {currentOrigin.host} 的已保存账号。登录后可点击上方提示条保存，或点「手动添加」。
            </div>
          ) : (
            <div className="wb-pw-list">
              {matchingEntries.map((entry) => (
                <div key={entry.id} className="wb-pw-item wb-pw-item--highlight">
                  <div className="wb-pw-item__info">
                    <span className="wb-pw-item__user">{entry.username || '（未记录账号名）'}</span>
                    <span className="wb-pw-item__meta">{entry.host}</span>
                  </div>
                  <div className="wb-pw-item__actions">
                    <Button
                      variant="filled"
                      disabled={busy}
                      onClick={() => void onFillEntry(entry.id)}
                    >
                      <KeyRound size={13} />
                      点击填充
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <div className="wb-pw-section">
        <div className="wb-pw-section__head">
          <strong>当前工作区已保存账号（{status?.entries.length ?? 0}）</strong>
        </div>
        <div className="wb-pw-search">
          <Search size={13} className="wb-pw-search__icon" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索网站或账号…"
            spellCheck={false}
          />
        </div>

        {filteredEntries.length === 0 ? (
          <div className="wb-dl-empty">
            <KeyRound size={24} />
            <strong>{search.trim() ? '没有匹配的已保存账号' : '当前工作区暂无已保存密码'}</strong>
            <span>不同工作区的密码完全独立隔离，不会同步或泄露到其它空间。</span>
          </div>
        ) : (
          <div className="wb-pw-list wb-pw-list--scroll">
            {filteredEntries.map((entry) => {
              const isRevealed = revealed?.id === entry.id
              const canFillHere = Boolean(currentOrigin && entry.origin === currentOrigin.origin)
              return (
                <div key={entry.id} className="wb-pw-item">
                  <div className="wb-pw-item__info">
                    <span className="wb-pw-item__host">{entry.host}</span>
                    <span className="wb-pw-item__user">{entry.username || '（未记录账号名）'}</span>
                    {isRevealed ? (
                      <code className="wb-pw-secret" title="将在 15 秒后自动隐藏">
                        {revealed.value}
                      </code>
                    ) : null}
                  </div>
                  <div className="wb-pw-item__actions">
                    {canFillHere ? (
                      <Button
                        variant="tonal"
                        disabled={busy}
                        onClick={() => void onFillEntry(entry.id)}
                      >
                        填充
                      </Button>
                    ) : null}
                    <IconButton
                      title={isRevealed ? '隐藏密码' : '查看密码（15 秒后自动隐藏）'}
                      disabled={busy || !status?.available}
                      onClick={() => void handleToggleReveal(entry.id)}
                    >
                      {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                    </IconButton>
                    <IconButton
                      title="复制密码（30 秒后自动清空剪贴板）"
                      disabled={busy || !status?.available}
                      onClick={() => void handleCopy(entry.id)}
                    >
                      <Copy size={14} />
                    </IconButton>
                    <IconButton
                      title="删除此条密码"
                      disabled={busy}
                      onClick={() => setConfirmDeleteEntryId(entry.id)}
                    >
                      <Trash2 size={14} />
                    </IconButton>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(confirmDeleteEntryId)}
        title="确认删除保存的密码"
        description="确定要从当前工作区密码库中删除这条登录凭据吗？删除后无法恢复。"
        confirmLabel="确认删除"
        danger
        busy={busy}
        onCancel={() => setConfirmDeleteEntryId(null)}
        onConfirm={async () => {
          if (!confirmDeleteEntryId) return
          const targetId = confirmDeleteEntryId
          await handleDelete(targetId)
          setConfirmDeleteEntryId(null)
        }}
      />
    </Dialog>
  )
}
