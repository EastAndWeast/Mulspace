import { useEffect, useState } from 'react'
import type { InstalledExtension, Workspace } from '@wb/contracts'
import { Badge, Button, Dialog, Input } from '@wb/ui-kit'
import { ExternalLink, Trash2 } from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'

export interface ExtensionsDialogProps {
  open: boolean
  workspace: Workspace
  extensions: InstalledExtension[]
  activeTabUrl?: string
  onClose: () => void
  onOpenChromeWebStore: () => void
  onInstallFromStore: (urlOrId: string) => Promise<void>
  onInstallFolder: () => Promise<void>
  onInstallCrx: () => Promise<void>
  onToggleForWorkspace: (extensionId: string, workspaceId: string, enabled: boolean) => Promise<void>
  onOpenPopup: (workspaceId: string, extensionId: string) => Promise<void>
  onRemove: (extensionId: string) => Promise<void>
}

function isEnabled(ext: InstalledExtension, workspaceId: string): boolean {
  if (ext.disabledWorkspaces.includes(workspaceId)) return false
  if (ext.enabledWorkspaces.includes(workspaceId)) return true
  return ext.enabledGlobally
}

export function ExtensionsDialog({
  open,
  workspace,
  extensions,
  activeTabUrl,
  onClose,
  onOpenChromeWebStore,
  onInstallFromStore,
  onInstallFolder,
  onInstallCrx,
  onToggleForWorkspace,
  onOpenPopup,
  onRemove,
}: ExtensionsDialogProps) {
  const [storeInput, setStoreInput] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setError(null)
    setNotice(null)
    if (activeTabUrl && /chromewebstore\.google\.com|chrome\.google\.com\/webstore/i.test(activeTabUrl)) {
      setStoreInput(activeTabUrl)
    } else {
      setStoreInput('')
    }
  }, [open, activeTabUrl])

  const run = async (fn: () => Promise<void>, successMessage?: string): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await fn()
      if (successMessage) setNotice(successMessage)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={`扩展 · ${workspace.name}`}
      onClose={onClose}
      backdropClassName="wb-compact-dialog"
    >
      {notice ? <div className="wb-multab-notice">{notice}</div> : null}
      {error ? <div className="wb-multab-error">{error}</div> : null}

      <div className="wb-multab-cat-select-row">
        <Input
          value={storeInput}
          onChange={(e) => setStoreInput(e.target.value)}
          placeholder="粘贴 Chrome 商店链接或扩展 ID"
          spellCheck={false}
        />
        <Button
          variant="filled"
          disabled={busy || !storeInput.trim()}
          onClick={() =>
            void run(async () => {
              await onInstallFromStore(storeInput.trim())
              setStoreInput('')
            }, '扩展已安装并启用')
          }
        >
          安装
        </Button>
        <Button
          variant="tonal"
          onClick={() => {
            onOpenChromeWebStore()
            onClose()
          }}
        >
          <ExternalLink size={13} />
          商店
        </Button>
      </div>

      {extensions.length === 0 ? (
        <div
          className="wb-setting-row"
          style={{ justifyContent: 'center', fontSize: 12, color: 'var(--wb-sys-color-on-surface-variant)' }}
        >
          暂无已安装扩展
        </div>
      ) : (
        <div className="wb-setting-list" style={{ maxHeight: 260, overflowY: 'auto' }}>
          {extensions.map((ext) => {
            const enabled = isEnabled(ext, workspace.id)
            return (
              <div key={ext.id} className="wb-setting-row" title={ext.description || undefined}>
                <div className="wb-setting-row__main" style={{ flex: 1 }}>
                  <div className="wb-setting-row__title">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ext.name}
                    </span>
                    <Badge>v{ext.version}</Badge>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                  {enabled && ext.popupPath ? (
                    <Button
                      variant="outlined"
                      disabled={busy}
                      onClick={() => void run(() => onOpenPopup(workspace.id, ext.id))}
                    >
                      弹窗
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={`${enabled ? '停用' : '启用'} ${ext.name}`}
                    disabled={busy}
                    className={`wb-switch-btn ${enabled ? 'wb-switch-btn--on' : ''}`}
                    onClick={() => void run(() => onToggleForWorkspace(ext.id, workspace.id, !enabled))}
                  />
                  <Button
                    variant="text"
                    disabled={busy}
                    title="卸载扩展"
                    onClick={() => void run(() => onRemove(ext.id))}
                  >
                    <Trash2 size={14} />
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <details className="wb-details">
        <summary>本地安装</summary>
        <div className="wb-details__body">
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="outlined" disabled={busy} onClick={() => void run(onInstallFolder, '已从目录安装扩展')}>
              加载已解压目录
            </Button>
            <Button variant="outlined" disabled={busy} onClick={() => void run(onInstallCrx, '已安装 .crx 扩展包')}>
              安装 .crx 文件
            </Button>
          </div>
        </div>
      </details>
    </Dialog>
  )
}
