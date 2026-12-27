import { useEffect, useMemo, useRef, useState } from 'react'
import {
  HOME_CATEGORY_ID,
  type ApplyCustomPackResult,
  type ApplyMultabRolePacksResult,
  type MultabRolePackId,
  type MultabRolePackInfo,
  type MultabState,
  type WorkspaceId,
} from '@wb/contracts'
import { Button, Dialog } from '@wb/ui-kit'
import {
  Building2,
  Check,
  Compass,
  Copy,
  Download,
  Globe,
  Layout,
  Link2,
  RefreshCw,
  Share2,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'

export interface RolePacksDialogProps {
  open: boolean
  packs: MultabRolePackInfo[]
  multabState: MultabState
  workspaceId: WorkspaceId
  onClose: () => void
  onApply: (packIds: MultabRolePackId[]) => Promise<ApplyMultabRolePacksResult>
  onToast?: (message: string) => void
}

type RolePacksTab = 'builtin' | 'subscribe' | 'create'

function RolePackIcon({ icon }: { icon: string }) {
  if (icon === 'globe') return <Globe size={18} strokeWidth={1.9} />
  if (icon === 'hotel') return <Building2 size={18} strokeWidth={1.9} />
  if (icon === 'terminal') return <Terminal size={18} strokeWidth={1.9} />
  if (icon === 'layout') return <Layout size={18} strokeWidth={1.9} />
  return <Compass size={18} strokeWidth={1.9} />
}

function summarizeApplyResult(res: ApplyCustomPackResult, prefix: string): string {
  const parts: string[] = []
  if (res.addedCategories > 0) parts.push(`新增 ${res.addedCategories} 个分组`)
  if (res.addedItems > 0) parts.push(`导入 ${res.addedItems} 个网址`)
  if (res.skippedDuplicates > 0) parts.push(`跳过 ${res.skippedDuplicates} 个重复项`)
  if (parts.length === 0) parts.push('所有网址均已存在，已是最新')
  return `${prefix}「${res.packName}」：${parts.join('，')}`
}

export function RolePacksDialog({
  open,
  packs,
  multabState,
  workspaceId,
  onClose,
  onApply,
  onToast,
}: RolePacksDialogProps) {
  const [activeTab, setActiveTab] = useState<RolePacksTab>('builtin')
  const [selected, setSelected] = useState<MultabRolePackId[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)

  // Subscribe & Import tab state
  const [subUrlInput, setSubUrlInput] = useState('')
  const [importJsonDraft, setImportJsonDraft] = useState('')

  // Create & Distribute tab state
  const [packName, setPackName] = useState('')
  const [packSubtitle, setPackSubtitle] = useState('')
  const [packAuthor, setPackAuthor] = useState('')
  const [selectedCatIds, setSelectedCatIds] = useState<string[]>([])
  const [copiedPackJson, setCopiedPackJson] = useState(false)

  const appliedPackIds = multabState.appliedRolePacks ?? []
  const subscriptions = multabState.packSubscriptions ?? []

  const exportableCategories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of multabState.items) {
      counts.set(item.categoryId, (counts.get(item.categoryId) ?? 0) + 1)
    }
    return multabState.categories.map((cat) => ({
      ...cat,
      itemCount: counts.get(cat.id) ?? 0,
    }))
  }, [multabState.categories, multabState.items])

  const selectedExportItemCount = useMemo(() => {
    const picked = new Set(selectedCatIds)
    let sum = 0
    for (const cat of exportableCategories) {
      if (picked.has(cat.id)) sum += cat.itemCount
    }
    return sum
  }, [exportableCategories, selectedCatIds])

  const wasOpenRef = useRef(false)
  const exportableCategoriesRef = useRef(exportableCategories)
  exportableCategoriesRef.current = exportableCategories

  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = open
    if (!open || wasOpen) return
    setError(null)
    setFeedback(null)
    setBusy(false)
    setSelected([])
    setCopiedPackJson(false)
    const nonHomeNonEmpty = exportableCategoriesRef.current
      .filter((c) => c.id !== HOME_CATEGORY_ID && c.itemCount > 0)
      .map((c) => c.id)
    setSelectedCatIds(nonHomeNonEmpty)
  }, [open])

  const switchTab = (next: RolePacksTab): void => {
    setActiveTab(next)
    setError(null)
    setFeedback(null)
  }

  const togglePack = (id: MultabRolePackId): void => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  const handleConfirmBuiltin = async (): Promise<void> => {
    if (selected.length === 0 || busy) return
    setBusy(true)
    setError(null)
    try {
      await onApply(selected)
      onClose()
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSubscribeUrl = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!subUrlInput.trim() || busy) return
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const res = await window.browserApi.subscribeMultabPackUrl(subUrlInput.trim(), workspaceId)
      const msg = summarizeApplyResult(res, '已订阅')
      setFeedback(msg)
      setSubUrlInput('')
      onToast?.(msg)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshSub = async (subscriptionId: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const res = await window.browserApi.refreshMultabPackSubscription(subscriptionId, workspaceId)
      const msg = summarizeApplyResult(res, '已更新')
      setFeedback(msg)
      onToast?.(msg)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveSub = async (subscriptionId: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      await window.browserApi.removeMultabPackSubscription(subscriptionId)
      setFeedback('已取消该场景包订阅（已导入的书签会保留）')
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleImportPackFile = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const res = await window.browserApi.importCustomRolePackFile()
      if (res) {
        const msg = summarizeApplyResult(res, '已导入')
        setFeedback(msg)
        onToast?.(msg)
      }
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleImportPackText = async (): Promise<void> => {
    if (!importJsonDraft.trim() || busy) return
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const res = await window.browserApi.importCustomRolePackText(importJsonDraft.trim())
      const msg = summarizeApplyResult(res, '已导入')
      setFeedback(msg)
      setImportJsonDraft('')
      onToast?.(msg)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const buildExportInput = () => ({
    name: packName.trim(),
    ...(packSubtitle.trim() ? { subtitle: packSubtitle.trim() } : {}),
    ...(packAuthor.trim() ? { author: packAuthor.trim() } : {}),
    categoryIds: selectedCatIds,
  })

  const handleExportPackFile = async (): Promise<void> => {
    if (busy || !packName.trim() || selectedExportItemCount === 0) return
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const ok = await window.browserApi.exportCustomRolePackFile(buildExportInput())
      if (ok) {
        setFeedback('已导出场景包文件（.mulpack.json），可直接发给同事导入或托管为订阅链接')
      }
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCopyPackJson = async (): Promise<void> => {
    if (busy || !packName.trim() || selectedExportItemCount === 0) return
    setBusy(true)
    setError(null)
    setFeedback(null)
    try {
      const json = await window.browserApi.exportCustomRolePackText(buildExportInput())
      await navigator.clipboard.writeText(json)
      setCopiedPackJson(true)
      setFeedback('已复制场景包 JSON，可直接发到群聊或上传为静态订阅文件')
      window.setTimeout(() => setCopiedPackJson(false), 2200)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="场景包与团队下发"
      onClose={onClose}
      backdropClassName="wb-role-packs-dialog"
      footer={
        activeTab === 'builtin' ? (
          <>
            <Button variant="text" onClick={onClose} disabled={busy}>
              暂不添加
            </Button>
            <Button
              variant="filled"
              disabled={selected.length === 0 || busy}
              onClick={() => void handleConfirmBuiltin()}
            >
              {busy ? '正在追加…' : `追加到我的导航（已选 ${selected.length} 个）`}
            </Button>
          </>
        ) : (
          <Button variant="filled" onClick={onClose} disabled={busy}>
            完成
          </Button>
        )
      }
    >
      <div className="wb-role-packs-tabs" role="tablist" aria-label="场景包功能分页">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'builtin'}
          className={activeTab === 'builtin' ? 'is-active' : ''}
          onClick={() => switchTab('builtin')}
        >
          <Compass size={13} />
          <span>推荐场景包</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'subscribe'}
          className={activeTab === 'subscribe' ? 'is-active' : ''}
          onClick={() => switchTab('subscribe')}
        >
          <Link2 size={13} />
          <span>订阅与导入{subscriptions.length > 0 ? ` (${subscriptions.length})` : ''}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'create'}
          className={activeTab === 'create' ? 'is-active' : ''}
          onClick={() => switchTab('create')}
        >
          <Share2 size={13} />
          <span>制作并分发</span>
        </button>
      </div>

      {error ? <div className="wb-multab-error">{error}</div> : null}
      {feedback ? <div className="wb-pack-feedback">{feedback}</div> : null}

      {activeTab === 'builtin' ? (
        <>
          <div className="wb-role-packs-intro">
            选择符合你工作场景的网址合集，一键追加到左侧标签栏；同分组内相同网址会自动去重，绝不覆盖或删除你的已有收藏。
          </div>

          <div className="wb-role-packs-grid">
            {packs.map((pack) => {
              const isSelected = selected.includes(pack.id)
              const isApplied = appliedPackIds.includes(pack.id)
              return (
                <button
                  key={pack.id}
                  type="button"
                  aria-pressed={isSelected}
                  className={`wb-role-pack-card ${isSelected ? 'wb-role-pack-card--selected' : ''}`}
                  onClick={() => togglePack(pack.id)}
                >
                  <div className="wb-role-pack-card__head">
                    <span className="wb-role-pack-card__icon">
                      <RolePackIcon icon={pack.icon} />
                    </span>
                    <div className="wb-role-pack-card__titles">
                      <div className="wb-role-pack-card__name-row">
                        <strong>{pack.name}</strong>
                        {isApplied ? (
                          <span className="wb-role-pack-card__badge">已添加</span>
                        ) : null}
                      </div>
                      <span>{pack.subtitle}</span>
                    </div>
                    <span
                      className={`wb-role-pack-card__check ${
                        isSelected ? 'wb-role-pack-card__check--on' : ''
                      }`}
                      aria-hidden="true"
                    >
                      {isSelected ? <Check size={13} strokeWidth={2.5} /> : null}
                    </span>
                  </div>

                  <div className="wb-role-pack-card__cats">
                    {pack.categories.map((cat) => (
                      <div key={cat.name} className="wb-role-pack-card__cat">
                        <span className="wb-role-pack-card__cat-name">
                          {cat.name} ({cat.itemCount})
                        </span>
                        <span className="wb-role-pack-card__samples">
                          {cat.sampleTitles.join(' · ')}
                        </span>
                      </div>
                    ))}
                  </div>
                </button>
              )
            })}
          </div>
        </>
      ) : null}

      {activeTab === 'subscribe' ? (
        <div className="wb-pack-stack">
          <div className="wb-pack-section">
            <div className="wb-pack-section__head">
              <strong>通过链接订阅（团队/测试服下发）</strong>
              <span>支持内网 `http://` 或公网 `https://` JSON 地址，单向只读追加入库</span>
            </div>
            <form className="wb-pack-url-form" onSubmit={(e) => void handleSubscribeUrl(e)}>
              <input
                className="wb-input"
                type="url"
                value={subUrlInput}
                onChange={(e) => setSubUrlInput(e.target.value)}
                placeholder="https://example.com/dev-test-pack.json 或 http://192.168.1.10/pack.json"
                aria-label="场景包订阅地址"
              />
              <Button type="submit" variant="filled" disabled={busy || !subUrlInput.trim()}>
                {busy ? '拉取中…' : '订阅并导入'}
              </Button>
            </form>
          </div>

          {subscriptions.length > 0 ? (
            <div className="wb-pack-section">
              <div className="wb-pack-section__head">
                <strong>已订阅的场景包 ({subscriptions.length})</strong>
                <span>远端地址更新后，点击刷新即可拉取新增站点</span>
              </div>
              <div className="wb-pack-sub-list">
                {subscriptions.map((sub) => (
                  <div key={sub.id} className="wb-pack-sub-card">
                    <div className="wb-pack-sub-card__main">
                      <div className="wb-pack-sub-card__title-row">
                        <strong>{sub.name}</strong>
                        <span className="wb-role-pack-card__badge">
                          {sub.categoryCount} 分组 · {sub.itemCount} 网址
                        </span>
                        {sub.author ? <span className="wb-pack-sub-author">@{sub.author}</span> : null}
                      </div>
                      <div className="wb-pack-sub-card__url" title={sub.url}>
                        {sub.url}
                      </div>
                      <div className="wb-pack-sub-card__meta">
                        上次更新：{new Date(sub.lastSyncedAt).toLocaleString()}
                        {sub.lastError ? (
                          <span className="wb-pack-sub-card__err"> · {sub.lastError}</span>
                        ) : null}
                      </div>
                    </div>
                    <div className="wb-pack-sub-card__actions">
                      <Button
                        variant="tonal"
                        disabled={busy}
                        onClick={() => void handleRefreshSub(sub.id)}
                      >
                        <RefreshCw size={13} /> 刷新
                      </Button>
                      <Button
                        variant="text"
                        disabled={busy}
                        onClick={() => void handleRemoveSub(sub.id)}
                        title="取消订阅"
                      >
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="wb-pack-section">
            <div className="wb-pack-section__head">
              <strong>离线文件或分享文本导入</strong>
              <span>导入他人的 `.mulpack.json` 文件或复制的 JSON 内容，自动去重合并</span>
            </div>
            <div className="wb-pack-inline-actions">
              <Button variant="tonal" disabled={busy} onClick={() => void handleImportPackFile()}>
                <Upload size={14} /> 选择场景包文件 (.json)
              </Button>
            </div>
            <textarea
              className="wb-pack-textarea"
              value={importJsonDraft}
              onChange={(e) => setImportJsonDraft(e.target.value)}
              placeholder='或者直接粘贴场景包 JSON 内容（格式如 { "name": "测试环境合集", "categories": [...] }）…'
              rows={4}
            />
            <div className="wb-pack-inline-actions">
              <Button
                variant="outlined"
                disabled={busy || !importJsonDraft.trim()}
                onClick={() => void handleImportPackText()}
              >
                解析并导入文本
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {activeTab === 'create' ? (
        <div className="wb-pack-stack">
          <div className="wb-role-packs-intro">
            勾选你想分享给同事或用户的分组（如「测试服列表」「联调环境」），导出为场景包后即可通过群文件或静态链接下发；不会包含你的个人速记、待办及同步密钥。
          </div>

          <div className="wb-pack-form-grid">
            <label className="wb-pack-field">
              <span>场景包名称 *</span>
              <input
                className="wb-input"
                value={packName}
                maxLength={60}
                onChange={(e) => setPackName(e.target.value)}
                placeholder="例如：研发测试环境导航 / 客户常用入口"
              />
            </label>
            <label className="wb-pack-field">
              <span>发布者 / 团队（选填）</span>
              <input
                className="wb-input"
                value={packAuthor}
                maxLength={60}
                onChange={(e) => setPackAuthor(e.target.value)}
                placeholder="例如：后端平台组"
              />
            </label>
          </div>

          <label className="wb-pack-field">
            <span>场景包简介（选填）</span>
            <input
              className="wb-input"
              value={packSubtitle}
              maxLength={160}
              onChange={(e) => setPackSubtitle(e.target.value)}
              placeholder="例如：包含 Dev / Staging / Pre 环境后台与监控地址"
            />
          </label>

          <div className="wb-pack-section">
            <div className="wb-pack-section__head">
              <strong>
                选择要打包的分组（已选 {selectedCatIds.length} 个分组 · {selectedExportItemCount} 个网址）
              </strong>
              <div className="wb-pack-quick-picks">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedCatIds(
                      exportableCategories.filter((c) => c.itemCount > 0).map((c) => c.id),
                    )
                  }
                >
                  全选非空
                </button>
                <button type="button" onClick={() => setSelectedCatIds([])}>
                  清空
                </button>
              </div>
            </div>

            <div className="wb-pack-cat-picker">
              {exportableCategories.map((cat) => {
                const checked = selectedCatIds.includes(cat.id)
                const empty = cat.itemCount === 0
                return (
                  <button
                    key={cat.id}
                    type="button"
                    disabled={empty}
                    className={`wb-pack-cat-chip ${checked ? 'is-selected' : ''}`}
                    onClick={() =>
                      setSelectedCatIds((prev) =>
                        prev.includes(cat.id)
                          ? prev.filter((id) => id !== cat.id)
                          : [...prev, cat.id],
                      )
                    }
                  >
                    <span className="wb-pack-cat-chip__box">
                      {checked ? <Check size={11} strokeWidth={2.8} /> : null}
                    </span>
                    <span className="wb-pack-cat-chip__name">{cat.name}</span>
                    <span className="wb-pack-cat-chip__count">{cat.itemCount}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="wb-pack-inline-actions">
            <Button
              variant="filled"
              disabled={busy || !packName.trim() || selectedExportItemCount === 0}
              onClick={() => void handleExportPackFile()}
            >
              <Download size={14} /> 导出为文件 (.mulpack.json)
            </Button>
            <Button
              variant="tonal"
              disabled={busy || !packName.trim() || selectedExportItemCount === 0}
              onClick={() => void handleCopyPackJson()}
            >
              {copiedPackJson ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedPackJson ? '已复制 JSON' : '复制 JSON 文本'}</span>
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  )
}
