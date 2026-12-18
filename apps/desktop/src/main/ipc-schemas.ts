import { isValidSearchEngineId } from '@wb/contracts'
import type {
  AgentAttachment,
  AppSettings,
  BuiltinFeatureModuleId,
  CapturePageMode,
  CreateWorkspaceInput,
  ExportCustomPackInput,
  FeedbackCategory,
  FeatureModuleConfigValue,
  ImportProxySubscriptionInput,
  LLMProviderConfig,
  McpHostConfig,
  McpServerConfig,
  MeetingCopilotConfig,
  MeetingRealtimeTranscriptCommit,
  MeetingSpeakOptions,
  MultabPrefsPatch,
  MultabRolePackId,
  MultabTodoCard,
  MultabTodoColumn,
  MultabWidgetColSpan,
  MultabWidgetId,
  MultabWidgetLayout,
  MultabWidgetLayouts,
  OmniboxPopupAction,
  OmniboxPopupUpdateInput,
  RunBatchJobInput,
  SaveMultabCategoryInput,
  SaveMultabItemInput,
  SavePasswordCredentialInput,
  SkillDefinition,
  SubmitFeedbackInput,
  TabZoomMode,
  TranslatePageMode,
  UpdateWorkspaceInput,
  ViewportBounds,
  WorkspaceProxyBinding,
} from '@wb/contracts'

const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const LANG_RE = /^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{2,8})?$/
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_THEME_MODES = new Set(['light', 'dark', 'system'])
const VALID_LLM_KINDS = new Set(['openai-compatible', 'anthropic', 'gemini', 'ollama'])
const VALID_PROXY_MODES = new Set(['direct', 'system', 'custom', 'managed-node'])
const VALID_WEBRTC_POLICIES = new Set(['default', 'disable_non_proxied_udp'])
const VALID_TRANSLATE_MODES = new Set<TranslatePageMode>(['replace', 'bilingual'])
const VALID_WALLPAPER_ROTATES = new Set(['off', 'newtab', 'hourly', 'daily'])
const VALID_ROLE_PACK_IDS = new Set<MultabRolePackId>(['general', 'trade', 'hotel', 'qa', 'product'])
const VALID_WIDGET_IDS = new Set<MultabWidgetId>(['groups', 'recent', 'notes'])
const TODO_HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/
const VALID_AGENT_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const AGENT_IMAGE_DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,[A-Za-z0-9+/=]+$/
const MAX_AGENT_ATTACHMENTS = 6
const MAX_AGENT_IMAGE_DATA_URL_LEN = 6_000_000
const MAX_AGENT_TEXT_CONTENT_LEN = 120_000
const MAX_AGENT_TOTAL_PAYLOAD_LEN = 16_000_000

export class IpcValidationError extends Error {
  constructor(message: string) {
    super(`IPC 参数校验失败: ${message}`)
    this.name = 'IpcValidationError'
  }
}

export function assertPlainObject(val: unknown, name: string): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new IpcValidationError(`${name} 必须是对象`)
  }
  const proto = Object.getPrototypeOf(val)
  if (proto !== Object.prototype && proto !== null) {
    throw new IpcValidationError(`${name} 必须是纯 JSON 对象`)
  }
  for (const key of Object.getOwnPropertyNames(val)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new IpcValidationError(`${name} 包含非法属性键: ${key}`)
    }
  }
  return val as Record<string, unknown>
}

export function assertSafeId(val: unknown, name: string): string {
  if (typeof val !== 'string' || !SAFE_ID_RE.test(val) || val.includes('..')) {
    throw new IpcValidationError(`${name} 必须是合法 ID 字符串`)
  }
  return val
}

export function assertString(
  val: unknown,
  name: string,
  opts: { maxLen?: number; allowEmpty?: boolean } = {},
): string {
  if (typeof val !== 'string') {
    throw new IpcValidationError(`${name} 必须是字符串`)
  }
  const maxLen = opts.maxLen ?? 4096
  if (!opts.allowEmpty && val.trim().length === 0) {
    throw new IpcValidationError(`${name} 不能为空`)
  }
  if (val.length > maxLen) {
    throw new IpcValidationError(`${name} 长度不能超过 ${maxLen} 个字符`)
  }
  return val
}

export function assertOptionalString(
  val: unknown,
  name: string,
  opts: { maxLen?: number; allowEmpty?: boolean } = {},
): string | undefined {
  if (val === undefined) return undefined
  return assertString(val, name, { allowEmpty: opts.allowEmpty ?? true, maxLen: opts.maxLen })
}

export function assertBoolean(val: unknown, name: string): boolean {
  if (typeof val !== 'boolean') {
    throw new IpcValidationError(`${name} 必须是布尔值`)
  }
  return val
}

export function assertOptionalBoolean(val: unknown, name: string): boolean | undefined {
  if (val === undefined) return undefined
  return assertBoolean(val, name)
}

export function assertFiniteInt(val: unknown, name: string, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isInteger(val) || !Number.isFinite(val)) {
    throw new IpcValidationError(`${name} 必须是整数`)
  }
  if (val < min || val > max) {
    throw new IpcValidationError(`${name} 超出允许范围 [${min}, ${max}]`)
  }
  return val
}

export function assertStringArray(val: unknown, name: string, maxItems = 500, maxItemLen = 128): string[] {
  if (!Array.isArray(val) || val.length > maxItems) {
    throw new IpcValidationError(`${name} 必须是长度不超过 ${maxItems} 的数组`)
  }
  return val.map((item, idx) => assertSafeId(item, `${name}[${idx}]`).slice(0, maxItemLen))
}

export function assertBoundedStringArray(val: unknown, name: string, maxItems = 500, maxItemLen = 512): string[] {
  if (!Array.isArray(val) || val.length > maxItems) {
    throw new IpcValidationError(`${name} 必须是长度不超过 ${maxItems} 的数组`)
  }
  return val.map((item, idx) => assertString(item, `${name}[${idx}]`, { allowEmpty: true, maxLen: maxItemLen }))
}

function validateLlmProviders(val: unknown): LLMProviderConfig[] {
  if (!Array.isArray(val) || val.length > 32) {
    throw new IpcValidationError('llmProviders 必须是数组且最多 32 项')
  }
  return val.map((item, i) => {
    const obj = assertPlainObject(item, `llmProviders[${i}]`)
    const kind = obj.kind
    if (typeof kind !== 'string' || !VALID_LLM_KINDS.has(kind)) {
      throw new IpcValidationError(`llmProviders[${i}].kind 无效`)
    }
    return {
      id: assertSafeId(obj.id, `llmProviders[${i}].id`),
      name: assertString(obj.name, `llmProviders[${i}].name`, { maxLen: 128 }),
      kind: kind as LLMProviderConfig['kind'],
      baseUrl: assertString(obj.baseUrl, `llmProviders[${i}].baseUrl`, { maxLen: 1024 }),
      ...(obj.apiKey !== undefined
        ? { apiKey: assertString(obj.apiKey, `llmProviders[${i}].apiKey`, { allowEmpty: true, maxLen: 2048 }) }
        : {}),
      model: assertString(obj.model, `llmProviders[${i}].model`, { maxLen: 128 }),
      enabled: assertBoolean(obj.enabled, `llmProviders[${i}].enabled`),
    }
  })
}

export function validateMcpHostConfigPatch(raw: unknown): Partial<McpHostConfig> {
  const obj = assertPlainObject(raw, 'mcpHostConfig')
  const out: Partial<McpHostConfig> = {}
  if ('enabled' in obj && obj.enabled !== undefined) {
    out.enabled = assertBoolean(obj.enabled, 'mcpHost.enabled')
  }
  if ('port' in obj && obj.port !== undefined) {
    out.port = assertFiniteInt(obj.port, 'mcpHost.port', 0, 65535)
  }
  if ('authToken' in obj && obj.authToken !== undefined) {
    out.authToken = assertString(obj.authToken, 'mcpHost.authToken', { maxLen: 512 })
  }
  if ('allowedWorkspaceIds' in obj && obj.allowedWorkspaceIds !== undefined) {
    if (obj.allowedWorkspaceIds === 'all') {
      out.allowedWorkspaceIds = 'all'
    } else {
      out.allowedWorkspaceIds = assertStringArray(obj.allowedWorkspaceIds, 'mcpHost.allowedWorkspaceIds')
    }
  }
  return out
}

export function validateAppSettingsPatch(raw: unknown): Partial<AppSettings> {
  const obj = assertPlainObject(raw, 'settings')
  const out: Partial<AppSettings> = {}

  if ('themeId' in obj && obj.themeId !== undefined) {
    out.themeId = assertSafeId(obj.themeId, 'settings.themeId')
  }
  if ('themeMode' in obj && obj.themeMode !== undefined) {
    if (typeof obj.themeMode !== 'string' || !VALID_THEME_MODES.has(obj.themeMode)) {
      throw new IpcValidationError('settings.themeMode 无效')
    }
    out.themeMode = obj.themeMode as AppSettings['themeMode']
  }
  if ('customSeedColor' in obj && obj.customSeedColor !== undefined) {
    const color = assertString(obj.customSeedColor, 'settings.customSeedColor', { maxLen: 16 })
    if (!HEX_COLOR_RE.test(color)) throw new IpcValidationError('settings.customSeedColor 格式无效')
    out.customSeedColor = color
  }
  if ('followWorkspaceColor' in obj && obj.followWorkspaceColor !== undefined) {
    out.followWorkspaceColor = assertBoolean(obj.followWorkspaceColor, 'settings.followWorkspaceColor')
  }
  if ('freezeAfterMs' in obj && obj.freezeAfterMs !== undefined) {
    out.freezeAfterMs = assertFiniteInt(obj.freezeAfterMs, 'settings.freezeAfterMs', 5_000, 86_400_000)
  }
  if ('discardAfterMs' in obj && obj.discardAfterMs !== undefined) {
    out.discardAfterMs = assertFiniteInt(obj.discardAfterMs, 'settings.discardAfterMs', 10_000, 604_800_000)
  }
  if ('maxLiveTabs' in obj && obj.maxLiveTabs !== undefined) {
    out.maxLiveTabs = assertFiniteInt(obj.maxLiveTabs, 'settings.maxLiveTabs', 1, 200)
  }
  if ('proxyCoreBinaryPath' in obj && obj.proxyCoreBinaryPath !== undefined) {
    out.proxyCoreBinaryPath = assertString(obj.proxyCoreBinaryPath, 'settings.proxyCoreBinaryPath', {
      allowEmpty: true,
      maxLen: 1024,
    })
  }
  if ('autoCheckUpdates' in obj && obj.autoCheckUpdates !== undefined) {
    out.autoCheckUpdates = assertBoolean(obj.autoCheckUpdates, 'settings.autoCheckUpdates')
  }
  if ('autoDownloadUpdates' in obj && obj.autoDownloadUpdates !== undefined) {
    out.autoDownloadUpdates = assertBoolean(obj.autoDownloadUpdates, 'settings.autoDownloadUpdates')
  }
  if ('defaultSearchEngine' in obj && obj.defaultSearchEngine !== undefined) {
    if (!isValidSearchEngineId(obj.defaultSearchEngine)) {
      throw new IpcValidationError('settings.defaultSearchEngine 无效')
    }
    out.defaultSearchEngine = obj.defaultSearchEngine
  }
  if ('captureSaveDir' in obj && obj.captureSaveDir !== undefined) {
    const dir = assertString(obj.captureSaveDir, 'settings.captureSaveDir', {
      allowEmpty: true,
      maxLen: 1024,
    }).trim()
    out.captureSaveDir = dir || undefined
  }
  if ('translateTargetLang' in obj && obj.translateTargetLang !== undefined) {
    out.translateTargetLang = validateLanguageCode(obj.translateTargetLang)
  }
  if ('translateMode' in obj && obj.translateMode !== undefined) {
    out.translateMode = validateTranslateMode(obj.translateMode)
  }
  if ('mcpHost' in obj && obj.mcpHost !== undefined) {
    const patch = validateMcpHostConfigPatch(obj.mcpHost)
    out.mcpHost = patch as McpHostConfig
  }
  if ('llmProviders' in obj && obj.llmProviders !== undefined) {
    out.llmProviders = validateLlmProviders(obj.llmProviders)
  }
  if ('activeLlmProviderId' in obj && obj.activeLlmProviderId !== undefined) {
    out.activeLlmProviderId = assertSafeId(obj.activeLlmProviderId, 'settings.activeLlmProviderId')
  }
  return out
}

function validateWorkspaceIsolationPatch(raw: unknown): CreateWorkspaceInput['isolation'] {
  if (raw === undefined) return undefined
  const obj = assertPlainObject(raw, 'workspace.isolation')
  const out: NonNullable<CreateWorkspaceInput['isolation']> = {}
  if ('userAgent' in obj && obj.userAgent !== undefined) {
    out.userAgent = assertString(obj.userAgent, 'isolation.userAgent', { allowEmpty: true, maxLen: 512 })
  }
  if ('acceptLanguage' in obj && obj.acceptLanguage !== undefined) {
    out.acceptLanguage = assertString(obj.acceptLanguage, 'isolation.acceptLanguage', {
      allowEmpty: true,
      maxLen: 128,
    })
  }
  if ('timezone' in obj && obj.timezone !== undefined) {
    out.timezone = assertString(obj.timezone, 'isolation.timezone', { allowEmpty: true, maxLen: 64 })
  }
  if ('webrtcPolicy' in obj && obj.webrtcPolicy !== undefined) {
    if (typeof obj.webrtcPolicy !== 'string' || !VALID_WEBRTC_POLICIES.has(obj.webrtcPolicy)) {
      throw new IpcValidationError(`isolation.webrtcPolicy 无效: ${String(obj.webrtcPolicy)}`)
    }
    out.webrtcPolicy = obj.webrtcPolicy as NonNullable<CreateWorkspaceInput['isolation']>['webrtcPolicy']
  }
  if ('persistSessionCookies' in obj && obj.persistSessionCookies !== undefined) {
    out.persistSessionCookies = assertBoolean(obj.persistSessionCookies, 'isolation.persistSessionCookies')
  }
  return out
}

export function validateProxyBinding(raw: unknown, allowPartial = false): WorkspaceProxyBinding {
  const obj = assertPlainObject(raw, 'proxy')
  const mode = obj.mode
  if (!allowPartial || mode !== undefined) {
    if (typeof mode !== 'string' || !VALID_PROXY_MODES.has(mode)) {
      throw new IpcValidationError(`proxy.mode 无效: ${String(mode)}`)
    }
  }
  return {
    ...(mode !== undefined ? { mode: mode as WorkspaceProxyBinding['mode'] } : ({} as { mode: WorkspaceProxyBinding['mode'] })),
    ...(obj.customUrl !== undefined
      ? { customUrl: assertString(obj.customUrl, 'proxy.customUrl', { allowEmpty: true, maxLen: 1024 }) }
      : {}),
    ...(obj.nodeId !== undefined ? { nodeId: assertSafeId(obj.nodeId, 'proxy.nodeId') } : {}),
    ...(obj.groupName !== undefined
      ? { groupName: assertString(obj.groupName, 'proxy.groupName', { allowEmpty: true, maxLen: 128 }) }
      : {}),
  }
}

export function validateCreateWorkspaceInput(raw: unknown): CreateWorkspaceInput {
  const obj = assertPlainObject(raw, 'createWorkspaceInput')
  return {
    name: assertString(obj.name, 'workspace.name', { maxLen: 64 }),
    ...(obj.icon !== undefined ? { icon: assertString(obj.icon, 'workspace.icon', { allowEmpty: true, maxLen: 16 }) } : {}),
    ...(obj.seedColor !== undefined
      ? { seedColor: assertString(obj.seedColor, 'workspace.seedColor', { allowEmpty: true, maxLen: 16 }) }
      : {}),
    ...(obj.isolation !== undefined ? { isolation: validateWorkspaceIsolationPatch(obj.isolation) } : {}),
    ...(obj.proxy !== undefined ? { proxy: validateProxyBinding(obj.proxy, true) } : {}),
  }
}

export function validateUpdateWorkspaceInput(raw: unknown): UpdateWorkspaceInput {
  const obj = assertPlainObject(raw, 'updateWorkspaceInput')
  const out: UpdateWorkspaceInput = {}
  if ('name' in obj && obj.name !== undefined) {
    out.name = assertString(obj.name, 'workspace.name', { maxLen: 64 })
  }
  if ('icon' in obj && obj.icon !== undefined) {
    out.icon = assertString(obj.icon, 'workspace.icon', { allowEmpty: true, maxLen: 16 })
  }
  if ('seedColor' in obj && obj.seedColor !== undefined) {
    out.seedColor = assertString(obj.seedColor, 'workspace.seedColor', { allowEmpty: true, maxLen: 16 })
  }
  if ('isolation' in obj && obj.isolation !== undefined) {
    out.isolation = validateWorkspaceIsolationPatch(obj.isolation)
  }
  if ('proxy' in obj && obj.proxy !== undefined) {
    out.proxy = validateProxyBinding(obj.proxy, true)
  }
  if ('agentPolicy' in obj && obj.agentPolicy !== undefined) {
    const ap = assertPlainObject(obj.agentPolicy, 'workspace.agentPolicy')
    out.agentPolicy = {
      ...(ap.enabled !== undefined ? { enabled: assertBoolean(ap.enabled, 'agentPolicy.enabled') } : {}),
      ...(ap.isolatedMemory !== undefined
        ? { isolatedMemory: assertBoolean(ap.isolatedMemory, 'agentPolicy.isolatedMemory') }
        : {}),
      ...(ap.enabledSkillIds !== undefined
        ? { enabledSkillIds: assertStringArray(ap.enabledSkillIds, 'agentPolicy.enabledSkillIds') }
        : {}),
      ...(ap.enabledMcpServerIds !== undefined
        ? { enabledMcpServerIds: assertStringArray(ap.enabledMcpServerIds, 'agentPolicy.enabledMcpServerIds') }
        : {}),
    }
  }
  if ('pinnedTabIds' in obj && obj.pinnedTabIds !== undefined) {
    out.pinnedTabIds = assertStringArray(obj.pinnedTabIds, 'workspace.pinnedTabIds', 200)
  }
  if ('activeTabId' in obj) {
    out.activeTabId = obj.activeTabId === null ? null : assertSafeId(obj.activeTabId, 'workspace.activeTabId')
  }
  return out
}

export function validateSkillDefinition(raw: unknown): SkillDefinition {
  const obj = assertPlainObject(raw, 'skill')
  const scopeRaw = obj.scope
  const scope = scopeRaw === 'global' ? 'global' : assertSafeId(scopeRaw, 'skill.scope')
  if (!Array.isArray(obj.allowedTools) || obj.allowedTools.length > 32) {
    throw new IpcValidationError('skill.allowedTools 必须是数组')
  }
  const allowedTools = obj.allowedTools.map((t, idx) =>
    assertSafeId(t, `skill.allowedTools[${idx}]`),
  )
  return {
    id: assertSafeId(obj.id, 'skill.id'),
    name: assertString(obj.name, 'skill.name', { maxLen: 128 }),
    description: assertString(obj.description, 'skill.description', { allowEmpty: true, maxLen: 1024 }),
    promptTemplate: assertString(obj.promptTemplate, 'skill.promptTemplate', { maxLen: 20_000 }),
    allowedTools,
    scope,
    ...(obj.builtIn !== undefined ? { builtIn: assertBoolean(obj.builtIn, 'skill.builtIn') } : {}),
    ...(obj.sourcePath !== undefined
      ? { sourcePath: assertString(obj.sourcePath, 'skill.sourcePath', { allowEmpty: true, maxLen: 1024 }) }
      : {}),
  }
}

export function validateMcpServerConfig(raw: unknown): McpServerConfig {
  const obj = assertPlainObject(raw, 'mcpServer')
  if (obj.transport !== 'stdio' && obj.transport !== 'http') {
    throw new IpcValidationError('mcpServer.transport 必须是 stdio 或 http')
  }
  const scope = obj.scope === 'global' ? 'global' : assertSafeId(obj.scope, 'mcpServer.scope')
  let headers: Record<string, string> | undefined
  if (obj.headers !== undefined) {
    const hdrObj = assertPlainObject(obj.headers, 'mcpServer.headers')
    headers = {}
    for (const [k, v] of Object.entries(hdrObj)) {
      headers[assertString(k, 'mcpServer.headerKey', { maxLen: 128 })] = assertString(
        v,
        'mcpServer.headerValue',
        { allowEmpty: true, maxLen: 2048 },
      )
    }
  }
  return {
    id: assertSafeId(obj.id, 'mcpServer.id'),
    name: assertString(obj.name, 'mcpServer.name', { maxLen: 128 }),
    transport: obj.transport,
    ...(obj.command !== undefined ? { command: assertString(obj.command, 'mcpServer.command', { maxLen: 512 }) } : {}),
    ...(obj.args !== undefined ? { args: assertBoundedStringArray(obj.args, 'mcpServer.args', 64, 512) } : {}),
    ...(obj.url !== undefined ? { url: assertString(obj.url, 'mcpServer.url', { maxLen: 2048 }) } : {}),
    ...(headers ? { headers } : {}),
    enabled: assertBoolean(obj.enabled, 'mcpServer.enabled'),
    scope,
  }
}

export function validateRunBatchJobInput(raw: unknown): RunBatchJobInput {
  const obj = assertPlainObject(raw, 'runBatchJobInput')
  return {
    name: assertString(obj.name, 'batchJob.name', { maxLen: 128 }),
    prompt: assertString(obj.prompt, 'batchJob.prompt', { maxLen: 20_000 }),
    ...(obj.skillId !== undefined ? { skillId: assertSafeId(obj.skillId, 'batchJob.skillId') } : {}),
    workspaceIds: assertStringArray(obj.workspaceIds, 'batchJob.workspaceIds', 100),
  }
}

export function validateTranslateMode(raw: unknown): TranslatePageMode {
  if (typeof raw !== 'string' || !VALID_TRANSLATE_MODES.has(raw as TranslatePageMode)) {
    throw new IpcValidationError(`无效的翻译模式: ${String(raw)}`)
  }
  return raw as TranslatePageMode
}

export function validateLanguageCode(raw: unknown, name = 'targetLang'): string {
  if (typeof raw !== 'string' || !LANG_RE.test(raw.trim())) {
    throw new IpcValidationError(`${name} 必须是合法语言代码`)
  }
  return raw.trim()
}

export function validateCaptureMode(raw: unknown): CapturePageMode {
  if (raw === undefined) return 'full-page'
  if (raw === 'full-page' || raw === 'viewport') return raw
  throw new IpcValidationError('capture.mode 无效')
}

export function validateViewportBounds(raw: unknown): ViewportBounds {
  const obj = assertPlainObject(raw, 'viewportBounds')
  return {
    x: assertFiniteInt(Math.round(assertFiniteNumber(obj.x, 'bounds.x', -10_000, 20_000)), 'bounds.x', -10_000, 20_000),
    y: assertFiniteInt(Math.round(assertFiniteNumber(obj.y, 'bounds.y', -10_000, 20_000)), 'bounds.y', -10_000, 20_000),
    width: assertFiniteInt(Math.round(assertFiniteNumber(obj.width, 'bounds.width', 0, 20_000)), 'bounds.width', 0, 20_000),
    height: assertFiniteInt(Math.round(assertFiniteNumber(obj.height, 'bounds.height', 0, 20_000)), 'bounds.height', 0, 20_000),
  }
}

function assertFiniteNumber(val: unknown, name: string, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new IpcValidationError(`${name} 必须是有效数字`)
  }
  if (val < min || val > max) {
    throw new IpcValidationError(`${name} 超出范围 [${min}, ${max}]`)
  }
  return val
}

export function validateProxyImportInput(raw: unknown): ImportProxySubscriptionInput {
  const obj = assertPlainObject(raw, 'importProxySubscriptionInput')
  return {
    name: assertString(obj.name, 'proxyImport.name', { maxLen: 128 }),
    ...(obj.url !== undefined ? { url: assertString(obj.url, 'proxyImport.url', { allowEmpty: true, maxLen: 2048 }) } : {}),
    ...(obj.content !== undefined
      ? { content: assertString(obj.content, 'proxyImport.content', { allowEmpty: true, maxLen: 10 * 1024 * 1024 }) }
      : {}),
  }
}

export function validateSavePasswordInput(raw: unknown): SavePasswordCredentialInput {
  const obj = assertPlainObject(raw, 'savePasswordCredentialInput')
  return {
    workspaceId: assertSafeId(obj.workspaceId, 'password.workspaceId'),
    origin: assertString(obj.origin, 'password.origin', { maxLen: 1024 }),
    username: assertString(obj.username, 'password.username', { allowEmpty: true, maxLen: 256 }),
    password: assertString(obj.password, 'password.password', { maxLen: 1024 }),
    ...(obj.title !== undefined ? { title: assertString(obj.title, 'password.title', { allowEmpty: true, maxLen: 256 }) } : {}),
  }
}

export function validateSaveMultabCategoryInput(raw: unknown): SaveMultabCategoryInput {
  const obj = assertPlainObject(raw, 'saveMultabCategoryInput')
  return {
    ...(obj.id !== undefined ? { id: assertSafeId(obj.id, 'category.id') } : {}),
    name: assertString(obj.name, 'category.name', { maxLen: 64 }),
    ...(obj.icon !== undefined ? { icon: assertString(obj.icon, 'category.icon', { allowEmpty: true, maxLen: 32 }) } : {}),
  }
}

export function validateSaveMultabItemInput(raw: unknown): SaveMultabItemInput {
  const obj = assertPlainObject(raw, 'saveMultabItemInput')
  return {
    ...(obj.id !== undefined ? { id: assertSafeId(obj.id, 'item.id') } : {}),
    categoryId: assertSafeId(obj.categoryId, 'item.categoryId'),
    title: assertString(obj.title, 'item.title', { allowEmpty: true, maxLen: 256 }),
    url: assertString(obj.url, 'item.url', { maxLen: 4096 }),
    ...(obj.iconUrl !== undefined ? { iconUrl: assertString(obj.iconUrl, 'item.iconUrl', { allowEmpty: true, maxLen: 32_768 }) } : {}),
    ...(obj.iconBg !== undefined ? { iconBg: assertString(obj.iconBg, 'item.iconBg', { allowEmpty: true, maxLen: 32 }) } : {}),
    ...(obj.pinned !== undefined ? { pinned: assertBoolean(obj.pinned, 'item.pinned') } : {}),
  }
}

export function validateMultabPrefsPatch(raw: unknown): MultabPrefsPatch {
  const obj = assertPlainObject(raw, 'multabPrefsPatch')
  const out: MultabPrefsPatch = {}
  if ('searchEngine' in obj && obj.searchEngine !== undefined) {
    if (!isValidSearchEngineId(obj.searchEngine)) {
      throw new IpcValidationError('multab.searchEngine 无效')
    }
    out.searchEngine = obj.searchEngine
  }
  if ('viewMode' in obj && obj.viewMode !== undefined) {
    if (obj.viewMode !== 'icons' && obj.viewMode !== 'cards') {
      throw new IpcValidationError('multab.viewMode 无效')
    }
    out.viewMode = obj.viewMode
  }
  if ('widgetsHidden' in obj && obj.widgetsHidden !== undefined) {
    out.widgetsHidden = assertBoolean(obj.widgetsHidden, 'multab.widgetsHidden')
  }
  if ('wallpaperEnabled' in obj && obj.wallpaperEnabled !== undefined) {
    out.wallpaperEnabled = assertBoolean(obj.wallpaperEnabled, 'multab.wallpaperEnabled')
  }
  if ('bingWallpaperEnabled' in obj && obj.bingWallpaperEnabled !== undefined) {
    out.bingWallpaperEnabled = assertBoolean(obj.bingWallpaperEnabled, 'multab.bingWallpaperEnabled')
  }
  if ('wallpaperId' in obj && obj.wallpaperId !== undefined) {
    out.wallpaperId = assertString(obj.wallpaperId, 'multab.wallpaperId', { maxLen: 128 })
  }
  if ('wallpaperAutoRotate' in obj && obj.wallpaperAutoRotate !== undefined) {
    if (typeof obj.wallpaperAutoRotate !== 'string' || !VALID_WALLPAPER_ROTATES.has(obj.wallpaperAutoRotate)) {
      throw new IpcValidationError('multab.wallpaperAutoRotate 无效')
    }
    out.wallpaperAutoRotate = obj.wallpaperAutoRotate as MultabPrefsPatch['wallpaperAutoRotate']
  }
  if ('wallpaperLastRotatedAt' in obj && obj.wallpaperLastRotatedAt !== undefined) {
    out.wallpaperLastRotatedAt = assertFiniteInt(
      obj.wallpaperLastRotatedAt,
      'multab.wallpaperLastRotatedAt',
      0,
      Number.MAX_SAFE_INTEGER,
    )
  }
  if ('wallpaperCustomFile' in obj) {
    out.wallpaperCustomFile =
      obj.wallpaperCustomFile === null
        ? null
        : assertSafeId(obj.wallpaperCustomFile, 'multab.wallpaperCustomFile')
  }
  if ('notes' in obj && obj.notes !== undefined) {
    out.notes = assertString(obj.notes, 'multab.notes', { allowEmpty: true, maxLen: 100_000 })
  }
  if ('widgetLayouts' in obj && obj.widgetLayouts !== undefined) {
    const rawLayouts = assertPlainObject(obj.widgetLayouts, 'multab.widgetLayouts')
    const layouts: MultabWidgetLayouts = {}
    for (const [key, rawEntry] of Object.entries(rawLayouts)) {
      if (!VALID_WIDGET_IDS.has(key as MultabWidgetId)) {
        throw new IpcValidationError(`multab.widgetLayouts 包含未知组件: ${key}`)
      }
      if (rawEntry === undefined) continue
      const entryObj = assertPlainObject(rawEntry, `multab.widgetLayouts.${key}`)
      const nextEntry: MultabWidgetLayout = {}
      if ('colSpan' in entryObj && entryObj.colSpan !== undefined) {
        if (entryObj.colSpan !== 1 && entryObj.colSpan !== 2 && entryObj.colSpan !== 3) {
          throw new IpcValidationError(`multab.widgetLayouts.${key}.colSpan 必须是 1、2 或 3`)
        }
        nextEntry.colSpan = entryObj.colSpan as MultabWidgetColSpan
      }
      if ('heightPx' in entryObj && entryObj.heightPx !== undefined) {
        nextEntry.heightPx = assertFiniteInt(
          entryObj.heightPx,
          `multab.widgetLayouts.${key}.heightPx`,
          160,
          720,
        )
      }
      layouts[key as MultabWidgetId] = nextEntry
    }
    out.widgetLayouts = layouts
  }
  if ('todoColumns' in obj && obj.todoColumns !== undefined) {
    if (!Array.isArray(obj.todoColumns) || obj.todoColumns.length > 24) {
      throw new IpcValidationError('multab.todoColumns 必须是长度不超过 24 的数组')
    }
    const cols: MultabTodoColumn[] = []
    for (let ci = 0; ci < obj.todoColumns.length; ci++) {
      const colObj = assertPlainObject(obj.todoColumns[ci], `multab.todoColumns[${ci}]`)
      if (!Array.isArray(colObj.items) || colObj.items.length > 300) {
        throw new IpcValidationError(`multab.todoColumns[${ci}].items 必须是长度不超过 300 的数组`)
      }
      let color: string | undefined
      if ('color' in colObj && colObj.color !== undefined) {
        const rawColor = assertString(colObj.color, `multab.todoColumns[${ci}].color`, { maxLen: 16 })
        if (!TODO_HEX_COLOR_RE.test(rawColor)) {
          throw new IpcValidationError(`multab.todoColumns[${ci}].color 格式无效`)
        }
        color = rawColor
      }
      const items: MultabTodoCard[] = []
      for (let ii = 0; ii < colObj.items.length; ii++) {
        const itemObj = assertPlainObject(colObj.items[ii], `multab.todoColumns[${ci}].items[${ii}]`)
        items.push({
          id: assertSafeId(itemObj.id, `multab.todoColumns[${ci}].items[${ii}].id`),
          text: assertString(itemObj.text, `multab.todoColumns[${ci}].items[${ii}].text`, { maxLen: 500 }),
          done: assertBoolean(itemObj.done, `multab.todoColumns[${ci}].items[${ii}].done`),
          createdAt: assertFiniteInt(
            itemObj.createdAt,
            `multab.todoColumns[${ci}].items[${ii}].createdAt`,
            0,
            Number.MAX_SAFE_INTEGER,
          ),
          updatedAt: assertFiniteInt(
            itemObj.updatedAt,
            `multab.todoColumns[${ci}].items[${ii}].updatedAt`,
            0,
            Number.MAX_SAFE_INTEGER,
          ),
        })
      }
      cols.push({
        id: assertSafeId(colObj.id, `multab.todoColumns[${ci}].id`),
        title: assertString(colObj.title, `multab.todoColumns[${ci}].title`, { maxLen: 60 }),
        ...(color ? { color } : {}),
        items,
        createdAt: assertFiniteInt(colObj.createdAt, `multab.todoColumns[${ci}].createdAt`, 0, Number.MAX_SAFE_INTEGER),
        updatedAt: assertFiniteInt(colObj.updatedAt, `multab.todoColumns[${ci}].updatedAt`, 0, Number.MAX_SAFE_INTEGER),
      })
    }
    out.todoColumns = cols
  }
  if ('roleOnboardingDismissed' in obj && obj.roleOnboardingDismissed !== undefined) {
    out.roleOnboardingDismissed = assertBoolean(
      obj.roleOnboardingDismissed,
      'multab.roleOnboardingDismissed',
    )
  }
  if ('syncRelayUrl' in obj && obj.syncRelayUrl !== undefined) {
    out.syncRelayUrl = assertString(obj.syncRelayUrl, 'multab.syncRelayUrl', { allowEmpty: true, maxLen: 1024 })
  }
  return out
}

export function validateMultabRolePackIds(raw: unknown): MultabRolePackId[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) {
    throw new IpcValidationError('rolePackIds 无效')
  }
  const out: MultabRolePackId[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !VALID_ROLE_PACK_IDS.has(item as MultabRolePackId)) {
      throw new IpcValidationError(`未知行业场景包：${String(item)}`)
    }
    if (!out.includes(item as MultabRolePackId)) {
      out.push(item as MultabRolePackId)
    }
  }
  return out
}

export function validateExportCustomPackInput(raw: unknown): ExportCustomPackInput {
  const obj = assertPlainObject(raw, 'exportCustomPackInput')
  const name = assertString(obj.name, 'customPack.name', { maxLen: 60 }).trim()
  const subtitle = assertOptionalString(obj.subtitle, 'customPack.subtitle', {
    allowEmpty: true,
    maxLen: 160,
  })?.trim()
  const author = assertOptionalString(obj.author, 'customPack.author', {
    allowEmpty: true,
    maxLen: 60,
  })?.trim()
  if (!Array.isArray(obj.categoryIds) || obj.categoryIds.length === 0 || obj.categoryIds.length > 40) {
    throw new IpcValidationError('customPack.categoryIds 必须至少选择一个分组且不超过 40 个')
  }
  const categoryIds: string[] = []
  for (const rawId of obj.categoryIds) {
    const id = assertSafeId(rawId, 'customPack.categoryIds[]')
    if (!categoryIds.includes(id)) {
      categoryIds.push(id)
    }
  }
  return {
    name,
    ...(subtitle ? { subtitle } : {}),
    ...(author ? { author } : {}),
    categoryIds,
  }
}

export function validateOmniboxSuggestInput(raw: unknown): {
  workspaceId: string
  activeTabId?: string | null
  query: string
  includeRemote?: boolean
} {
  const obj = assertPlainObject(raw, 'omniboxSuggestInput')
  return {
    workspaceId: assertSafeId(obj.workspaceId, 'omnibox.workspaceId'),
    ...('activeTabId' in obj
      ? {
          activeTabId:
            obj.activeTabId === null
              ? null
              : obj.activeTabId === undefined
                ? undefined
                : assertSafeId(obj.activeTabId, 'omnibox.activeTabId'),
        }
      : {}),
    query: assertString(obj.query, 'omnibox.query', { allowEmpty: true, maxLen: 2048 }),
    ...(obj.includeRemote !== undefined
      ? { includeRemote: assertBoolean(obj.includeRemote, 'omnibox.includeRemote') }
      : {}),
  }
}

export function validateOmniboxPopupUpdateInput(raw: unknown): OmniboxPopupUpdateInput {
  const obj = assertPlainObject(raw, 'omniboxPopupUpdateInput')
  if (!Array.isArray(obj.suggestions) || obj.suggestions.length > 50) {
    throw new IpcValidationError('omniboxPopup.suggestions 无效')
  }
  const anchor = obj.anchor !== undefined ? assertPlainObject(obj.anchor, 'omniboxPopup.anchor') : undefined
  const themeObj = obj.theme !== undefined ? assertPlainObject(obj.theme, 'omniboxPopup.theme') : undefined
  return {
    open: assertBoolean(obj.open, 'omniboxPopup.open'),
    query: assertString(obj.query, 'omniboxPopup.query', { allowEmpty: true, maxLen: 2048 }),
    selectedIndex: assertFiniteInt(obj.selectedIndex, 'omniboxPopup.selectedIndex', -1, 100),
    suggestions: obj.suggestions as OmniboxPopupUpdateInput['suggestions'],
    ...(obj.workspaceId !== undefined
      ? { workspaceId: assertSafeId(obj.workspaceId, 'omniboxPopup.workspaceId') }
      : {}),
    ...(themeObj
      ? {
          theme: {
            themeId: assertSafeId(themeObj.themeId, 'omniboxPopup.theme.themeId'),
            themeMode: assertString(themeObj.themeMode, 'omniboxPopup.theme.themeMode', { maxLen: 16 }) as NonNullable<
              OmniboxPopupUpdateInput['theme']
            >['themeMode'],
            ...(themeObj.seedColorOverride !== undefined
              ? { seedColorOverride: assertString(themeObj.seedColorOverride, 'omniboxPopup.theme.seedColorOverride', { allowEmpty: true, maxLen: 32 }) }
              : {}),
          },
        }
      : {}),
    ...(anchor
      ? {
          anchor: {
            x: assertFiniteNumber(anchor.x, 'anchor.x', -10_000, 20_000),
            y: assertFiniteNumber(anchor.y, 'anchor.y', -10_000, 20_000),
            width: assertFiniteNumber(anchor.width, 'anchor.width', 0, 20_000),
          },
        }
      : {}),
  }
}

export function validateOmniboxPopupAction(raw: unknown): OmniboxPopupAction {
  const obj = assertPlainObject(raw, 'omniboxPopupAction')
  if (obj.type === 'select') {
    const sug = assertPlainObject(obj.suggestion, 'omniboxAction.suggestion')
    return {
      type: 'select',
      suggestion: sug as unknown as OmniboxPopupUpdateInput['suggestions'][number],
    }
  }
  if (obj.type === 'delete-history') {
    return {
      type: 'delete-history',
      entryId: assertSafeId(obj.entryId, 'omniboxAction.entryId'),
      workspaceId: assertSafeId(obj.workspaceId, 'omniboxAction.workspaceId'),
    }
  }
  if (obj.type === 'history-deleted') {
    return {
      type: 'history-deleted',
      entryId: assertSafeId(obj.entryId, 'omniboxAction.entryId'),
    }
  }
  if (obj.type === 'delete-search-history') {
    return {
      type: 'delete-search-history',
      entryId: assertSafeId(obj.entryId, 'omniboxAction.entryId'),
      workspaceId: assertSafeId(obj.workspaceId, 'omniboxAction.workspaceId'),
    }
  }
  if (obj.type === 'search-history-deleted') {
    return {
      type: 'search-history-deleted',
      entryId: assertSafeId(obj.entryId, 'omniboxAction.entryId'),
    }
  }
  if (obj.type === 'open-history') {
    return { type: 'open-history' }
  }
  if (obj.type === 'close') {
    return { type: 'close' }
  }
  throw new IpcValidationError('omniboxAction.type 无效')
}

export function validateAgentAttachments(raw: unknown): AgentAttachment[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    throw new IpcValidationError('attachments 必须是数组')
  }
  if (raw.length > MAX_AGENT_ATTACHMENTS) {
    throw new IpcValidationError(`attachments 数量不能超过 ${MAX_AGENT_ATTACHMENTS} 个`)
  }

  let totalPayloadLen = 0
  return raw.map((item, idx) => {
    const label = `attachments[${idx}]`
    const obj = assertPlainObject(item, label)
    const id = assertSafeId(obj.id, `${label}.id`)
    const kind = obj.kind
    if (kind !== 'image' && kind !== 'text') {
      throw new IpcValidationError(`${label}.kind 无效`)
    }
    const name = assertString(obj.name, `${label}.name`, { maxLen: 256 })
    const mimeType = assertString(obj.mimeType, `${label}.mimeType`, { maxLen: 128 })
    const sizeBytes = assertFiniteInt(obj.sizeBytes, `${label}.sizeBytes`, 0, 50_000_000)

    if (kind === 'image') {
      if (!VALID_AGENT_IMAGE_MIMES.has(mimeType)) {
        throw new IpcValidationError(`${label}.mimeType 不受支持: ${mimeType}`)
      }
      const dataUrl = assertString(obj.dataUrl, `${label}.dataUrl`, {
        maxLen: MAX_AGENT_IMAGE_DATA_URL_LEN,
      })
      const match = AGENT_IMAGE_DATA_URL_RE.exec(dataUrl)
      if (!match) {
        throw new IpcValidationError(`${label}.dataUrl 必须是合法的 Base64 图片数据`)
      }
      if (match[1] !== mimeType) {
        throw new IpcValidationError(`${label}.mimeType 与 dataUrl 类型不一致`)
      }
      totalPayloadLen += dataUrl.length
      if (totalPayloadLen > MAX_AGENT_TOTAL_PAYLOAD_LEN) {
        throw new IpcValidationError('附件总大小超出限制')
      }
      return {
        id,
        kind: 'image',
        name,
        mimeType,
        sizeBytes,
        dataUrl,
      }
    }

    const textContent = assertString(obj.textContent, `${label}.textContent`, {
      allowEmpty: true,
      maxLen: MAX_AGENT_TEXT_CONTENT_LEN,
    })
    if (textContent.includes('\u0000')) {
      throw new IpcValidationError(`${label}.textContent 包含非法二进制 NUL 字节`)
    }
    const truncated = assertOptionalBoolean(obj.truncated, `${label}.truncated`)
    totalPayloadLen += textContent.length
    if (totalPayloadLen > MAX_AGENT_TOTAL_PAYLOAD_LEN) {
      throw new IpcValidationError('附件总大小超出限制')
    }
    return {
      id,
      kind: 'text',
      name,
      mimeType,
      sizeBytes,
      textContent,
      ...(truncated !== undefined ? { truncated } : {}),
    }
  })
}

export function validateTabZoomMode(raw: unknown): TabZoomMode {
  if (raw !== 'in' && raw !== 'out' && raw !== 'reset') {
    throw new IpcValidationError('tab.zoomMode 必须是 in、out 或 reset')
  }
  return raw
}

export function validateOptionalMenuAnchor(raw: unknown): { x: number; y: number } | undefined {
  if (raw === undefined) return undefined
  const obj = assertPlainObject(raw, 'menuAnchor')
  return {
    x: assertFiniteInt(obj.x, 'menuAnchor.x', -10_000, 20_000),
    y: assertFiniteInt(obj.y, 'menuAnchor.y', -10_000, 20_000),
  }
}

const VALID_FEEDBACK_CATEGORIES = new Set<FeedbackCategory>([
  'bug',
  'site-compat',
  'feature',
  'other',
])

export function validateSubmitFeedbackInput(raw: unknown): SubmitFeedbackInput {
  const obj = assertPlainObject(raw, 'submitFeedbackInput')
  const category = obj.category
  if (typeof category !== 'string' || !VALID_FEEDBACK_CATEGORIES.has(category as FeedbackCategory)) {
    throw new IpcValidationError('feedback.category 无效')
  }
  const title = assertString(obj.title, 'feedback.title', { maxLen: 120 }).trim()
  if (title.length < 2) {
    throw new IpcValidationError('反馈标题至少需要 2 个字符')
  }
  const description = assertString(obj.description, 'feedback.description', { maxLen: 4000 }).trim()
  if (description.length < 4) {
    throw new IpcValidationError('反馈内容至少需要 4 个字符')
  }
  const contact = assertOptionalString(obj.contact, 'feedback.contact', {
    allowEmpty: true,
    maxLen: 120,
  })?.trim()
  const pageUrl = assertOptionalString(obj.pageUrl, 'feedback.pageUrl', {
    allowEmpty: true,
    maxLen: 4096,
  })?.trim()
  const includeCrashLog = assertOptionalBoolean(obj.includeCrashLog, 'feedback.includeCrashLog')
  return {
    category: category as FeedbackCategory,
    title,
    description,
    ...(contact ? { contact } : {}),
    ...(pageUrl ? { pageUrl } : {}),
    ...(includeCrashLog !== undefined ? { includeCrashLog } : {}),
  }
}

const VALID_BUILTIN_MODULE_IDS = new Set<BuiltinFeatureModuleId>([
  'ai-assistant',
  'proxy-manager',
  'password-vault',
  'page-translate',
  'screen-capture',
  'multab-todo',
  'chrome-extensions',
  'meeting-copilot',
  'im-translator',
])

export function assertBuiltinModuleId(raw: unknown): BuiltinFeatureModuleId {
  if (typeof raw !== 'string' || !VALID_BUILTIN_MODULE_IDS.has(raw as BuiltinFeatureModuleId)) {
    throw new IpcValidationError(`未知功能模块 ID: ${String(raw)}`)
  }
  return raw as BuiltinFeatureModuleId
}

export function validateMeetingConfigPatch(raw: unknown): Partial<MeetingCopilotConfig> {
  const obj = assertPlainObject(raw, 'meetingConfigPatch')
  const out: Partial<MeetingCopilotConfig> = {}
  if (obj.translateEngine === 'free' || obj.translateEngine === 'ai-provider') {
    out.translateEngine = obj.translateEngine
  }
  if ('providerId' in obj) {
    out.providerId =
      obj.providerId === undefined || obj.providerId === null || obj.providerId === ''
        ? undefined
        : assertSafeId(obj.providerId, 'meetingConfig.providerId')
  }
  if (
    obj.asrEngine === 'auto' ||
    obj.asrEngine === 'gemini-audio' ||
    obj.asrEngine === 'openai-audio'
  ) {
    out.asrEngine = obj.asrEngine
  }
  if (obj.ttsEngine === 'free-tts' || obj.ttsEngine === 'openai-tts') {
    out.ttsEngine = obj.ttsEngine
  }
  if (obj.ttsVoice !== undefined) {
    out.ttsVoice = assertString(obj.ttsVoice, 'meetingConfig.ttsVoice', { maxLen: 32 })
  }
  if (typeof obj.ttsRate === 'number' && Number.isFinite(obj.ttsRate)) {
    out.ttsRate = Math.max(0.75, Math.min(1.4, obj.ttsRate))
  }
  if (obj.tone === 'business' || obj.tone === 'technical' || obj.tone === 'casual') {
    out.tone = obj.tone
  }
  if (obj.autoMuteMicDuringTts !== undefined) {
    out.autoMuteMicDuringTts = assertBoolean(
      obj.autoMuteMicDuringTts,
      'meetingConfig.autoMuteMicDuringTts',
    )
  }
  if (obj.autoSpeakAfterTranslate !== undefined) {
    out.autoSpeakAfterTranslate = assertBoolean(
      obj.autoSpeakAfterTranslate,
      'meetingConfig.autoSpeakAfterTranslate',
    )
  }
  if (obj.autoEnableMeetCaptions !== undefined) {
    out.autoEnableMeetCaptions = assertBoolean(
      obj.autoEnableMeetCaptions,
      'meetingConfig.autoEnableMeetCaptions',
    )
  }
  if (typeof obj.overlayOpacity === 'number' && Number.isFinite(obj.overlayOpacity)) {
    out.overlayOpacity = Math.max(0.55, Math.min(1, obj.overlayOpacity))
  }
  if (
    obj.captionFontSize === 'sm' ||
    obj.captionFontSize === 'md' ||
    obj.captionFontSize === 'lg'
  ) {
    out.captionFontSize = obj.captionFontSize
  }
  if (
    obj.interactionMode === 'listen' ||
    obj.interactionMode === 'prompt' ||
    obj.interactionMode === 'ai-speak'
  ) {
    out.interactionMode = obj.interactionMode
  }
  if (obj.presetId !== undefined) {
    out.presetId = assertOptionalString(obj.presetId, 'meetingConfig.presetId', { maxLen: 48 })
  }
  if (obj.translateApi !== undefined) {
    const api = assertPlainObject(obj.translateApi, 'meetingConfig.translateApi')
    const protocol =
      api.protocol === 'gemini' || api.protocol === 'openai-compatible'
        ? api.protocol
        : (() => {
            throw new IpcValidationError('meetingConfig.translateApi.protocol 不合法')
          })()
    const baseUrl = assertHttpEndpointUrl(api.baseUrl, 'meetingConfig.translateApi.baseUrl')
    const model = assertString(api.model, 'meetingConfig.translateApi.model', {
      allowEmpty: true,
      maxLen: 128,
    })
    const apiKey = assertOptionalString(api.apiKey, 'meetingConfig.translateApi.apiKey', {
      maxLen: 512,
    })
    out.translateApi = { protocol, baseUrl, model, ...(apiKey !== undefined ? { apiKey } : {}) }
  }
  if (obj.asrApi !== undefined) {
    const api = assertPlainObject(obj.asrApi, 'meetingConfig.asrApi')
    const mode =
      api.mode === 'disabled' ||
      api.mode === 'gemini-multimodal' ||
      api.mode === 'openai-whisper'
        ? api.mode
        : (() => {
            throw new IpcValidationError('meetingConfig.asrApi.mode 不合法')
          })()
    const baseUrl = assertHttpEndpointUrl(api.baseUrl, 'meetingConfig.asrApi.baseUrl')
    const model = assertString(api.model, 'meetingConfig.asrApi.model', {
      allowEmpty: true,
      maxLen: 128,
    })
    const apiKey = assertOptionalString(api.apiKey, 'meetingConfig.asrApi.apiKey', { maxLen: 512 })
    out.asrApi = { mode, baseUrl, model, ...(apiKey !== undefined ? { apiKey } : {}) }
  }
  if (obj.ttsApi !== undefined) {
    const api = assertPlainObject(obj.ttsApi, 'meetingConfig.ttsApi')
    const mode =
      api.mode === 'free-tts' || api.mode === 'openai-tts'
        ? api.mode
        : (() => {
            throw new IpcValidationError('meetingConfig.ttsApi.mode 不合法')
          })()
    const baseUrl = assertHttpEndpointUrl(api.baseUrl, 'meetingConfig.ttsApi.baseUrl')
    const model = assertString(api.model, 'meetingConfig.ttsApi.model', {
      allowEmpty: true,
      maxLen: 128,
    })
    const voice = assertString(api.voice, 'meetingConfig.ttsApi.voice', {
      allowEmpty: true,
      maxLen: 48,
    })
    const apiKey = assertOptionalString(api.apiKey, 'meetingConfig.ttsApi.apiKey', { maxLen: 512 })
    out.ttsApi = { mode, baseUrl, model, voice, ...(apiKey !== undefined ? { apiKey } : {}) }
  }
  if (
    obj.outgoingMicMode === 'ai-only' ||
    obj.outgoingMicMode === 'ptt-mute' ||
    obj.outgoingMicMode === 'mix'
  ) {
    out.outgoingMicMode = obj.outgoingMicMode
  }
  if (typeof obj.outgoingRealMicVolume === 'number' && Number.isFinite(obj.outgoingRealMicVolume)) {
    out.outgoingRealMicVolume = Math.max(0, Math.min(1, obj.outgoingRealMicVolume))
  }
  if (typeof obj.outgoingAiVolume === 'number' && Number.isFinite(obj.outgoingAiVolume)) {
    out.outgoingAiVolume = Math.max(0, Math.min(1, obj.outgoingAiVolume))
  }
  if (
    obj.incomingAudioMode === 'original' ||
    obj.incomingAudioMode === 'ducked-zh' ||
    obj.incomingAudioMode === 'zh-only'
  ) {
    out.incomingAudioMode = obj.incomingAudioMode
  }
  if (
    typeof obj.incomingOriginalVolume === 'number' &&
    Number.isFinite(obj.incomingOriginalVolume)
  ) {
    out.incomingOriginalVolume = Math.max(0, Math.min(1, obj.incomingOriginalVolume))
  }
  if (obj.hideOverlayFromScreenShare !== undefined) {
    out.hideOverlayFromScreenShare = assertBoolean(
      obj.hideOverlayFromScreenShare,
      'meetingConfig.hideOverlayFromScreenShare',
    )
  }
  if (obj.realtimeApi !== undefined) {
    const rt = assertPlainObject(obj.realtimeApi, 'meetingConfig.realtimeApi')
    const provider =
      rt.provider === 'off' ||
      rt.provider === 'gemini-live' ||
      rt.provider === 'openai-realtime' ||
      rt.provider === 'zhipu-realtime'
        ? rt.provider
        : (() => {
            throw new IpcValidationError('meetingConfig.realtimeApi.provider 不合法')
          })()
    const endpoint = assertWsEndpointUrl(rt.endpoint, 'meetingConfig.realtimeApi.endpoint')
    const model = assertString(rt.model, 'meetingConfig.realtimeApi.model', {
      allowEmpty: true,
      maxLen: 160,
    })
    const voice = assertString(rt.voice, 'meetingConfig.realtimeApi.voice', {
      allowEmpty: true,
      maxLen: 48,
    })
    const apiKey = assertOptionalString(rt.apiKey, 'meetingConfig.realtimeApi.apiKey', {
      maxLen: 512,
    })
    out.realtimeApi = { provider, endpoint, model, voice, ...(apiKey !== undefined ? { apiKey } : {}) }
  }
  return out
}

function assertWsEndpointUrl(raw: unknown, name: string): string {
  const str = assertString(raw, name, { allowEmpty: true, maxLen: 1024 }).trim()
  if (!str) return ''
  let parsed: URL
  try {
    parsed = new URL(str)
  } catch {
    throw new IpcValidationError(`${name} 必须是合法 WebSocket URL`)
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new IpcValidationError(`${name} 仅支持 ws 或 wss 协议`)
  }
  return str
}

export function validateMeetingRealtimeCommit(raw: unknown): MeetingRealtimeTranscriptCommit {
  const obj = assertPlainObject(raw, 'meetingRealtimeCommit')
  return {
    sourceText: assertString(obj.sourceText, 'realtimeCommit.sourceText', {
      allowEmpty: true,
      maxLen: 4000,
    }),
    translatedText: assertString(obj.translatedText, 'realtimeCommit.translatedText', {
      allowEmpty: true,
      maxLen: 4000,
    }),
    ...(typeof obj.ttfaMs === 'number' && Number.isFinite(obj.ttfaMs)
      ? { ttfaMs: Math.max(0, Math.round(obj.ttfaMs)) }
      : {}),
  }
}

function assertHttpEndpointUrl(raw: unknown, name: string): string {
  const str = assertString(raw, name, { allowEmpty: true, maxLen: 1024 }).trim()
  if (!str) return ''
  let parsed: URL
  try {
    parsed = new URL(str)
  } catch {
    throw new IpcValidationError(`${name} 必须是合法 URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new IpcValidationError(`${name} 仅支持 http 或 https 协议`)
  }
  return str
}

export function validateMeetingTestStage(raw: unknown): 'translate' | 'tts' {
  if (raw === 'translate' || raw === 'tts') return raw
  throw new IpcValidationError('meetingTestStage 必须是 translate 或 tts')
}

export function validateMeetingSpeakOptions(raw: unknown): MeetingSpeakOptions {
  if (raw === undefined || raw === null) return {}
  const obj = assertPlainObject(raw, 'meetingSpeakOptions')
  return {
    ...(obj.synthesize !== undefined
      ? { synthesize: assertBoolean(obj.synthesize, 'speakOptions.synthesize') }
      : {}),
    ...(obj.speakToMeet !== undefined
      ? { speakToMeet: assertBoolean(obj.speakToMeet, 'speakOptions.speakToMeet') }
      : {}),
    ...(obj.sendToChat !== undefined
      ? { sendToChat: assertBoolean(obj.sendToChat, 'speakOptions.sendToChat') }
      : {}),
  }
}

export function validateModuleConfigPatch(
  raw: unknown,
): Record<string, FeatureModuleConfigValue> {
  const obj = assertPlainObject(raw, 'moduleConfigPatch')
  const out: Record<string, FeatureModuleConfigValue> = {}
  const entries = Object.entries(obj)
  if (entries.length > 32) {
    throw new IpcValidationError('模块配置项数量超出限制')
  }
  for (const [k, v] of entries) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(k)) {
      throw new IpcValidationError(`模块配置键无效: ${k}`)
    }
    if (typeof v === 'boolean') {
      out[k] = v
    } else if (typeof v === 'string') {
      out[k] = assertString(v, `moduleConfig.${k}`, { allowEmpty: true, maxLen: 256 })
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v
    } else {
      throw new IpcValidationError(`moduleConfig.${k} 值类型无效`)
    }
  }
  return out
}
