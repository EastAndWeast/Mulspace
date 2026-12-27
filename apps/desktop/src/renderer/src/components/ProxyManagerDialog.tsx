import { useEffect, useState } from 'react'
import type {
  ProxyEngineStatus,
  ProxyNode,
  ProxySubscription,
  Workspace,
  WorkspaceProxyBinding,
  WorkspaceProxyMode,
} from '@wb/contracts'
import { Badge, Button, Dialog, Input } from '@wb/ui-kit'
import { formatIpcError } from '../utils/format-error.js'

export interface ProxyManagerDialogProps {
  open: boolean
  workspace: Workspace
  proxyStatus: ProxyEngineStatus
  subscriptions: ProxySubscription[]
  nodes: ProxyNode[]
  defaultBinaryPath?: string
  onClose: () => void
  onImport: (input: { name: string; url?: string; content?: string }) => Promise<void>
  onDeleteSubscription: (subscriptionId: string) => Promise<void>
  onTestLatency: (nodeId: string) => Promise<void>
  onSetWorkspaceProxy: (workspaceId: string, binding: WorkspaceProxyBinding) => Promise<void>
  onSetBinaryPath: (binaryPath: string) => Promise<void>
}

export function ProxyManagerDialog({
  open,
  workspace,
  proxyStatus,
  subscriptions,
  nodes,
  defaultBinaryPath,
  onClose,
  onImport,
  onDeleteSubscription,
  onTestLatency,
  onSetWorkspaceProxy,
  onSetBinaryPath,
}: ProxyManagerDialogProps) {
  const [loadedData, setLoadedData] = useState<{
    subscriptions: ProxySubscription[]
    nodes: ProxyNode[]
  } | null>(null)
  const [activeMode, setActiveMode] = useState<WorkspaceProxyMode>(workspace.proxy.mode)
  const [subName, setSubName] = useState('')
  const [subUrl, setSubUrl] = useState('')
  const [subContent, setSubContent] = useState('')
  const [customUrl, setCustomUrl] = useState(workspace.proxy.customUrl ?? '')
  const [customUrlFocused, setCustomUrlFocused] = useState(false)
  const [showCustomUrl, setShowCustomUrl] = useState(false)
  const [binaryInput, setBinaryInput] = useState(defaultBinaryPath ?? '')
  const [confirmDeleteSubId, setConfirmDeleteSubId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refreshProxyData = async (): Promise<void> => {
    try {
      const data = await window.browserApi.getProxyData()
      setLoadedData(data)
    } catch {
      // Fall back to props if unavailable
    }
  }

  useEffect(() => {
    setActiveMode(workspace.proxy.mode)
    setCustomUrl(workspace.proxy.customUrl ?? '')
    setShowCustomUrl(false)
    setConfirmDeleteSubId(null)
    setError(null)
  }, [workspace.id, workspace.proxy.mode, workspace.proxy.customUrl, open])

  useEffect(() => {
    setBinaryInput(defaultBinaryPath ?? '')
  }, [defaultBinaryPath, open])

  useEffect(() => {
    if (!open) return
    void refreshProxyData()
  }, [open, proxyStatus])

  const effectiveSubscriptions =
    loadedData?.subscriptions ?? (subscriptions.length > 0 ? subscriptions : [])
  const effectiveNodes = loadedData?.nodes ?? (nodes.length > 0 ? nodes : [])

  const wsStatus = proxyStatus.workspaceStatuses[workspace.id]

  const runAction = async (fn: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await fn()
      await refreshProxyData()
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const renderImportFields = (): React.ReactNode => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <Input
          value={subName}
          onChange={(e) => setSubName(e.target.value)}
          placeholder="名称（可选）"
        />
        <Input
          value={subUrl}
          onChange={(e) => setSubUrl(e.target.value)}
          placeholder="订阅链接 URL"
        />
      </div>
      <textarea
        className="wb-input wb-details__textarea"
        value={subContent}
        onChange={(e) => setSubContent(e.target.value)}
        placeholder="或粘贴 Clash YAML / 节点链接（vless:// trojan:// ss:// 等）"
      />
      <Button
        variant="tonal"
        disabled={busy || (!subUrl.trim() && !subContent.trim())}
        onClick={() =>
          void runAction(async () => {
            await onImport({
              name: subName.trim() || '自定义节点组',
              url: subUrl.trim() || undefined,
              content: subContent.trim() || undefined,
            })
            setSubName('')
            setSubUrl('')
            setSubContent('')
          })
        }
      >
        导入节点
      </Button>
    </div>
  )

  return (
    <Dialog
      open={open}
      title={`网络代理 · ${workspace.name}`}
      onClose={onClose}
      backdropClassName="wb-proxy-dialog"
    >
      {error ? <div className="wb-multab-error">{error}</div> : null}

      {wsStatus?.blocked ? (
        <div className="wb-multab-error">
          {wsStatus.error || '代理未就绪，已拦截联网以防直连泄露'}
        </div>
      ) : null}

      <div className="wb-mode-bar" role="tablist" aria-label="代理模式">
        {(
          [
            { id: 'direct', label: '直连' },
            { id: 'system', label: '跟随系统' },
            { id: 'custom', label: '自定义代理' },
            { id: 'managed-node', label: '订阅节点' },
          ] as Array<{ id: WorkspaceProxyMode; label: string }>
        ).map((item) => {
          const selected = activeMode === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              disabled={busy}
              className={`wb-mode-bar__btn ${selected ? 'wb-mode-bar__btn--active' : ''}`}
              onClick={() => {
                setActiveMode(item.id)
                if (item.id === 'direct' || item.id === 'system') {
                  void runAction(() => onSetWorkspaceProxy(workspace.id, { mode: item.id }))
                }
              }}
            >
              <span>
                {item.label}
                {workspace.proxy.mode === item.id && activeMode !== workspace.proxy.mode
                  ? ' ·当前'
                  : ''}
              </span>
              {item.id === 'managed-node' && effectiveNodes.length > 0 ? (
                <span className="wb-mode-bar__badge">{effectiveNodes.length}</span>
              ) : null}
            </button>
          )
        })}
      </div>

      {activeMode === 'custom' ? (
        <form
          className="wb-setting-row"
          style={{ gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault()
            if (!customUrl.trim()) return
            void runAction(async () => {
              await onSetWorkspaceProxy(workspace.id, {
                mode: 'custom',
                customUrl: customUrl.trim(),
              })
            })
          }}
        >
          <Input
            type={!customUrlFocused && !showCustomUrl && customUrl.includes('@') ? 'password' : 'text'}
            value={customUrl}
            onFocus={() => setCustomUrlFocused(true)}
            onBlur={() => setCustomUrlFocused(false)}
            onChange={(e) => setCustomUrl(e.target.value)}
            placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:10808"
          />
          {customUrl.includes('@') ? (
            <Button type="button" variant="text" onClick={() => setShowCustomUrl((prev) => !prev)}>
              {showCustomUrl ? '隐藏' : '显示'}
            </Button>
          ) : null}
          <Button type="submit" variant="filled" disabled={busy || !customUrl.trim()}>
            应用
          </Button>
        </form>
      ) : null}

      {activeMode === 'managed-node' ? (
        <div className="wb-setting-list">
          {effectiveSubscriptions.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {effectiveSubscriptions.map((sub) => (
                <Badge key={sub.id}>
                  <span>
                    {sub.name} ({sub.nodeCount})
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={
                      confirmDeleteSubId === sub.id
                        ? `确认删除订阅 ${sub.name}`
                        : `删除订阅 ${sub.name}`
                    }
                    title={confirmDeleteSubId === sub.id ? '再次点击确认删除该订阅' : '删除订阅'}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      cursor: busy ? 'default' : 'pointer',
                      color: 'inherit',
                      padding: 0,
                      marginLeft: 2,
                      fontWeight: confirmDeleteSubId === sub.id ? 600 : undefined,
                    }}
                    onBlur={() =>
                      setConfirmDeleteSubId((prev) => (prev === sub.id ? null : prev))
                    }
                    onClick={() => {
                      if (confirmDeleteSubId !== sub.id) {
                        setConfirmDeleteSubId(sub.id)
                        return
                      }
                      setConfirmDeleteSubId(null)
                      void runAction(() => onDeleteSubscription(sub.id))
                    }}
                  >
                    {confirmDeleteSubId === sub.id ? '确认删除？' : '✕'}
                  </button>
                </Badge>
              ))}
            </div>
          ) : null}

          {effectiveNodes.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
              {effectiveNodes.map((node) => {
                const bound =
                  workspace.proxy.mode === 'managed-node' && workspace.proxy.nodeId === node.id
                return (
                  <div
                    key={node.id}
                    className="wb-setting-row"
                    style={{
                      padding: '7px 10px',
                      borderColor: bound ? 'var(--wb-sys-color-primary)' : undefined,
                    }}
                  >
                    <div className="wb-setting-row__main" style={{ flex: 1 }}>
                      <div
                        className="wb-setting-row__title"
                        style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' }}
                      >
                        {node.name}
                      </div>
                      <div className="wb-setting-row__sub">
                        {node.protocol.toUpperCase()}
                        {node.latencyMs !== undefined
                          ? node.latencyMs === null || node.latencyMs < 0
                            ? ' · 超时/不可用'
                            : ` · ${node.latencyMs}ms`
                          : ''}
                      </div>
                    </div>
                    <Button variant="text" disabled={busy} onClick={() => void runAction(() => onTestLatency(node.id))}>
                      测速
                    </Button>
                    <Button
                      variant={bound ? 'filled' : 'tonal'}
                      disabled={busy}
                      onClick={() =>
                        void runAction(() =>
                          onSetWorkspaceProxy(workspace.id, { mode: 'managed-node', nodeId: node.id }),
                        )
                      }
                    >
                      {bound ? '已选用' : '使用'}
                    </Button>
                  </div>
                )
              })}
            </div>
          ) : (
            renderImportFields()
          )}

          {effectiveNodes.length > 0 ? (
            <details className="wb-details">
              <summary>导入新订阅 / 节点</summary>
              <div className="wb-details__body">{renderImportFields()}</div>
            </details>
          ) : null}
        </div>
      ) : null}

      {wsStatus?.error && !wsStatus?.blocked ? (
        <div className="wb-multab-error">{wsStatus.error}</div>
      ) : null}

      <details className="wb-details">
        <summary>
          高级 · 代理内核（{proxyStatus.running ? '运行中' : proxyStatus.binaryFound ? '已就绪' : '未检测'}）
        </summary>
        <div className="wb-details__body">
          <div style={{ display: 'flex', gap: 8 }}>
            <Input
              value={binaryInput}
              onChange={(e) => setBinaryInput(e.target.value)}
              placeholder="可选：mihomo 可执行文件路径"
            />
            <Button
              variant="outlined"
              disabled={busy}
              onClick={() => void runAction(() => onSetBinaryPath(binaryInput))}
            >
              检测
            </Button>
          </div>
        </div>
      </details>
    </Dialog>
  )
}
