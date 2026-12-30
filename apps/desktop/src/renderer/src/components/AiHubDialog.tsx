import { useEffect, useState } from 'react'
import type {
  AppSettings,
  BatchJob,
  LLMProviderConfig,
  McpHostStatus,
  McpServerConfig,
  SkillDefinition,
  Workspace,
} from '@wb/contracts'
import { Badge, Button, Dialog, Input } from '@wb/ui-kit'
import { formatIpcError } from '../utils/format-error.js'

export interface AiHubDialogProps {
  open: boolean
  workspaces: Workspace[]
  activeWorkspace: Workspace
  settings: AppSettings
  mcpHostStatus: McpHostStatus
  onClose: () => void
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>
  onRunSkillInWorkspace: (skillId: string) => Promise<void>
}

type HubTab = 'llm' | 'skills' | 'mcp' | 'batch'
type McpClientPreset = 'chatgpt' | 'codex' | 'claude'

const DEFAULT_MCP_PORT = 19388

export function AiHubDialog({
  open,
  workspaces,
  activeWorkspace,
  settings,
  mcpHostStatus,
  onClose,
  onUpdateSettings,
  onRunSkillInWorkspace,
}: AiHubDialogProps) {
  const [tab, setTab] = useState<HubTab>('llm')
  const [skills, setSkills] = useState<SkillDefinition[]>([])
  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([])
  const [batchJobs, setBatchJobs] = useState<BatchJob[]>([])

  // LLM Provider editor state
  const activeProvider: LLMProviderConfig =
    settings.llmProviders.find((p) => p.id === settings.activeLlmProviderId) ??
    settings.llmProviders[0]!
  const [apiKey, setApiKey] = useState(activeProvider?.apiKey ?? '')
  const [baseUrl, setBaseUrl] = useState(activeProvider?.baseUrl ?? '')
  const [model, setModel] = useState(activeProvider?.model ?? '')

  // Skill editor state
  const [skillName, setSkillName] = useState('')
  const [skillPrompt, setSkillPrompt] = useState('')

  // External MCP client editor
  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')

  // Batch Job state
  const [selectedWsIds, setSelectedWsIds] = useState<string[]>([])
  const [batchPrompt, setBatchPrompt] = useState('检查当前页面并总结重点')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [mcpBusy, setMcpBusy] = useState(false)
  const [mcpError, setMcpError] = useState<string | null>(null)
  const [mcpClientPreset, setMcpClientPreset] = useState<McpClientPreset>('chatgpt')
  const [portDraft, setPortDraft] = useState<string>(String(DEFAULT_MCP_PORT))
  const [liveMcpStatus, setLiveMcpStatus] = useState<McpHostStatus | null>(null)

  useEffect(() => {
    if (!open) {
      setLiveMcpStatus(null)
      return
    }
    setApiKey(activeProvider?.apiKey ?? '')
    setBaseUrl(activeProvider?.baseUrl ?? '')
    setModel(activeProvider?.model ?? '')
    setSelectedWsIds(workspaces.map((w) => w.id))
    void window.browserApi.listSkills(activeWorkspace.id).then(setSkills)
    void window.browserApi.listMcpServers(activeWorkspace.id).then(setMcpServers)
    void window.browserApi.listBatchJobs().then(setBatchJobs)
  }, [open, activeWorkspace.id, activeProvider?.id])

  useEffect(() => {
    if (!open || tab !== 'mcp') return
    setMcpError(null)
    void window.browserApi
      .getMcpHostStatus()
      .then((status) => {
        setLiveMcpStatus(status)
        const p = status.config.port > 0 ? status.config.port : DEFAULT_MCP_PORT
        setPortDraft(String(p))
      })
      .catch(() => undefined)
  }, [open, tab, mcpHostStatus.running, mcpHostStatus.endpointUrl])

  const copyTextWithFeedback = async (key: string, value: string): Promise<void> => {
    await navigator.clipboard?.writeText(value)
    setCopiedKey(key)
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev))
    }, 1800)
  }

  const runMcpAction = async (fn: () => Promise<McpHostStatus>): Promise<void> => {
    if (mcpBusy) return
    setMcpBusy(true)
    setMcpError(null)
    try {
      const nextStatus = await fn()
      setLiveMcpStatus(nextStatus)
      const p = nextStatus.config.port > 0 ? nextStatus.config.port : DEFAULT_MCP_PORT
      setPortDraft(String(p))
    } catch (err) {
      setMcpError(formatIpcError(err))
    } finally {
      setMcpBusy(false)
    }
  }

  const handleSaveProvider = async (): Promise<void> => {
    setBusy(true)
    try {
      const next = settings.llmProviders.map((p) =>
        p.id === activeProvider.id ? { ...p, apiKey, baseUrl, model, enabled: true } : p,
      )
      await onUpdateSettings({ llmProviders: next, activeLlmProviderId: activeProvider.id })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="AI 配置"
      onClose={onClose}
      backdropClassName="wb-compact-dialog wb-ai-hub-dialog"
    >
      <div className="wb-mode-bar" role="tablist" aria-label="AI 配置分区">
        {(
          [
            { id: 'llm', label: '模型' },
            { id: 'skills', label: '技能' },
            { id: 'mcp', label: 'MCP' },
            { id: 'batch', label: '批量任务' },
          ] as Array<{ id: HubTab; label: string }>
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`wb-mode-bar__btn ${tab === item.id ? 'wb-mode-bar__btn--active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'llm' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {settings.llmProviders.map((p) => (
              <Button
                key={p.id}
                variant={p.id === activeProvider.id ? 'filled' : 'outlined'}
                onClick={async () => {
                  await onUpdateSettings({ activeLlmProviderId: p.id })
                  setApiKey(p.apiKey ?? '')
                  setBaseUrl(p.baseUrl)
                  setModel(p.model)
                }}
              >
                {p.name}
              </Button>
            ))}
          </div>
          <label className="wb-field-label">
            API 地址
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          </label>
          <label className="wb-field-label">
            模型
            <Input value={model} onChange={(e) => setModel(e.target.value)} />
          </label>
          {activeProvider.kind !== 'ollama' ? (
            <label className="wb-field-label">
              API Key
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
              />
            </label>
          ) : null}
          <Button variant="filled" disabled={busy} onClick={() => void handleSaveProvider()}>
            保存
          </Button>
        </div>
      ) : null}

      {tab === 'skills' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="wb-setting-list" style={{ maxHeight: 230, overflowY: 'auto' }}>
            {skills.map((skill) => (
              <div key={skill.id} className="wb-setting-row" title={skill.description}>
                <div className="wb-setting-row__main" style={{ flex: 1 }}>
                  <div className="wb-setting-row__title">
                    <span>{skill.name}</span>
                    {skill.builtIn ? <Badge>内置</Badge> : <Badge tone="primary">自定义</Badge>}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
                  <Button
                    variant="tonal"
                    onClick={async () => {
                      await onRunSkillInWorkspace(skill.id)
                      onClose()
                    }}
                  >
                    运行
                  </Button>
                  {!skill.builtIn ? (
                    <Button
                      variant="danger"
                      onClick={async () => {
                        const next = await window.browserApi.deleteSkill(skill.id)
                        setSkills(next)
                      }}
                    >
                      删
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <details className="wb-details">
            <summary>新建技能</summary>
            <div className="wb-details__body">
              <Input
                value={skillName}
                onChange={(e) => setSkillName(e.target.value)}
                placeholder="名称（如：提取订单）"
              />
              <textarea
                className="wb-input wb-details__textarea"
                value={skillPrompt}
                onChange={(e) => setSkillPrompt(e.target.value)}
                placeholder="执行指令…"
              />
              <Button
                variant="filled"
                disabled={!skillName.trim() || !skillPrompt.trim()}
                onClick={async () => {
                  const next = await window.browserApi.saveSkill({
                    id: `custom_${Date.now()}`,
                    name: skillName.trim(),
                    description: skillPrompt.trim().slice(0, 60),
                    promptTemplate: skillPrompt.trim(),
                    allowedTools: ['get_page_snapshot', 'click_element', 'type_text'],
                    scope: 'global',
                  })
                  setSkills(next)
                  setSkillName('')
                  setSkillPrompt('')
                }}
              >
                保存技能
              </Button>
            </div>
          </details>
        </div>
      ) : null}

      {tab === 'mcp' ? (() => {
        const displayMcp = liveMcpStatus ?? mcpHostStatus
        const allowedWs = displayMcp.config.allowedWorkspaceIds
        const isAllAllowed = allowedWs === 'all'
        const allowedIds = isAllAllowed ? workspaces.map((w) => w.id) : allowedWs
        const authorizedCount = isAllAllowed
          ? workspaces.length
          : workspaces.filter((w) => allowedIds.includes(w.id)).length
        const tunnel = displayMcp.tunnel
        const activeSnippet =
          displayMcp.clientSnippets?.[mcpClientPreset] ?? displayMcp.clientSnippet
        const formattedPin =
          tunnel?.pairingPin && tunnel.pairingPin.length === 6
            ? `${tunnel.pairingPin.slice(0, 3)} ${tunnel.pairingPin.slice(3)}`
            : tunnel?.pairingPin ?? ''

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {mcpError ? <div className="wb-multab-error">{mcpError}</div> : null}

            <div className="wb-setting-row">
              <div className="wb-setting-row__main" style={{ flex: 1 }}>
                <span className="wb-setting-row__title">内置 Browser MCP 服务</span>
                <span className="wb-setting-row__sub">
                  {displayMcp.running
                    ? displayMcp.endpointUrl
                    : displayMcp.lastError
                      ? `启动失败：${displayMcp.lastError}`
                      : '已关闭'}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                <Button
                  variant="text"
                  disabled={mcpBusy}
                  onClick={() => void runMcpAction(() => window.browserApi.rotateMcpToken())}
                >
                  重置令牌
                </Button>
                <button
                  type="button"
                  role="switch"
                  disabled={mcpBusy}
                  aria-checked={displayMcp.config.enabled}
                  aria-label="启用内置 MCP 服务"
                  className={`wb-switch-btn ${displayMcp.config.enabled ? 'wb-switch-btn--on' : ''}`}
                  onClick={() => {
                    const nextEnabled = !displayMcp.config.enabled
                    const patch: Partial<AppSettings['mcpHost']> = { enabled: nextEnabled }
                    if (nextEnabled) {
                      if (displayMcp.config.port === 0) {
                        patch.port = DEFAULT_MCP_PORT
                      }
                      if (
                        displayMcp.config.allowedWorkspaceIds !== 'all' &&
                        displayMcp.config.allowedWorkspaceIds.length === 0
                      ) {
                        patch.allowedWorkspaceIds = [activeWorkspace.id]
                      }
                    }
                    void runMcpAction(() => window.browserApi.updateMcpHostConfig(patch))
                  }}
                />
              </div>
            </div>

            <div className="wb-setting-row" style={{ gap: 8 }}>
              <span style={{ fontSize: 12, flex: 'none', color: 'var(--wb-sys-color-on-surface-variant)' }}>
                本地端口
              </span>
              <Input
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
                placeholder={String(DEFAULT_MCP_PORT)}
                style={{ width: 110 }}
              />
              <Button
                variant="tonal"
                disabled={mcpBusy}
                onClick={() => {
                  const parsed = Number.parseInt(portDraft, 10)
                  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
                    setMcpError('端口范围需在 1024 ~ 65535 之间')
                    return
                  }
                  void runMcpAction(() => window.browserApi.updateMcpHostConfig({ port: parsed }))
                }}
              >
                保存端口
              </Button>
            </div>

            <div
              className="wb-setting-row"
              style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="wb-setting-row__title">授权外部 AI 访问的工作区</span>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={isAllAllowed}
                    disabled={mcpBusy}
                    onChange={(e) => {
                      const nextAllowed = e.target.checked ? 'all' : [activeWorkspace.id]
                      void runMcpAction(() =>
                        window.browserApi.updateMcpHostConfig({ allowedWorkspaceIds: nextAllowed }),
                      )
                    }}
                  />
                  <span>授权全部</span>
                </label>
              </div>
              {displayMcp.running && authorizedCount === 0 ? (
                <div className="wb-multab-error">当前未授权任何工作区，外部 AI 将无法看到标签页</div>
              ) : null}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                {workspaces.map((ws) => {
                  const checked = isAllAllowed || allowedIds.includes(ws.id)
                  return (
                    <label
                      key={ws.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        fontSize: 12,
                        cursor: isAllAllowed ? 'default' : 'pointer',
                        opacity: isAllAllowed ? 0.72 : 1,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={mcpBusy || isAllAllowed}
                        onChange={(e) => {
                          const base = Array.isArray(allowedWs) ? allowedWs : []
                          const nextIds = e.target.checked
                            ? Array.from(new Set([...base, ws.id]))
                            : base.filter((id) => id !== ws.id)
                          void runMcpAction(() =>
                            window.browserApi.updateMcpHostConfig({ allowedWorkspaceIds: nextIds }),
                          )
                        }}
                      />
                      <span>{ws.name}</span>
                    </label>
                  )
                })}
              </div>
            </div>

            <div
              className="wb-setting-row"
              style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div className="wb-setting-row__main" style={{ flex: 1 }}>
                  <span className="wb-setting-row__title">ChatGPT 桌面端 / 网页端远程隧道（OAuth）</span>
                  <span className="wb-setting-row__sub">
                    {tunnel?.running
                      ? 'HTTPS 隧道运行中，关闭即刻断开并吊销授权'
                      : tunnel?.starting
                        ? '正在启动 Cloudflare 安全隧道…'
                        : '生成公网 HTTPS 地址与 6 位配对码，供 ChatGPT 添加自定义 MCP'}
                  </span>
                </div>
                <Button
                  variant={tunnel?.running ? 'danger' : 'filled'}
                  disabled={mcpBusy || (!tunnel?.running && !displayMcp.running)}
                  onClick={() =>
                    void runMcpAction(() =>
                      tunnel?.running
                        ? window.browserApi.stopMcpTunnel()
                        : window.browserApi.startMcpTunnel(),
                    )
                  }
                >
                  {tunnel?.running ? '断开远程隧道' : mcpBusy ? '连接中…' : '开启 ChatGPT 远程隧道'}
                </Button>
              </div>

              {tunnel?.running && tunnel.mcpEndpointUrl ? (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '8px 10px',
                    borderRadius: 'var(--wb-sys-radius-xs)',
                    backgroundColor: 'var(--wb-sys-color-surface-container-lowest)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 11.5, wordBreak: 'break-all', userSelect: 'text' }}>
                      <strong>MCP 地址：</strong>
                      {tunnel.mcpEndpointUrl}
                    </span>
                    <Button
                      variant="tonal"
                      onClick={() => void copyTextWithFeedback('tunnel-url', tunnel.mcpEndpointUrl!)}
                    >
                      {copiedKey === 'tunnel-url' ? '已复制' : '复制地址'}
                    </Button>
                  </div>
                  {tunnel.pairingPin ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 12 }}>
                        <strong>6 位授权配对码：</strong>
                        <code style={{ fontSize: 14, letterSpacing: 2, userSelect: 'text' }}>
                          {formattedPin}
                        </code>
                      </span>
                      <Button
                        variant="tonal"
                        onClick={() => void copyTextWithFeedback('tunnel-pin', tunnel.pairingPin!)}
                      >
                        {copiedKey === 'tunnel-pin' ? '已复制' : '复制配对码'}
                      </Button>
                    </div>
                  ) : null}
                  <span style={{ fontSize: 11, color: 'var(--wb-sys-color-on-surface-variant)' }}>
                    在 ChatGPT 桌面端：设置 → Apps / Connectors → 添加自定义 MCP → 填入上方地址并选 OAuth → 弹出确认页输入 6 位配对码即可。
                  </span>
                </div>
              ) : null}

              {tunnel && !tunnel.binaryFound ? (
                <span style={{ fontSize: 11, color: 'var(--wb-sys-color-on-surface-variant)' }}>
                  提示：尚未检测到 cloudflared（macOS：<code>brew install cloudflared</code>；Windows：<code>winget install Cloudflare.cloudflared</code>）。
                </span>
              ) : null}
              {tunnel?.lastError && !tunnel.running ? (
                <span style={{ fontSize: 11, color: 'var(--wb-sys-color-error, #ef4444)' }}>
                  {tunnel.lastError}
                </span>
              ) : null}
            </div>

            <div className="wb-setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div className="wb-segmented" role="tablist" aria-label="MCP 客户端配置预设">
                  {(
                    [
                      { id: 'chatgpt', label: 'ChatGPT' },
                      { id: 'codex', label: 'Codex' },
                      { id: 'claude', label: 'Claude / Cursor' },
                    ] as Array<{ id: McpClientPreset; label: string }>
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={mcpClientPreset === item.id}
                      className={`wb-segmented__item ${
                        mcpClientPreset === item.id ? 'wb-segmented__item--active' : ''
                      }`}
                      onClick={() => setMcpClientPreset(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <Button
                  variant="tonal"
                  onClick={async () => {
                    const latest = await window.browserApi.getMcpHostStatus().catch(() => displayMcp)
                    const text =
                      latest.clientSnippets?.[mcpClientPreset] ?? latest.clientSnippet
                    await copyTextWithFeedback(`snippet-${mcpClientPreset}`, text)
                  }}
                >
                  {copiedKey === `snippet-${mcpClientPreset}` ? '已复制' : '复制配置'}
                </Button>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: 8,
                  fontSize: 11,
                  borderRadius: 'var(--wb-sys-radius-xs)',
                  backgroundColor: 'var(--wb-sys-color-surface-container-lowest)',
                  overflowX: 'auto',
                  userSelect: 'text',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                }}
              >
                {activeSnippet}
              </pre>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <Input value={mcpName} onChange={(e) => setMcpName(e.target.value)} placeholder="外部 MCP 名称" />
              <Input value={mcpUrl} onChange={(e) => setMcpUrl(e.target.value)} placeholder="http://127.0.0.1:3001/mcp" />
              <Button
                variant="filled"
                disabled={!mcpName.trim() || !mcpUrl.trim()}
                onClick={async () => {
                  const next = await window.browserApi.saveMcpServer({
                    id: `mcp_${Date.now()}`,
                    name: mcpName.trim(),
                    transport: 'http',
                    url: mcpUrl.trim(),
                    enabled: true,
                    scope: 'global',
                  })
                  setMcpServers(next)
                  setMcpName('')
                  setMcpUrl('')
                }}
              >
                添加
              </Button>
            </div>
            {mcpServers.map((srv) => (
              <div key={srv.id} className="wb-setting-row" style={{ padding: '6px 10px' }}>
                <span style={{ fontSize: 12 }}>
                  {srv.name} ({srv.url})
                </span>
                <Button
                  variant="danger"
                  onClick={async () => setMcpServers(await window.browserApi.deleteMcpServer(srv.id))}
                >
                  移除
                </Button>
              </div>
            ))}
          </div>
        )
      })() : null}

      {tab === 'batch' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {workspaces.map((ws) => {
              const checked = selectedWsIds.includes(ws.id)
              return (
                <label
                  key={ws.id}
                  style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, cursor: 'pointer' }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setSelectedWsIds((prev) =>
                        e.target.checked ? [...prev, ws.id] : prev.filter((id) => id !== ws.id),
                      )
                    }
                  />
                  <span>{ws.name}</span>
                </label>
              )
            })}
          </div>
          <Input value={batchPrompt} onChange={(e) => setBatchPrompt(e.target.value)} placeholder="输入任务指令…" />
          <Button
            variant="filled"
            disabled={busy || selectedWsIds.length === 0 || !batchPrompt.trim()}
            onClick={async () => {
              setBusy(true)
              try {
                await window.browserApi.runBatchJob({
                  name: '多工作区任务',
                  prompt: batchPrompt.trim(),
                  workspaceIds: selectedWsIds,
                })
                setBatchJobs(await window.browserApi.listBatchJobs())
              } finally {
                setBusy(false)
              }
            }}
          >
            在 {selectedWsIds.length} 个工作区执行
          </Button>
          {batchJobs.slice(0, 3).map((job) => (
            <div key={job.id} className="wb-setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
              <strong style={{ fontSize: 12 }}>
                {job.name} — {job.status}
              </strong>
              {Object.values(job.results).map((res) => (
                <div key={res.workspaceId} style={{ fontSize: 11, color: 'var(--wb-sys-color-on-surface-variant)' }}>
                  • {res.workspaceId}: [{res.status}] {res.summary ?? res.error ?? ''}
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </Dialog>
  )
}
