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
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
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
    void window.browserApi.getMcpHostStatus().then(setLiveMcpStatus).catch(() => undefined)
  }, [open, tab, mcpHostStatus.running, mcpHostStatus.endpointUrl])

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
      backdropClassName="wb-compact-dialog"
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
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="wb-setting-row">
              <div className="wb-setting-row__main" style={{ flex: 1 }}>
                <span className="wb-setting-row__title">内置 Browser MCP 服务</span>
                <span className="wb-setting-row__sub">
                  {displayMcp.running ? displayMcp.endpointUrl : '已关闭'}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                <Button
                  variant="tonal"
                  onClick={async () => {
                    const latest = await window.browserApi.getMcpHostStatus().catch(() => displayMcp)
                    await navigator.clipboard?.writeText(latest.clientSnippet)
                    setCopied(true)
                    setTimeout(() => setCopied(false), 1800)
                  }}
                >
                  {copied ? '已复制' : '复制配置'}
                </Button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={displayMcp.config.enabled}
                  aria-label="启用内置 MCP 服务"
                  className={`wb-switch-btn ${displayMcp.config.enabled ? 'wb-switch-btn--on' : ''}`}
                  onClick={async () => {
                    const nextStatus = await window.browserApi.updateMcpHostConfig({
                      enabled: !displayMcp.config.enabled,
                    })
                    setLiveMcpStatus(nextStatus)
                  }}
                />
              </div>
            </div>

            <details className="wb-details">
              <summary>查看客户端配置 JSON</summary>
              <div className="wb-details__body">
                <pre
                  style={{
                    margin: 0,
                    padding: 8,
                    fontSize: 11,
                    borderRadius: 'var(--wb-sys-radius-xs)',
                    backgroundColor: 'var(--wb-sys-color-surface-container-lowest)',
                    overflowX: 'auto',
                    userSelect: 'text',
                  }}
                >
                  {displayMcp.clientSnippet}
                </pre>
              </div>
            </details>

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
