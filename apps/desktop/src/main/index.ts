import { AgentService } from '@wb/ai-runtime'
import {
  IPC_CHANNELS,
  type AppSettings,
  type CreateWorkspaceInput,
  type ImportProxySubscriptionInput,
  type McpHostConfig,
  type McpServerConfig,
  type MultabPrefsPatch,
  type OmniboxPopupAction,
  type OmniboxPopupUpdateInput,
  type RunBatchJobInput,
  type SaveMultabCategoryInput,
  type SaveMultabItemInput,
  type SavePasswordCredentialInput,
  type SkillDefinition,
  type TabId,
  type TranslatePageMode,
  type UpdateWorkspaceInput,
  type ViewportBounds,
  type WorkspaceId,
  type WorkspaceProxyBinding,
} from '@wb/contracts'
import { ExtensionService, extractChromeExtensionId } from '@wb/extension-host'
import { BrowserKernel } from '@wb/kernel'
import { ProxyService } from '@wb/proxy-engine'
import { createDefaultAppSettings, JsonStorageRepository, type StorageSecretCipher } from '@wb/storage'
import { TabLifecycleManager } from '@wb/tab-lifecycle'
import { defaultThemeRegistry } from '@wb/themes'
import { UpdateService } from '@wb/updater'
import { WorkspaceService } from '@wb/workspace-core'
import { app, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, safeStorage, session, shell, type IpcMainInvokeEvent } from 'electron'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ElectronCdpAutomationBridge } from './cdp-bridge.js'
import { installApplicationMenu } from './app-menu.js'
import { HistoryService } from './history-service.js'
import { queryOmniboxSuggestions } from './omnibox-service.js'
import { MultabService } from './multab/multab-service.js'
import {
  listBingWallpapers,
  readCustomWallpaperDataUrl,
  saveCustomWallpaperFromFile,
} from './multab/wallpaper-service.js'
import { PasswordVault } from './password-vault.js'
import { SessionCookieStore } from './session-cookie-store.js'
import { translateSingleText } from './translate-service.js'
import { installDownloadedUpdate } from './update-installer.js'
import { isSafeExternalReleaseUrl } from './url-security.js'
import { buildCleanChromeUserAgent } from './user-agent.js'
import { BrowserWindowManager, normalizeNavigationInput } from './window-manager.js'

// Allow web notification / alert sounds without requiring a prior gesture inside each tab
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')
if (process.platform === 'win32') {
  app.setAppUserModelId('com.eastandweast.mulspace')
}

let currentSettings: AppSettings = createDefaultAppSettings()
let maintenanceTimer: ReturnType<typeof setInterval> | null = null

async function bootstrap(): Promise<void> {
  app.userAgentFallback = buildCleanChromeUserAgent(app.userAgentFallback, app.getName())

  const isSmokeTest = process.env.WB_SMOKE_TEST === '1'
  const smokeDir = isSmokeTest ? await mkdtemp(join(tmpdir(), 'wb-smoke-')) : null
  const dataDir = smokeDir ?? join(app.getPath('userData'), 'wb-data')

  const storageCipher: StorageSecretCipher | undefined =
    !isSmokeTest && safeStorage.isEncryptionAvailable()
      ? {
          encrypt: (plain: string) => safeStorage.encryptString(plain).toString('base64'),
          decrypt: (ciphertext: string) =>
            safeStorage.decryptString(Buffer.from(ciphertext, 'base64')),
        }
      : undefined

  const storage = new JsonStorageRepository(dataDir, 'browser-state.json', storageCipher)
  const initialState = await storage.loadState()
  currentSettings = initialState.settings
  if (isSmokeTest) {
    // Use an ephemeral loopback port in smoke test to avoid conflicting with a live dev instance
    currentSettings.mcpHost = { ...currentSettings.mcpHost, port: 0 }
  }
  defaultThemeRegistry.loadCustomThemes(initialState.customThemes)

  const vaultDir = join(dataDir, 'vault')
  const sessionCookieStore = new SessionCookieStore(vaultDir, storageCipher)
  const passwordVault = new PasswordVault(vaultDir, storageCipher)
  const historyService = new HistoryService(join(dataDir, 'history'))

  const kernel = new BrowserKernel()
  const workspaceService = new WorkspaceService(storage)
  const windowManager = new BrowserWindowManager(
    kernel,
    workspaceService,
    () => currentSettings,
    sessionCookieStore,
    passwordVault,
    historyService,
  )

  const tabLifecycle = new TabLifecycleManager(storage, {
    getWorkspace: (id) => workspaceService.get(id),
    getSettings: () => currentSettings,
    adapter: windowManager,
    setWorkspaceActiveTab: async (wsId, tabId) => {
      const ws = workspaceService.get(wsId)
      if (ws && ws.activeTabId !== tabId) {
        await workspaceService.update(wsId, { activeTabId: tabId })
      }
    },
  })

  const proxyService = new ProxyService(storage, {
    runtimeDir: join(dataDir, 'proxy-runtime'),
    resourcesPath: process.resourcesPath,
    getWorkspaces: () => workspaceService.list(),
    getProxyBinaryPath: () => currentSettings.proxyCoreBinaryPath,
    updateWorkspaceProxy: (wsId, binding) => workspaceService.update(wsId, { proxy: binding }),
    applier: windowManager,
  })

  const extensionService = new ExtensionService(storage, {
    extensionsDir: join(dataDir, 'extensions'),
    getWorkspaces: () => workspaceService.list(),
    adapter: windowManager,
  })

  const cdpBridge = new ElectronCdpAutomationBridge(tabLifecycle, windowManager)
  const agentService = new AgentService(storage, {
    skillsDir: join(dataDir, 'skills'),
    getWorkspaces: () => workspaceService.list(),
    getWorkspace: (id) => workspaceService.get(id),
    getActiveLlmProvider: () => {
      const providers = currentSettings.llmProviders ?? []
      return (
        providers.find((p) => p.id === currentSettings.activeLlmProviderId && p.enabled) ??
        providers.find((p) => p.enabled)
      )
    },
    getMcpHostConfig: () => currentSettings.mcpHost,
    updateMcpHostConfig: async (patch) => {
      currentSettings = {
        ...currentSettings,
        mcpHost: { ...currentSettings.mcpHost, ...patch },
      }
      await storage.saveSettings(currentSettings)
      kernel.events.emit('settings:updated', { settings: currentSettings })
      return currentSettings.mcpHost
    },
    bridge: cdpBridge,
  })

  const updateDownloadDir = join(app.getPath('userData'), 'updates')
  const isStoreManaged = Boolean((process as NodeJS.Process & { windowsStore?: boolean }).windowsStore)
  const updateService = new UpdateService({
    currentVersion: app.getVersion() || '0.1.0',
    repoSlug: 'EastAndWeast/Mulspace',
    getAutoCheckEnabled: () => currentSettings.autoCheckUpdates,
    getAutoDownloadEnabled: () => currentSettings.autoDownloadUpdates,
    disableScheduler: isSmokeTest,
    downloadDir: updateDownloadDir,
    isStoreManaged,
    isAllowedDownloadUrl: isSafeExternalReleaseUrl,
  })
  const multabService = new MultabService(storage, {
    disableAutoSync: isSmokeTest,
  })

  windowManager.attachServices({
    tabLifecycle,
    proxyService,
    extensionService,
    agentService,
    updateService,
  })
  kernel
    .use(workspaceService)
    .use(tabLifecycle)
    .use(multabService)
    .use(proxyService)
    .use(extensionService)
    .use(agentService)
    .use(updateService)

  const { backgroundReady } = await kernel.startWithDeferredBackground(3)

  // Inject proxy credentials per workspace partition when Electron challenges for proxy auth,
  // but abort immediately if the same credentials are rejected twice in a short window.
  const proxyAuthAttempts = new Map<string, { count: number; ts: number }>()
  app.on('login', (event, webContents, details, authInfo, callback) => {
    if (!authInfo.isProxy) return
    const allWorkspaces = workspaceService.list()
    for (const ws of allWorkspaces) {
      const ses = session.fromPartition(ws.partition, { cache: true })
      if (webContents.session !== ses) continue
      const creds = windowManager.getProxyAuthForPartition(ws.partition)
      if (!creds) return
      if (creds.host && creds.host !== authInfo.host.toLowerCase()) return
      if (creds.port && creds.port !== authInfo.port) return
      const key = createHash('sha256')
        .update(`${ws.partition}|${authInfo.host}|${authInfo.port}|${creds.username}|${creds.password}`)
        .digest('hex')
      const now = Date.now()
      for (const [k, v] of proxyAuthAttempts.entries()) {
        if (now - v.ts >= 3000) proxyAuthAttempts.delete(k)
      }
      const prev = proxyAuthAttempts.get(key)
      const count = prev && now - prev.ts < 3000 ? prev.count + 1 : 1
      proxyAuthAttempts.set(key, { count, ts: now })
      if (count > 2) {
        event.preventDefault()
        callback()
        windowManager.showProxyAuthFailedError(
          webContents,
          details.url,
          authInfo.host,
          authInfo.port,
        )
        return
      }
      event.preventDefault()
      callback(creds.username, creds.password)
      return
    }
  })

  if (isSmokeTest) {
    await backgroundReady
    const mcpStatus = agentService.getMcpHostStatus()
    let mcpHealthOk = false
    if (mcpStatus.endpointUrl) {
      const healthUrl = mcpStatus.endpointUrl.replace(/\/mcp$/, '/health')
      const res = await fetch(healthUrl, {
        headers: { Authorization: `Bearer ${mcpStatus.config.authToken}` },
      })
      mcpHealthOk = res.ok
    }

    const report = {
      workspaces: workspaceService.list().length,
      themes: defaultThemeRegistry.list().length,
      proxyCoreKind: proxyService.getStatus().coreKind,
      mcpRunning: mcpStatus.running,
      mcpHealthOk,
      skillsCount: agentService.listSkills().length,
      updateRepo: updateService.getState().repoSlug,
    }

    await kernel.stop()
    if (smokeDir) {
      await rm(smokeDir, { recursive: true, force: true })
    }
    console.log(`[SMOKE_OK] ${JSON.stringify(report)}`)
    app.exit(0)
    return
  }

  const wallpapersDir = join(dataDir, 'wallpapers')

  registerIpcHandlers({
    storage,
    kernel,
    workspaceService,
    tabLifecycle,
    multabService,
    proxyService,
    extensionService,
    agentService,
    updateService,
    updateDownloadDir,
    wallpapersDir,
    historyService,
    windowManager,
  })

  installApplicationMenu(windowManager)
  await windowManager.createBrowserWindow(undefined, backgroundReady)

  maintenanceTimer = setInterval(() => {
    void tabLifecycle.runMaintenanceSweep()
  }, 30_000)

  app.on('activate', () => {
    if (windowManager.getWindowCount() === 0) {
      void windowManager.createBrowserWindow()
    }
  })

  let quitFlushDone = false
  let quitFlushInProgress = false
  app.on('before-quit', (event) => {
    if (quitFlushDone) return
    event.preventDefault()
    if (quitFlushInProgress) return
    quitFlushInProgress = true

    if (maintenanceTimer) {
      clearInterval(maintenanceTimer)
      maintenanceTimer = null
    }
    windowManager.markQuitting()

    const flushWork = (async () => {
      await Promise.allSettled([
        windowManager.flushAllActiveSessions(),
        historyService.flushAll(),
        tabLifecycle.flushPendingWrites().then(() => storage.flushNow()),
      ])
      await kernel.stop().catch(() => undefined)
    })()

    const timeout = new Promise<void>((resolve) => {
      setTimeout(resolve, 2500)
    })

    void Promise.race([flushWork, timeout]).finally(() => {
      quitFlushDone = true
      app.quit()
    })
  })
}

function registerIpcHandlers(deps: {
  storage: JsonStorageRepository
  kernel: BrowserKernel
  workspaceService: WorkspaceService
  tabLifecycle: TabLifecycleManager
  multabService: MultabService
  proxyService: ProxyService
  extensionService: ExtensionService
  agentService: AgentService
  updateService: UpdateService
  updateDownloadDir: string
  wallpapersDir: string
  historyService: HistoryService
  windowManager: BrowserWindowManager
}): void {
  const {
    storage,
    kernel,
    workspaceService,
    tabLifecycle,
    multabService,
    proxyService,
    extensionService,
    agentService,
    updateService,
    updateDownloadDir,
    wallpapersDir,
    historyService,
    windowManager,
  } = deps

  const rawHandle = ipcMain.handle.bind(ipcMain)
  const safeIpcHandle = <Args extends unknown[], R>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: Args) => R,
  ): void => {
    rawHandle(channel, (event, ...args) => {
      if (!windowManager.isTrustedChromeSender(event.sender, event.senderFrame)) {
        throw new Error('Unauthorized IPC sender')
      }
      return handler(event, ...(args as Args))
    })
  }

  safeIpcHandle(IPC_CHANNELS.STATE_GET, (event) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    return windowManager.getSnapshot(winId)
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_CREATE, async (event, input: CreateWorkspaceInput) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    const ws = await workspaceService.create(input)
    await windowManager.switchWorkspace(winId, ws.id)
    return ws
  })

  safeIpcHandle(
    IPC_CHANNELS.WORKSPACE_UPDATE,
    async (_event, workspaceId: WorkspaceId, patch: UpdateWorkspaceInput) => {
      return workspaceService.update(workspaceId, patch)
    },
  )

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_REORDER, async (_event, orderedIds: WorkspaceId[]) => {
    return workspaceService.reorder(orderedIds)
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_DELETE, async (_event, workspaceId: WorkspaceId) => {
    await workspaceService.delete(workspaceId)
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_SWITCH, async (event, workspaceId: WorkspaceId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await windowManager.switchWorkspace(winId, workspaceId)
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_OPEN_WINDOW, async (_event, workspaceId: WorkspaceId) => {
    return windowManager.createBrowserWindow(workspaceId)
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_CLEAR_DATA, async (_event, workspaceId: WorkspaceId) => {
    await windowManager.clearWorkspaceData(workspaceId)
  })

  safeIpcHandle(
    IPC_CHANNELS.TAB_CREATE,
    async (event, workspaceId: WorkspaceId, url?: string, activate: boolean = true) => {
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      return tabLifecycle.createTab(
        {
          workspaceId,
          url: url ? normalizeNavigationInput(url, currentSettings.defaultSearchEngine) : undefined,
          activate,
        },
        activate ? winId : undefined,
      )
    },
  )

  safeIpcHandle(IPC_CHANNELS.TAB_ACTIVATE, async (event, workspaceId: WorkspaceId, tabId: TabId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await tabLifecycle.activateTab(workspaceId, tabId, winId)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_CLOSE, async (event, workspaceId: WorkspaceId, tabId: TabId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    const next = await tabLifecycle.closeTab(workspaceId, tabId, winId)
    if (!next) {
      await tabLifecycle.createTab({ workspaceId, activate: true }, winId)
    }
  })

  safeIpcHandle(
    IPC_CHANNELS.TAB_REORDER,
    async (_event, workspaceId: WorkspaceId, tabId: TabId, toIndex: number) => {
      await tabLifecycle.reorderTab(workspaceId, tabId, toIndex)
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TAB_NAVIGATE,
    async (event, workspaceId: WorkspaceId, tabId: TabId, urlOrQuery: string) => {
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      const tab = tabLifecycle.getTab(workspaceId, tabId)
      if (!tab) return
      const normalized = normalizeNavigationInput(urlOrQuery, currentSettings.defaultSearchEngine)
      if (tab.state === 'discarded') {
        await tabLifecycle.updateTabMeta(workspaceId, tabId, { url: normalized })
        await tabLifecycle.activateTab(workspaceId, tabId, winId)
        return
      }
      windowManager.navigate(tabId, normalized)
    },
  )

  safeIpcHandle(IPC_CHANNELS.TAB_BACK, (_event, _workspaceId: WorkspaceId, tabId: TabId) => {
    windowManager.goBack(tabId)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_FORWARD, (_event, _workspaceId: WorkspaceId, tabId: TabId) => {
    windowManager.goForward(tabId)
  })

  safeIpcHandle(
    IPC_CHANNELS.TAB_RELOAD,
    (_event, _workspaceId: WorkspaceId, tabId: TabId, ignoreCache?: boolean) => {
      windowManager.reload(tabId, Boolean(ignoreCache))
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TAB_CLEAR_CACHE_AND_RELOAD,
    async (_event, workspaceId: WorkspaceId, tabId: TabId) => {
      await windowManager.clearCacheAndReload(workspaceId, tabId)
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TAB_TOGGLE_MUTE,
    async (_event, workspaceId: WorkspaceId, tabId: TabId) => {
      await windowManager.toggleMute(workspaceId, tabId)
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TAB_SHOW_CONTEXT_MENU,
    (event, workspaceId: WorkspaceId, tabId: TabId) => {
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      windowManager.showTabContextMenu(winId, workspaceId, tabId)
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TOOLBAR_SHOW_RELOAD_MENU,
    (event, workspaceId: WorkspaceId, tabId: TabId) => {
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      windowManager.showReloadMenu(winId, workspaceId, tabId)
    },
  )

  safeIpcHandle(IPC_CHANNELS.TAB_PIN, async (_event, workspaceId: WorkspaceId, tabId: TabId) => {
    const tab = tabLifecycle.getTab(workspaceId, tabId)
    if (!tab) return
    await tabLifecycle.updateTabMeta(workspaceId, tabId, { pinned: !tab.pinned })
  })

  safeIpcHandle(IPC_CHANNELS.TAB_DISCARD, async (_event, workspaceId: WorkspaceId, tabId: TabId) => {
    await tabLifecycle.discardTab(workspaceId, tabId, true)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_RESTORE, async (event, workspaceId: WorkspaceId, tabId: TabId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await tabLifecycle.activateTab(workspaceId, tabId, winId)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_OPEN_DEVTOOLS, (event, _workspaceId: WorkspaceId, tabId: TabId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    windowManager.openDevTools(tabId, winId)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_SWEEP_MEMORY, async () => {
    return tabLifecycle.discardAllBackgroundTabs()
  })

  safeIpcHandle(IPC_CHANNELS.VIEWPORT_SET_BOUNDS, (event, bounds: ViewportBounds) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    windowManager.setViewportBounds(winId, bounds)
  })

  safeIpcHandle(IPC_CHANNELS.WINDOW_SET_OVERLAY_OPEN, (event, open: boolean) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    windowManager.setOverlayOpen(winId, open)
  })

  safeIpcHandle(IPC_CHANNELS.SETTINGS_GET, () => currentSettings)

  safeIpcHandle(IPC_CHANNELS.SETTINGS_UPDATE, async (_event, patch: Partial<AppSettings>) => {
    currentSettings = { ...currentSettings, ...patch }
    await storage.saveSettings(currentSettings)
    kernel.events.emit('settings:updated', { settings: currentSettings })
    if (patch.defaultSearchEngine) {
      await multabService.updatePrefs({ searchEngine: patch.defaultSearchEngine })
    }
    if (patch.autoDownloadUpdates === true && updateService.getState().status === 'available') {
      void updateService.downloadUpdate()
    }
    return currentSettings
  })

  safeIpcHandle(IPC_CHANNELS.MEMORY_SUMMARY_GET, () => tabLifecycle.getMemorySummary())

  // Phase 2: Proxy
  safeIpcHandle(IPC_CHANNELS.PROXY_IMPORT_SUBSCRIPTION, (_e, input: ImportProxySubscriptionInput) =>
    proxyService.importSubscription(input),
  )
  safeIpcHandle(IPC_CHANNELS.PROXY_DELETE_SUBSCRIPTION, (_e, subId: string) =>
    proxyService.deleteSubscription(subId),
  )
  safeIpcHandle(IPC_CHANNELS.PROXY_TEST_LATENCY, (_e, nodeId: string) =>
    proxyService.testNodeLatency(nodeId),
  )
  safeIpcHandle(
    IPC_CHANNELS.PROXY_SET_WORKSPACE,
    (_e, workspaceId: WorkspaceId, binding: WorkspaceProxyBinding) =>
      proxyService.setWorkspaceProxy(workspaceId, binding),
  )
  safeIpcHandle(IPC_CHANNELS.PROXY_GET_STATUS, () => proxyService.getStatus())
  safeIpcHandle(IPC_CHANNELS.PROXY_GET_DATA, () => ({
    subscriptions: proxyService.listSubscriptions(),
    nodes: proxyService.listNodeSummaries(),
  }))
  safeIpcHandle(IPC_CHANNELS.PROXY_SET_BINARY_PATH, async (_e, binaryPath: string) => {
    currentSettings = { ...currentSettings, proxyCoreBinaryPath: binaryPath.trim() || undefined }
    await storage.saveSettings(currentSettings)
    kernel.events.emit('settings:updated', { settings: currentSettings })
    return proxyService.setBinaryPath(binaryPath.trim())
  })

  // Phase 3: AI / Skills / MCP / Batch
  safeIpcHandle(IPC_CHANNELS.AI_SEND_MESSAGE, (_e, workspaceId: WorkspaceId, prompt: string) =>
    agentService.sendMessage(workspaceId, prompt),
  )
  safeIpcHandle(IPC_CHANNELS.AI_GET_MESSAGES, (_e, workspaceId: WorkspaceId) =>
    agentService.getMessages(workspaceId),
  )
  safeIpcHandle(IPC_CHANNELS.AI_CLEAR_MESSAGES, (_e, workspaceId: WorkspaceId) =>
    agentService.clearMessages(workspaceId),
  )
  safeIpcHandle(IPC_CHANNELS.AI_LIST_SKILLS, (_e, workspaceId?: WorkspaceId) =>
    agentService.listSkills(workspaceId),
  )
  safeIpcHandle(IPC_CHANNELS.AI_SAVE_SKILL, (_e, skill: SkillDefinition) =>
    agentService.saveSkill(skill),
  )
  safeIpcHandle(IPC_CHANNELS.AI_DELETE_SKILL, (_e, skillId: string) =>
    agentService.deleteSkill(skillId),
  )
  safeIpcHandle(IPC_CHANNELS.AI_RUN_SKILL, (_e, workspaceId: WorkspaceId, skillId: string) =>
    agentService.runSkill(workspaceId, skillId),
  )
  safeIpcHandle(IPC_CHANNELS.AI_LIST_MCP_SERVERS, (_e, workspaceId?: WorkspaceId) =>
    agentService.listMcpServers(workspaceId),
  )
  safeIpcHandle(IPC_CHANNELS.AI_SAVE_MCP_SERVER, (_e, server: McpServerConfig) =>
    agentService.saveMcpServer(server),
  )
  safeIpcHandle(IPC_CHANNELS.AI_DELETE_MCP_SERVER, (_e, serverId: string) =>
    agentService.deleteMcpServer(serverId),
  )
  safeIpcHandle(IPC_CHANNELS.AI_GET_MCP_HOST_STATUS, () => agentService.getMcpHostStatus())
  safeIpcHandle(IPC_CHANNELS.AI_UPDATE_MCP_HOST_CONFIG, (_e, patch: Partial<McpHostConfig>) =>
    agentService.updateMcpHostConfig(patch),
  )
  safeIpcHandle(IPC_CHANNELS.AI_RUN_BATCH_JOB, (_e, input: RunBatchJobInput) =>
    agentService.runBatchJob(input),
  )
  safeIpcHandle(IPC_CHANNELS.AI_LIST_BATCH_JOBS, () => agentService.listBatchJobs())

  // Phase 4: Extensions
  safeIpcHandle(IPC_CHANNELS.EXT_LIST, () => extensionService.list())
  safeIpcHandle(IPC_CHANNELS.EXT_PICK_FOLDER, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  safeIpcHandle(IPC_CHANNELS.EXT_PICK_CRX, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: 'Chrome Extensions', extensions: ['crx'] }],
    })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  safeIpcHandle(IPC_CHANNELS.EXT_INSTALL_FOLDER, (_e, folderPath: string) =>
    extensionService.installFromFolder(folderPath),
  )
  safeIpcHandle(IPC_CHANNELS.EXT_INSTALL_CRX, (_e, crxPath: string) =>
    extensionService.installFromCrx(crxPath),
  )
  safeIpcHandle(
    IPC_CHANNELS.EXT_TOGGLE_WORKSPACE,
    (_e, extensionId: string, workspaceId: WorkspaceId, enabled: boolean) =>
      extensionService.toggleForWorkspace(extensionId, workspaceId, enabled),
  )
  safeIpcHandle(IPC_CHANNELS.EXT_REMOVE, (_e, extensionId: string) =>
    extensionService.remove(extensionId),
  )
  safeIpcHandle(IPC_CHANNELS.EXT_OPEN_POPUP, (_e, workspaceId: WorkspaceId, extensionId: string) =>
    windowManager.openExtensionPopup(workspaceId, extensionId),
  )
  safeIpcHandle(
    IPC_CHANNELS.EXT_INSTALL_FROM_STORE,
    async (_e, workspaceId: WorkspaceId, urlOrId: string) => {
      const extId = extractChromeExtensionId(urlOrId)
      if (!extId) {
        throw new Error('请输入有效的 Chrome 应用商店扩展链接或 32 位扩展 ID')
      }
      const crxBuf = await windowManager.downloadChromeStoreCrx(workspaceId, extId)
      return extensionService.installFromCrxBuffer(crxBuf)
    },
  )

  // Capture & Translation
  safeIpcHandle(IPC_CHANNELS.CAPTURE_PAGE, async (event, _workspaceId: WorkspaceId, tabId: TabId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    return windowManager.captureTabPage(winId, tabId)
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_COPY_IMAGE, (_e, dataUrl: string) => {
    const image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) return false
    clipboard.writeImage(image)
    return true
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_SAVE_IMAGE, async (_e, dataUrl: string, suggestedName?: string) => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await dialog.showSaveDialog(win!, {
      defaultPath: suggestedName || `mulspace-screenshot-${Date.now()}.png`,
      filters: [{ name: 'PNG Image', extensions: ['png'] }],
    })
    if (res.canceled || !res.filePath) return null
    const image = nativeImage.createFromDataURL(dataUrl)
    await writeFile(res.filePath, image.toPNG())
    return res.filePath
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_LIST_SOURCES, async () => {
    const sources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: false,
    })
    return sources.slice(0, 12).map((src) => ({
      id: src.id,
      name: src.name,
      kind: src.id.startsWith('screen:') ? ('screen' as const) : ('window' as const),
      thumbnailDataUrl: src.thumbnail.toDataURL(),
    }))
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_SAVE_VIDEO, async (_e, bytes: Uint8Array, suggestedName?: string) => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await dialog.showSaveDialog(win!, {
      defaultPath: suggestedName || `mulspace-recording-${Date.now()}.webm`,
      filters: [{ name: 'WebM Video', extensions: ['webm'] }],
    })
    if (res.canceled || !res.filePath) return null
    await writeFile(res.filePath, Buffer.from(bytes))
    return res.filePath
  })
  safeIpcHandle(IPC_CHANNELS.TRANSLATE_TEXT, async (_e, workspaceId: WorkspaceId, text: string, targetLang: string) => {
    const ses = windowManager.getWorkspaceSession(workspaceId)
    return translateSingleText(text, targetLang, (url, init) => ses.fetch(url, init))
  })
  safeIpcHandle(
    IPC_CHANNELS.TRANSLATE_PAGE,
    async (_e, workspaceId: WorkspaceId, tabId: TabId, targetLang: string, mode: TranslatePageMode) => {
      return windowManager.translateTabPage(workspaceId, tabId, targetLang, mode)
    },
  )
  safeIpcHandle(IPC_CHANNELS.TRANSLATE_RESTORE_PAGE, async (_e, _workspaceId: WorkspaceId, tabId: TabId) => {
    await windowManager.restoreTabPageTranslation(tabId)
  })
  safeIpcHandle(IPC_CHANNELS.TAB_GET_SELECTION, async (_e, _workspaceId: WorkspaceId, tabId: TabId) => {
    return windowManager.getTabSelectionText(tabId)
  })

  // Downloads Manager
  const downloadManager = windowManager.getDownloadManager()
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_LIST, () => downloadManager.list())
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_PAUSE, (_e, downloadId: string) => {
    downloadManager.pause(downloadId)
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_RESUME, (_e, downloadId: string) => {
    downloadManager.resume(downloadId)
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_CANCEL, (_e, downloadId: string) => {
    downloadManager.cancel(downloadId)
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_RETRY, (_e, downloadId: string) => {
    downloadManager.retry(downloadId)
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_OPEN_FILE, (_e, downloadId: string) =>
    downloadManager.openFile(downloadId),
  )
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_SHOW_IN_FOLDER, (_e, downloadId: string) => {
    downloadManager.showInFolder(downloadId)
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_REMOVE, (_e, downloadId: string) =>
    downloadManager.remove(downloadId),
  )
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_CLEAR_COMPLETED, () => downloadManager.clearCompleted())

  // Password Vault (Workspace-isolated, explicit click-to-fill)
  const passwordVault = windowManager.getPasswordVault()
  ipcMain.on(IPC_CHANNELS.TAB_PASSWORD_CANDIDATE, (event, payload: unknown) => {
    void windowManager.handleTabPasswordCandidate(event.sender, event.senderFrame, payload)
  })
  safeIpcHandle(IPC_CHANNELS.PASSWORD_LIST, (_e, workspaceId: WorkspaceId) =>
    passwordVault.listStatus(workspaceId),
  )
  safeIpcHandle(IPC_CHANNELS.PASSWORD_LIST_FOR_ORIGIN, (_e, workspaceId: WorkspaceId, url: string) =>
    passwordVault.listForOrigin(workspaceId, url),
  )
  safeIpcHandle(IPC_CHANNELS.PASSWORD_SAVE, (_e, input: SavePasswordCredentialInput) =>
    passwordVault.saveCredential(input),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_DELETE,
    (_e, workspaceId: WorkspaceId, entryId: string) =>
      passwordVault.deleteCredential(workspaceId, entryId),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_REVEAL,
    (_e, workspaceId: WorkspaceId, entryId: string) =>
      windowManager.revealPasswordCredential(workspaceId, entryId),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_COPY,
    (_e, workspaceId: WorkspaceId, entryId: string) =>
      windowManager.copyPasswordToClipboard(workspaceId, entryId),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_FILL_TAB,
    (_e, workspaceId: WorkspaceId, tabId: TabId, entryId: string) =>
      windowManager.fillPasswordIntoTab(workspaceId, tabId, entryId),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_PROMPT_ACCEPT,
    (_e, promptId: string, username?: string) =>
      windowManager.acceptPasswordPrompt(promptId, username),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_PROMPT_DISMISS,
    (_e, promptId: string, neverForOrigin?: boolean) =>
      windowManager.dismissPasswordPrompt(promptId, neverForOrigin),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_REMOVE_NEVER_SAVE,
    (_e, workspaceId: WorkspaceId, origin: string) =>
      passwordVault.removeNeverSaveOrigin(workspaceId, origin),
  )

  // Phase 5: Custom Themes
  safeIpcHandle(IPC_CHANNELS.THEME_IMPORT_JSON, async (_e, jsonStr: string) => {
    const imported = defaultThemeRegistry.importFromJson(jsonStr)
    const state = await storage.loadState()
    const nextCustom = state.customThemes.filter((t) => t.id !== imported.id)
    nextCustom.push(imported)
    await storage.saveCustomThemes(nextCustom)
    const list = defaultThemeRegistry.list()
    kernel.events.emit('themes:updated', { themes: list })
    return list
  })
  safeIpcHandle(IPC_CHANNELS.THEME_EXPORT_JSON, (_e, themeId: string) =>
    defaultThemeRegistry.exportToJson(themeId),
  )
  safeIpcHandle(IPC_CHANNELS.THEME_DELETE_CUSTOM, async (_e, themeId: string) => {
    defaultThemeRegistry.remove(themeId)
    const state = await storage.loadState()
    const nextCustom = state.customThemes.filter((t) => t.id !== themeId)
    await storage.saveCustomThemes(nextCustom)
    const list = defaultThemeRegistry.list()
    kernel.events.emit('themes:updated', { themes: list })
    return list
  })

  // Phase 5: Auto-Update
  safeIpcHandle(IPC_CHANNELS.UPDATE_GET_STATE, () => updateService.getState())
  safeIpcHandle(IPC_CHANNELS.UPDATE_CHECK_NOW, () => updateService.checkForUpdates())
  safeIpcHandle(IPC_CHANNELS.UPDATE_DOWNLOAD_NOW, () => updateService.downloadUpdate())
  safeIpcHandle(IPC_CHANNELS.UPDATE_CANCEL_DOWNLOAD, () => updateService.cancelDownload())
  safeIpcHandle(IPC_CHANNELS.UPDATE_INSTALL_NOW, async () => {
    const st = updateService.getState()
    if (!st.downloadedFilePath) {
      throw new Error('尚未下载完成可用的更新包')
    }
    updateService.markInstalling()
    try {
      return await installDownloadedUpdate({
        filePath: st.downloadedFilePath,
        updatesDir: updateDownloadDir,
        isPackaged: app.isPackaged,
        execPath: process.execPath,
        requestQuit: () => app.quit(),
      })
    } catch (err) {
      await updateService.checkForUpdates().catch(() => undefined)
      throw err
    }
  })
  safeIpcHandle(IPC_CHANNELS.UPDATE_OPEN_DOWNLOAD, async () => {
    const st = updateService.getState()
    const targetUrl =
      st.matchedAsset?.downloadUrl ??
      st.releaseUrl ??
      'https://github.com/EastAndWeast/Mulspace/releases'
    if (!isSafeExternalReleaseUrl(targetUrl)) {
      throw new Error('更新链接域名不在安全白名单中')
    }
    await shell.openExternal(targetUrl)
  })

  // Multab Website Workbench & 6-Digit Sync
  safeIpcHandle(IPC_CHANNELS.MULTAB_GET_STATE, () => multabService.getState())
  safeIpcHandle(IPC_CHANNELS.MULTAB_SAVE_CATEGORY, (_e, input: SaveMultabCategoryInput) =>
    multabService.saveCategory(input),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_DELETE_CATEGORY, (_e, categoryId: string) =>
    multabService.deleteCategory(categoryId),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_REORDER_CATEGORIES, (_e, orderedIds: string[]) =>
    multabService.reorderCategories(orderedIds),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_SAVE_ITEM, (_e, input: SaveMultabItemInput) =>
    multabService.saveItem(input),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_DELETE_ITEM, (_e, itemId: string) =>
    multabService.deleteItem(itemId),
  )
  safeIpcHandle(
    IPC_CHANNELS.MULTAB_REORDER_ITEMS,
    (_e, categoryId: string, orderedIds: string[]) =>
      multabService.reorderItems(categoryId, orderedIds),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_UPDATE_PREFS, async (_e, patch: MultabPrefsPatch) => {
    const next = await multabService.updatePrefs(patch)
    if (patch.searchEngine && patch.searchEngine !== currentSettings.defaultSearchEngine) {
      currentSettings = { ...currentSettings, defaultSearchEngine: patch.searchEngine }
      await storage.saveSettings(currentSettings)
      kernel.events.emit('settings:updated', { settings: currentSettings })
    }
    return next
  })
  safeIpcHandle(IPC_CHANNELS.MULTAB_TEST_RELAY, (_e, relayUrl: string) =>
    multabService.testSyncRelay(relayUrl),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_SYNC_PUSH, (_e, relayUrl?: string) =>
    multabService.pushSyncCode(relayUrl),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_SYNC_PULL, (_e, code: string, relayUrl?: string) =>
    multabService.pullSyncCode(code, relayUrl),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_SYNC_NOW, () => multabService.syncVaultNow())
  safeIpcHandle(IPC_CHANNELS.MULTAB_SYNC_UNPAIR, () => multabService.unpairSyncVault())
  safeIpcHandle(IPC_CHANNELS.MULTAB_IMPORT_HTML_FILE, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: 'HTML Bookmarks', extensions: ['html', 'htm'] }],
    })
    if (res.canceled || !res.filePaths[0]) return null
    const info = await stat(res.filePaths[0])
    if (info.size > 10 * 1024 * 1024) {
      throw new Error('导入的书签文件不能超过 10 MB')
    }
    const html = await readFile(res.filePaths[0], 'utf8')
    return multabService.importChromeHtml(html)
  })
  safeIpcHandle(IPC_CHANNELS.MULTAB_IMPORT_JSON_FILE, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: 'Multab JSON', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePaths[0]) return null
    const info = await stat(res.filePaths[0])
    if (info.size > 10 * 1024 * 1024) {
      throw new Error('导入的 JSON 文件不能超过 10 MB')
    }
    const json = await readFile(res.filePaths[0], 'utf8')
    return multabService.importJson(json)
  })
  safeIpcHandle(IPC_CHANNELS.MULTAB_EXPORT_JSON_FILE, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await dialog.showSaveDialog(win!, {
      defaultPath: 'multab-bookmarks.json',
      filters: [{ name: 'Multab JSON', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePath) return false
    await writeFile(res.filePath, multabService.exportJson(), 'utf8')
    return true
  })
  safeIpcHandle(IPC_CHANNELS.MULTAB_FETCH_SITE_META, (_e, url: string) =>
    multabService.fetchSiteMeta(url),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_LIST_WALLPAPERS, async (_e, forceRefresh?: boolean) => {
    const st = multabService.getState()
    const [bingWallpapers, customWallpaperDataUrl] = await Promise.all([
      listBingWallpapers({ forceRefresh: Boolean(forceRefresh) }),
      readCustomWallpaperDataUrl(wallpapersDir, st.wallpaperCustomFile),
    ])
    return { bingWallpapers, customWallpaperDataUrl }
  })
  safeIpcHandle(IPC_CHANNELS.MULTAB_PICK_CUSTOM_WALLPAPER, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await dialog.showOpenDialog(win!, {
      properties: ['openFile'],
      filters: [{ name: '壁纸图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    })
    if (res.canceled || !res.filePaths[0]) return null
    const saved = await saveCustomWallpaperFromFile(res.filePaths[0], wallpapersDir)
    const state = await multabService.updatePrefs({
      wallpaperEnabled: true,
      wallpaperId: 'custom',
      wallpaperAutoRotate: 'off',
      wallpaperCustomFile: saved.fileName,
    })
    return { dataUrl: saved.dataUrl, state }
  })

  // History & Omnibox
  safeIpcHandle(
    IPC_CHANNELS.HISTORY_LIST,
    (_e, workspaceId: WorkspaceId, query?: string, limit?: number) =>
      historyService.list(workspaceId, query, limit),
  )
  safeIpcHandle(IPC_CHANNELS.HISTORY_DELETE, (_e, workspaceId: WorkspaceId, entryId: string) =>
    historyService.deleteEntry(workspaceId, entryId),
  )
  safeIpcHandle(IPC_CHANNELS.HISTORY_CLEAR, (_e, workspaceId: WorkspaceId) =>
    historyService.clearWorkspace(workspaceId),
  )
  safeIpcHandle(
    IPC_CHANNELS.OMNIBOX_SUGGEST,
    async (
      _e,
      input: {
        workspaceId: WorkspaceId
        activeTabId?: TabId | null
        query: string
        includeRemote?: boolean
      },
    ) => {
      const [history, multab] = await Promise.all([
        historyService.list(input.workspaceId, '', 300),
        Promise.resolve(multabService.getState()),
      ])
      const openTabs = tabLifecycle.getTabs(input.workspaceId)
      const ws = workspaceService.get(input.workspaceId)
      const ses = ws ? session.fromPartition(ws.partition, { cache: true }) : null
      const fetchFn = ses ? (url: string, init?: RequestInit) => ses.fetch(url, init) : fetch

      return queryOmniboxSuggestions({
        query: input.query,
        history,
        bookmarks: multab.items,
        openTabs,
        activeTabId: input.activeTabId,
        searchEngineId: currentSettings.defaultSearchEngine,
        includeRemote: Boolean(input.includeRemote),
        fetchFn,
      })
    },
  )
  safeIpcHandle(IPC_CHANNELS.OMNIBOX_POPUP_UPDATE, async (event, input: OmniboxPopupUpdateInput) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await windowManager.updateOmniboxPopup(winId, input)
  })
  safeIpcHandle(IPC_CHANNELS.OMNIBOX_POPUP_GET_STATE, (event) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    return windowManager.getOmniboxPopupState(winId)
  })
  safeIpcHandle(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, async (event, action: OmniboxPopupAction) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await windowManager.handleOmniboxPopupAction(winId, action)
  })
}

app.whenReady().then(() => {
  void bootstrap()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
