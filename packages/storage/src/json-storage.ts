import { randomUUID } from 'node:crypto'
import { chmod, copyFile, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { NEW_TAB_URL } from '@wb/contracts'
import type {
  AppSettings,
  InstalledExtension,
  IStorageRepository,
  McpServerConfig,
  MultabState,
  PersistedBrowserState,
  ProxyNode,
  ProxySubscription,
  SkillDefinition,
  Tab,
  ThemeManifest,
  Workspace,
  WorkspaceId,
} from '@wb/contracts'

const MAX_PERSISTED_TITLE_CHARS = 512
const MAX_PERSISTED_FAVICON_DATA_URL_CHARS = 16_384
const MAX_PERSISTED_FAVICON_HTTP_URL_CHARS = 2_048
const ROLLING_BACKUP_COUNT = 3
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/i

function normalizePersistedTab(tab: Tab): Tab {
  let title = typeof tab.title === 'string' ? tab.title.trim() : ''
  if (title.length > MAX_PERSISTED_TITLE_CHARS) {
    title = title.slice(0, MAX_PERSISTED_TITLE_CHARS)
  }
  let faviconUrl = tab.faviconUrl
  if (typeof faviconUrl !== 'string' || !faviconUrl) {
    faviconUrl = undefined
  } else if (faviconUrl.startsWith('data:')) {
    if (faviconUrl.length > MAX_PERSISTED_FAVICON_DATA_URL_CHARS || !SAFE_DATA_IMAGE_RE.test(faviconUrl)) {
      faviconUrl = undefined
    }
  } else if (
    (faviconUrl.startsWith('https://') || faviconUrl.startsWith('http://')) &&
    faviconUrl.length <= MAX_PERSISTED_FAVICON_HTTP_URL_CHARS
  ) {
    // Keep bounded http(s) URL
  } else {
    faviconUrl = undefined
  }
  return {
    ...tab,
    title,
    ...(faviconUrl ? { faviconUrl } : { faviconUrl: undefined }),
  }
}

export const CURRENT_SEARCH_ENGINE_DEFAULT_VERSION = 2
export const CURRENT_WEBRTC_POLICY_DEFAULT_VERSION = 2

export function createDefaultAppSettings(): AppSettings {
  return {
    themeId: 'material-you',
    themeMode: 'system',
    followWorkspaceColor: true,
    freezeAfterMs: 5 * 60 * 1000,
    discardAfterMs: 20 * 60 * 1000,
    maxLiveTabs: 16,
    autoCheckUpdates: true,
    autoDownloadUpdates: true,
    defaultSearchEngine: 'baidu',
    searchEngineDefaultVersion: CURRENT_SEARCH_ENGINE_DEFAULT_VERSION,
    webrtcPolicyDefaultVersion: CURRENT_WEBRTC_POLICY_DEFAULT_VERSION,
    mcpHost: {
      enabled: false,
      port: 0,
      authToken: `wb_${randomUUID().replace(/-/g, '')}`,
      allowedWorkspaceIds: [],
    },
    llmProviders: [
      {
        id: 'openai-default',
        name: 'OpenAI / DeepSeek / 兼容接口',
        kind: 'openai-compatible',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: 'gpt-4o-mini',
        enabled: true,
      },
      {
        id: 'ollama-local',
        name: 'Ollama 本地模型',
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen2.5:7b',
        enabled: true,
      },
    ],
    activeLlmProviderId: 'openai-default',
  }
}

export const DEFAULT_APP_SETTINGS: AppSettings = createDefaultAppSettings()

function createInitialSeedState(now = Date.now()): PersistedBrowserState {
  const ws1: Workspace = {
    id: 'ws_default_1',
    name: '默认空间',
    icon: '🧭',
    seedColor: '#1F5AE0',
    partition: 'persist:ws-ws_default_1',
    isolation: {
      webrtcPolicy: 'default',
    },
    proxy: {
      mode: 'system',
    },
    agentPolicy: {
      enabled: true,
      isolatedMemory: true,
      allowCrossWorkspaceRead: false,
      enabledSkillIds: [],
      enabledMcpServerIds: [],
    },
    pinnedTabIds: [],
    activeTabId: 'tab_seed_1',
    createdAt: now,
    updatedAt: now,
  }

  return {
    schemaVersion: 1,
    workspaces: [ws1],
    tabsByWorkspace: {
      [ws1.id]: [
        {
          id: 'tab_seed_1',
          workspaceId: ws1.id,
          url: NEW_TAB_URL,
          title: '新标签页',
          state: 'discarded',
          pinned: false,
          muted: false,
          audible: false,
          loading: false,
          canGoBack: false,
          canGoForward: false,
          aiBusy: false,
          lockedFromDiscard: false,
          lastActiveAt: now,
        },
      ],
    },
    lastActiveWorkspaceId: ws1.id,
    settings: createDefaultAppSettings(),
    proxySubscriptions: [],
    proxyNodes: [],
    skills: [],
    mcpServers: [],
    extensions: [],
    customThemes: [],
  }
}

const ENC_PREFIX = 'enc:v1:'
const PROXY_SECRET_KEYS = new Set([
  'password',
  'uuid',
  'psk',
  'private-key',
  'short-id',
  'token',
  'auth',
  'username',
])

export interface StorageSecretCipher {
  encrypt(plain: string): string
  decrypt(ciphertext: string): string
}

export class JsonStorageRepository implements IStorageRepository {
  private readonly filePath: string
  private dirEnsured = false
  private state: PersistedBrowserState | null = null
  private writeInFlight: Promise<void> | null = null
  private pendingFlushResolvers: Array<{ resolve: () => void; reject: (err: unknown) => void }> = []
  private readonly encryptedSecretCache = new Map<string, string>()
  private recoveryNotice: string | null = null
  private diskFileHealthy = false

  constructor(
    dataDir: string,
    fileName = 'browser-state.json',
    private readonly cipher?: StorageSecretCipher,
  ) {
    this.filePath = join(dataDir, fileName)
  }

  getRecoveryNotice(): string | null {
    return this.recoveryNotice
  }

  consumeRecoveryNotice(): string | null {
    const notice = this.recoveryNotice
    this.recoveryNotice = null
    return notice
  }

  private encryptSecret(plain: string): string {
    if (!this.cipher || !plain || plain.startsWith(ENC_PREFIX)) return plain
    const cached = this.encryptedSecretCache.get(plain)
    if (cached) return cached
    try {
      const encrypted = `${ENC_PREFIX}${this.cipher.encrypt(plain)}`
      this.encryptedSecretCache.set(plain, encrypted)
      return encrypted
    } catch {
      return plain
    }
  }

  private decryptSecret(value: string): string {
    if (!this.cipher || !value.startsWith(ENC_PREFIX)) return value
    try {
      return this.cipher.decrypt(value.slice(ENC_PREFIX.length))
    } catch {
      return value
    }
  }

  private transformSecretsForDisk(state: PersistedBrowserState): PersistedBrowserState {
    const copy: PersistedBrowserState = { ...state }
    copy.workspaces = state.workspaces.map((ws) => {
      if (ws.proxy?.customUrl && ws.proxy.customUrl.includes('@')) {
        return {
          ...ws,
          proxy: { ...ws.proxy, customUrl: this.encryptSecret(ws.proxy.customUrl) },
        }
      }
      return ws
    })
    if (state.settings?.mcpHost?.authToken || Array.isArray(state.settings?.llmProviders)) {
      copy.settings = {
        ...state.settings,
        mcpHost: state.settings.mcpHost?.authToken
          ? {
              ...state.settings.mcpHost,
              authToken: this.encryptSecret(state.settings.mcpHost.authToken),
            }
          : state.settings.mcpHost,
        llmProviders: Array.isArray(state.settings.llmProviders)
          ? state.settings.llmProviders.map((p) =>
              p.apiKey ? { ...p, apiKey: this.encryptSecret(p.apiKey) } : p,
            )
          : state.settings.llmProviders,
      }
    }
    if (Array.isArray(state.proxySubscriptions) && state.proxySubscriptions.length > 0) {
      copy.proxySubscriptions = state.proxySubscriptions.map((sub) =>
        sub.url ? { ...sub, url: this.encryptSecret(sub.url) } : sub,
      )
    }
    if (Array.isArray(state.proxyNodes) && state.proxyNodes.length > 0) {
      copy.proxyNodes = state.proxyNodes.map((node) => {
        if (!node.rawConfig) return node
        const nextRaw: Record<string, unknown> = { ...node.rawConfig }
        for (const k of PROXY_SECRET_KEYS) {
          const val = nextRaw[k]
          if (typeof val === 'string' && val) {
            nextRaw[k] = this.encryptSecret(val)
          }
        }
        return { ...node, rawConfig: nextRaw }
      })
    }
    if (Array.isArray(state.mcpServers) && state.mcpServers.length > 0) {
      copy.mcpServers = state.mcpServers.map((srv) => {
        const nextUrl = srv.url ? this.encryptSecret(srv.url) : srv.url
        if (!srv.headers) {
          return nextUrl !== srv.url ? { ...srv, url: nextUrl } : srv
        }
        const nextHeaders: Record<string, string> = {}
        for (const [hk, hv] of Object.entries(srv.headers)) {
          nextHeaders[hk] = hv ? this.encryptSecret(hv) : hv
        }
        return { ...srv, url: nextUrl, headers: nextHeaders }
      })
    }
    if (state.multab?.syncVault?.vaultKey) {
      copy.multab = {
        ...state.multab,
        syncVault: {
          ...state.multab.syncVault,
          vaultKey: this.encryptSecret(state.multab.syncVault.vaultKey),
        },
      }
    }
    return copy
  }

  private decryptSecretsFromDisk(state: PersistedBrowserState): PersistedBrowserState {
    state.workspaces = state.workspaces.map((ws) => {
      if (ws.proxy?.customUrl?.startsWith(ENC_PREFIX)) {
        return {
          ...ws,
          proxy: { ...ws.proxy, customUrl: this.decryptSecret(ws.proxy.customUrl) },
        }
      }
      return ws
    })
    if (state.settings?.mcpHost?.authToken?.startsWith(ENC_PREFIX)) {
      state.settings.mcpHost.authToken = this.decryptSecret(state.settings.mcpHost.authToken)
    }
    if (Array.isArray(state.settings?.llmProviders)) {
      state.settings.llmProviders = state.settings.llmProviders.map((p) =>
        p.apiKey?.startsWith(ENC_PREFIX) ? { ...p, apiKey: this.decryptSecret(p.apiKey) } : p,
      )
    }
    if (Array.isArray(state.proxySubscriptions)) {
      state.proxySubscriptions = state.proxySubscriptions.map((sub) =>
        sub.url?.startsWith(ENC_PREFIX) ? { ...sub, url: this.decryptSecret(sub.url) } : sub,
      )
    }
    if (Array.isArray(state.proxyNodes)) {
      state.proxyNodes = state.proxyNodes.map((node) => {
        if (!node.rawConfig) return node
        const nextRaw: Record<string, unknown> = { ...node.rawConfig }
        for (const k of PROXY_SECRET_KEYS) {
          const val = nextRaw[k]
          if (typeof val === 'string' && val.startsWith(ENC_PREFIX)) {
            nextRaw[k] = this.decryptSecret(val)
          }
        }
        return { ...node, rawConfig: nextRaw }
      })
    }
    if (Array.isArray(state.mcpServers)) {
      state.mcpServers = state.mcpServers.map((srv) => {
        const nextUrl = srv.url?.startsWith(ENC_PREFIX) ? this.decryptSecret(srv.url) : srv.url
        if (!srv.headers) {
          return nextUrl !== srv.url ? { ...srv, url: nextUrl } : srv
        }
        const nextHeaders: Record<string, string> = {}
        for (const [hk, hv] of Object.entries(srv.headers)) {
          nextHeaders[hk] = hv?.startsWith(ENC_PREFIX) ? this.decryptSecret(hv) : hv
        }
        return { ...srv, url: nextUrl, headers: nextHeaders }
      })
    }
    if (state.multab?.syncVault?.vaultKey?.startsWith(ENC_PREFIX)) {
      state.multab = {
        ...state.multab,
        syncVault: {
          ...state.multab.syncVault,
          vaultKey: this.decryptSecret(state.multab.syncVault.vaultKey),
        },
      }
    }
    return state
  }

  private normalizeLoadedTabsByWorkspace(
    rawMap: Record<WorkspaceId, Tab[]> | undefined,
  ): Record<WorkspaceId, Tab[]> {
    const normalized: Record<WorkspaceId, Tab[]> = {}
    if (!rawMap || typeof rawMap !== 'object') return normalized
    for (const [wsId, tabs] of Object.entries(rawMap)) {
      normalized[wsId] = Array.isArray(tabs) ? tabs.map((tab) => normalizePersistedTab(tab)) : []
    }
    return normalized
  }

  private parseStateWithMigration(raw: string): { state: PersistedBrowserState; migrated: boolean } | null {
    const parsed = JSON.parse(raw) as Partial<PersistedBrowserState>
    if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.workspaces) || parsed.workspaces.length === 0) {
      return null
    }
    const defaults = createDefaultAppSettings()
    const rawSettings = parsed.settings
    const isLegacySearchDefault =
      typeof rawSettings?.searchEngineDefaultVersion !== 'number' ||
      rawSettings.searchEngineDefaultVersion < CURRENT_SEARCH_ENGINE_DEFAULT_VERSION
    const isLegacyWebRtcDefault =
      typeof rawSettings?.webrtcPolicyDefaultVersion !== 'number' ||
      rawSettings.webrtcPolicyDefaultVersion < CURRENT_WEBRTC_POLICY_DEFAULT_VERSION

    const mergedSettings: AppSettings = {
      ...defaults,
      ...(rawSettings ?? {}),
      searchEngineDefaultVersion: CURRENT_SEARCH_ENGINE_DEFAULT_VERSION,
      webrtcPolicyDefaultVersion: CURRENT_WEBRTC_POLICY_DEFAULT_VERSION,
      mcpHost: {
        ...defaults.mcpHost,
        ...(rawSettings?.mcpHost ?? {}),
      },
      llmProviders:
        Array.isArray(rawSettings?.llmProviders) && rawSettings.llmProviders.length > 0
          ? rawSettings.llmProviders
          : defaults.llmProviders,
    }

    let mergedMultab = parsed.multab
    if (isLegacySearchDefault) {
      if (mergedSettings.defaultSearchEngine === 'bing') {
        mergedSettings.defaultSearchEngine = 'baidu'
      }
      if (mergedMultab && mergedMultab.searchEngine === 'bing') {
        mergedMultab = {
          ...mergedMultab,
          searchEngine: 'baidu',
        }
      }
    }

    const migratedWorkspaces = isLegacyWebRtcDefault
      ? parsed.workspaces.map((ws) => {
          const proxyMode = ws.proxy?.mode
          const usesWorkspaceProxy = proxyMode === 'custom' || proxyMode === 'managed-node'
          if (!usesWorkspaceProxy && ws.isolation?.webrtcPolicy === 'disable_non_proxied_udp') {
            return {
              ...ws,
              isolation: {
                ...ws.isolation,
                webrtcPolicy: 'default' as const,
              },
            }
          }
          return ws
        })
      : parsed.workspaces

    const state = this.decryptSecretsFromDisk({
      schemaVersion: 1,
      workspaces: migratedWorkspaces,
      tabsByWorkspace: this.normalizeLoadedTabsByWorkspace(parsed.tabsByWorkspace),
      lastActiveWorkspaceId: parsed.lastActiveWorkspaceId ?? migratedWorkspaces[0]!.id,
      settings: mergedSettings,
      proxySubscriptions: parsed.proxySubscriptions ?? [],
      proxyNodes: parsed.proxyNodes ?? [],
      skills: parsed.skills ?? [],
      mcpServers: parsed.mcpServers ?? [],
      extensions: parsed.extensions ?? [],
      customThemes: parsed.customThemes ?? [],
      multab: mergedMultab,
    })

    return { state, migrated: isLegacySearchDefault || isLegacyWebRtcDefault }
  }

  private parseStateJson(raw: string): PersistedBrowserState | null {
    return this.parseStateWithMigration(raw)?.state ?? null
  }

  private async preserveCorruptStateFile(): Promise<void> {
    const ts = Date.now()
    await copyFile(this.filePath, `${this.filePath}.corrupt.${ts}`).catch(() => undefined)
    await copyFile(this.filePath, `${this.filePath}.bak`).catch(() => undefined)
  }

  private async tryRecoverFromBackups(): Promise<PersistedBrowserState | null> {
    for (let i = 1; i <= ROLLING_BACKUP_COUNT; i++) {
      const bakPath = `${this.filePath}.bak.${i}`
      try {
        const raw = await readFile(bakPath, 'utf8')
        const parsed = this.parseStateJson(raw)
        if (parsed) return parsed
      } catch {
        // Backup missing or corrupt; try older generation.
      }
    }
    return null
  }

  private async rotateRollingBackups(): Promise<void> {
    if (!this.diskFileHealthy) return
    try {
      await stat(this.filePath)
    } catch {
      return
    }
    for (let i = ROLLING_BACKUP_COUNT - 1; i >= 1; i--) {
      const src = `${this.filePath}.bak.${i}`
      const dst = `${this.filePath}.bak.${i + 1}`
      await rename(src, dst).catch(() => undefined)
    }
    await copyFile(this.filePath, `${this.filePath}.bak.1`).catch(() => undefined)
    await chmod(`${this.filePath}.bak.1`, 0o600).catch(() => undefined)
  }

  private async atomicWriteWithSync(filePath: string, payload: string): Promise<void> {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    const fh = await open(tmpPath, 'w', 0o600)
    try {
      await fh.writeFile(payload, 'utf8')
      await fh.sync()
    } finally {
      await fh.close().catch(() => undefined)
    }
    try {
      await chmod(tmpPath, 0o600).catch(() => undefined)
      await rename(tmpPath, filePath)
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => undefined)
      throw err
    }
  }

  async loadState(): Promise<PersistedBrowserState> {
    if (this.state) {
      return structuredClone(this.state)
    }

    let fileExists = false
    try {
      const raw = await readFile(this.filePath, 'utf8')
      fileExists = true
      const loaded = this.parseStateWithMigration(raw)
      if (loaded) {
        this.state = loaded.state
        this.diskFileHealthy = true
        if (loaded.migrated) {
          await this.flush(this.state)
        }
        return structuredClone(this.state)
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT') {
        fileExists = true
      }
    }

    if (fileExists) {
      await this.preserveCorruptStateFile()
      const recovered = await this.tryRecoverFromBackups()
      if (recovered) {
        this.state = recovered
        this.diskFileHealthy = false
        this.recoveryNotice = '检测到状态文件损坏，已自动从最近备份恢复，并保留损坏文件副本。'
        await this.flush(this.state)
        return structuredClone(this.state)
      }
      this.state = createInitialSeedState()
      this.diskFileHealthy = false
      this.recoveryNotice = '检测到状态文件损坏且无可用备份，已保留损坏文件副本并使用初始状态运行。'
      return structuredClone(this.state)
    }

    this.state = createInitialSeedState()
    this.diskFileHealthy = true
    await this.flush(this.state)
    return structuredClone(this.state)
  }

  async saveWorkspace(workspace: Workspace): Promise<void> {
    const state = await this.ensureState()
    const idx = state.workspaces.findIndex((w) => w.id === workspace.id)
    if (idx >= 0) {
      state.workspaces[idx] = structuredClone(workspace)
    } else {
      state.workspaces.push(structuredClone(workspace))
      state.tabsByWorkspace[workspace.id] ??= []
    }
    await this.flush(state)
  }

  async reorderWorkspaces(orderedIds: WorkspaceId[]): Promise<void> {
    const state = await this.ensureState()
    const byId = new Map(state.workspaces.map((w) => [w.id, w]))
    const next: Workspace[] = []
    const seen = new Set<WorkspaceId>()
    for (const id of orderedIds) {
      if (seen.has(id)) continue
      const match = byId.get(id)
      if (!match) continue
      seen.add(id)
      next.push(match)
    }
    for (const ws of state.workspaces) {
      if (!seen.has(ws.id)) {
        next.push(ws)
      }
    }
    state.workspaces = next
    await this.flush(state)
  }

  async deleteWorkspace(workspaceId: WorkspaceId): Promise<void> {
    const state = await this.ensureState()
    state.workspaces = state.workspaces.filter((w) => w.id !== workspaceId)
    delete state.tabsByWorkspace[workspaceId]
    if (state.lastActiveWorkspaceId === workspaceId) {
      state.lastActiveWorkspaceId = state.workspaces[0]?.id ?? null
    }
    await this.flush(state)
  }

  async saveTabsForWorkspace(workspaceId: WorkspaceId, tabs: Tab[]): Promise<void> {
    const state = await this.ensureState()
    state.tabsByWorkspace[workspaceId] = structuredClone(tabs).map((tab) => normalizePersistedTab(tab))
    await this.flush(state)
  }

  async saveLastActiveWorkspaceId(workspaceId: WorkspaceId | null): Promise<void> {
    const state = await this.ensureState()
    state.lastActiveWorkspaceId = workspaceId
    await this.flush(state)
  }

  async getSettings(): Promise<AppSettings> {
    const state = await this.ensureState()
    return structuredClone(state.settings)
  }

  async saveSettings(settings: AppSettings): Promise<void> {
    const state = await this.ensureState()
    state.settings = structuredClone(settings)
    await this.flush(state)
  }

  async saveProxyData(subscriptions: ProxySubscription[], nodes: ProxyNode[]): Promise<void> {
    const state = await this.ensureState()
    state.proxySubscriptions = structuredClone(subscriptions)
    state.proxyNodes = structuredClone(nodes)
    await this.flush(state)
  }

  async saveSkills(skills: SkillDefinition[]): Promise<void> {
    const state = await this.ensureState()
    state.skills = structuredClone(skills)
    await this.flush(state)
  }

  async saveMcpServers(servers: McpServerConfig[]): Promise<void> {
    const state = await this.ensureState()
    state.mcpServers = structuredClone(servers)
    await this.flush(state)
  }

  async saveExtensions(extensions: InstalledExtension[]): Promise<void> {
    const state = await this.ensureState()
    state.extensions = structuredClone(extensions)
    await this.flush(state)
  }

  async saveCustomThemes(themes: ThemeManifest[]): Promise<void> {
    const state = await this.ensureState()
    state.customThemes = structuredClone(themes)
    await this.flush(state)
  }

  async saveMultab(multabState: MultabState): Promise<void> {
    const state = await this.ensureState()
    state.multab = structuredClone(multabState)
    await this.flush(state)
  }

  private async ensureState(): Promise<PersistedBrowserState> {
    if (!this.state) {
      await this.loadState()
    }
    return this.state!
  }

  async flushNow(): Promise<void> {
    if (this.writeInFlight) {
      await this.writeInFlight
    }
  }

  private flush(_snapshotSource: PersistedBrowserState): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.pendingFlushResolvers.push({ resolve, reject })
      if (!this.writeInFlight) {
        this.writeInFlight = this.drainFlushLoop()
      }
    })
  }

  private async drainFlushLoop(): Promise<void> {
    try {
      while (this.pendingFlushResolvers.length > 0 && this.state) {
        const batch = this.pendingFlushResolvers.splice(0, this.pendingFlushResolvers.length)
        try {
          const diskState = this.transformSecretsForDisk(this.state)
          const payload = JSON.stringify(diskState)
          if (!this.dirEnsured) {
            await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
            this.dirEnsured = true
          }
          await this.rotateRollingBackups()
          await this.atomicWriteWithSync(this.filePath, payload)
          this.diskFileHealthy = true
          for (const { resolve } of batch) resolve()
        } catch (err) {
          for (const { reject } of batch) reject(err)
        }
      }
    } finally {
      this.writeInFlight = null
    }
  }
}
