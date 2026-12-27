import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Download,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Package,
  Puzzle,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Store,
  Trash2,
  X,
} from 'lucide-react'
import type {
  BuiltinFeatureModuleId,
  FeatureModuleCategory,
  FeatureModuleConfigValue,
  FeatureModuleRecord,
  FeatureModulesState,
  InstalledExtension,
  Workspace,
} from '@wb/contracts'
import { Button, Dialog } from '@wb/ui-kit'
import { formatIpcError } from '../utils/format-error.js'

export type AppMarketTab = 'installed' | 'extensions' | 'discover'

export interface AppMarketDialogProps {
  open: boolean
  initialTab?: AppMarketTab
  modulesState: FeatureModulesState
  extensions: InstalledExtension[]
  activeWorkspace: Workspace | null
  onClose: () => void
  onToggleModule: (moduleId: BuiltinFeatureModuleId, enabled: boolean) => Promise<void>
  onUpdateModuleConfig: (
    moduleId: BuiltinFeatureModuleId,
    patch: Record<string, FeatureModuleConfigValue>,
  ) => Promise<void>
  onTogglePureMode: (enabled: boolean) => Promise<void>
  onResetModules: () => Promise<void>
  onOpenFeatureModule: (moduleId: BuiltinFeatureModuleId) => void
  onOpenChromeWebStore: () => void | Promise<void>
  onInstallFromStore: (urlOrId: string) => Promise<void>
  onInstallFolder: () => Promise<void>
  onInstallCrx: () => Promise<void>
  onToggleForWorkspace: (extensionId: string, enabled: boolean) => Promise<void>
  onOpenPopup: (extensionId: string) => Promise<void>
  onRemove: (extensionId: string) => Promise<void>
  onOpenRolePacks: () => void
  onOpenWallpapers: () => void
  onToast: (message: string) => void
}

const CATEGORY_OPTIONS: Array<{ id: 'all' | FeatureModuleCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'ai', label: 'AI 能力' },
  { id: 'network', label: '网络代理' },
  { id: 'security', label: '安全凭证' },
  { id: 'productivity', label: '效率工具' },
  { id: 'media', label: '图像媒体' },
  { id: 'extensions', label: '扩展生态' },
]

const CATEGORY_LABELS: Record<FeatureModuleCategory, string> = {
  ai: 'AI',
  network: '网络',
  security: '安全',
  productivity: '效率',
  media: '媒体',
  extensions: '扩展',
}

const OPENABLE_FEATURE_IDS = new Set<BuiltinFeatureModuleId>([
  'ai-assistant',
  'proxy-manager',
  'password-vault',
  'page-translate',
  'screen-capture',
  'chrome-extensions',
  'meeting-copilot',
])

const PHASE2_DISCOVER_PACKS = [
  {
    id: 'runtime-mihomo-pack',
    title: '代理内核按需运行时包',
    badge: '第二批 · 按需下载',
    sizeHint: '约 15–25 MB',
    description:
      '后续将把代理内核从主安装包剥离，仅在启用自定义订阅节点时按平台架构拉取、校验 SHA-256 并缓存到本地运行时目录。',
    status: '当前已内嵌并受「全局网络代理」模块开关统一托管',
    actionLabel: '在已安装功能中管理',
    actionKind: 'focus-installed' as const,
    focusKeyword: '代理',
  },
  {
    id: 'hd-wallpaper-packs',
    title: '高清壁纸与主题精选包',
    badge: '第二批 · 按需拉取',
    sizeHint: '按单张/套系缓存',
    description:
      '精选静态背景与多工作区氛围主题将逐步迁移到云端资源包按需加载，进一步压缩默认安装包体积。',
    status: '可先通过工作区壁纸库预览当前内建风格',
    actionLabel: '打开壁纸设置',
    actionKind: 'wallpapers' as const,
  },
  {
    id: 'mulspace-scene-plugins',
    title: '团队场景包与脚本插件 (.mulplugin)',
    badge: '插件生态',
    sizeHint: '轻量化 JSON / 脚本包',
    description:
      '支持导入自定义测试环境、团队导航与多工作区预设包，一键分发测试服地址与默认隔离策略。',
    status: '现阶段可直接使用多工作区场景包与分享功能',
    actionLabel: '打开场景包管理',
    actionKind: 'role-packs' as const,
  },
]

function isExtensionEnabledForWorkspace(ext: InstalledExtension, workspaceId: string | undefined): boolean {
  if (!workspaceId) return ext.enabledGlobally
  if (ext.disabledWorkspaces.includes(workspaceId)) return false
  if (ext.enabledWorkspaces.includes(workspaceId)) return true
  return ext.enabledGlobally
}

function getHealthText(mod: FeatureModuleRecord): string | null {
  if (mod.health === 'ok') return null
  if (mod.health === 'auto-disabled') return '已自动熔断'
  return '运行降级'
}

export function AppMarketDialog({
  open,
  initialTab = 'installed',
  modulesState,
  extensions,
  activeWorkspace,
  onClose,
  onToggleModule,
  onUpdateModuleConfig,
  onTogglePureMode,
  onResetModules,
  onOpenFeatureModule,
  onOpenChromeWebStore,
  onInstallFromStore,
  onInstallFolder,
  onInstallCrx,
  onToggleForWorkspace,
  onOpenPopup,
  onRemove,
  onOpenRolePacks,
  onOpenWallpapers,
  onToast,
}: AppMarketDialogProps) {
  const [activeTab, setActiveTab] = useState<AppMarketTab>(initialTab)
  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<'all' | FeatureModuleCategory>('all')
  const [expandedConfigIds, setExpandedConfigIds] = useState<Record<string, boolean>>({})
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const [storeUrlOrId, setStoreUrlOrId] = useState('')

  useEffect(() => {
    if (!open) return
    setActiveTab(initialTab)
    setConfirmKey(null)
  }, [initialTab, open])

  useEffect(() => {
    setConfirmKey(null)
  }, [activeTab])

  const enabledCount = useMemo(
    () => modulesState.modules.filter((m) => m.enabled).length,
    [modulesState.modules],
  )

  const chromeExtensionsModule = useMemo(
    () => modulesState.modules.find((m) => m.manifest.id === 'chrome-extensions'),
    [modulesState.modules],
  )
  const extensionsEngineEnabled = chromeExtensionsModule?.enabled ?? true

  const normalizedQuery = query.trim().toLowerCase()

  const filteredModules = useMemo(() => {
    return modulesState.modules.filter((mod) => {
      if (categoryFilter !== 'all' && mod.manifest.category !== categoryFilter) {
        return false
      }
      if (!normalizedQuery) return true
      const haystack = [
        mod.manifest.name,
        mod.manifest.id,
        mod.manifest.description,
        CATEGORY_LABELS[mod.manifest.category],
        ...mod.manifest.mountPoints,
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(normalizedQuery)
    })
  }, [categoryFilter, modulesState.modules, normalizedQuery])

  const filteredExtensions = useMemo(() => {
    if (!normalizedQuery) return extensions
    return extensions.filter((ext) =>
      `${ext.name} ${ext.id} ${ext.description}`.toLowerCase().includes(normalizedQuery),
    )
  }, [extensions, normalizedQuery])

  const filteredDiscoverPacks = useMemo(() => {
    if (!normalizedQuery) return PHASE2_DISCOVER_PACKS
    return PHASE2_DISCOVER_PACKS.filter((pack) =>
      `${pack.title} ${pack.badge} ${pack.description} ${pack.status}`
        .toLowerCase()
        .includes(normalizedQuery),
    )
  }, [normalizedQuery])

  const runBusy = async (key: string, fn: () => Promise<void>): Promise<void> => {
    if (busyKey) return
    setBusyKey(key)
    try {
      await fn()
    } catch (err) {
      onToast(formatIpcError(err))
    } finally {
      setBusyKey(null)
    }
  }

  const toggleConfigExpanded = (moduleId: string): void => {
    setExpandedConfigIds((prev) => ({
      ...prev,
      [moduleId]: !prev[moduleId],
    }))
  }

  return (
    <Dialog
      open={open}
      title="应用与功能市场"
      onClose={onClose}
      backdropClassName="wb-market-backdrop"
      footer={
        <div className="wb-market-footer">
          <Button
            variant="text"
            disabled={busyKey !== null}
            onBlur={() => setConfirmKey((prev) => (prev === 'reset' ? null : prev))}
            onClick={() => {
              if (confirmKey !== 'reset') {
                setConfirmKey('reset')
                return
              }
              setConfirmKey(null)
              void runBusy('reset', onResetModules)
            }}
          >
            <RotateCcw size={14} />
            {confirmKey === 'reset' ? '确认恢复默认？' : '恢复默认配置'}
          </Button>
          <Button variant="filled" onClick={onClose}>
            完成
          </Button>
        </div>
      }
    >
      <div className="wb-market-shell">
        <div className="wb-market-hero">
          <div className="wb-market-hero__left">
            <div className="wb-market-search">
              <Search size={15} className="wb-market-search__icon" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索内置功能、Chrome 扩展或配置项..."
                aria-label="搜索功能或扩展"
              />
              {query ? (
                <button
                  type="button"
                  className="wb-market-search__clear"
                  aria-label="清空搜索"
                  title="清空搜索"
                  onClick={() => setQuery('')}
                >
                  <X size={13} />
                </button>
              ) : null}
            </div>
            <div className="wb-market-summary">
              已启用 <strong>{enabledCount}</strong>/{modulesState.modules.length} 个功能模块 ·{' '}
              已安装 <strong>{extensions.length}</strong> 个 Chrome 扩展
            </div>
          </div>

          <div
            className={`wb-market-pure-card${modulesState.pureMode ? ' is-active' : ''}`}
            title="一键关闭所有非核心功能，仅保留纯网页浏览与工作区核心体验"
          >
            <div className="wb-market-pure-card__text">
              <span className="wb-market-pure-card__title">纯净模式</span>
              <span className="wb-market-pure-card__sub">
                {modulesState.pureMode ? '已开启：仅保留核心浏览' : '一键暂停非核心增强模块'}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={modulesState.pureMode}
              aria-label="切换纯净模式"
              disabled={busyKey !== null}
              className={`wb-switch-btn${modulesState.pureMode ? ' wb-switch-btn--on' : ''}`}
              onClick={() =>
                void runBusy('pure-mode', () => onTogglePureMode(!modulesState.pureMode))
              }
            >
              
            </button>
          </div>
        </div>

        <div className="wb-segmented wb-market-tabs" role="tablist" aria-label="功能市场分类标签">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'installed'}
            className={`wb-segmented__item${activeTab === 'installed' ? ' wb-segmented__item--active' : ''}`}
            onClick={() => setActiveTab('installed')}
          >
            <Store size={14} />
            <span>已安装功能 ({modulesState.modules.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'extensions'}
            className={`wb-segmented__item${activeTab === 'extensions' ? ' wb-segmented__item--active' : ''}`}
            onClick={() => setActiveTab('extensions')}
          >
            <Puzzle size={14} />
            <span>Chrome 扩展 ({extensions.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'discover'}
            className={`wb-segmented__item${activeTab === 'discover' ? ' wb-segmented__item--active' : ''}`}
            onClick={() => setActiveTab('discover')}
          >
            <Sparkles size={14} />
            <span>发现市场</span>
          </button>
        </div>

        {activeTab === 'installed' ? (
          <div className="wb-market-pane">
            <div className="wb-market-chips">
              {CATEGORY_OPTIONS.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={`wb-market-chip${categoryFilter === cat.id ? ' is-active' : ''}`}
                  onClick={() => setCategoryFilter(cat.id)}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {filteredModules.length === 0 ? (
              <div className="wb-market-empty">没有匹配的功能模块，请尝试更换搜索关键词或分类。</div>
            ) : (
              <div className="wb-market-list">
                {filteredModules.map((mod) => {
                  const healthText = getHealthText(mod)
                  const hasConfig = mod.manifest.configSchema.length > 0
                  const configOpen = Boolean(expandedConfigIds[mod.manifest.id])
                  const canOpen = mod.enabled && OPENABLE_FEATURE_IDS.has(mod.manifest.id)
                  const isBusy = busyKey === `toggle:${mod.manifest.id}`

                  return (
                    <div
                      key={mod.manifest.id}
                      className={`wb-market-card${mod.enabled ? '' : ' is-disabled'}`}
                      data-market-module={mod.manifest.id}
                    >
                      <div className="wb-market-card__head">
                        <div className="wb-market-card__info">
                          <div className="wb-market-card__title-row">
                            <span className="wb-market-card__name">{mod.manifest.name}</span>
                            <span className="wb-market-badge">{CATEGORY_LABELS[mod.manifest.category]}</span>
                            <span className="wb-market-version">v{mod.manifest.version}</span>
                            {healthText ? (
                              <span className="wb-market-badge wb-market-badge--warn">
                                <AlertTriangle size={12} />
                                {healthText}
                              </span>
                            ) : null}
                          </div>
                          <div className="wb-market-card__desc">{mod.manifest.description}</div>
                          <div className="wb-market-card__mounts">
                            {mod.manifest.mountPoints.map((mp) => (
                              <span key={mp} className="wb-market-mount-pill">
                                {mp}
                              </span>
                            ))}
                          </div>
                          {mod.lastError ? (
                            <div className="wb-market-card__error">最近异常：{mod.lastError}</div>
                          ) : null}
                        </div>

                        <div className="wb-market-card__actions">
                          {canOpen ? (
                            <Button
                              variant="outlined"
                              onClick={() => {
                                if (mod.manifest.id === 'chrome-extensions') {
                                  setActiveTab('extensions')
                                } else {
                                  onClose()
                                  onOpenFeatureModule(mod.manifest.id)
                                }
                              }}
                            >
                              {mod.manifest.id === 'chrome-extensions' ? '管理扩展' : '打开'}
                            </Button>
                          ) : null}
                          {hasConfig ? (
                            <Button
                              variant="text"
                              onClick={() => toggleConfigExpanded(mod.manifest.id)}
                            >
                              <SlidersHorizontal size={13} />
                              {configOpen ? '收起配置' : '配置'}
                            </Button>
                          ) : null}
                          <button
                            type="button"
                            role="switch"
                            aria-checked={mod.enabled}
                            aria-label={`${mod.enabled ? '停用' : '启用'} ${mod.manifest.name}`}
                            disabled={busyKey !== null || isBusy}
                            className={`wb-switch-btn${mod.enabled ? ' wb-switch-btn--on' : ''}`}
                            onClick={() =>
                              void runBusy(`toggle:${mod.manifest.id}`, () =>
                                onToggleModule(mod.manifest.id, !mod.enabled),
                              )
                            }
                          >
                            
                          </button>
                        </div>
                      </div>

                      {hasConfig && configOpen ? (
                        <div className="wb-market-config">
                          {mod.manifest.configSchema.map((field) => {
                            const currentVal = mod.config[field.key] ?? field.defaultValue
                            const cfgBusyKey = `cfg:${mod.manifest.id}:${field.key}`

                            return (
                              <div key={field.key} className="wb-market-config__row">
                                <div className="wb-market-config__meta">
                                  <div className="wb-market-config__label">{field.label}</div>
                                  {field.description ? (
                                    <div className="wb-market-config__desc">{field.description}</div>
                                  ) : null}
                                </div>
                                {field.type === 'boolean' ? (
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={Boolean(currentVal)}
                                    aria-label={field.label}
                                    disabled={busyKey !== null}
                                    className={`wb-switch-btn${Boolean(currentVal) ? ' wb-switch-btn--on' : ''}`}
                                    onClick={() =>
                                      void runBusy(cfgBusyKey, () =>
                                        onUpdateModuleConfig(mod.manifest.id, {
                                          [field.key]: !Boolean(currentVal),
                                        }),
                                      )
                                    }
                                  >
                                    
                                  </button>
                                ) : field.type === 'select' && field.options ? (
                                  <select
                                    className="wb-market-select"
                                    value={String(currentVal)}
                                    aria-label={field.label}
                                    disabled={busyKey !== null}
                                    onChange={(e) =>
                                      void runBusy(cfgBusyKey, () =>
                                        onUpdateModuleConfig(mod.manifest.id, {
                                          [field.key]: e.target.value,
                                        }),
                                      )
                                    }
                                  >
                                    {field.options.map((opt) => (
                                      <option key={opt.value} value={opt.value}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                ) : null}
                              </div>
                            )
                          })}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : null}

        {activeTab === 'extensions' ? (
          <div className="wb-market-pane">
            {!extensionsEngineEnabled ? (
              <div className="wb-market-banner-warn">
                <div>
                  <strong>Chrome 扩展引擎当前已停用</strong>
                  <span>
                    已保留你的扩展列表与工作区配置；开启后将重新加载当前工作区启用的扩展。
                  </span>
                </div>
                <Button
                  variant="filled"
                  disabled={busyKey !== null}
                  onClick={() =>
                    void runBusy('enable-ext-engine', () =>
                      onToggleModule('chrome-extensions', true),
                    )
                  }
                >
                  立即启用扩展引擎
                </Button>
              </div>
            ) : null}

            <div className="wb-market-ext-install">
              <form
                className="wb-market-ext-install__row"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!extensionsEngineEnabled || busyKey !== null || !storeUrlOrId.trim()) return
                  void runBusy('install-store', async () => {
                    await onInstallFromStore(storeUrlOrId.trim())
                    setStoreUrlOrId('')
                  })
                }}
              >
                <input
                  type="text"
                  value={storeUrlOrId}
                  onChange={(e) => setStoreUrlOrId(e.target.value)}
                  placeholder="粘贴 Chrome 应用商店链接或 32 位扩展 ID..."
                  disabled={!extensionsEngineEnabled || busyKey !== null}
                />
                <Button
                  type="submit"
                  variant="filled"
                  disabled={!extensionsEngineEnabled || busyKey !== null || !storeUrlOrId.trim()}
                >
                  <Download size={14} />
                  {busyKey === 'install-store' ? '正在安装…' : '安装扩展'}
                </Button>
              </form>
              <div className="wb-market-ext-install__actions">
                <Button
                  variant="tonal"
                  disabled={!extensionsEngineEnabled}
                  onClick={() => {
                    onClose()
                    void onOpenChromeWebStore()
                  }}
                >
                  <ExternalLink size={14} />
                  打开 Chrome 应用商店
                </Button>
                <Button
                  variant="outlined"
                  disabled={!extensionsEngineEnabled || busyKey !== null}
                  onClick={() => void runBusy('install-folder', onInstallFolder)}
                >
                  <FolderOpen size={14} />
                  加载解压目录
                </Button>
                <Button
                  variant="outlined"
                  disabled={!extensionsEngineEnabled || busyKey !== null}
                  onClick={() => void runBusy('install-crx', onInstallCrx)}
                >
                  <Package size={14} />
                  安装 .crx
                </Button>
              </div>
            </div>

            <div className="wb-market-ext-hint">
              当前工作区：<strong>{activeWorkspace?.name ?? '默认'}</strong>（各工作区可独立开关扩展）
            </div>

            {filteredExtensions.length === 0 ? (
              <div className="wb-market-empty">
                {extensions.length === 0
                  ? '暂未安装任何 Chrome 扩展，可从 Chrome 应用商店或本地目录导入。'
                  : '没有匹配的扩展记录。'}
              </div>
            ) : (
              <div className="wb-market-list">
                {filteredExtensions.map((ext) => {
                  const enabledInWs = isExtensionEnabledForWorkspace(ext, activeWorkspace?.id)
                  return (
                    <div key={ext.id} className="wb-market-card">
                      <div className="wb-market-card__head">
                        <div className="wb-market-card__info">
                          <div className="wb-market-card__title-row">
                            <span className="wb-market-card__name">{ext.name}</span>
                            <span className="wb-market-badge">MV{ext.manifestVersion}</span>
                            <span className="wb-market-version">v{ext.version}</span>
                          </div>
                          {ext.description ? (
                            <div className="wb-market-card__desc">{ext.description}</div>
                          ) : null}
                          <div className="wb-market-card__id">ID: {ext.id}</div>
                        </div>

                        <div className="wb-market-card__actions">
                          {ext.popupPath ? (
                            <Button
                              variant="outlined"
                              disabled={!extensionsEngineEnabled || !enabledInWs || busyKey !== null}
                              onClick={() =>
                                void runBusy(`popup:${ext.id}`, () => onOpenPopup(ext.id))
                              }
                            >
                              弹出窗口
                            </Button>
                          ) : null}
                          <button
                            type="button"
                            role="switch"
                            aria-checked={enabledInWs}
                            aria-label={`在当前工作区${enabledInWs ? '停用' : '启用'} ${ext.name}`}
                            disabled={!extensionsEngineEnabled || busyKey !== null}
                            className={`wb-switch-btn${enabledInWs ? ' wb-switch-btn--on' : ''}`}
                            onClick={() =>
                              void runBusy(`ext-ws:${ext.id}`, () =>
                                onToggleForWorkspace(ext.id, !enabledInWs),
                              )
                            }
                          >
                            
                          </button>
                          <Button
                            variant="text"
                            disabled={busyKey !== null}
                            title={
                              confirmKey === `remove-ext:${ext.id}`
                                ? '再次点击确认卸载扩展'
                                : '卸载扩展'
                            }
                            onBlur={() =>
                              setConfirmKey((prev) =>
                                prev === `remove-ext:${ext.id}` ? null : prev,
                              )
                            }
                            onClick={() => {
                              const key = `remove-ext:${ext.id}`
                              if (confirmKey !== key) {
                                setConfirmKey(key)
                                return
                              }
                              setConfirmKey(null)
                              void runBusy(key, () => onRemove(ext.id))
                            }}
                          >
                            {confirmKey === `remove-ext:${ext.id}` ? '确认卸载' : <Trash2 size={14} />}
                          </Button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        ) : null}

        {activeTab === 'discover' ? (
          <div className="wb-market-pane">
            <div className="wb-market-discover-intro">
              <div className="wb-market-discover-intro__title">按需下载与模块化路线（第二批预览）</div>
              <div className="wb-market-discover-intro__desc">
                第一批已将全量 {modulesState.modules.length} 大内置能力与 Chrome 扩展整合至同一市场面板；后续将支持重量级运行时包按需下载与 SHA-256 校验安装，进一步减小默认安装包体积。
              </div>
            </div>

            {filteredDiscoverPacks.length === 0 ? (
              <div className="wb-market-empty">没有匹配的按需扩展包，请尝试更换搜索关键词。</div>
            ) : (
            <div className="wb-market-list">
              {filteredDiscoverPacks.map((pack) => (
                <div key={pack.id} className="wb-market-card">
                  <div className="wb-market-card__head">
                    <div className="wb-market-card__info">
                      <div className="wb-market-card__title-row">
                        <span className="wb-market-card__name">{pack.title}</span>
                        <span className="wb-market-badge">{pack.badge}</span>
                        <span className="wb-market-version">{pack.sizeHint}</span>
                      </div>
                      <div className="wb-market-card__desc">{pack.description}</div>
                      <div className="wb-market-card__mounts">
                        <span className="wb-market-mount-pill">{pack.status}</span>
                      </div>
                    </div>
                    <div className="wb-market-card__actions">
                      <Button
                        variant="tonal"
                        onClick={() => {
                          if (pack.actionKind === 'wallpapers') {
                            onClose()
                            onOpenWallpapers()
                          } else if (pack.actionKind === 'role-packs') {
                            onClose()
                            onOpenRolePacks()
                          } else {
                            setActiveTab('installed')
                            setCategoryFilter('all')
                            setQuery(pack.focusKeyword ?? '')
                          }
                        }}
                      >
                        {pack.actionKind === 'wallpapers' ? <ImageIcon size={14} /> : null}
                        {pack.actionKind === 'role-packs' ? <Layers size={14} /> : null}
                        <span>{pack.actionLabel}</span>
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            )}
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
