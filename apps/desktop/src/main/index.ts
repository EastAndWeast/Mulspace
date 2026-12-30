import { AgentService } from '@wb/ai-runtime'
import {
  IPC_CHANNELS,
  type AgentAttachment,
  type AppSettings,
  type CapturePageMode,
  type CreateWorkspaceInput,
  type ExportCustomPackInput,
  type ImportProxySubscriptionInput,
  type McpHostConfig,
  type McpServerConfig,
  type MeetingTone,
  type MultabPrefsPatch,
  type MultabRolePackId,
  type OmniboxPopupAction,
  type OmniboxPopupUpdateInput,
  type RunBatchJobInput,
  type SaveMultabCategoryInput,
  type SaveMultabItemInput,
  type SavePasswordCredentialInput,
  type SkillDefinition,
  type SubmitFeedbackInput,
  type TabId,
  type TabZoomMode,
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
import {
  app,
  clipboard,
  ClipboardItem,
  crashReporter,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  safeStorage,
  session,
  shell,
  type BaseWindow,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildCaptureFilename,
  resolveCaptureSaveDir,
  resolveUniqueCapturePath,
  sanitizeCaptureFilename,
} from './capture-utils.js'
import { ElectronCdpAutomationBridge } from './cdp-bridge.js'
import { McpTunnelManager } from './mcp-tunnel-manager.js'
import { installApplicationMenu } from './app-menu.js'
import {
  appendCrashLog,
  clearStartupAttempt,
  formatCrashLogEntry,
  installProcessErrorGuards,
  recordStartupAttempt,
} from './crash-guard.js'
import { extractSearchQueryFromInput, HistoryService } from './history-service.js'
import {
  assertBoolean,
  assertBuiltinModuleId,
  assertFiniteInt,
  assertOptionalBoolean,
  assertOptionalString,
  assertPlainObject,
  assertSafeId,
  assertString,
  assertStringArray,
  validateAppSettingsPatch,
  validateCreateWorkspaceInput,
  validateExportCustomPackInput,
  validateLanguageCode,
  validateMcpHostConfigPatch,
  validateMcpServerConfig,
  validateMeetingConfigPatch,
  validateMeetingRealtimeCommit,
  validateMeetingSpeakOptions,
  validateMeetingTestStage,
  validateModuleConfigPatch,
  validateMultabPrefsPatch,
  validateMultabRolePackIds,
  validateOmniboxPopupAction,
  validateOmniboxPopupUpdateInput,
  validateOmniboxSuggestInput,
  validateOptionalMenuAnchor,
  validateProxyBinding,
  validateProxyImportInput,
  validateRunBatchJobInput,
  validateSaveMultabCategoryInput,
  validateSaveMultabItemInput,
  validateSavePasswordInput,
  validateSkillDefinition,
  validateSubmitFeedbackInput,
  validateTabZoomMode,
  validateTranslateMode,
  validateAgentAttachments,
  validateCaptureMode,
  validateUpdateWorkspaceInput,
  validateViewportBounds,
} from './ipc-schemas.js'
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
import { createElectronNetFetch } from './electron-net-fetch.js'
import { getFeedbackDiagnostics, submitFeedback } from './feedback-service.js'
import { FeatureModuleRegistry } from './module-registry.js'
import {
  ImTranslateService,
  isSupportedImUrl,
  resolveImRuntimeConfig,
  sanitizeImConfigPatch,
} from './im-translate-service.js'
import { MeetingCopilotService } from './meeting-copilot-service.js'
import { MeetingOverlayWindow } from './meeting-overlay-window.js'
import { installDownloadedUpdate } from './update-installer.js'
import { isAllowedOmniboxExternalProtocolUrl, isSafeExternalReleaseUrl } from './url-security.js'
import { buildCleanChromeUserAgent } from './user-agent.js'
import { shouldDisableWebAuthnForPlatform } from './webauthn-policy.js'
import { BrowserWindowManager, normalizeNavigationInput } from './window-manager.js'
import { MAX_WALLPAPER_DATA_URL_BYTES } from './workspace-icon-fetcher.js'

// Allow web notification / alert sounds without requiring a prior gesture inside each tab
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')
// Avoid HTTP/3 QUIC UDP stalls on Google Sign-In / OAuth flows over proxy tunnels
app.commandLine.appendSwitch('disable-quic')
if (process.platform === 'win32') {
  app.setAppUserModelId('com.eastandweast.mulspace')
}

let currentSettings: AppSettings = createDefaultAppSettings()
let maintenanceTimer: ReturnType<typeof setInterval> | null = null
let activeWindowManager: BrowserWindowManager | null = null
let isBootstrapped = false

function showOpenDialogSafe(win: BaseWindow | undefined, options: OpenDialogOptions) {
  return win && !win.isDestroyed()
    ? dialog.showOpenDialog(win, options)
    : dialog.showOpenDialog(options)
}

function showSaveDialogSafe(win: BaseWindow | undefined, options: SaveDialogOptions) {
  return win && !win.isDestroyed()
    ? dialog.showSaveDialog(win, options)
    : dialog.showSaveDialog(options)
}

async function bootstrap(): Promise<void> {
  app.userAgentFallback = buildCleanChromeUserAgent(app.userAgentFallback, app.getName())

  const isSmokeTest = process.env.WB_SMOKE_TEST === '1'
  const smokeDir = isSmokeTest ? await mkdtemp(join(tmpdir(), 'wb-smoke-')) : null
  const dataDir = smokeDir ?? join(app.getPath('userData'), 'wb-data')
  const crashLogPath = join(dataDir, 'logs', 'crash.log')
  const logCrashEvent = (kind: string, detail: unknown): void => {
    appendCrashLog(crashLogPath, formatCrashLogEntry(kind, detail))
  }

  installProcessErrorGuards(process, {
    logFilePath: crashLogPath,
    isBootstrapped: () => isBootstrapped,
  })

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
    join(dataDir, 'site-permissions.json'),
  )
  windowManager.setCrashLogger(logCrashEvent)
  activeWindowManager = windowManager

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
    sessionsDir: join(dataDir, 'ai-sessions'),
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
    getFetchForWorkspace: (wsId) => windowManager.createWorkspaceFetch(wsId),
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
  const mcpTunnelManager = new McpTunnelManager({
    userDataDir: dataDir,
    onPublicOriginChange: (origin) => agentService.setMcpPublicTunnelOrigin(origin),
  })

  const updateDownloadDir = join(app.getPath('userData'), 'updates')
  const isStoreManaged = Boolean((process as NodeJS.Process & { windowsStore?: boolean }).windowsStore)
  const updateService = new UpdateService({
    currentVersion: app.getVersion() || '0.1.0',
    repoSlug: 'EastAndWeast/Mulspace',
    getAutoCheckEnabled: () => currentSettings.autoCheckUpdates,
    getAutoDownloadEnabled: () => currentSettings.autoDownloadUpdates,
    disableScheduler: isSmokeTest,
    fetchFn: createElectronNetFetch(),
    downloadDir: updateDownloadDir,
    isStoreManaged,
    isAllowedDownloadUrl: isSafeExternalReleaseUrl,
  })
  const multabService = new MultabService(storage, {
    disableAutoSync: isSmokeTest,
  })
  const moduleRegistry = new FeatureModuleRegistry(join(dataDir, 'modules-state.json'), kernel.events)
  moduleRegistry.registerHooks('chrome-extensions', {
    onEnable: () => extensionService.setSuspended(false),
    onDisable: () => extensionService.setSuspended(true),
  })
  moduleRegistry.registerHooks('proxy-manager', {
    onEnable: () => proxyService.setSuspended(false),
    onDisable: () => proxyService.setSuspended(true),
  })
  moduleRegistry.registerHooks('ai-assistant', {
    onEnable: () => agentService.setSuspended(false),
    onDisable: () => {
      void mcpTunnelManager.stop()
      agentService.setSuspended(true)
    },
  })
  moduleRegistry.registerHooks('page-translate', {
    onConfigChange: async (cfg) => {
      const nextLang = typeof cfg.defaultTargetLang === 'string' ? cfg.defaultTargetLang : currentSettings.translateTargetLang
      const nextMode = cfg.defaultMode === 'replace' || cfg.defaultMode === 'bilingual'
        ? cfg.defaultMode
        : currentSettings.translateMode
      if (
        nextLang !== currentSettings.translateTargetLang ||
        nextMode !== currentSettings.translateMode
      ) {
        currentSettings = {
          ...currentSettings,
          translateTargetLang: nextLang,
          translateMode: nextMode,
        }
        await storage.saveSettings(currentSettings)
        kernel.events.emit('settings:updated', { settings: currentSettings })
      }
    },
  })
  moduleRegistry.registerHooks('im-translator', {
    onEnable: (cfg) => {
      windowManager.broadcastImStateSync({
        enabled: true,
        config: resolveImRuntimeConfig(cfg) as unknown as Record<string, unknown>,
      })
    },
    onDisable: () => {
      windowManager.broadcastImStateSync({
        enabled: false,
        config: resolveImRuntimeConfig(moduleRegistry.getConfig('im-translator')) as unknown as Record<string, unknown>,
      })
    },
    onConfigChange: (cfg) => {
      windowManager.broadcastImStateSync({
        enabled: moduleRegistry.isEnabled('im-translator'),
        config: resolveImRuntimeConfig(cfg) as unknown as Record<string, unknown>,
      })
    },
  })
  await moduleRegistry.init()

  let meetingCopilotService!: MeetingCopilotService
  const meetingOverlayWindow = new MeetingOverlayWindow({
    onUserClosed: () => {
      meetingCopilotService?.onOverlayWindowClosed()
    },
    onWebContentsCreated: (wcId) => {
      windowManager.registerAuxiliaryChromeWebContents(wcId)
    },
    onWebContentsDestroyed: (wcId) => {
      windowManager.unregisterAuxiliaryChromeWebContents(wcId)
    },
    isTrustedChrome: (wc) => windowManager.isTrustedChromeSender(wc, wc.mainFrame),
  })
  meetingCopilotService = new MeetingCopilotService({
    configFilePath: join(dataDir, 'meeting-copilot-config.json'),
    events: kernel.events,
    cipher: storageCipher,
    getWorkspaceFetch: (wsId) =>
      wsId ? windowManager.createWorkspaceFetch(wsId) : createElectronNetFetch(),
    sendTabCommand: (tId, cmd) => windowManager.sendTabMeetingCommand(tId, cmd),
    getTabInfo: (tId) => windowManager.getTabInfo(tId),
    onOverlayVisibilityRequest: (visible) => {
      if (visible) {
        void meetingOverlayWindow.show(meetingCopilotService.getState())
      } else {
        meetingOverlayWindow.hide()
      }
    },
    onIncomingAudio: (payload) => {
      meetingOverlayWindow.sendIncomingAudio(payload)
    },
    onOverlayProtectionChange: (hideFromShare) => {
      meetingOverlayWindow.setContentProtection(hideFromShare)
    },
    onRealtimeAuthChange: (auth) => {
      meetingOverlayWindow.setRealtimeAuth(auth)
    },
  })
  await meetingCopilotService.init()
  const meetingModCfg = moduleRegistry.getConfig('meeting-copilot')
  if (
    meetingModCfg.defaultTone === 'business' ||
    meetingModCfg.defaultTone === 'technical' ||
    meetingModCfg.defaultTone === 'casual'
  ) {
    meetingCopilotService.syncToneFromModuleConfig(
      meetingModCfg.defaultTone,
      meetingModCfg.autoEnableMeetCaptions !== false,
    )
  }
  moduleRegistry.registerHooks('meeting-copilot', {
    onDisable: async () => {
      await meetingCopilotService.stop()
    },
    onConfigChange: (cfg) => {
      const nextTone: MeetingTone =
        cfg.defaultTone === 'technical' || cfg.defaultTone === 'casual' ? cfg.defaultTone : 'business'
      meetingCopilotService.syncToneFromModuleConfig(
        nextTone,
        cfg.autoEnableMeetCaptions !== false,
      )
    },
  })
  kernel.events.on('meeting:updated', ({ state }) => {
    meetingOverlayWindow.sendState(state)
  })

  windowManager.attachServices({
    tabLifecycle,
    proxyService,
    extensionService,
    agentService,
    updateService,
    moduleRegistry,
    meetingCopilotService,
  })
  kernel
    .use(workspaceService)
    .use(tabLifecycle)
    .use(multabService)
    .use(proxyService)
    .use(extensionService)
    .use(agentService)
    .use(updateService)

  if (!moduleRegistry.isEnabled('chrome-extensions')) {
    await extensionService.setSuspended(true)
  }
  if (!moduleRegistry.isEnabled('proxy-manager')) {
    await proxyService.setSuspended(true)
  }
  if (!moduleRegistry.isEnabled('ai-assistant')) {
    await agentService.setSuspended(true)
  }
  const { backgroundReady } = await kernel.startWithDeferredBackground(3)
  void backgroundReady
    .then(async () => {
      if (!moduleRegistry.isEnabled('chrome-extensions')) {
        await extensionService.setSuspended(true)
      }
      if (!moduleRegistry.isEnabled('proxy-manager')) {
        await proxyService.setSuspended(true)
      }
      if (!moduleRegistry.isEnabled('ai-assistant')) {
        await agentService.setSuspended(true)
      }
    })
    .catch((err) => {
      console.warn('[Kernel] background startup warning:', err instanceof Error ? err.message : String(err))
    })

  app.on('render-process-gone', (_event, wc, details) => {
    if (details.reason === 'clean-exit') return
    logCrashEvent('app-render-process-gone', {
      webContentsId: wc.id,
      url: wc.isDestroyed() ? '' : wc.getURL(),
      reason: details.reason,
      exitCode: details.exitCode,
    })
  })

  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    logCrashEvent('app-child-process-gone', details)
  })

  app.on('select-client-certificate', (event, _webContents, _url, _certificateList, callback) => {
    event.preventDefault()
    callback()
  })

  // Inject proxy credentials per workspace partition when Electron challenges for proxy auth,
  // but abort immediately if the same credentials are rejected twice in a short window.
  const proxyAuthAttempts = new Map<string, { count: number; ts: number }>()
  app.on('login', (event, webContents, details, authInfo, callback) => {
    if (!authInfo.isProxy || !webContents) return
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
    mcpTunnelManager,
    updateService,
    moduleRegistry,
    meetingCopilotService,
    updateDownloadDir,
    wallpapersDir,
    crashLogPath,
    historyService,
    windowManager,
  })

  installApplicationMenu(windowManager)

  const isAutomatedRun =
    isSmokeTest || process.argv.some((arg) => arg.startsWith('--remote-debugging-port'))
  const startupGuardPath = join(dataDir, 'startup-guard.json')
  const startupGuard = isAutomatedRun
    ? { safeMode: false, consecutiveUnfinishedBoots: 0 }
    : recordStartupAttempt(startupGuardPath)

  if (startupGuard.safeMode) {
    logCrashEvent('startup-crash-loop-recovery', startupGuard)
  }

  await windowManager.createBrowserWindow(undefined, backgroundReady, {
    safeRecoveryMode: startupGuard.safeMode,
  })
  isBootstrapped = true

  let startupStableTimer: ReturnType<typeof setTimeout> | null = null
  if (!isAutomatedRun) {
    startupStableTimer = setTimeout(() => {
      startupStableTimer = null
      clearStartupAttempt(startupGuardPath)
    }, 6_000)
  }

  if (startupGuard.safeMode && !isAutomatedRun) {
    const win = windowManager.getPrimaryBaseWindow()
    const safeModeMsg = {
      type: 'info' as const,
      title: '已启用安全恢复模式',
      message: '检测到连续启动异常退出，已为您暂时改用空白新标签页启动。',
      detail: '您原有的标签页均已保留在标签栏中，可按需手动切换打开。',
      buttons: ['我知道了'],
      defaultId: 0,
      cancelId: 0,
    }
    if (win && !win.isDestroyed()) {
      void dialog.showMessageBox(win, safeModeMsg)
    } else {
      void dialog.showMessageBox(safeModeMsg)
    }
  }

  const recoveryNotice = storage.getRecoveryNotice()
  if (recoveryNotice) {
    console.warn(`[StorageRecovery] ${recoveryNotice}`)
    if (!isAutomatedRun) {
      const win = windowManager.getPrimaryBaseWindow()
      if (win) {
        void dialog.showMessageBox(win, {
          type: 'warning',
          title: '状态文件恢复提示',
          message: recoveryNotice,
          buttons: ['我知道了'],
        })
      }
    }
  }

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

    if (startupStableTimer) {
      clearTimeout(startupStableTimer)
      startupStableTimer = null
    }
    if (!isAutomatedRun) {
      clearStartupAttempt(startupGuardPath)
    }
    if (maintenanceTimer) {
      clearInterval(maintenanceTimer)
      maintenanceTimer = null
    }
    windowManager.markQuitting()
    meetingOverlayWindow.destroy()

    const flushWork = (async () => {
      await Promise.allSettled([
        mcpTunnelManager.stop(),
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
  mcpTunnelManager: McpTunnelManager
  updateService: UpdateService
  moduleRegistry: FeatureModuleRegistry
  meetingCopilotService: MeetingCopilotService
  updateDownloadDir: string
  wallpapersDir: string
  crashLogPath: string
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
    mcpTunnelManager,
    updateService,
    moduleRegistry,
    meetingCopilotService,
    updateDownloadDir,
    wallpapersDir,
    crashLogPath,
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
    const valid = validateCreateWorkspaceInput(input)
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    const ws = await workspaceService.create(valid)
    await windowManager.switchWorkspace(winId, ws.id)
    return ws
  })

  safeIpcHandle(
    IPC_CHANNELS.WORKSPACE_UPDATE,
    async (_event, workspaceId: WorkspaceId, patch: UpdateWorkspaceInput) => {
      const validId = assertSafeId(workspaceId, 'workspaceId')
      const validPatch = validateUpdateWorkspaceInput(patch)
      return workspaceService.update(validId, validPatch)
    },
  )

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_REORDER, async (_event, orderedIds: WorkspaceId[]) => {
    const validIds = assertStringArray(orderedIds, 'orderedIds', 500)
    return workspaceService.reorder(validIds)
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_DELETE, async (_event, workspaceId: WorkspaceId) => {
    await workspaceService.delete(assertSafeId(workspaceId, 'workspaceId'))
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_SWITCH, async (event, workspaceId: WorkspaceId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await windowManager.switchWorkspace(winId, assertSafeId(workspaceId, 'workspaceId'))
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_OPEN_WINDOW, async (_event, workspaceId: WorkspaceId) => {
    return windowManager.createBrowserWindow(assertSafeId(workspaceId, 'workspaceId'))
  })

  safeIpcHandle(IPC_CHANNELS.WORKSPACE_CLEAR_DATA, async (_event, workspaceId: WorkspaceId) => {
    await windowManager.clearWorkspaceData(assertSafeId(workspaceId, 'workspaceId'))
  })

  safeIpcHandle(
    IPC_CHANNELS.TAB_CREATE,
    async (event, workspaceId: WorkspaceId, url?: string, activate: boolean = true) => {
      const validWs = assertSafeId(workspaceId, 'workspaceId')
      const validUrl = assertOptionalString(url, 'tab.url', { allowEmpty: true, maxLen: 8192 })
      const validActivate = assertBoolean(activate, 'tab.activate')
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      const normalizedUrl = validUrl
        ? normalizeNavigationInput(validUrl, currentSettings.defaultSearchEngine)
        : undefined
      if (validUrl && normalizedUrl) {
        const extracted = extractSearchQueryFromInput(validUrl, currentSettings.defaultSearchEngine)
        if (extracted) {
          void historyService.recordSearch(validWs, extracted)
        }
      }
      return tabLifecycle.createTab(
        {
          workspaceId: validWs,
          url: normalizedUrl,
          activate: validActivate,
        },
        validActivate ? winId : undefined,
      )
    },
  )

  safeIpcHandle(IPC_CHANNELS.TAB_ACTIVATE, async (event, workspaceId: WorkspaceId, tabId: TabId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await tabLifecycle.activateTab(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(tabId, 'tabId'), winId)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_CLOSE, async (event, workspaceId: WorkspaceId, tabId: TabId) => {
    const validWs = assertSafeId(workspaceId, 'workspaceId')
    const validTab = assertSafeId(tabId, 'tabId')
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    const next = await tabLifecycle.closeTab(validWs, validTab, winId)
    if (!next) {
      await tabLifecycle.createTab({ workspaceId: validWs, activate: true }, winId)
    }
  })

  safeIpcHandle(
    IPC_CHANNELS.TAB_REORDER,
    async (_event, workspaceId: WorkspaceId, tabId: TabId, toIndex: number) => {
      await tabLifecycle.reorderTab(
        assertSafeId(workspaceId, 'workspaceId'),
        assertSafeId(tabId, 'tabId'),
        assertFiniteInt(toIndex, 'toIndex', 0, 10_000),
      )
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TAB_NAVIGATE,
    async (event, workspaceId: WorkspaceId, tabId: TabId, urlOrQuery: string) => {
      const validWs = assertSafeId(workspaceId, 'workspaceId')
      const validTab = assertSafeId(tabId, 'tabId')
      const validQuery = assertString(urlOrQuery, 'urlOrQuery', { allowEmpty: true, maxLen: 8192 })
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      const tab = tabLifecycle.getTab(validWs, validTab)
      if (!tab) return
      if (isAllowedOmniboxExternalProtocolUrl(validQuery)) {
        await windowManager.openExternalProtocolFromOmnibox(validWs, validTab, validQuery.trim())
        return
      }
      const normalized = normalizeNavigationInput(validQuery, currentSettings.defaultSearchEngine)
      const extracted = extractSearchQueryFromInput(validQuery, currentSettings.defaultSearchEngine)
      if (extracted) {
        void historyService.recordSearch(validWs, extracted)
      }
      if (tab.state === 'discarded') {
        await tabLifecycle.updateTabMeta(validWs, validTab, { url: normalized })
        await tabLifecycle.activateTab(validWs, validTab, winId)
        return
      }
      windowManager.navigate(validTab, normalized)
    },
  )

  safeIpcHandle(IPC_CHANNELS.TAB_BACK, (_event, _workspaceId: WorkspaceId, tabId: TabId) => {
    windowManager.goBack(assertSafeId(tabId, 'tabId'))
  })

  safeIpcHandle(IPC_CHANNELS.TAB_FORWARD, (_event, _workspaceId: WorkspaceId, tabId: TabId) => {
    windowManager.goForward(assertSafeId(tabId, 'tabId'))
  })

  safeIpcHandle(
    IPC_CHANNELS.TAB_RELOAD,
    (_event, _workspaceId: WorkspaceId, tabId: TabId, ignoreCache?: boolean) => {
      const validIgnore = assertOptionalBoolean(ignoreCache, 'ignoreCache')
      windowManager.reload(assertSafeId(tabId, 'tabId'), Boolean(validIgnore))
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TAB_CLEAR_CACHE_AND_RELOAD,
    async (_event, workspaceId: WorkspaceId, tabId: TabId) => {
      await windowManager.clearCacheAndReload(
        assertSafeId(workspaceId, 'workspaceId'),
        assertSafeId(tabId, 'tabId'),
      )
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TAB_TOGGLE_MUTE,
    async (_event, workspaceId: WorkspaceId, tabId: TabId) => {
      await windowManager.toggleMute(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(tabId, 'tabId'))
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TAB_SHOW_CONTEXT_MENU,
    (event, workspaceId: WorkspaceId, tabId: TabId) => {
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      windowManager.showTabContextMenu(winId, assertSafeId(workspaceId, 'workspaceId'), assertSafeId(tabId, 'tabId'))
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.TOOLBAR_SHOW_RELOAD_MENU,
    (event, workspaceId: WorkspaceId, tabId: TabId) => {
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      windowManager.showReloadMenu(winId, assertSafeId(workspaceId, 'workspaceId'), assertSafeId(tabId, 'tabId'))
    },
  )

  safeIpcHandle(IPC_CHANNELS.TAB_PIN, async (_event, workspaceId: WorkspaceId, tabId: TabId) => {
    const validWs = assertSafeId(workspaceId, 'workspaceId')
    const validTab = assertSafeId(tabId, 'tabId')
    const tab = tabLifecycle.getTab(validWs, validTab)
    if (!tab) return
    await tabLifecycle.updateTabMeta(validWs, validTab, { pinned: !tab.pinned })
  })

  safeIpcHandle(IPC_CHANNELS.TAB_DISCARD, async (_event, workspaceId: WorkspaceId, tabId: TabId) => {
    await tabLifecycle.discardTab(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(tabId, 'tabId'), true)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_RESTORE, async (event, workspaceId: WorkspaceId, tabId: TabId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await tabLifecycle.activateTab(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(tabId, 'tabId'), winId)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_OPEN_DEVTOOLS, (event, _workspaceId: WorkspaceId, tabId: TabId) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    windowManager.openDevTools(assertSafeId(tabId, 'tabId'), winId)
  })

  safeIpcHandle(IPC_CHANNELS.TAB_REVOKE_CERT_BYPASS, (_event, _workspaceId: WorkspaceId, tabId: TabId) => {
    windowManager.revokeTabCertBypass(assertSafeId(tabId, 'tabId'))
  })

  safeIpcHandle(
    IPC_CHANNELS.TAB_SET_ZOOM,
    (_event, workspaceId: WorkspaceId, tabId: TabId, mode: TabZoomMode) => {
      assertSafeId(workspaceId, 'workspaceId')
      return windowManager.setTabZoom(assertSafeId(tabId, 'tabId'), validateTabZoomMode(mode))
    },
  )

  safeIpcHandle(
    IPC_CHANNELS.CHROME_SHOW_RAIL_TOOLS_MENU,
    (event, anchor?: { x: number; y: number }) => {
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      return windowManager.showRailToolsMenu(winId, validateOptionalMenuAnchor(anchor))
    },
  )

  safeIpcHandle(IPC_CHANNELS.TAB_SWEEP_MEMORY, async () => {
    return tabLifecycle.discardAllBackgroundTabs()
  })

  safeIpcHandle(IPC_CHANNELS.VIEWPORT_SET_BOUNDS, (event, bounds: ViewportBounds) => {
    const validBounds = validateViewportBounds(bounds)
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    windowManager.setViewportBounds(winId, validBounds)
  })

  safeIpcHandle(IPC_CHANNELS.WINDOW_SET_OVERLAY_OPEN, (event, open: boolean) => {
    const validOpen = assertBoolean(open, 'open')
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    windowManager.setOverlayOpen(winId, validOpen)
  })

  const MASKED_SECRET = '••••••••'
  const maskSettingsSecrets = (settings: AppSettings): AppSettings => ({
    ...settings,
    mcpHost: {
      ...settings.mcpHost,
      authToken: settings.mcpHost.authToken ? MASKED_SECRET : '',
    },
    llmProviders: settings.llmProviders.map((p) => ({
      ...p,
      ...(p.apiKey ? { apiKey: MASKED_SECRET } : {}),
    })),
  })

  safeIpcHandle(IPC_CHANNELS.SETTINGS_GET, () => maskSettingsSecrets(currentSettings))

  safeIpcHandle(IPC_CHANNELS.SETTINGS_UPDATE, async (_event, patch: Partial<AppSettings>) => {
    const validPatch = validateAppSettingsPatch(patch)
    const prevById = new Map(currentSettings.llmProviders.map((p) => [p.id, p]))
    const nextPatch: Partial<AppSettings> = { ...validPatch }
    if (validPatch.llmProviders) {
      nextPatch.llmProviders = validPatch.llmProviders.map((p) =>
        p.apiKey === MASKED_SECRET ? { ...p, apiKey: prevById.get(p.id)?.apiKey ?? '' } : p,
      )
    }
    if (validPatch.mcpHost && validPatch.mcpHost.authToken === MASKED_SECRET) {
      nextPatch.mcpHost = {
        ...validPatch.mcpHost,
        authToken: currentSettings.mcpHost.authToken,
      }
    }
    currentSettings = { ...currentSettings, ...nextPatch }
    await storage.saveSettings(currentSettings)
    kernel.events.emit('settings:updated', { settings: currentSettings })
    if (validPatch.defaultSearchEngine) {
      await multabService.updatePrefs({ searchEngine: validPatch.defaultSearchEngine })
    }
    if (
      validPatch.translateTargetLang !== undefined ||
      validPatch.translateMode !== undefined
    ) {
      const trCfg = moduleRegistry.getConfig('page-translate') ?? {}
      const cfgPatch: Record<string, string> = {}
      if (
        validPatch.translateTargetLang !== undefined &&
        trCfg.defaultTargetLang !== validPatch.translateTargetLang
      ) {
        cfgPatch.defaultTargetLang = validPatch.translateTargetLang
      }
      if (
        validPatch.translateMode !== undefined &&
        trCfg.defaultMode !== validPatch.translateMode
      ) {
        cfgPatch.defaultMode = validPatch.translateMode
      }
      if (Object.keys(cfgPatch).length > 0) {
        await moduleRegistry.updateConfig('page-translate', cfgPatch)
      }
    }
    if (validPatch.autoDownloadUpdates === true && updateService.getState().status === 'available') {
      void updateService.downloadUpdate()
    }
    return maskSettingsSecrets(currentSettings)
  })

  safeIpcHandle(IPC_CHANNELS.MEMORY_SUMMARY_GET, () => tabLifecycle.getMemorySummary())

  // Phase 2: Proxy
  safeIpcHandle(IPC_CHANNELS.PROXY_IMPORT_SUBSCRIPTION, (_e, input: ImportProxySubscriptionInput) =>
    proxyService.importSubscription(validateProxyImportInput(input)),
  )
  safeIpcHandle(IPC_CHANNELS.PROXY_DELETE_SUBSCRIPTION, (_e, subId: string) =>
    proxyService.deleteSubscription(assertSafeId(subId, 'subId')),
  )
  safeIpcHandle(IPC_CHANNELS.PROXY_TEST_LATENCY, (_e, nodeId: string) =>
    proxyService.testNodeLatency(assertSafeId(nodeId, 'nodeId')),
  )
  safeIpcHandle(
    IPC_CHANNELS.PROXY_SET_WORKSPACE,
    (_e, workspaceId: WorkspaceId, binding: WorkspaceProxyBinding) =>
      proxyService.setWorkspaceProxy(assertSafeId(workspaceId, 'workspaceId'), validateProxyBinding(binding)),
  )
  safeIpcHandle(IPC_CHANNELS.PROXY_GET_STATUS, () => proxyService.getStatus())
  safeIpcHandle(IPC_CHANNELS.PROXY_GET_DATA, () => ({
    subscriptions: proxyService.listSubscriptions(),
    nodes: proxyService.listNodeSummaries(),
  }))
  safeIpcHandle(IPC_CHANNELS.PROXY_SET_BINARY_PATH, async (_e, binaryPath: string) => {
    const validPath = assertString(binaryPath, 'binaryPath', { allowEmpty: true, maxLen: 1024 }).trim()
    currentSettings = { ...currentSettings, proxyCoreBinaryPath: validPath || undefined }
    await storage.saveSettings(currentSettings)
    kernel.events.emit('settings:updated', { settings: currentSettings })
    return proxyService.setBinaryPath(validPath)
  })

  // Phase 3: AI / Skills / MCP / Batch
  safeIpcHandle(
    IPC_CHANNELS.AI_SEND_MESSAGE,
    (_e, workspaceId: WorkspaceId, prompt: string, attachments?: AgentAttachment[]) => {
      const validWorkspaceId = assertSafeId(workspaceId, 'workspaceId')
      const validAttachments = validateAgentAttachments(attachments)
      const validPrompt = assertString(prompt, 'prompt', {
        maxLen: 40_000,
        allowEmpty: validAttachments.length > 0,
      })
      return agentService.sendMessage(
        validWorkspaceId,
        validPrompt,
        undefined,
        undefined,
        validAttachments.length > 0 ? validAttachments : undefined,
      )
    },
  )
  safeIpcHandle(
    IPC_CHANNELS.AI_RESOLVE_TOOL_CONFIRMATION,
    (_e, workspaceId: WorkspaceId, nonce: string, approved: boolean) =>
      agentService.resolveToolConfirmation(
        assertSafeId(workspaceId, 'workspaceId'),
        assertSafeId(nonce, 'nonce'),
        assertBoolean(approved, 'approved'),
      ),
  )
  safeIpcHandle(IPC_CHANNELS.AI_GET_MESSAGES, (_e, workspaceId: WorkspaceId) =>
    agentService.getMessages(assertSafeId(workspaceId, 'workspaceId')),
  )
  safeIpcHandle(IPC_CHANNELS.AI_CLEAR_MESSAGES, (_e, workspaceId: WorkspaceId) =>
    agentService.clearMessages(assertSafeId(workspaceId, 'workspaceId')),
  )
  safeIpcHandle(IPC_CHANNELS.AI_LIST_SESSIONS, (_e, workspaceId: WorkspaceId) =>
    agentService.listSessions(assertSafeId(workspaceId, 'workspaceId')),
  )
  safeIpcHandle(IPC_CHANNELS.AI_CREATE_SESSION, (_e, workspaceId: WorkspaceId, title?: string) =>
    agentService.createSession(
      assertSafeId(workspaceId, 'workspaceId'),
      assertOptionalString(title, 'title', { allowEmpty: true, maxLen: 64 }),
    ),
  )
  safeIpcHandle(IPC_CHANNELS.AI_SWITCH_SESSION, (_e, workspaceId: WorkspaceId, sessionId: string) =>
    agentService.switchSession(
      assertSafeId(workspaceId, 'workspaceId'),
      assertSafeId(sessionId, 'sessionId'),
    ),
  )
  safeIpcHandle(IPC_CHANNELS.AI_DELETE_SESSION, (_e, workspaceId: WorkspaceId, sessionId: string) =>
    agentService.deleteSession(
      assertSafeId(workspaceId, 'workspaceId'),
      assertSafeId(sessionId, 'sessionId'),
    ),
  )
  safeIpcHandle(
    IPC_CHANNELS.AI_RENAME_SESSION,
    (_e, workspaceId: WorkspaceId, sessionId: string, title: string) =>
      agentService.renameSession(
        assertSafeId(workspaceId, 'workspaceId'),
        assertSafeId(sessionId, 'sessionId'),
        assertString(title, 'title', { maxLen: 64 }),
      ),
  )
  safeIpcHandle(IPC_CHANNELS.AI_LIST_SKILLS, (_e, workspaceId?: WorkspaceId) =>
    agentService.listSkills(workspaceId === undefined ? undefined : assertSafeId(workspaceId, 'workspaceId')),
  )
  safeIpcHandle(IPC_CHANNELS.AI_SAVE_SKILL, (_e, skill: SkillDefinition) =>
    agentService.saveSkill(validateSkillDefinition(skill)),
  )
  safeIpcHandle(IPC_CHANNELS.AI_DELETE_SKILL, (_e, skillId: string) =>
    agentService.deleteSkill(assertSafeId(skillId, 'skillId')),
  )
  safeIpcHandle(IPC_CHANNELS.AI_RUN_SKILL, (_e, workspaceId: WorkspaceId, skillId: string) =>
    agentService.runSkill(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(skillId, 'skillId')),
  )
  safeIpcHandle(IPC_CHANNELS.AI_LIST_MCP_SERVERS, (_e, workspaceId?: WorkspaceId) =>
    agentService.listMcpServers(workspaceId === undefined ? undefined : assertSafeId(workspaceId, 'workspaceId')),
  )
  safeIpcHandle(IPC_CHANNELS.AI_SAVE_MCP_SERVER, (_e, server: McpServerConfig) =>
    agentService.saveMcpServer(validateMcpServerConfig(server)),
  )
  safeIpcHandle(IPC_CHANNELS.AI_DELETE_MCP_SERVER, (_e, serverId: string) =>
    agentService.deleteMcpServer(assertSafeId(serverId, 'serverId')),
  )
  const buildFullMcpHostStatus = () => ({
    ...agentService.getMcpHostStatus(),
    tunnel: mcpTunnelManager.getStatus(),
  })

  safeIpcHandle(IPC_CHANNELS.AI_GET_MCP_HOST_STATUS, () => buildFullMcpHostStatus())
  safeIpcHandle(IPC_CHANNELS.AI_UPDATE_MCP_HOST_CONFIG, async (_e, patch: Partial<McpHostConfig>) => {
    const validPatch = validateMcpHostConfigPatch(patch)
    const prevPort = agentService.getMcpListeningPort()
    const shouldStopTunnel =
      validPatch.enabled === false ||
      (validPatch.port !== undefined && prevPort !== null && validPatch.port !== prevPort)
    if (shouldStopTunnel) {
      await mcpTunnelManager.stop()
    }
    await agentService.updateMcpHostConfig(validPatch)
    return buildFullMcpHostStatus()
  })
  safeIpcHandle(IPC_CHANNELS.AI_START_MCP_TUNNEL, async () => {
    if (!moduleRegistry.isEnabled('ai-assistant')) {
      throw new Error('AI 助手与 MCP 中心当前已在功能市场停用')
    }
    const port = agentService.getMcpListeningPort()
    if (!port) {
      throw new Error('请先启用内置 Browser MCP 服务')
    }
    await mcpTunnelManager.start(port)
    return buildFullMcpHostStatus()
  })
  safeIpcHandle(IPC_CHANNELS.AI_STOP_MCP_TUNNEL, async () => {
    await mcpTunnelManager.stop()
    return buildFullMcpHostStatus()
  })
  safeIpcHandle(IPC_CHANNELS.AI_ROTATE_MCP_TOKEN, async () => {
    const nextToken = `wb_${randomUUID().replace(/-/g, '')}`
    await agentService.updateMcpHostConfig({ authToken: nextToken })
    const tunnelStatus = mcpTunnelManager.getStatus()
    if (tunnelStatus.running && tunnelStatus.publicUrl) {
      mcpTunnelManager.refreshPairingPin()
    }
    return buildFullMcpHostStatus()
  })
  safeIpcHandle(IPC_CHANNELS.AI_RUN_BATCH_JOB, (_e, input: RunBatchJobInput) =>
    agentService.runBatchJob(validateRunBatchJobInput(input)),
  )
  safeIpcHandle(IPC_CHANNELS.AI_LIST_BATCH_JOBS, () => agentService.listBatchJobs())

  // Phase 4: Extensions
  safeIpcHandle(IPC_CHANNELS.EXT_LIST, () => extensionService.list())
  safeIpcHandle(IPC_CHANNELS.EXT_PICK_FOLDER, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await showOpenDialogSafe(win, { properties: ['openDirectory'] })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  safeIpcHandle(IPC_CHANNELS.EXT_PICK_CRX, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await showOpenDialogSafe(win, {
      properties: ['openFile'],
      filters: [{ name: 'Chrome Extensions', extensions: ['crx'] }],
    })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  safeIpcHandle(IPC_CHANNELS.EXT_INSTALL_FOLDER, (_e, folderPath: string) =>
    extensionService.installFromFolder(assertString(folderPath, 'folderPath', { maxLen: 2048 })),
  )
  safeIpcHandle(IPC_CHANNELS.EXT_INSTALL_CRX, (_e, crxPath: string) =>
    extensionService.installFromCrx(assertString(crxPath, 'crxPath', { maxLen: 2048 })),
  )
  safeIpcHandle(
    IPC_CHANNELS.EXT_TOGGLE_WORKSPACE,
    (_e, extensionId: string, workspaceId: WorkspaceId, enabled: boolean) =>
      extensionService.toggleForWorkspace(
        assertSafeId(extensionId, 'extensionId'),
        assertSafeId(workspaceId, 'workspaceId'),
        assertBoolean(enabled, 'enabled'),
      ),
  )
  safeIpcHandle(IPC_CHANNELS.EXT_REMOVE, (_e, extensionId: string) =>
    extensionService.remove(assertSafeId(extensionId, 'extensionId')),
  )
  safeIpcHandle(IPC_CHANNELS.EXT_OPEN_POPUP, (_e, workspaceId: WorkspaceId, extensionId: string) =>
    windowManager.openExtensionPopup(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(extensionId, 'extensionId')),
  )
  safeIpcHandle(
    IPC_CHANNELS.EXT_INSTALL_FROM_STORE,
    async (_e, workspaceId: WorkspaceId, urlOrId: string) => {
      const validWs = assertSafeId(workspaceId, 'workspaceId')
      const validUrlOrId = assertString(urlOrId, 'urlOrId', { maxLen: 2048 })
      const extId = extractChromeExtensionId(validUrlOrId)
      if (!extId) {
        throw new Error('请输入有效的 Chrome 应用商店扩展链接或 32 位扩展 ID')
      }
      const crxBuf = await windowManager.downloadChromeStoreCrx(validWs, extId)
      return extensionService.installFromCrxBuffer(crxBuf)
    },
  )

  const getEffectiveCaptureSaveDir = (): string =>
    resolveCaptureSaveDir(currentSettings.captureSaveDir, app.getPath('downloads'))

  // Capture & Translation
  safeIpcHandle(
    IPC_CHANNELS.CAPTURE_PAGE,
    async (event, _workspaceId: WorkspaceId, tabId: TabId, mode?: CapturePageMode) => {
      const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
      const validMode = validateCaptureMode(mode)
      return windowManager.captureTabPage(winId, assertSafeId(tabId, 'tabId'), validMode)
    },
  )
  safeIpcHandle(IPC_CHANNELS.CAPTURE_COPY_IMAGE, async (_e, dataUrl: string) => {
    const validDataUrl = assertString(dataUrl, 'dataUrl', { maxLen: 40 * 1024 * 1024 })
    const image = nativeImage.createFromDataURL(validDataUrl)
    if (image.isEmpty()) return false
    const pngBytes = new Uint8Array(image.toPNG())
    await clipboard.write([
      new ClipboardItem({
        'image/png': new Blob([pngBytes], { type: 'image/png' }),
      }),
    ])
    return true
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_SAVE_IMAGE, async (_e, dataUrl: string, suggestedName?: string) => {
    const validDataUrl = assertString(dataUrl, 'dataUrl', { maxLen: 40 * 1024 * 1024 })
    const validName = assertOptionalString(suggestedName, 'suggestedName', { maxLen: 256 })
    const image = nativeImage.createFromDataURL(validDataUrl)
    if (image.isEmpty()) {
      throw new Error('截图数据无效，无法保存')
    }
    const saveDir = getEffectiveCaptureSaveDir()
    const filename = sanitizeCaptureFilename(validName, buildCaptureFilename('shot', 'png'), 'png')
    const filePath = await resolveUniqueCapturePath(saveDir, filename)
    await writeFile(filePath, image.toPNG())
    return filePath
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_LIST_SOURCES, async () => {
    const sources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: false,
    })
    const sorted = [...sources].sort((a, b) => {
      const rank = (s: typeof a): number => {
        if (s.id.startsWith('screen:')) return 0
        if (/mulspace/i.test(s.name)) return 1
        return 2
      }
      return rank(a) - rank(b)
    })
    return sorted.slice(0, 16).map((src) => ({
      id: src.id,
      name: src.name,
      kind: src.id.startsWith('screen:') ? ('screen' as const) : ('window' as const),
      thumbnailDataUrl: src.thumbnail.toDataURL(),
    }))
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_SAVE_VIDEO, async (_e, bytes: Uint8Array, suggestedName?: string) => {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
      throw new Error('无效的视频字节数据')
    }
    if (bytes.byteLength > 200 * 1024 * 1024) {
      throw new Error('录屏文件超过 200 MB 限制，无法保存')
    }
    const validName = assertOptionalString(suggestedName, 'suggestedName', { maxLen: 256 })
    const saveDir = getEffectiveCaptureSaveDir()
    const filename = sanitizeCaptureFilename(validName, buildCaptureFilename('rec', 'webm'), 'webm')
    const filePath = await resolveUniqueCapturePath(saveDir, filename)
    await writeFile(filePath, Buffer.from(bytes))
    return filePath
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_GET_SAVE_DIR, () => getEffectiveCaptureSaveDir())
  safeIpcHandle(IPC_CHANNELS.CAPTURE_PICK_SAVE_DIR, async (event) => {
    const win = windowManager.getBaseWindowForSender(event.sender.id)
    const res = await showOpenDialogSafe(win, {
      title: '选择截图与录屏保存位置',
      defaultPath: getEffectiveCaptureSaveDir(),
      properties: ['openDirectory', 'createDirectory'],
    })
    if (res.canceled || !res.filePaths[0]) return null
    const selected = res.filePaths[0]
    currentSettings = { ...currentSettings, captureSaveDir: selected }
    await storage.saveSettings(currentSettings)
    kernel.events.emit('settings:updated', { settings: currentSettings })
    return selected
  })
  safeIpcHandle(IPC_CHANNELS.CAPTURE_OPEN_SAVE_DIR, async () => {
    const dir = getEffectiveCaptureSaveDir()
    await mkdir(dir, { recursive: true })
    const openErr = await shell.openPath(dir)
    if (openErr) {
      throw new Error(`无法打开保存目录：${openErr}`)
    }
    return true
  })
  safeIpcHandle(IPC_CHANNELS.TRANSLATE_TEXT, async (_e, workspaceId: WorkspaceId, text: string, targetLang: string) => {
    if (!moduleRegistry.isEnabled('page-translate')) {
      throw new Error('网页翻译模块当前已在功能市场停用')
    }
    const validWs = assertSafeId(workspaceId, 'workspaceId')
    return translateSingleText(
      assertString(text, 'text', { maxLen: 50_000 }),
      validateLanguageCode(targetLang),
      windowManager.createWorkspaceFetch(validWs),
      validWs,
    )
  })
  safeIpcHandle(
    IPC_CHANNELS.TRANSLATE_PAGE,
    async (_e, workspaceId: WorkspaceId, tabId: TabId, targetLang: string, mode: TranslatePageMode) => {
      if (!moduleRegistry.isEnabled('page-translate')) {
        throw new Error('网页翻译模块当前已在功能市场停用')
      }
      return windowManager.translateTabPage(
        assertSafeId(workspaceId, 'workspaceId'),
        assertSafeId(tabId, 'tabId'),
        validateLanguageCode(targetLang),
        validateTranslateMode(mode),
      )
    },
  )
  safeIpcHandle(IPC_CHANNELS.TRANSLATE_RESTORE_PAGE, async (_e, workspaceId: WorkspaceId, tabId: TabId) => {
    await windowManager.restoreTabPageTranslation(
      assertSafeId(workspaceId, 'workspaceId'),
      assertSafeId(tabId, 'tabId'),
    )
  })
  safeIpcHandle(IPC_CHANNELS.TAB_GET_SELECTION, async (_e, _workspaceId: WorkspaceId, tabId: TabId) => {
    return windowManager.getTabSelectionText(assertSafeId(tabId, 'tabId'))
  })

  // Downloads Manager
  const downloadManager = windowManager.getDownloadManager()
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_LIST, () => downloadManager.list())
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_PAUSE, (_e, downloadId: string) => {
    downloadManager.pause(assertSafeId(downloadId, 'downloadId'))
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_RESUME, (_e, downloadId: string) => {
    downloadManager.resume(assertSafeId(downloadId, 'downloadId'))
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_CANCEL, (_e, downloadId: string) => {
    downloadManager.cancel(assertSafeId(downloadId, 'downloadId'))
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_RETRY, (_e, downloadId: string) => {
    downloadManager.retry(assertSafeId(downloadId, 'downloadId'))
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_OPEN_FILE, (_e, downloadId: string) =>
    windowManager.openDownloadWithPrompt(assertSafeId(downloadId, 'downloadId')),
  )
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_SHOW_IN_FOLDER, (_e, downloadId: string) => {
    downloadManager.showInFolder(assertSafeId(downloadId, 'downloadId'))
  })
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_REMOVE, (_e, downloadId: string) =>
    downloadManager.remove(assertSafeId(downloadId, 'downloadId')),
  )
  safeIpcHandle(IPC_CHANNELS.DOWNLOAD_CLEAR_COMPLETED, () => downloadManager.clearCompleted())

  // Password Vault (Workspace-isolated, explicit click-to-fill)
  const passwordVault = windowManager.getPasswordVault()
  ipcMain.on(IPC_CHANNELS.TAB_PASSWORD_CANDIDATE, (event, payload: unknown) => {
    void windowManager.handleTabPasswordCandidate(event.sender, event.senderFrame, payload)
  })
  rawHandle(IPC_CHANNELS.TAB_PASSWORD_AUTOFILL_LIST, (event) =>
    windowManager.listPasswordAutofillForSender(event.sender, event.senderFrame),
  )
  rawHandle(IPC_CHANNELS.TAB_PASSWORD_AUTOFILL_FILL, (event, entryId: string) =>
    windowManager.fillPasswordAutofillForSender(
      event.sender,
      event.senderFrame,
      assertSafeId(entryId, 'entryId'),
    ),
  )
  ipcMain.on(IPC_CHANNELS.TAB_NOTIFICATION_PERMISSION_GET, (event) => {
    try {
      event.returnValue = windowManager.getNotificationPermissionForSender(
        event.sender,
        event.senderFrame,
      )
    } catch {
      event.returnValue = 'denied'
    }
  })
  rawHandle(IPC_CHANNELS.TAB_NOTIFICATION_PERMISSION_REQUEST, (event) =>
    windowManager.requestNotificationPermissionForSender(event.sender, event.senderFrame),
  )
  safeIpcHandle(IPC_CHANNELS.PASSWORD_LIST, (_e, workspaceId: WorkspaceId) =>
    passwordVault.listStatus(assertSafeId(workspaceId, 'workspaceId')),
  )
  safeIpcHandle(IPC_CHANNELS.PASSWORD_LIST_FOR_ORIGIN, (_e, workspaceId: WorkspaceId, url: string) =>
    passwordVault.listForOrigin(assertSafeId(workspaceId, 'workspaceId'), assertString(url, 'url', { maxLen: 4096 })),
  )
  safeIpcHandle(IPC_CHANNELS.PASSWORD_SAVE, (_e, input: SavePasswordCredentialInput) =>
    passwordVault.saveCredential(validateSavePasswordInput(input)),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_DELETE,
    (_e, workspaceId: WorkspaceId, entryId: string) =>
      passwordVault.deleteCredential(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(entryId, 'entryId')),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_REVEAL,
    (_e, workspaceId: WorkspaceId, entryId: string) =>
      windowManager.revealPasswordCredential(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(entryId, 'entryId')),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_COPY,
    (_e, workspaceId: WorkspaceId, entryId: string) =>
      windowManager.copyPasswordToClipboard(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(entryId, 'entryId')),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_FILL_TAB,
    (_e, workspaceId: WorkspaceId, tabId: TabId, entryId: string) =>
      windowManager.fillPasswordIntoTab(
        assertSafeId(workspaceId, 'workspaceId'),
        assertSafeId(tabId, 'tabId'),
        assertSafeId(entryId, 'entryId'),
      ),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_PROMPT_ACCEPT,
    (_e, promptId: string, username?: string) =>
      windowManager.acceptPasswordPrompt(
        assertSafeId(promptId, 'promptId'),
        assertOptionalString(username, 'username', { allowEmpty: true, maxLen: 256 }),
      ),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_PROMPT_DISMISS,
    (_e, promptId: string, neverForOrigin?: boolean) =>
      windowManager.dismissPasswordPrompt(
        assertSafeId(promptId, 'promptId'),
        assertOptionalBoolean(neverForOrigin, 'neverForOrigin'),
      ),
  )
  safeIpcHandle(
    IPC_CHANNELS.PASSWORD_REMOVE_NEVER_SAVE,
    (_e, workspaceId: WorkspaceId, origin: string) =>
      passwordVault.removeNeverSaveOrigin(
        assertSafeId(workspaceId, 'workspaceId'),
        assertString(origin, 'origin', { maxLen: 1024 }),
      ),
  )

  // Phase 5: Custom Themes
  safeIpcHandle(IPC_CHANNELS.THEME_IMPORT_JSON, async (_e, jsonStr: string) => {
    const validJson = assertString(jsonStr, 'jsonStr', { maxLen: 512 * 1024 })
    const imported = defaultThemeRegistry.importFromJson(validJson)
    const state = await storage.loadState()
    const nextCustom = state.customThemes.filter((t) => t.id !== imported.id)
    nextCustom.push(imported)
    await storage.saveCustomThemes(nextCustom)
    const list = defaultThemeRegistry.list()
    kernel.events.emit('themes:updated', { themes: list })
    return list
  })
  safeIpcHandle(IPC_CHANNELS.THEME_EXPORT_JSON, (_e, themeId: string) =>
    defaultThemeRegistry.exportToJson(assertSafeId(themeId, 'themeId')),
  )
  safeIpcHandle(IPC_CHANNELS.THEME_DELETE_CUSTOM, async (_e, themeId: string) => {
    const validThemeId = assertSafeId(themeId, 'themeId')
    defaultThemeRegistry.remove(validThemeId)
    const state = await storage.loadState()
    const nextCustom = state.customThemes.filter((t) => t.id !== validThemeId)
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
      const result = await installDownloadedUpdate({
        filePath: st.downloadedFilePath,
        expectedSha512: st.downloadedSha512 ?? st.matchedAsset?.sha512 ?? '',
        updatesDir: updateDownloadDir,
        isPackaged: app.isPackaged,
        execPath: process.execPath,
        requestQuit: () => app.quit(),
        confirmUnsignedWindowsInstall: async (filePath) => {
          const win = windowManager.getPrimaryBaseWindow()
          const msgOptions = {
            type: 'question' as const,
            title: '确认自动安装更新并重启',
            message:
              '新版本安装包已通过 GitHub Release SHA-512 完整性校验，当前独立安装包暂未配置 Windows 代码签名。',
            detail: `安装包：${filePath}\n\n确认后将关闭 Mulspace 并在后台自动完成覆盖升级后重启；原有安装目录、桌面与任务栏固定图标将保持不变。`,
            buttons: ['立即安装并重启', '在文件夹中定位', '取消'],
            defaultId: 0,
            cancelId: 2,
          }
          const res =
            win && !win.isDestroyed()
              ? await dialog.showMessageBox(win, msgOptions)
              : await dialog.showMessageBox(msgOptions)
          return res.response === 0 ? 'silent' : res.response === 1 ? 'reveal' : 'cancel'
        },
      })
      if (result.mode !== 'silent-relaunch') {
        updateService.restoreDownloadedState()
      }
      return result
    } catch (err) {
      updateService.restoreDownloadedState()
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

  // Seamless Customer Feedback (GitHub Issue + Email fallback)
  const feedbackMeta = {
    appVersion: app.getVersion(),
    platform: `${process.platform}/${process.arch}`,
    electronVersion: process.versions.electron || '',
    chromeVersion: process.versions.chrome || '',
  }
  const feedbackFetch = createElectronNetFetch()
  safeIpcHandle(IPC_CHANNELS.FEEDBACK_GET_DIAGNOSTICS, () =>
    getFeedbackDiagnostics(crashLogPath, feedbackMeta),
  )
  safeIpcHandle(IPC_CHANNELS.FEEDBACK_SUBMIT, (_e, input: SubmitFeedbackInput) =>
    submitFeedback(validateSubmitFeedbackInput(input), {
      crashLogPath,
      meta: feedbackMeta,
      fetchFn: feedbackFetch,
    }),
  )

  // Unified Feature & Extension Marketplace
  safeIpcHandle(IPC_CHANNELS.MODULES_LIST, () => moduleRegistry.getState())
  safeIpcHandle(IPC_CHANNELS.MODULES_SET_ENABLED, (_e, moduleId: unknown, enabled: unknown) =>
    moduleRegistry.setEnabled(assertBuiltinModuleId(moduleId), assertBoolean(enabled, 'enabled')),
  )
  safeIpcHandle(IPC_CHANNELS.MODULES_UPDATE_CONFIG, (_e, moduleId: unknown, patch: unknown) =>
    moduleRegistry.updateConfig(assertBuiltinModuleId(moduleId), validateModuleConfigPatch(patch)),
  )
  safeIpcHandle(IPC_CHANNELS.MODULES_SET_PURE_MODE, (_e, enabled: unknown) =>
    moduleRegistry.setPureMode(assertBoolean(enabled, 'enabled')),
  )
  safeIpcHandle(IPC_CHANNELS.MODULES_RESET_DEFAULTS, () => moduleRegistry.resetDefaults())
  safeIpcHandle(IPC_CHANNELS.MODULES_REPORT_ERROR, (_e, moduleId: unknown, message: unknown) =>
    moduleRegistry.reportError(
      assertBuiltinModuleId(moduleId),
      assertString(message, 'message', { allowEmpty: true, maxLen: 512 }),
    ),
  )
  ipcMain.on(IPC_CHANNELS.TAB_GET_ENABLED_MODULES, (event) => {
    const disableWebAuthn = shouldDisableWebAuthnForPlatform()
    try {
      event.returnValue = {
        ...moduleRegistry.getTabPreloadFlags(),
        disableWebAuthn,
      }
    } catch {
      event.returnValue = {
        passwordCapture: true,
        passwordAutofill: true,
        meetingCopilot: true,
        imTranslator: true,
        disableWebAuthn,
      }
    }
  })

  // Meeting Copilot (Google Meet real-time translation & virtual mic)
  safeIpcHandle(IPC_CHANNELS.MEETING_GET_STATE, () => meetingCopilotService.getState())
  safeIpcHandle(
    IPC_CHANNELS.MEETING_START,
    (_e, workspaceId?: unknown, tabId?: unknown, showOverlay?: unknown) => {
      if (!moduleRegistry.isEnabled('meeting-copilot')) {
        throw new Error('会议同传助手模块当前已在功能市场停用')
      }
      const target =
        typeof tabId === 'string' && tabId.trim()
          ? {
              tabId: assertSafeId(tabId, 'tabId'),
              workspaceId:
                typeof workspaceId === 'string' && workspaceId.trim()
                  ? assertSafeId(workspaceId, 'workspaceId')
                  : undefined,
            }
          : windowManager.getActiveTabForMeeting()
      const overlay = showOverlay === undefined ? true : assertBoolean(showOverlay, 'showOverlay')
      return meetingCopilotService.start(
        target?.workspaceId ??
          (typeof workspaceId === 'string' && workspaceId.trim()
            ? assertSafeId(workspaceId, 'workspaceId')
            : undefined),
        target?.tabId,
        overlay,
      )
    },
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_STOP, () => meetingCopilotService.stop())
  safeIpcHandle(IPC_CHANNELS.MEETING_UPDATE_CONFIG, (_e, patch: unknown) =>
    meetingCopilotService.updateConfig(validateMeetingConfigPatch(patch)),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_SET_OVERLAY_VISIBLE, (_e, visible: unknown) => {
    if (!moduleRegistry.isEnabled('meeting-copilot') && visible === true) {
      throw new Error('会议同传助手模块当前已在功能市场停用')
    }
    return meetingCopilotService.setOverlayVisible(assertBoolean(visible, 'visible'))
  })
  safeIpcHandle(
    IPC_CHANNELS.MEETING_TRANSLATE_OUTGOING,
    (_e, zhText: unknown, options?: unknown) =>
      meetingCopilotService.translateOutgoing(
        assertString(zhText, 'zhText', { maxLen: 4000 }),
        validateMeetingSpeakOptions(options),
      ),
  )
  safeIpcHandle(
    IPC_CHANNELS.MEETING_TRANSCRIBE_AND_TRANSLATE_AUDIO,
    (_e, audioBase64: unknown, mimeType: unknown, options?: unknown) =>
      meetingCopilotService.transcribeAndTranslateAudio(
        assertString(audioBase64, 'audioBase64', { maxLen: 16 * 1024 * 1024 }),
        assertString(mimeType, 'mimeType', { maxLen: 128 }),
        validateMeetingSpeakOptions(options),
      ),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_SPEAK_TEXT_TO_MEET, (_e, enText: unknown) =>
    meetingCopilotService.speakTextToMeet(assertString(enText, 'enText', { maxLen: 4000 })),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_PREVIEW_TTS, (_e, enText: unknown) =>
    meetingCopilotService.previewTts(assertString(enText, 'enText', { maxLen: 4000 })),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_SEND_TO_CHAT, (_e, text: unknown) =>
    meetingCopilotService.sendTextToChat(assertString(text, 'text', { maxLen: 4000 })),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_SET_REAL_MIC_MUTED, (_e, muted: unknown) =>
    meetingCopilotService.setRealMicMuted(assertBoolean(muted, 'muted')),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_ENABLE_CAPTIONS, () =>
    meetingCopilotService.triggerMeetCaptions(),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_CLEAR_TRANSCRIPT, () =>
    meetingCopilotService.clearTranscript(),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_GENERATE_SUMMARY, () =>
    meetingCopilotService.generateSummary(),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_TEST_CONNECTION, (_e, stage: unknown) =>
    meetingCopilotService.testConnection(validateMeetingTestStage(stage)),
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_COMMIT_REALTIME_TURN, (_e, payload: unknown) =>
    meetingCopilotService.commitRealtimeTurn(validateMeetingRealtimeCommit(payload)),
  )
  ipcMain.on(
    IPC_CHANNELS.MEETING_INJECT_PCM,
    (event, pcmBase64: unknown, sampleRate: unknown) => {
      if (!windowManager.isTrustedChromeSender(event.sender, event.senderFrame)) {
        return
      }
      if (!moduleRegistry.isEnabled('meeting-copilot')) {
        return
      }
      if (typeof pcmBase64 !== 'string' || pcmBase64.length === 0 || pcmBase64.length > 2 * 1024 * 1024) {
        return
      }
      const sr =
        typeof sampleRate === 'number' && Number.isFinite(sampleRate)
          ? Math.max(8000, Math.min(48000, Math.round(sampleRate)))
          : 24000
      meetingCopilotService.injectPcmChunk(pcmBase64, sr)
    },
  )
  safeIpcHandle(IPC_CHANNELS.MEETING_OPEN_CONFIG_DIALOG, () => {
    windowManager.broadcastOpenMeetingDialog()
  })

  ipcMain.on(IPC_CHANNELS.TAB_MEETING_CAPTION, (event, rawPayload: unknown) => {
    try {
      if (!moduleRegistry.isEnabled('meeting-copilot')) return
      if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return
      const senderUrl = event.sender.getURL()
      if (!/^https:\/\/meet\.google\.com\//i.test(senderUrl)) return
      const tab = windowManager.findTabByWebContentsId(event.sender.id)
      if (!tab || !rawPayload || typeof rawPayload !== 'object') return
      const payload = rawPayload as { speaker?: unknown; text?: unknown }
      if (typeof payload.text !== 'string') return
      meetingCopilotService.handleTabCaption(tab.tabId, tab.workspaceId, {
        speaker: typeof payload.speaker === 'string' ? payload.speaker.slice(0, 80) : '对方',
        text: payload.text.slice(0, 2000),
        url: senderUrl.slice(0, 1024),
      })
    } catch {
      // Ignore malformed tab caption event
    }
  })

  ipcMain.on(IPC_CHANNELS.TAB_MEETING_STATUS, (event, rawPayload: unknown) => {
    try {
      if (!moduleRegistry.isEnabled('meeting-copilot')) return
      if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return
      const senderUrl = event.sender.getURL()
      if (!/^https:\/\/meet\.google\.com\//i.test(senderUrl)) return
      const tab = windowManager.findTabByWebContentsId(event.sender.id)
      if (!tab || !rawPayload || typeof rawPayload !== 'object') return
      const p = rawPayload as Record<string, unknown>
      meetingCopilotService.handleTabStatus(tab.tabId, tab.workspaceId, {
        hookInstalled: Boolean(p.hookInstalled),
        micStreamReady: Boolean(p.micStreamReady),
        captionsDetected: Boolean(p.captionsDetected),
        aiSpeaking: Boolean(p.aiSpeaking),
        realMicMutedByCopilot: Boolean(p.realMicMutedByCopilot),
        url: senderUrl.slice(0, 1024),
      })
    } catch {
      // Ignore malformed status event
    }
  })

  const imTranslateService = new ImTranslateService()
  const requireImTabContext = (event: Electron.IpcMainInvokeEvent) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('仅支持在主框架内调用 IM 翻译')
    }
    const tab = windowManager.findTabByWebContentsId(event.sender.id)
    const senderUrl = event.sender.getURL()
    if (!tab || !isSupportedImUrl(senderUrl)) {
      throw new Error('当前页面不在 Slack / Telegram / WhatsApp 白名单内')
    }
    if (!moduleRegistry.isEnabled('im-translator')) {
      throw new Error('IM 聊天双向翻译模块当前已在功能市场停用')
    }
    return tab
  }
  const pickImLlmProvider = () => {
    const dedicated = meetingCopilotService.getDedicatedTranslateProvider()
    if (dedicated) return dedicated
    const providers = currentSettings.llmProviders ?? []
    const enabled = providers.filter((p) => p.enabled && (Boolean(p.apiKey?.trim()) || p.kind === 'ollama'))
    return enabled.find((p) => p.id === currentSettings.activeLlmProviderId) ?? enabled[0] ?? null
  }

  rawHandle(IPC_CHANNELS.TAB_IM_GET_CONFIG, (event) => {
    requireImTabContext(event)
    return resolveImRuntimeConfig(moduleRegistry.getConfig('im-translator'))
  })
  rawHandle(IPC_CHANNELS.TAB_IM_UPDATE_CONFIG, async (event, rawPatch: unknown) => {
    requireImTabContext(event)
    const patch = sanitizeImConfigPatch(rawPatch)
    const nextState = await moduleRegistry.updateConfig('im-translator', patch)
    const updated = nextState.modules.find((m) => m.manifest.id === 'im-translator')
    return resolveImRuntimeConfig(updated?.config)
  })
  rawHandle(
    IPC_CHANNELS.TAB_IM_TRANSLATE_BATCH,
    async (event, rawTexts: unknown, rawTargetLang: unknown) => {
      const tab = requireImTabContext(event)
      if (!Array.isArray(rawTexts)) {
        throw new Error('IM 批量翻译参数必须是文本数组')
      }
      const texts = rawTexts
        .slice(0, 30)
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.slice(0, 1600))
      const targetLang =
        typeof rawTargetLang === 'string' && rawTargetLang.trim()
          ? rawTargetLang.trim().slice(0, 16)
          : 'zh-CN'
      if (!app.isPackaged) {
        console.log(`[IM-Translator] incoming batch: ${texts.length} item(s) -> ${targetLang}`)
      }
      try {
        const cfg = resolveImRuntimeConfig(moduleRegistry.getConfig('im-translator'))
        const res = await imTranslateService.translateIncomingBatch(
          texts,
          targetLang,
          windowManager.createWorkspaceFetch(tab.workspaceId),
          {
            engine: cfg.engine,
            llmProvider: cfg.engine === 'free' ? null : pickImLlmProvider(),
            scopeKey: tab.workspaceId,
          },
        )
        if (!app.isPackaged) {
          console.log(`[IM-Translator] incoming translated: ${res.length} item(s)`)
        }
        return res
      } catch (err) {
        if (!app.isPackaged) {
          console.warn(
            `[IM-Translator] incoming batch failed:`,
            err instanceof Error ? err.message : String(err),
          )
        }
        throw err
      }
    },
  )
  rawHandle(IPC_CHANNELS.TAB_IM_TRANSLATE_OUTGOING, (event, rawPayload: unknown) => {
    const tab = requireImTabContext(event)
    const obj = assertPlainObject(rawPayload, 'imOutgoingTranslate')
    const cfg = resolveImRuntimeConfig(moduleRegistry.getConfig('im-translator'))
    const text = assertString(obj.text, 'imOutgoing.text', { maxLen: 2000 })
    const targetLang =
      typeof obj.targetLang === 'string' && ['en', 'ja', 'ko'].includes(obj.targetLang)
        ? obj.targetLang
        : cfg.targetOutgoingLang
    const tone =
      obj.tone === 'business' || obj.tone === 'concise' || obj.tone === 'friendly'
        ? obj.tone
        : cfg.tone
    const engine =
      obj.engine === 'auto' || obj.engine === 'free' || obj.engine === 'ai'
        ? obj.engine
        : cfg.engine
    const recentContext = Array.isArray(obj.recentContext)
      ? (obj.recentContext as unknown[])
          .slice(0, 6)
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.slice(0, 400))
      : undefined
    return imTranslateService.translateOutgoing(
      { text, targetLang, tone, engine, recentContext },
      {
        fetchFn: windowManager.createWorkspaceFetch(tab.workspaceId),
        llmProvider: pickImLlmProvider(),
        scopeKey: tab.workspaceId,
      },
    )
  })

  // Multab Website Workbench & 6-Digit Sync
  safeIpcHandle(IPC_CHANNELS.MULTAB_GET_STATE, () => multabService.getState())
  safeIpcHandle(IPC_CHANNELS.MULTAB_SAVE_CATEGORY, (_e, input: SaveMultabCategoryInput) =>
    multabService.saveCategory(validateSaveMultabCategoryInput(input)),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_DELETE_CATEGORY, (_e, categoryId: string) =>
    multabService.deleteCategory(assertSafeId(categoryId, 'categoryId')),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_REORDER_CATEGORIES, (_e, orderedIds: string[]) =>
    multabService.reorderCategories(assertStringArray(orderedIds, 'orderedIds', 500)),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_SAVE_ITEM, (_e, input: SaveMultabItemInput) =>
    multabService.saveItem(validateSaveMultabItemInput(input)),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_DELETE_ITEM, (_e, itemId: string) =>
    multabService.deleteItem(assertSafeId(itemId, 'itemId')),
  )
  safeIpcHandle(
    IPC_CHANNELS.MULTAB_REORDER_ITEMS,
    (_e, categoryId: string, orderedIds: string[]) =>
      multabService.reorderItems(
        assertSafeId(categoryId, 'categoryId'),
        assertStringArray(orderedIds, 'orderedIds', 2000),
      ),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_UPDATE_PREFS, async (_e, patch: MultabPrefsPatch) => {
    const validPatch = validateMultabPrefsPatch(patch)
    const next = await multabService.updatePrefs(validPatch)
    if (validPatch.searchEngine && validPatch.searchEngine !== currentSettings.defaultSearchEngine) {
      currentSettings = { ...currentSettings, defaultSearchEngine: validPatch.searchEngine }
      await storage.saveSettings(currentSettings)
      kernel.events.emit('settings:updated', { settings: currentSettings })
    }
    return next
  })
  safeIpcHandle(IPC_CHANNELS.MULTAB_TEST_RELAY, (_e, relayUrl: string) =>
    multabService.testSyncRelay(assertString(relayUrl, 'relayUrl', { maxLen: 1024 })),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_SYNC_PUSH, (_e, relayUrl?: string) =>
    multabService.pushSyncCode(assertOptionalString(relayUrl, 'relayUrl', { maxLen: 1024 })),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_SYNC_PULL, (_e, code: string, relayUrl?: string) =>
    multabService.pullSyncCode(
      assertString(code, 'code', { maxLen: 64 }),
      assertOptionalString(relayUrl, 'relayUrl', { maxLen: 1024 }),
    ),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_SYNC_NOW, () => multabService.syncVaultNow())
  safeIpcHandle(IPC_CHANNELS.MULTAB_SYNC_UNPAIR, () => multabService.unpairSyncVault())
  safeIpcHandle(IPC_CHANNELS.MULTAB_IMPORT_HTML_FILE, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await showOpenDialogSafe(win, {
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
    const res = await showOpenDialogSafe(win, {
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
    const res = await showSaveDialogSafe(win, {
      defaultPath: 'multab-bookmarks.json',
      filters: [{ name: 'Multab JSON', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePath) return false
    await writeFile(res.filePath, multabService.exportJson(), 'utf8')
    return true
  })
  safeIpcHandle(
    IPC_CHANNELS.MULTAB_FETCH_SITE_META,
    async (event, url: string, workspaceId?: WorkspaceId) => {
      const validUrl = assertString(url, 'url', { maxLen: 4096 })
      const validWs =
        workspaceId === undefined || workspaceId === ''
          ? windowManager.getActiveWorkspaceIdForSender(event.sender)
          : assertSafeId(workspaceId, 'workspaceId')
      const wsFetch = windowManager.createWorkspaceFetch(validWs)
      const meta = await multabService.fetchSiteMeta(validUrl, wsFetch)
      if (meta.iconUrl && /^https?:\/\//i.test(meta.iconUrl)) {
        const inlined = await windowManager.fetchWorkspaceIconDataUrl(validWs, meta.iconUrl)
        return { ...meta, iconUrl: inlined ?? undefined }
      }
      return meta
    },
  )
  safeIpcHandle(
    IPC_CHANNELS.MULTAB_RESOLVE_ICON,
    async (event, workspaceId: WorkspaceId, iconUrl: string) => {
      const validWs =
        workspaceId === ''
          ? windowManager.getActiveWorkspaceIdForSender(event.sender)
          : assertSafeId(workspaceId, 'workspaceId')
      const validUrl = assertString(iconUrl, 'iconUrl', { maxLen: 4096 })
      return windowManager.fetchWorkspaceIconDataUrl(validWs, validUrl)
    },
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_LIST_ROLE_PACKS, () => multabService.listRolePacks())
  safeIpcHandle(IPC_CHANNELS.MULTAB_APPLY_ROLE_PACKS, (_e, packIds: MultabRolePackId[]) =>
    multabService.applyRolePacks(validateMultabRolePackIds(packIds)),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_EXPORT_CUSTOM_PACK_TEXT, (_e, input: ExportCustomPackInput) =>
    multabService.exportCustomPackJson(validateExportCustomPackInput(input)),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_EXPORT_CUSTOM_PACK_FILE, async (_e, input: ExportCustomPackInput) => {
    const valid = validateExportCustomPackInput(input)
    const json = multabService.exportCustomPackJson(valid)
    const safeBase =
      valid.name
        .replace(/[\\/:*?"<>|\s]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'mulspace-pack'
    const win = windowManager.getPrimaryBaseWindow()
    const res = await showSaveDialogSafe(win, {
      defaultPath: `${safeBase}.mulpack.json`,
      filters: [{ name: 'Mulspace Pack JSON', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePath) return false
    await writeFile(res.filePath, json, 'utf8')
    return true
  })
  safeIpcHandle(IPC_CHANNELS.MULTAB_IMPORT_CUSTOM_PACK_TEXT, (_e, jsonText: string) =>
    multabService.importCustomPackJson(assertString(jsonText, 'jsonText', { maxLen: 1_048_576 })),
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_IMPORT_CUSTOM_PACK_FILE, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await showOpenDialogSafe(win, {
      properties: ['openFile'],
      filters: [{ name: 'Mulspace Pack JSON', extensions: ['json'] }],
    })
    if (res.canceled || !res.filePaths[0]) return null
    const info = await stat(res.filePaths[0])
    if (info.size > 1_048_576) {
      throw new Error('导入的场景包文件不能超过 1 MB')
    }
    const json = await readFile(res.filePaths[0], 'utf8')
    return multabService.importCustomPackJson(json)
  })
  safeIpcHandle(
    IPC_CHANNELS.MULTAB_SUBSCRIBE_PACK_URL,
    async (event, url: string, workspaceId?: WorkspaceId) => {
      const validUrl = assertString(url, 'url', { maxLen: 2048 })
      const validWs =
        workspaceId === undefined || workspaceId === ''
          ? windowManager.getActiveWorkspaceIdForSender(event.sender)
          : assertSafeId(workspaceId, 'workspaceId')
      const wsFetch = windowManager.createWorkspaceFetch(validWs)
      return multabService.subscribePackUrl(validUrl, wsFetch)
    },
  )
  safeIpcHandle(
    IPC_CHANNELS.MULTAB_REFRESH_PACK_SUBSCRIPTION,
    async (event, subscriptionId: string, workspaceId?: WorkspaceId) => {
      const validId = assertSafeId(subscriptionId, 'subscriptionId')
      const validWs =
        workspaceId === undefined || workspaceId === ''
          ? windowManager.getActiveWorkspaceIdForSender(event.sender)
          : assertSafeId(workspaceId, 'workspaceId')
      const wsFetch = windowManager.createWorkspaceFetch(validWs)
      return multabService.refreshPackSubscription(validId, wsFetch)
    },
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_REMOVE_PACK_SUBSCRIPTION, (_e, subscriptionId: string) =>
    multabService.removePackSubscription(assertSafeId(subscriptionId, 'subscriptionId')),
  )
  safeIpcHandle(
    IPC_CHANNELS.MULTAB_LIST_WALLPAPERS,
    async (event, forceRefresh?: boolean, workspaceId?: WorkspaceId) => {
      const validForce = assertOptionalBoolean(forceRefresh, 'forceRefresh')
      const st = multabService.getState()
      const customWallpaperDataUrl = await readCustomWallpaperDataUrl(
        wallpapersDir,
        st.wallpaperCustomFile,
      )
      if (!st.bingWallpaperEnabled) {
        return { bingWallpapers: [], customWallpaperDataUrl }
      }
      const wsId =
        workspaceId === undefined || workspaceId === ''
          ? windowManager.getActiveWorkspaceIdForSender(event.sender)
          : assertSafeId(workspaceId, 'workspaceId')
      const rawBing = await listBingWallpapers({
        forceRefresh: Boolean(validForce),
        fetchFn: windowManager.createWorkspaceFetch(wsId),
      })
      const bingWallpapers = (
        await Promise.all(
          rawBing.map(async (item) => {
            if (!item.imageUrl) return item
            const inlined = await windowManager.fetchWorkspaceIconDataUrl(
              wsId,
              item.imageUrl,
              MAX_WALLPAPER_DATA_URL_BYTES,
            )
            return inlined ? { ...item, imageUrl: inlined } : null
          }),
        )
      ).filter((item): item is NonNullable<typeof item> => item !== null)
      return { bingWallpapers, customWallpaperDataUrl }
    },
  )
  safeIpcHandle(IPC_CHANNELS.MULTAB_PICK_CUSTOM_WALLPAPER, async () => {
    const win = windowManager.getPrimaryBaseWindow()
    const res = await showOpenDialogSafe(win, {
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
      historyService.list(
        assertSafeId(workspaceId, 'workspaceId'),
        assertOptionalString(query, 'query', { allowEmpty: true, maxLen: 512 }),
        limit === undefined ? undefined : assertFiniteInt(limit, 'limit', 1, 2000),
      ),
  )
  safeIpcHandle(IPC_CHANNELS.HISTORY_DELETE, (_e, workspaceId: WorkspaceId, entryId: string) =>
    historyService.deleteEntry(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(entryId, 'entryId')),
  )
  safeIpcHandle(IPC_CHANNELS.HISTORY_CLEAR, (_e, workspaceId: WorkspaceId) =>
    historyService.clearWorkspace(assertSafeId(workspaceId, 'workspaceId')),
  )
  safeIpcHandle(
    IPC_CHANNELS.SEARCH_HISTORY_LIST,
    (_e, workspaceId: WorkspaceId, query?: string, limit?: number) =>
      historyService.listSearchHistory(
        assertSafeId(workspaceId, 'workspaceId'),
        assertOptionalString(query, 'query', { allowEmpty: true, maxLen: 512 }),
        limit === undefined ? undefined : assertFiniteInt(limit, 'limit', 1, 500),
      ),
  )
  safeIpcHandle(IPC_CHANNELS.SEARCH_HISTORY_DELETE, (_e, workspaceId: WorkspaceId, entryId: string) =>
    historyService.deleteSearchEntry(assertSafeId(workspaceId, 'workspaceId'), assertSafeId(entryId, 'entryId')),
  )
  safeIpcHandle(IPC_CHANNELS.SEARCH_HISTORY_CLEAR, (_e, workspaceId: WorkspaceId) =>
    historyService.clearSearchHistory(assertSafeId(workspaceId, 'workspaceId')),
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
      const valid = validateOmniboxSuggestInput(input)
      const [history, searchHistory, multab] = await Promise.all([
        historyService.list(valid.workspaceId, '', 300),
        historyService.listSearchHistory(valid.workspaceId, '', 100),
        Promise.resolve(multabService.getState()),
      ])
      const openTabs = tabLifecycle.getTabs(valid.workspaceId)
      const ws = workspaceService.get(valid.workspaceId)
      const ses = ws ? session.fromPartition(ws.partition, { cache: true }) : null
      const fetchFn = ses ? (url: string, init?: RequestInit) => ses.fetch(url, init) : fetch

      return queryOmniboxSuggestions({
        query: valid.query,
        history,
        searchHistory,
        bookmarks: multab.items,
        openTabs,
        activeTabId: valid.activeTabId,
        searchEngineId: currentSettings.defaultSearchEngine,
        includeRemote: Boolean(valid.includeRemote),
        fetchFn,
      })
    },
  )
  safeIpcHandle(IPC_CHANNELS.OMNIBOX_POPUP_UPDATE, async (event, input: OmniboxPopupUpdateInput) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await windowManager.updateOmniboxPopup(winId, validateOmniboxPopupUpdateInput(input))
  })
  safeIpcHandle(IPC_CHANNELS.OMNIBOX_POPUP_GET_STATE, (event) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    return windowManager.getOmniboxPopupState(winId)
  })
  safeIpcHandle(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, async (event, action: OmniboxPopupAction) => {
    const winId = windowManager.resolveWindowIdFromSender(event.sender.id)
    await windowManager.handleOmniboxPopupAction(winId, validateOmniboxPopupAction(action))
  })
}

const isSmokeTestProcess = process.env.WB_SMOKE_TEST === '1'
if (!isSmokeTestProcess) {
  try {
    crashReporter.start({ uploadToServer: false })
  } catch {
    // Ignore if crashReporter is unsupported in this environment
  }
}
const hasSingleInstanceLock = isSmokeTestProcess ? true : app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  if (!isSmokeTestProcess) {
    app.on('second-instance', () => {
      activeWindowManager?.focusPrimaryWindow()
    })
  }

  app.whenReady().then(() => {
    void bootstrap()
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
