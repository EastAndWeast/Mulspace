import type {
  BuiltinFeatureModuleId,
  FeatureModuleConfigField,
  FeatureModuleConfigValue,
  FeatureModuleManifest,
  FeatureModuleRecord,
  FeatureModulesState,
  IEventBus,
  KernelEventMap,
  TabPreloadModuleFlags,
} from '@wb/contracts'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

export const BUILTIN_FEATURE_MANIFESTS: FeatureModuleManifest[] = [
  {
    id: 'ai-assistant',
    name: 'AI 助手与 MCP 中心',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'ai',
    description: '提供右侧 AI 浏览助手侧边栏、Skill 技能、批量任务及本地 MCP 服务接入。',
    mountPoints: ['右侧栏 AI 开关', '更多工具菜单', 'AI 配置弹窗'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'autoContextSummary',
        label: '自动附带当前网页摘要',
        description: '关闭后仅发送显式输入的文本提问，减少对复杂页面的脚本读取。',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'proxy-manager',
    name: '工作区网络代理',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'network',
    description: '为不同工作区独立绑定系统代理、自定义代理或节点（禁用后自动回退系统网络，保留原配置）。',
    mountPoints: ['地址栏代理状态条', '更多工具菜单', '代理内核服务'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'failClosedOnError',
        label: '代理异常时阻断直连防泄露',
        description: '关闭本模块后所有工作区将临时统一使用系统网络。',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'password-vault',
    name: '工作区密码库与自动填充',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'security',
    description: '按工作区隔离加密保存登录密码，支持点击登录框自动填充。与特殊登录页冲突时可单独关闭。',
    mountPoints: ['地址栏钥匙图标', '页面登录框填充浮层', '提交捕获横幅'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'inlineAutofillPopup',
        label: '点击登录框显示自动填充浮层',
        description: '关闭后不再向网页注入输入框浮层，仍可点击地址栏钥匙手动填充。',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'captureSavePrompt',
        label: '提交登录后弹出密码保存提示条',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'page-translate',
    name: '网页翻译',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'productivity',
    description: '支持整页翻译、双语对照与划词翻译，可按需关闭以减少底栏图标占用。',
    mountPoints: ['底部快捷工具栏'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'defaultTargetLang',
        label: '默认目标语言',
        type: 'select',
        defaultValue: 'zh-CN',
        options: [
          { value: 'zh-CN', label: '简体中文' },
          { value: 'en', label: 'English' },
          { value: 'ja', label: '日本語' },
          { value: 'ko', label: '한국어' },
        ],
      },
      {
        key: 'defaultMode',
        label: '默认展示模式',
        type: 'select',
        defaultValue: 'bilingual',
        options: [
          { value: 'bilingual', label: '双语对照' },
          { value: 'replace', label: '译文替换' },
        ],
      },
    ],
  },
  {
    id: 'screen-capture',
    name: '网页长截图与区域录屏',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'media',
    description: '支持可视区截图、整页长截图与区域视频录制。',
    mountPoints: ['底部快捷工具栏'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'autoCopyScreenshot',
        label: '截图完成后自动写入剪贴板',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'multab-todo',
    name: '首页速记与多栏待办',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'productivity',
    description: '提供新标签页多栏待办看板与首页速记小组件（关闭后仅隐藏入口，本地数据完整保留）。',
    mountPoints: ['新标签页左侧「待办」栏目', '新标签页「速记 · 待办」组件'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'showHomeWidget',
        label: '在首页展示「速记 · 待办」卡片',
        description: '仅保留左侧独立待办页时可关闭此项以精简首页。',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'chrome-extensions',
    name: 'Chrome 扩展宿主引擎',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'extensions',
    description: '加载与运行第三方 MV3 扩展程序（关闭后将立刻卸载运行中的扩展以排查网页冲突）。',
    mountPoints: ['扩展运行沙箱', '地址栏扩展图标', '市场 Chrome 扩展页'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'showToolbarIcons',
        label: '在右上角工具栏展示扩展快捷图标',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'meeting-copilot',
    name: '会议同传助手 (Beta)',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'ai',
    description: '跨国会议置顶中英双语字幕、中文转英文提词，以及 Google Meet 免驱动 AI 英文替你说。',
    mountPoints: ['底部快捷工具栏', '置顶双语字幕窗', 'Google Meet 虚拟麦'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'defaultTone',
        label: '默认英文表达语气',
        type: 'select',
        defaultValue: 'business',
        options: [
          { value: 'business', label: '商务专业' },
          { value: 'technical', label: '技术讨论' },
          { value: 'casual', label: '日常口语' },
        ],
      },
      {
        key: 'autoEnableMeetCaptions',
        label: '启动同传时自动尝试开启 Meet 英文字幕',
        description: '用于免费获取对方发言的英文原声字幕并实时翻译为中文。',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
  {
    id: 'im-translator',
    name: 'IM 聊天双向翻译',
    version: '1.0.0',
    kind: 'builtin-feature',
    category: 'productivity',
    description:
      'Slack / Telegram / WhatsApp 网页版自动接收双语消息气泡 + 输入框原位中译英（支持 3 连空格、快捷键 Cmd/Ctrl+Shift+E 与悬浮按钮）。',
    mountPoints: ['Slack / Telegram / WhatsApp 网页版', '聊天输入框原位中译英'],
    defaultEnabled: true,
    configSchema: [
      {
        key: 'autoTranslateIncoming',
        label: '自动在收到的英文消息下方显示中文译文',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'outgoingMode',
        label: '发消息中译英模式',
        description: '默认开启「回车中→英」：输入中文按 Enter 先译为英文，再按 Enter 发送。',
        type: 'select',
        defaultValue: 'enter-replace',
        options: [
          { value: 'enter-replace', label: '回车中→英（按 Enter 变英文，再按 Enter 发送）' },
          { value: 'enter-send', label: '回车直发英文（按 Enter 自动译为英文并发送）' },
          { value: 'manual', label: '手动翻译（Enter 原样发中文，3空格/快捷键转英文）' },
        ],
      },
      {
        key: 'targetOutgoingLang',
        label: '回复客户的默认目标语言',
        type: 'select',
        defaultValue: 'en',
        options: [
          { value: 'en', label: 'English（英文）' },
          { value: 'ja', label: '日本語' },
          { value: 'ko', label: '한국어' },
        ],
      },
      {
        key: 'tone',
        label: '回复英文表达语气',
        type: 'select',
        defaultValue: 'business',
        options: [
          { value: 'business', label: '商务专业' },
          { value: 'concise', label: '简洁直白' },
          { value: 'friendly', label: '友好礼貌' },
        ],
      },
      {
        key: 'engine',
        label: '回复中译英引擎策略',
        description: '看消息默认走免费高速通道；发消息在“智能优选”下优先调用已配置 AI 润色。',
        type: 'select',
        defaultValue: 'auto',
        options: [
          { value: 'auto', label: '智能优选（有 Key 用 AI，无 Key 免费）' },
          { value: 'free', label: '仅免费通道' },
          { value: 'ai', label: '强制 AI 上下文润色' },
        ],
      },
      {
        key: 'directReplace',
        label: '译后直接替换输入框内容（免弹窗确认）',
        type: 'boolean',
        defaultValue: false,
      },
      {
        key: 'enableTripleSpace',
        label: '启用连按 3 次空格触发中译英',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'enableShortcut',
        label: '启用快捷键 Cmd/Ctrl + Shift + E 触发',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'showFloatingButton',
        label: '在聊天输入框旁显示「译」悬浮触发按钮',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  },
]

const MANIFEST_BY_ID = new Map<BuiltinFeatureModuleId, FeatureModuleManifest>(
  BUILTIN_FEATURE_MANIFESTS.map((m) => [m.id, m]),
)

export interface ModuleLifecycleHooks {
  onEnable?: (config: Record<string, FeatureModuleConfigValue>) => Promise<void> | void
  onDisable?: () => Promise<void> | void
  onConfigChange?: (config: Record<string, FeatureModuleConfigValue>) => Promise<void> | void
}

interface PersistedModuleEntry {
  enabled?: boolean
  config?: Record<string, FeatureModuleConfigValue>
  health?: 'ok' | 'degraded' | 'auto-disabled'
  lastError?: string
  updatedAt?: number
}

interface PersistedModulesFile {
  schemaVersion?: number
  pureMode?: boolean
  prePureEnabledIds?: string[]
  modules?: Record<string, PersistedModuleEntry>
  [extra: string]: unknown
}

function defaultConfigForManifest(
  manifest: FeatureModuleManifest,
): Record<string, FeatureModuleConfigValue> {
  const cfg: Record<string, FeatureModuleConfigValue> = {}
  for (const field of manifest.configSchema) {
    cfg[field.key] = field.defaultValue
  }
  return cfg
}

function sanitizeConfigValue(
  field: FeatureModuleConfigField,
  raw: unknown,
): FeatureModuleConfigValue {
  if (field.type === 'boolean') {
    return typeof raw === 'boolean' ? raw : Boolean(field.defaultValue)
  }
  if (field.type === 'select') {
    if (
      typeof raw === 'string' &&
      Array.isArray(field.options) &&
      field.options.some((opt) => opt.value === raw)
    ) {
      return raw
    }
    return field.defaultValue
  }
  if (typeof raw === 'string') {
    return raw.trim().slice(0, 256)
  }
  return field.defaultValue
}

function mergeConfigWithDefaults(
  manifest: FeatureModuleManifest,
  rawConfig?: Record<string, unknown>,
): Record<string, FeatureModuleConfigValue> {
  const next = defaultConfigForManifest(manifest)
  if (!rawConfig || typeof rawConfig !== 'object') return next
  for (const field of manifest.configSchema) {
    if (field.key in rawConfig) {
      next[field.key] = sanitizeConfigValue(field, rawConfig[field.key])
    }
  }
  return next
}

function isTransientFileLockError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class FeatureModuleRegistry {
  private pureMode = false
  private prePureEnabledIds: BuiltinFeatureModuleId[] | null = null
  private readonly records = new Map<BuiltinFeatureModuleId, FeatureModuleRecord>()
  private readonly hooks = new Map<BuiltinFeatureModuleId, ModuleLifecycleHooks>()
  private extraDiskFields: Record<string, unknown> = {}
  private persistChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly filePath: string,
    private readonly events?: IEventBus<KernelEventMap>,
  ) {
    this.seedDefaults()
  }

  private seedDefaults(): void {
    const now = Date.now()
    this.pureMode = false
    this.prePureEnabledIds = null
    this.records.clear()
    for (const manifest of BUILTIN_FEATURE_MANIFESTS) {
      this.records.set(manifest.id, {
        manifest: structuredClone(manifest),
        installed: true,
        enabled: manifest.defaultEnabled,
        health: 'ok',
        config: defaultConfigForManifest(manifest),
        updatedAt: now,
      })
    }
  }

  registerHooks(moduleId: BuiltinFeatureModuleId, hooks: ModuleLifecycleHooks): void {
    this.hooks.set(moduleId, hooks)
  }

  async init(): Promise<void> {
    this.seedDefaults()
    let parsed: PersistedModulesFile | null = null
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const candidate = JSON.parse(raw) as unknown
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate as PersistedModulesFile
      }
    } catch {
      parsed = null
    }

    if (!parsed) {
      await this.persist()
      return
    }

    const extra: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (!['schemaVersion', 'pureMode', 'prePureEnabledIds', 'modules'].includes(k)) {
        extra[k] = v
      }
    }
    this.extraDiskFields = extra
    this.pureMode = parsed.pureMode === true
    this.prePureEnabledIds = Array.isArray(parsed.prePureEnabledIds)
      ? parsed.prePureEnabledIds.filter((id): id is BuiltinFeatureModuleId =>
          MANIFEST_BY_ID.has(id as BuiltinFeatureModuleId),
        )
      : null

    const persistedMap =
      parsed.modules && typeof parsed.modules === 'object' ? parsed.modules : {}
    const now = Date.now()
    for (const manifest of BUILTIN_FEATURE_MANIFESTS) {
      const saved = persistedMap[manifest.id]
      const enabled = this.pureMode
        ? false
        : typeof saved?.enabled === 'boolean'
          ? saved.enabled
          : manifest.defaultEnabled
      const health =
        saved?.health === 'degraded' || saved?.health === 'auto-disabled' ? saved.health : 'ok'
      const config = mergeConfigWithDefaults(manifest, saved?.config)
      this.records.set(manifest.id, {
        manifest: structuredClone(manifest),
        installed: true,
        enabled,
        health,
        ...(typeof saved?.lastError === 'string' && saved.lastError
          ? { lastError: saved.lastError.slice(0, 512) }
          : {}),
        config,
        updatedAt: typeof saved?.updatedAt === 'number' ? saved.updatedAt : now,
      })
    }
  }

  getState(): FeatureModulesState {
    return {
      schemaVersion: 1,
      pureMode: this.pureMode,
      modules: BUILTIN_FEATURE_MANIFESTS.map((m) => structuredClone(this.records.get(m.id)!)),
    }
  }

  isEnabled(moduleId: BuiltinFeatureModuleId): boolean {
    return this.records.get(moduleId)?.enabled ?? true
  }

  getConfig(moduleId: BuiltinFeatureModuleId): Record<string, FeatureModuleConfigValue> {
    return structuredClone(this.records.get(moduleId)?.config ?? {})
  }

  getTabPreloadFlags(): TabPreloadModuleFlags {
    const pwRecord = this.records.get('password-vault')
    const pwEnabled = pwRecord?.enabled ?? true
    const inlineAutofill = pwRecord?.config.inlineAutofillPopup !== false
    const capturePrompt = pwRecord?.config.captureSavePrompt !== false
    return {
      passwordCapture: pwEnabled && capturePrompt,
      passwordAutofill: pwEnabled && inlineAutofill,
      meetingCopilot: this.isEnabled('meeting-copilot'),
      imTranslator: this.isEnabled('im-translator'),
    }
  }

  async setEnabled(moduleId: BuiltinFeatureModuleId, enabled: boolean): Promise<FeatureModulesState> {
    const rec = this.records.get(moduleId)
    if (!rec) {
      throw new Error(`未知功能模块: ${String(moduleId)}`)
    }

    if (enabled && this.pureMode) {
      // Enabling any module exits Pure Mode while keeping the rest disabled
      this.pureMode = false
      this.prePureEnabledIds = null
    }

    rec.enabled = enabled
    rec.updatedAt = Date.now()
    if (enabled) {
      rec.health = 'ok'
      delete rec.lastError
    }

    const hook = this.hooks.get(moduleId)
    if (hook) {
      try {
        if (enabled) {
          await hook.onEnable?.(structuredClone(rec.config))
        } else {
          await hook.onDisable?.()
        }
      } catch (err) {
        rec.health = 'degraded'
        rec.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 512)
      }
    }

    await this.persist()
    this.emitUpdated()
    return this.getState()
  }

  async updateConfig(
    moduleId: BuiltinFeatureModuleId,
    patch: Record<string, FeatureModuleConfigValue>,
  ): Promise<FeatureModulesState> {
    const rec = this.records.get(moduleId)
    const manifest = MANIFEST_BY_ID.get(moduleId)
    if (!rec || !manifest) {
      throw new Error(`未知功能模块: ${String(moduleId)}`)
    }
    const nextConfig = { ...rec.config }
    for (const field of manifest.configSchema) {
      if (field.key in patch) {
        nextConfig[field.key] = sanitizeConfigValue(field, patch[field.key])
      }
    }
    rec.config = nextConfig
    rec.updatedAt = Date.now()

    const hook = this.hooks.get(moduleId)
    if (hook?.onConfigChange) {
      try {
        await hook.onConfigChange(structuredClone(nextConfig))
      } catch (err) {
        rec.health = 'degraded'
        rec.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 512)
      }
    }

    await this.persist()
    this.emitUpdated()
    return this.getState()
  }

  async setPureMode(enabled: boolean): Promise<FeatureModulesState> {
    if (this.pureMode === enabled) {
      return this.getState()
    }
    const now = Date.now()
    if (enabled) {
      this.prePureEnabledIds = BUILTIN_FEATURE_MANIFESTS.filter(
        (m) => this.records.get(m.id)?.enabled,
      ).map((m) => m.id)
      this.pureMode = true
      for (const manifest of BUILTIN_FEATURE_MANIFESTS) {
        const rec = this.records.get(manifest.id)!
        if (rec.enabled) {
          rec.enabled = false
          rec.updatedAt = now
          const hook = this.hooks.get(manifest.id)
          if (hook?.onDisable) {
            try {
              await hook.onDisable()
            } catch (err) {
              rec.health = 'degraded'
              rec.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 512)
            }
          }
        }
      }
    } else {
      const restoreSet = new Set<BuiltinFeatureModuleId>(
        this.prePureEnabledIds !== null
          ? this.prePureEnabledIds
          : BUILTIN_FEATURE_MANIFESTS.filter((m) => m.defaultEnabled).map((m) => m.id),
      )
      this.pureMode = false
      this.prePureEnabledIds = null
      for (const manifest of BUILTIN_FEATURE_MANIFESTS) {
        const rec = this.records.get(manifest.id)!
        const shouldEnable = restoreSet.has(manifest.id)
        if (rec.enabled !== shouldEnable) {
          rec.enabled = shouldEnable
          rec.updatedAt = now
          if (shouldEnable) {
            rec.health = 'ok'
            delete rec.lastError
          }
          const hook = this.hooks.get(manifest.id)
          if (hook) {
            try {
              if (shouldEnable) {
                await hook.onEnable?.(structuredClone(rec.config))
              } else {
                await hook.onDisable?.()
              }
            } catch (err) {
              rec.health = 'degraded'
              rec.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 512)
            }
          }
        }
      }
    }

    await this.persist()
    this.emitUpdated()
    return this.getState()
  }

  async resetDefaults(): Promise<FeatureModulesState> {
    this.pureMode = false
    this.prePureEnabledIds = null
    const now = Date.now()
    for (const manifest of BUILTIN_FEATURE_MANIFESTS) {
      const rec = this.records.get(manifest.id)!
      rec.enabled = manifest.defaultEnabled
      rec.health = 'ok'
      delete rec.lastError
      rec.config = defaultConfigForManifest(manifest)
      rec.updatedAt = now

      const hook = this.hooks.get(manifest.id)
      if (hook) {
        try {
          if (rec.enabled) {
            await hook.onEnable?.(structuredClone(rec.config))
          } else {
            await hook.onDisable?.()
          }
          await hook.onConfigChange?.(structuredClone(rec.config))
        } catch (err) {
          rec.health = 'degraded'
          rec.lastError = (err instanceof Error ? err.message : String(err)).slice(0, 512)
        }
      }
    }

    await this.persist()
    this.emitUpdated()
    return this.getState()
  }

  async reportError(
    moduleId: BuiltinFeatureModuleId,
    message: string,
  ): Promise<FeatureModulesState> {
    const rec = this.records.get(moduleId)
    if (!rec) {
      throw new Error(`未知功能模块: ${String(moduleId)}`)
    }
    rec.health = 'degraded'
    rec.lastError = message.trim().slice(0, 512) || '模块运行异常'
    rec.updatedAt = Date.now()
    await this.persist()
    this.emitUpdated()
    return this.getState()
  }

  private emitUpdated(): void {
    this.events?.emit('modules:updated', { state: this.getState() })
  }

  private async persist(): Promise<void> {
    const modulesObj: Record<string, PersistedModuleEntry> = {}
    for (const manifest of BUILTIN_FEATURE_MANIFESTS) {
      const rec = this.records.get(manifest.id)!
      modulesObj[manifest.id] = {
        enabled: rec.enabled,
        config: structuredClone(rec.config),
        health: rec.health,
        ...(rec.lastError ? { lastError: rec.lastError } : {}),
        updatedAt: rec.updatedAt,
      }
    }

    const payload: PersistedModulesFile = {
      ...this.extraDiskFields,
      schemaVersion: 1,
      pureMode: this.pureMode,
      ...(this.prePureEnabledIds !== null ? { prePureEnabledIds: [...this.prePureEnabledIds] } : {}),
      modules: modulesObj,
    }
    const serialized = JSON.stringify(payload, null, 2) + '\n'

    const run = this.persistChain
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
        const tmpPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`
        const writeDirect = async (target: string): Promise<void> => {
          const fh = await open(target, 'w', 0o600)
          try {
            await fh.writeFile(serialized, 'utf8')
            await fh.sync()
          } finally {
            await fh.close().catch(() => undefined)
          }
          await chmod(target, 0o600).catch(() => undefined)
        }

        try {
          await writeDirect(tmpPath)
          const delays = [40, 80, 160]
          let renamed = false
          let lastErr: unknown
          for (let attempt = 0; attempt <= delays.length; attempt += 1) {
            try {
              await rename(tmpPath, this.filePath)
              renamed = true
              break
            } catch (err) {
              lastErr = err
              if (!isTransientFileLockError(err)) throw err
              if (attempt < delays.length) await sleepMs(delays[attempt]!)
            }
          }
          if (!renamed) {
            if (isTransientFileLockError(lastErr)) {
              await writeDirect(this.filePath)
            } else {
              throw lastErr
            }
          }
        } finally {
          await rm(tmpPath, { force: true }).catch(() => undefined)
        }
      })

    this.persistChain = run
    await run
  }
}
