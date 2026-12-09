import { useEffect, useState } from 'react'
import type { WebRtcPolicy, Workspace, WorkspaceIsolationConfig } from '@wb/contracts'
import { Badge, Button, Dialog, Input } from '@wb/ui-kit'
import { HelpCircle, Trash2 } from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'
import { ConfirmDialog } from './ConfirmDialog.js'

const UA_PRESETS: Array<{ id: string; label: string; value: string }> = [
  { id: 'default', label: '默认浏览器标识', value: '' },
  {
    id: 'chrome-win',
    label: 'Chrome (Windows)',
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  },
  {
    id: 'chrome-mac',
    label: 'Chrome (macOS)',
    value:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  },
  {
    id: 'edge-win',
    label: 'Edge (Windows)',
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 Edg/134.0.0.0',
  },
  {
    id: 'firefox-mac',
    label: 'Firefox (macOS)',
    value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0',
  },
  {
    id: 'firefox-win',
    label: 'Firefox (Windows)',
    value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0',
  },
]

function resolveUaPresetId(ua: string): string {
  const trimmed = ua.trim()
  const matched = UA_PRESETS.find((p) => p.value === trimmed)
  return matched ? matched.id : 'custom'
}

export interface SecurityGuardDialogProps {
  open: boolean
  workspaces: Workspace[]
  activeWorkspace: Workspace
  onClose: () => void
  onUpdateIsolation: (workspaceId: string, isolation: Partial<WorkspaceIsolationConfig>) => Promise<void>
  onClearWorkspaceData: (workspaceId: string) => Promise<void>
}

export function SecurityGuardDialog({
  open,
  workspaces,
  activeWorkspace,
  onClose,
  onUpdateIsolation,
  onClearWorkspaceData,
}: SecurityGuardDialogProps) {
  const [selectedWsId, setSelectedWsId] = useState(activeWorkspace.id)
  const [userAgent, setUserAgent] = useState('')
  const [uaPresetId, setUaPresetId] = useState('default')
  const [acceptLanguage, setAcceptLanguage] = useState('')
  const [webrtcPolicy, setWebrtcPolicy] = useState<WebRtcPolicy>('default')
  const [persistSessionCookies, setPersistSessionCookies] = useState(true)
  const [busy, setBusy] = useState(false)
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setConfirmClearOpen(false)
      return
    }
    setSelectedWsId(activeWorkspace.id)
    setNotice(null)
    setError(null)
  }, [open, activeWorkspace.id])

  const selectedWs = workspaces.find((w) => w.id === selectedWsId) ?? activeWorkspace

  useEffect(() => {
    if (!open) {
      setConfirmClearOpen(false)
      return
    }
    const ua = selectedWs.isolation.userAgent ?? ''
    setUserAgent(ua)
    setUaPresetId(resolveUaPresetId(ua))
    setAcceptLanguage(selectedWs.isolation.acceptLanguage ?? '')
    setWebrtcPolicy(selectedWs.isolation.webrtcPolicy)
    setPersistSessionCookies(selectedWs.isolation.persistSessionCookies !== false)
  }, [open, selectedWs])

  const updateIsolationPatch = async (
    patch: Partial<WorkspaceIsolationConfig>,
    successMsg?: string,
  ): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await onUpdateIsolation(selectedWs.id, patch)
      if (successMsg) setNotice(successMsg)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleClearData = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await onClearWorkspaceData(selectedWs.id)
      setNotice(`已清除「${selectedWs.name}」的缓存与 Cookie`)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const hasCustomAdvanced = Boolean(
    selectedWs.isolation.userAgent?.trim() || selectedWs.isolation.acceptLanguage?.trim(),
  )
  const isWindowsHost =
    typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent)

  return (
    <Dialog
      open={open}
      title="隐私与隔离"
      onClose={onClose}
      backdropClassName="wb-privacy-dialog"
    >
      <div className="wb-field-label">
        <span>工作区</span>
        <div className="wb-color-swatches">
          {workspaces.map((ws) => (
            <Button
              key={ws.id}
              variant={ws.id === selectedWs.id ? 'filled' : 'outlined'}
              onClick={() => {
                setSelectedWsId(ws.id)
                setNotice(null)
                setError(null)
              }}
            >
              {ws.name}
            </Button>
          ))}
        </div>
      </div>

      {notice ? <div className="wb-multab-notice">{notice}</div> : null}
      {error ? <div className="wb-multab-error">{error}</div> : null}

      <div className="wb-setting-list">
        <div className="wb-setting-row">
          <div className="wb-setting-row__main">
            <span className="wb-setting-row__title">防 IP 泄露（WebRTC）</span>
            <span className="wb-setting-row__sub">
              开启后将禁止 WebRTC 直连 UDP，可防止代理模式下泄露真实 IP；直连或系统网络下开启可能导致直播视频、监控画面或在线会议黑屏。
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={webrtcPolicy === 'disable_non_proxied_udp'}
            aria-label="防 IP 泄露"
            disabled={busy}
            className={`wb-switch-btn ${webrtcPolicy === 'disable_non_proxied_udp' ? 'wb-switch-btn--on' : ''}`}
            onClick={() => {
              const next: WebRtcPolicy =
                webrtcPolicy === 'disable_non_proxied_udp' ? 'default' : 'disable_non_proxied_udp'
              setWebrtcPolicy(next)
              void updateIsolationPatch({ webrtcPolicy: next })
            }}
          />
        </div>

        <div className="wb-setting-row">
          <div className="wb-setting-row__main">
            <span className="wb-setting-row__title">记住登录状态</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={persistSessionCookies}
            aria-label="记住登录状态"
            disabled={busy}
            className={`wb-switch-btn ${persistSessionCookies ? 'wb-switch-btn--on' : ''}`}
            onClick={() => {
              const next = !persistSessionCookies
              setPersistSessionCookies(next)
              void updateIsolationPatch({ persistSessionCookies: next })
            }}
          />
        </div>

        <div className="wb-setting-row">
          <div className="wb-setting-row__main">
            <span className="wb-setting-row__title">空间缓存与 Cookie</span>
          </div>
          <Button variant="danger" disabled={busy} onClick={() => setConfirmClearOpen(true)}>
            <Trash2 size={13} />
            清除数据
          </Button>
        </div>

        <div className="wb-setting-row" style={{ alignItems: 'flex-start', gap: 10 }}>
          <div className="wb-setting-row__main" style={{ flex: 1 }}>
            <span className="wb-setting-row__title">通行密钥 / 安全密钥（WebAuthn）</span>
            <span className="wb-setting-row__sub">
              {isWindowsHost
                ? '当前系统支持原生 Windows Hello 通行密钥与安全密钥验证。'
                : '为避免 macOS / Linux 缺少原生 Passkey 弹窗导致微软 / Outlook 等登录挂起，已通过 Permissions-Policy 默认禁用 WebAuthn；请改用密码、动态口令（TOTP）或短信验证码登录。'}
            </span>
          </div>
          <Badge tone={isWindowsHost ? 'primary' : 'neutral'}>
            {isWindowsHost ? 'Windows Hello 可用' : '已禁用 (macOS / Linux)'}
          </Badge>
        </div>
      </div>

      <details className="wb-details">
        <summary style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span>高级 · 浏览器标识与语言</span>
          {hasCustomAdvanced ? <Badge tone="primary">已自定义</Badge> : null}
        </summary>
        <div className="wb-details__body">
          <label className="wb-field-label">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              浏览器标识 (UA)
              <span
                className="wb-help-icon"
                title="如遇 Google 登录提示不安全，可先清除空间数据，必要时切换 Firefox 预设登录"
              >
                <HelpCircle size={13} />
              </span>
            </span>
            <select
              className="wb-input"
              value={uaPresetId}
              onChange={(e) => {
                const nextId = e.target.value
                setUaPresetId(nextId)
                const preset = UA_PRESETS.find((p) => p.id === nextId)
                if (preset) {
                  setUserAgent(preset.value)
                }
              }}
            >
              {UA_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
              <option value="custom">自定义</option>
            </select>
          </label>

          {uaPresetId === 'custom' ? (
            <Input
              value={userAgent}
              onChange={(e) => setUserAgent(e.target.value)}
              placeholder="Mozilla/5.0 ..."
              spellCheck={false}
            />
          ) : null}

          <label className="wb-field-label">
            请求语言
            <Input
              value={acceptLanguage}
              onChange={(e) => setAcceptLanguage(e.target.value)}
              placeholder="zh-CN,zh;q=0.9,en;q=0.8"
              spellCheck={false}
            />
          </label>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button
              variant="filled"
              disabled={busy}
              onClick={() =>
                void updateIsolationPatch(
                  {
                    userAgent: userAgent.trim() || undefined,
                    acceptLanguage: acceptLanguage.trim() || undefined,
                  },
                  `已保存「${selectedWs.name}」高级配置`,
                )
              }
            >
              保存
            </Button>
          </div>
        </div>
      </details>

      <ConfirmDialog
        open={confirmClearOpen}
        title="确认清除工作区数据"
        description={`确定要清空工作区「${selectedWs.name}」的 Cookie、缓存与已保存密码吗？相关站点登录状态将会失效。`}
        confirmLabel="确认清除"
        danger
        busy={busy}
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={async () => {
          await handleClearData()
          setConfirmClearOpen(false)
        }}
      />
    </Dialog>
  )
}
