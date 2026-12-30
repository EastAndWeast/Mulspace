import { is } from '@electron-toolkit/utils'
import {
  buildSearchQueryUrl,
  DEFAULT_SEARCH_ENGINE_ID,
  getSearchEngineOption,
  IPC_CHANNELS,
  NEW_TAB_URL,
  type AppSettings,
  type BrowserWindowSnapshot,
  type CapturePageMode,
  type CapturePageResult,
  type MeetingCopilotState,
  type OmniboxPopupAction,
  type OmniboxPopupAnchor,
  type OmniboxPopupState,
  type OmniboxPopupUpdateInput,
  type PasswordEntrySummary,
  type PasswordFillResult,
  type PasswordSavePrompt,
  type RailToolsMenuAction,
  type SearchEngineId,
  type Tab,
  type TabId,
  type TabMeetingCommand,
  type TabPasswordAutofillList,
  type TabSnapshot,
  type TabZoomMode,
  type TranslatePageMode,
  type TranslatePageResult,
  type ViewportBounds,
  type WebNotificationPermissionState,
  type WindowId,
  type Workspace,
  type WorkspaceId,
} from '@wb/contracts'
import {
  assertSafeAiNavigationUrlAsync,
  isBlockedPrivateOrLocalHost,
  type AgentService,
} from '@wb/ai-runtime'
import type { ExtensionService, ISessionExtensionAdapter } from '@wb/extension-host'
import type { BrowserKernel } from '@wb/kernel'
import type { ISessionProxyApplier, ProxyService, SessionProxyConfig } from '@wb/proxy-engine'
import type { ITabViewAdapter, TabLifecycleManager } from '@wb/tab-lifecycle'
import { defaultThemeRegistry } from '@wb/themes'
import type { UpdateService } from '@wb/updater'
import type { WorkspaceService } from '@wb/workspace-core'
import type { MeetingCopilotService } from './meeting-copilot-service.js'
import {
  app,
  BaseWindow,
  Menu,
  WebContentsView,
  clipboard,
  dialog,
  nativeImage,
  screen,
  session,
  shell,
  type WebContents,
  type WebFrameMain,
} from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  computeEffectiveTabBounds,
  enterHtmlFullscreenState,
  leaveHtmlFullscreenState,
} from './fullscreen-utils.js'
import { stepZoomFactor } from './zoom-utils.js'
import {
  buildPrepareLongCaptureScript,
  buildScrollLongCaptureScript,
  computeStitchCrop,
  HIDE_FIXED_OVERLAYS_SCRIPT,
  LONG_CAPTURE_WORLD_ID,
  MAX_FULL_PAGE_CSS_HEIGHT,
  MAX_FULL_PAGE_FRAMES,
  RESTORE_LONG_CAPTURE_SCRIPT,
  stitchBitmapSlices,
  type BitmapSlice,
} from './capture-utils.js'
import {
  buildChromeContextMenuTemplate,
  buildPageContextMenuTemplate,
  buildReloadMenuTemplate,
  buildTabContextMenuTemplate,
} from './context-menu.js'
import { DownloadManager, isDangerousDownloadFile } from './download-manager.js'
import { buildLoadErrorHtml, buildTabCrashedHtml } from './error-page.js'
import type { HistoryService } from './history-service.js'
import { normalizeCredentialOrigin, PasswordVault } from './password-vault.js'
import {
  AUTO_ALLOWED_PERMISSIONS,
  isSecureNotificationOrigin,
  normalizePermissionOrigin,
  PERMISSION_LABELS,
  PROMPTABLE_PERMISSIONS,
  resolveNotificationPermissionState,
  WorkspacePermissionStore,
} from './permission-policy.js'
import { SessionCookieStore } from './session-cookie-store.js'
import {
  applyRequestUserAgentAndClientHints,
  precomputeClientHints,
  resolveEffectiveUserAgentForUrl,
  resolveWindowOpenDecision,
  type PrecomputedClientHints,
} from './user-agent.js'
import {
  formatExternalAppDisplayName,
  isAllowedExternalProtocolUrl,
  isSafeExtensionRelativePath,
  isSafeWebNavigationUrl,
  normalizeCertHost,
  normalizeNavigationInput,
  parseExternalProtocolUrl,
  sanitizeFaviconUrl,
  sanitizeTabTitle,
} from './url-security.js'
import {
  buildApplyTranslationsScript,
  EXTRACT_PAGE_TEXTS_SCRIPT,
  RESTORE_PAGE_TRANSLATIONS_SCRIPT,
  translateTexts,
} from './translate-service.js'
import { MAX_FAVICON_DATA_URL_BYTES, WorkspaceIconCache } from './workspace-icon-fetcher.js'
import {
  applyDisabledWebAuthnPermissionsPolicy,
  isWebAuthnPolicyTarget,
  shouldDisableWebAuthnForPlatform,
} from './webauthn-policy.js'
import type { FeatureModuleRegistry } from './module-registry.js'

interface ManagedWindow {
  id: WindowId
  baseWindow: BaseWindow
  chromeView: WebContentsView
  viewportBounds: ViewportBounds
  attachedTabId: TabId | null
  mountedTabIds: Set<TabId>
  lastBoundsByTab: Map<TabId, ViewportBounds>
  overlayOpen: boolean
  initialBoundsSynced: boolean
  omniboxView: WebContentsView | null
  omniboxOpen: boolean
  omniboxState: OmniboxPopupState | null
  omniboxAnchor: OmniboxPopupAnchor | null
  omniboxLoadPromise: Promise<void> | null
  htmlFullscreenTabId: TabId | null
  wasFullScreenBeforeHtmlFs: boolean
}

interface PendingPasswordPrompt {
  prompt: PasswordSavePrompt
  password: string
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
}

export { normalizeNavigationInput }

export class BrowserWindowManager
  implements ITabViewAdapter, ISessionProxyApplier, ISessionExtensionAdapter
{
  private readonly windows = new Map<WindowId, ManagedWindow>()
  private readonly chromeWebContentsToWindowId = new Map<number, WindowId>()
  private readonly managedPopupWindows = new Set<BaseWindow>()
  private static readonly MAX_MANAGED_POPUP_WINDOWS = 8
  private readonly tabViews = new Map<TabId, WebContentsView>()
  private readonly webContentsIdToTabId = new Map<number, TabId>()
  private readonly tabTranslateSeq = new Map<TabId, number>()
  private readonly deferredNewTabSpecs = new Map<TabId, { tab: Tab; workspace: Workspace }>()
  private readonly tabIdToWorkspaceId = new Map<TabId, WorkspaceId>()
  private readonly precomputedHintsByWorkspace = new Map<WorkspaceId, PrecomputedClientHints>()
  private readonly proxyAuthByPartition = new Map<
    string,
    { username: string; password: string; host?: string; port?: number }
  >()
  private readonly allowedInsecureCertByTab = new Map<
    TabId,
    { hostname: string; url: string; partition: string; webContentsId: number }
  >()
  private readonly observedBadCertByPartitionHost = new Map<
    string,
    { error: string; subject?: string; issuer?: string }
  >()
  private readonly bypassedBadCertPartitionHosts = new Set<string>()
  private readonly configuredSessionPartitions = new Set<string>()
  private readonly pendingCertErrors = new Map<
    TabId,
    { hostname: string; url: string; error: string; subject?: string; issuer?: string; token: string }
  >()
  private readonly pendingLoadUrls = new Map<TabId, string>()
  private readonly failedTabUrls = new Map<TabId, string>()
  private readonly tabNavSeq = new Map<TabId, number>()
  private readonly permissionStore = new WorkspacePermissionStore()
  private readonly pendingPermissionPrompts = new Map<string, Promise<WebNotificationPermissionState>>()
  private readonly pendingExternalProtocolPrompts = new Map<string, Promise<boolean>>()
  private readonly recentExternalProtocolRequests = new Map<string, number>()
  private readonly lastAppliedIsolation = new Map<WorkspaceId, string>()
  private readonly appliedProxySigByPartition = new Map<string, string>()
  private readonly lastSystemProxyReloadAtByPartition = new Map<string, number>()
  private readonly systemProxyExplicitPartitions = new Set<string>()
  private readonly blockedProxyReasonByPartition = new Map<string, string>()
  private readonly proxyBlockHookedPartitions = new Set<string>()
  private readonly aiBusyTabIds = new Set<TabId>()
  private readonly aiNavGuardUntilByTab = new Map<TabId, number>()
  private readonly zoomPercentByTab = new Map<TabId, number>()
  private readonly pendingProxyActionTokens = new Map<TabId, string>()
  private readonly workspaceIconCache = new WorkspaceIconCache()
  private readonly appliedUaByPartition = new Map<string, string>()
  private readonly pendingSnapshotWindows = new Set<WindowId>()
  private readonly deferredSnapshotTimers = new Map<WindowId, ReturnType<typeof setTimeout>>()
  private readonly restoredSessionWorkspaces = new Set<WorkspaceId>()
  private readonly restoreSessionPromises = new Map<WorkspaceId, Promise<void>>()
  private readonly sessionCookieSaveTimers = new Map<WorkspaceId, ReturnType<typeof setTimeout>>()
  private readonly pendingPasswordPrompts = new Map<string, PendingPasswordPrompt>()
  private clipboardClearTimer: ReturnType<typeof setTimeout> | null = null
  private lastCopiedPassword: string | null = null
  private isQuitting = false
  private chromeCspInstalled = false
  private onCrashLog?: (kind: string, detail: unknown) => void

  private cachedWorkspaces: Workspace[] | null = null
  private cachedThemes: ReturnType<typeof defaultThemeRegistry.list> | null = null
  private cachedExtensions: NonNullable<BrowserWindowSnapshot['extensions']> | null = null
  private cachedProxyStatus: BrowserWindowSnapshot['proxyStatus'] | null = null
  private cachedMcpHostStatus: BrowserWindowSnapshot['mcpHostStatus'] | null = null
  private cachedUpdateState: BrowserWindowSnapshot['updateState'] | null = null

  private windowSeq = 0
  private aiMessageSeq = 0
  private tabLifecycle!: TabLifecycleManager
  private proxyService?: ProxyService
  private extensionService?: ExtensionService
  private agentService?: AgentService
  private updateService?: UpdateService
  private moduleRegistry?: FeatureModuleRegistry
  private meetingCopilotService?: MeetingCopilotService
  private readonly auxiliaryTrustedChromeIds = new Set<number>()
  private readonly downloadManager: DownloadManager

  constructor(
    private readonly kernel: BrowserKernel,
    private readonly workspaceService: WorkspaceService,
    private readonly getSettings: () => AppSettings,
    private readonly sessionCookieStore: SessionCookieStore,
    private readonly passwordVault: PasswordVault,
    private readonly historyService?: HistoryService,
    private readonly permissionsFilePath?: string,
  ) {
    this.loadPersistedPermissions()
    this.downloadManager = new DownloadManager({
      getDownloadsDir: () => app.getPath('downloads'),
      onChange: (records) => {
        for (const win of this.windows.values()) {
          if (!win.chromeView.webContents.isDestroyed()) {
            win.chromeView.webContents.send(IPC_CHANNELS.DOWNLOAD_UPDATED, records)
          }
        }
      },
      openPath: (filePath) => shell.openPath(filePath),
      showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
      triggerRetryUrl: (workspaceId, url) => {
        if (!isSafeWebNavigationUrl(url)) return
        const win = this.getFocusedManagedWindow()
        const targetTabId = win?.attachedTabId
        const targetWsId = targetTabId ? this.tabIdToWorkspaceId.get(targetTabId) : undefined
        const view = targetTabId && targetWsId === workspaceId ? this.tabViews.get(targetTabId) : undefined
        if (view && !view.webContents.isDestroyed()) {
          view.webContents.downloadURL(url)
          return
        }
        for (const [tId, wsId] of this.tabIdToWorkspaceId.entries()) {
          if (wsId !== workspaceId) continue
          const v = this.tabViews.get(tId)
          if (v && !v.webContents.isDestroyed()) {
            v.webContents.downloadURL(url)
            return
          }
        }
      },
    })
  }

  getDownloadManager(): DownloadManager {
    return this.downloadManager
  }

  setCrashLogger(logger: (kind: string, detail: unknown) => void): void {
    this.onCrashLog = logger
  }

  private bumpTabNavSeq(tabId: TabId): number {
    const next = (this.tabNavSeq.get(tabId) ?? 0) + 1
    this.tabNavSeq.set(tabId, next)
    return next
  }

  private syncWebContentsUserAgentForUrl(
    wc: WebContents,
    workspaceId: WorkspaceId,
    targetUrl?: string,
  ): void {
    if (wc.isDestroyed()) return
    const ws = this.workspaceService.get(workspaceId)
    const baseUa = ws?.isolation.userAgent?.trim() || this.getDefaultUserAgent()
    const nextUa = resolveEffectiveUserAgentForUrl(baseUa, targetUrl)
    try {
      if (wc.getUserAgent() !== nextUa) {
        wc.setUserAgent(nextUa)
      }
    } catch {
      // Ignore transient WebContents UA update error
    }
  }

  private scheduleTabLoadUrl(
    tabId: TabId,
    wc: WebContents,
    targetUrl: string,
    options?: { stopFirst?: boolean },
  ): void {
    const seq = this.bumpTabNavSeq(tabId)
    setImmediate(() => {
      if (wc.isDestroyed()) return
      if (this.tabNavSeq.get(tabId) !== seq) return
      const wsId = this.tabIdToWorkspaceId.get(tabId)
      if (wsId) {
        this.syncWebContentsUserAgentForUrl(wc, wsId, targetUrl)
      }
      if (options?.stopFirst) {
        try {
          wc.stop()
        } catch {
          // Ignore stop errors if WebContents is transitioning
        }
      }
      void wc.loadURL(targetUrl).catch(() => undefined)
    })
  }

  async openDownloadWithPrompt(downloadId: string): Promise<string> {
    const record = this.downloadManager.list().find((d) => d.id === downloadId)
    if (!record?.savePath) return '文件不存在'
    if (isDangerousDownloadFile(record.savePath)) {
      const parentWin = this.getPrimaryBaseWindow()
      const msgOptions = {
        type: 'warning' as const,
        title: '打开可执行文件确认',
        message: `文件「${record.fileName}」属于可执行程序或脚本类型，运行不明来源的文件存在安全风险。`,
        detail: `保存路径：${record.savePath}`,
        buttons: ['取消', '仍要打开'],
        defaultId: 0,
        cancelId: 0,
      }
      const res =
        parentWin && !parentWin.isDestroyed()
          ? await dialog.showMessageBox(parentWin, msgOptions)
          : await dialog.showMessageBox(msgOptions)
      if (res.response !== 1) {
        return '已取消打开'
      }
    }
    return this.downloadManager.openFile(downloadId)
  }

  getPasswordVault(): PasswordVault {
    return this.passwordVault
  }

  markQuitting(): void {
    this.isQuitting = true
    for (const timer of this.sessionCookieSaveTimers.values()) {
      clearTimeout(timer)
    }
    this.sessionCookieSaveTimers.clear()
    for (const timer of this.deferredSnapshotTimers.values()) {
      clearTimeout(timer)
    }
    this.deferredSnapshotTimers.clear()
    if (this.clipboardClearTimer) {
      clearTimeout(this.clipboardClearTimer)
      this.clipboardClearTimer = null
    }
    this.lastCopiedPassword = null
  }

  private getClientHintsForWorkspace(workspaceId: WorkspaceId): PrecomputedClientHints {
    let cached = this.precomputedHintsByWorkspace.get(workspaceId)
    if (!cached) {
      const ws = this.workspaceService.get(workspaceId)
      const effectiveUa = ws?.isolation.userAgent?.trim() || this.getDefaultUserAgent()
      cached = precomputeClientHints(effectiveUa)
      this.precomputedHintsByWorkspace.set(workspaceId, cached)
    }
    return cached
  }

  async ensureSessionCookiesRestored(workspace: Workspace): Promise<void> {
    if (workspace.isolation.persistSessionCookies === false) {
      this.restoredSessionWorkspaces.add(workspace.id)
      return
    }
    if (this.restoredSessionWorkspaces.has(workspace.id)) return

    const inflight = this.restoreSessionPromises.get(workspace.id)
    if (inflight) {
      await inflight
      return
    }

    const task = (async () => {
      try {
        const ses = session.fromPartition(workspace.partition, { cache: true })
        this.ensureSessionPolicies(workspace.id, workspace.partition, ses)
        await this.sessionCookieStore.restoreToSession(workspace.id, ses)
        this.restoredSessionWorkspaces.add(workspace.id)
      } catch {
        this.restoredSessionWorkspaces.add(workspace.id)
      } finally {
        this.restoreSessionPromises.delete(workspace.id)
      }
    })()

    this.restoreSessionPromises.set(workspace.id, task)
    await task
  }

  private scheduleSessionCookieSave(workspaceId: WorkspaceId): void {
    if (this.isQuitting) return
    const ws = this.workspaceService.get(workspaceId)
    if (!ws || ws.isolation.persistSessionCookies === false) return

    const prev = this.sessionCookieSaveTimers.get(workspaceId)
    if (prev) clearTimeout(prev)

    const timer = setTimeout(() => {
      this.sessionCookieSaveTimers.delete(workspaceId)
      const latestWs = this.workspaceService.get(workspaceId)
      if (!latestWs || latestWs.isolation.persistSessionCookies === false) return
      const ses = session.fromPartition(latestWs.partition, { cache: true })
      void this.sessionCookieStore.captureFromSession(workspaceId, ses).catch(() => undefined)
    }, 3000)

    this.sessionCookieSaveTimers.set(workspaceId, timer)
  }

  async persistAndFlushWorkspace(workspaceId: WorkspaceId): Promise<void> {
    const timer = this.sessionCookieSaveTimers.get(workspaceId)
    if (timer) {
      clearTimeout(timer)
      this.sessionCookieSaveTimers.delete(workspaceId)
    }
    const ws = this.workspaceService.get(workspaceId)
    if (!ws) return

    const ses = session.fromPartition(ws.partition, { cache: true })
    await Promise.allSettled([
      ws.isolation.persistSessionCookies !== false
        ? this.sessionCookieStore.captureFromSession(workspaceId, ses)
        : Promise.resolve(0),
      ses.cookies.flushStore(),
      Promise.resolve(ses.flushStorageData()),
    ])
  }

  async flushAllActiveSessions(): Promise<void> {
    this.clearAllPendingPasswordPrompts()
    for (const timer of this.sessionCookieSaveTimers.values()) {
      clearTimeout(timer)
    }
    this.sessionCookieSaveTimers.clear()

    const workspaces = this.workspaceService.list()
    await Promise.allSettled(workspaces.map((ws) => this.persistAndFlushWorkspace(ws.id)))
  }

  attachServices(deps: {
    tabLifecycle: TabLifecycleManager
    proxyService: ProxyService
    extensionService: ExtensionService
    agentService: AgentService
    updateService: UpdateService
    moduleRegistry?: FeatureModuleRegistry
    meetingCopilotService?: MeetingCopilotService
  }): void {
    this.tabLifecycle = deps.tabLifecycle
    this.proxyService = deps.proxyService
    this.extensionService = deps.extensionService
    this.agentService = deps.agentService
    this.updateService = deps.updateService
    this.moduleRegistry = deps.moduleRegistry
    this.meetingCopilotService = deps.meetingCopilotService

    const broadcastAll = (immediate = true): void => {
      for (const winId of this.windows.keys()) {
        this.pushSnapshotToWindow(winId, immediate)
      }
    }

    this.kernel.events.on('workspace:created', () => {
      this.cachedWorkspaces = null
      broadcastAll(true)
    })
    this.kernel.events.on('workspace:reordered', () => {
      this.cachedWorkspaces = null
      broadcastAll(true)
    })
    this.kernel.events.on('workspace:updated', ({ workspace }) => {
      this.cachedWorkspaces = null
      this.precomputedHintsByWorkspace.delete(workspace.id)
      const ua = workspace.isolation.userAgent?.trim() || this.getDefaultUserAgent()
      const acceptLang = workspace.isolation.acceptLanguage?.trim() || undefined
      const uaSig = `${ua}|${acceptLang ?? ''}`
      const isolationSig = `${uaSig}|${workspace.isolation.webrtcPolicy}`
      if (this.lastAppliedIsolation.get(workspace.id) !== isolationSig) {
        this.lastAppliedIsolation.set(workspace.id, isolationSig)
        const ses = session.fromPartition(workspace.partition, { cache: true })
        if (this.appliedUaByPartition.get(workspace.partition) !== uaSig) {
          ses.setUserAgent(ua, acceptLang)
          this.appliedUaByPartition.set(workspace.partition, uaSig)
        }
        for (const [tabId, wsId] of this.tabIdToWorkspaceId.entries()) {
          if (wsId !== workspace.id) continue
          const view = this.tabViews.get(tabId)
          if (view && !view.webContents.isDestroyed()) {
            view.webContents.setUserAgent(
              resolveEffectiveUserAgentForUrl(ua, view.webContents.getURL()),
            )
            view.webContents.setWebRTCIPHandlingPolicy(workspace.isolation.webrtcPolicy)
          }
        }
      }
      if (workspace.isolation.persistSessionCookies === false) {
        const t = this.sessionCookieSaveTimers.get(workspace.id)
        if (t) {
          clearTimeout(t)
          this.sessionCookieSaveTimers.delete(workspace.id)
        }
        void this.sessionCookieStore.clearWorkspace(workspace.id)
      }
      broadcastAll(true)
    })
    this.kernel.events.on('workspace:deleted', ({ workspaceId, partition }) => {
      this.cachedWorkspaces = null
      this.precomputedHintsByWorkspace.delete(workspaceId)
      for (const [tId, wsId] of this.tabIdToWorkspaceId.entries()) {
        if (wsId === workspaceId) {
          this.allowedInsecureCertByTab.delete(tId)
        }
      }
      if (partition) {
        for (const k of this.observedBadCertByPartitionHost.keys()) {
          if (k.startsWith(`${partition}|`)) {
            this.observedBadCertByPartitionHost.delete(k)
          }
        }
        for (const k of this.bypassedBadCertPartitionHosts) {
          if (k.startsWith(`${partition}|`)) {
            this.bypassedBadCertPartitionHosts.delete(k)
          }
        }
        this.closePartitionConnections(partition)
      }
      this.permissionStore.clearWorkspace(workspaceId)
      this.persistPermissions()
      this.lastAppliedIsolation.delete(workspaceId)
      this.restoredSessionWorkspaces.delete(workspaceId)
      const cookieTimer = this.sessionCookieSaveTimers.get(workspaceId)
      if (cookieTimer) {
        clearTimeout(cookieTimer)
        this.sessionCookieSaveTimers.delete(workspaceId)
      }
      this.clearPendingPasswordPromptsForWorkspace(workspaceId)
      void this.sessionCookieStore.clearWorkspace(workspaceId)
      void this.passwordVault.clearWorkspace(workspaceId)
      void this.historyService?.clearWorkspace(workspaceId)

      const resolvedPartition = partition ?? `persist:ws-${workspaceId}`
      this.proxyAuthByPartition.delete(resolvedPartition)
      this.appliedProxySigByPartition.delete(resolvedPartition)
      this.appliedUaByPartition.delete(resolvedPartition)
      this.configuredSessionPartitions.delete(resolvedPartition)

      // Detach any window that was displaying a view from the deleted workspace
      for (const win of this.windows.values()) {
        if (win.attachedTabId && this.tabIdToWorkspaceId.get(win.attachedTabId) === workspaceId) {
          this.detachView(win.attachedTabId, win.id)
          const fallbackWsId = this.workspaceService.getActiveWorkspaceForWindow(win.id)
          void this.ensureActiveTabForWorkspace(fallbackWsId, win.id).then(() => {
            this.pushSnapshotToWindow(win.id)
          })
        }
      }

      // Clean session storage and disk Partition directory after view teardown settles
      const partDirName = resolvedPartition.replace(/^persist:/, '')
      if (partDirName) {
        const ses = session.fromPartition(resolvedPartition, { cache: true })
        setTimeout(() => {
          void Promise.allSettled([
            ses.closeAllConnections(),
            ses.clearStorageData(),
            ses.clearCache(),
            ses.clearAuthCache(),
          ]).then(() =>
            rm(join(app.getPath('userData'), 'Partitions', partDirName), {
              recursive: true,
              force: true,
            }).catch(() => undefined),
          )
        }, 150)
      }

      broadcastAll(true)
    })
    this.kernel.events.on('workspace:switched', ({ windowId }) => {
      this.pushSnapshotToWindow(windowId, true)
    })
    this.kernel.events.on('tab:created', () => broadcastAll(true))
    this.kernel.events.on('tab:updated', () => broadcastAll(false))
    this.kernel.events.on('tab:closed', () => broadcastAll(true))
    this.kernel.events.on('tab:reordered', () => broadcastAll(true))
    this.kernel.events.on('tab:lifecycle-changed', () => broadcastAll(true))
    this.kernel.events.on('settings:updated', () => {
      this.cachedMcpHostStatus = null
      broadcastAll(true)
    })
    this.kernel.events.on('proxy:updated', () => {
      this.cachedProxyStatus = null
      broadcastAll(true)
    })
    this.kernel.events.on('extensions:updated', () => {
      this.cachedExtensions = null
      broadcastAll(true)
    })
    this.kernel.events.on('themes:updated', () => {
      this.cachedThemes = null
      broadcastAll(true)
    })
    this.kernel.events.on('modules:updated', () => {
      broadcastAll(true)
    })
    this.kernel.events.on('update:state-changed', () => {
      this.cachedUpdateState = null
      broadcastAll(true)
    })
    this.kernel.events.on('ai:message', () => {
      this.aiMessageSeq++
      broadcastAll(true)
    })
    this.kernel.events.on('multab:updated', ({ state }) => {
      for (const win of this.windows.values()) {
        if (!win.chromeView.webContents.isDestroyed()) {
          win.chromeView.webContents.send(IPC_CHANNELS.MULTAB_UPDATED, state)
        }
      }
    })
    this.kernel.events.on('meeting:updated', ({ state }) => {
      for (const win of this.windows.values()) {
        if (!win.chromeView.webContents.isDestroyed()) {
          win.chromeView.webContents.send(IPC_CHANNELS.MEETING_STATE_UPDATED, state)
        }
      }
    })
  }

  getProxyAuthForPartition(
    partition: string,
  ): { username: string; password: string; host?: string; port?: number } | undefined {
    return this.proxyAuthByPartition.get(partition)
  }

  getWorkspaceIdForTab(tabId: TabId): WorkspaceId | undefined {
    return this.tabIdToWorkspaceId.get(tabId)
  }

  getTabWebContents(tabId: TabId): WebContents | undefined {
    return this.tabViews.get(tabId)?.webContents
  }

  isWorkspaceProxied(workspaceId: WorkspaceId): boolean {
    const ws = this.workspaceService.get(workspaceId)
    return ws?.proxy.mode === 'custom'
  }

  setTabAiBusyState(tabId: TabId, busy: boolean): void {
    if (busy) {
      this.aiBusyTabIds.add(tabId)
    } else {
      this.aiBusyTabIds.delete(tabId)
    }
  }

  markTabAiNavigation(tabId: TabId, durationMs = 15_000): void {
    this.aiNavGuardUntilByTab.set(tabId, Date.now() + durationMs)
  }

  private isTabAiGuarded(tabId: TabId): boolean {
    if (this.aiBusyTabIds.has(tabId)) return true
    const until = this.aiNavGuardUntilByTab.get(tabId)
    if (!until) return false
    if (Date.now() <= until) return true
    this.aiNavGuardUntilByTab.delete(tabId)
    return false
  }

  private getAiGuardedTarget(webContentsId: number): { tabId: TabId; workspaceId?: WorkspaceId } | null {
    const tabId = this.webContentsIdToTabId.get(webContentsId)
    if (!tabId || !this.isTabAiGuarded(tabId)) return null
    return { tabId, workspaceId: this.tabIdToWorkspaceId.get(tabId) }
  }

  private hasActiveCertBypassForPartitionHost(partition: string, hostname: string): boolean {
    for (const entry of this.allowedInsecureCertByTab.values()) {
      if (entry.partition === partition && entry.hostname === hostname) {
        return true
      }
    }
    return false
  }

  private closePartitionConnections(partition: string): void {
    try {
      const ses = session.fromPartition(partition, { cache: true })
      this.installCertificateVerifyProc(partition, ses)
      void ses.closeAllConnections().catch(() => undefined)
    } catch {
      // Ignore invalid/closed session during teardown
    }
  }

  private installCertificateVerifyProc(partition: string, ses: Electron.Session): void {
    ses.setCertificateVerifyProc((request, callback) => {
      try {
        const host = normalizeCertHost(request.hostname)
        if (host && request.verificationResult && request.verificationResult !== 'OK') {
          this.observedBadCertByPartitionHost.set(`${partition}|${host}`, {
            error: request.verificationResult,
            subject: request.certificate?.subjectName,
            issuer: request.certificate?.issuerName,
          })
        }
        if (host && this.hasActiveCertBypassForPartitionHost(partition, host)) {
          callback(0)
          return
        }
        callback(-3)
      } catch {
        callback(-3)
      }
    })
  }

  private ensurePartitionProxyBlockHook(partition: string, ses: Electron.Session): void {
    if (this.proxyBlockHookedPartitions.has(partition)) return
    this.proxyBlockHookedPartitions.add(partition)
    ses.webRequest.onBeforeRequest((details, callback) => {
      try {
        const u = details.url
        if (
          u.startsWith('data:') ||
          u.startsWith('about:') ||
          u.startsWith('chrome-extension:') ||
          u.startsWith('devtools:') ||
          u.startsWith('http://mulspace.internal/')
        ) {
          callback({})
          return
        }
        if (this.blockedProxyReasonByPartition.has(partition)) {
          callback({ cancel: true })
          return
        }
        if (/^https:\/\//i.test(u)) {
          try {
            const host = normalizeCertHost(u)
            const partHostKey = `${partition}|${host}`
            if (
              host &&
              (this.hasActiveCertBypassForPartitionHost(partition, host) ||
                this.bypassedBadCertPartitionHosts.has(partHostKey))
            ) {
              const wcId = typeof details.webContentsId === 'number' ? details.webContentsId : -1
              const reqTabId = wcId >= 0 ? this.webContentsIdToTabId.get(wcId) : undefined
              const tabBypass = reqTabId ? this.allowedInsecureCertByTab.get(reqTabId) : undefined
              const isApprovedWebContents =
                Boolean(tabBypass) &&
                tabBypass!.partition === partition &&
                tabBypass!.hostname === host &&
                tabBypass!.webContentsId === wcId
              if (!isApprovedWebContents) {
                if (details.resourceType === 'mainFrame' && reqTabId) {
                  const observed = this.observedBadCertByPartitionHost.get(partHostKey)
                  this.pendingCertErrors.set(reqTabId, {
                    hostname: host,
                    url: u,
                    error: observed?.error ?? 'ERR_CERT_AUTHORITY_INVALID',
                    subject: observed?.subject,
                    issuer: observed?.issuer,
                    token: randomUUID(),
                  })
                }
                callback({ cancel: true })
                return
              }
            }
          } catch {
            // Fall through to remaining checks
          }
        }
        if (typeof details.webContentsId === 'number') {
          const guarded = this.getAiGuardedTarget(details.webContentsId)
          if (guarded && /^https?:\/\//i.test(u)) {
            const allowUnresolvedWhenProxied = guarded.workspaceId
              ? this.isWorkspaceProxied(guarded.workspaceId)
              : false
            void assertSafeAiNavigationUrlAsync(u, { allowUnresolvedWhenProxied })
              .then(() => callback({}))
              .catch(() => callback({ cancel: true }))
            return
          }
        }
        callback({})
      } catch {
        callback({})
      }
    })
  }

  async applySessionProxy(workspace: Workspace, config: SessionProxyConfig): Promise<void> {
    const sig =
      config.mode === 'fixed_servers'
        ? `${config.mode}|${config.proxyRules ?? ''}|${config.proxyBypassRules ?? ''}|${config.auth?.username ?? ''}:${config.auth?.password ?? ''}`
        : config.mode === 'blocked'
          ? `${config.mode}|${config.blockReason ?? ''}`
          : config.mode

    const prevSig = this.appliedProxySigByPartition.get(workspace.partition)
    if (!prevSig && config.mode === 'system') {
      // Fresh Electron sessions default to system proxy; avoid redundant cache/connection tear-down at startup,
      // while forcing Chromium to pick up any OS/Clash system proxy state on Windows.
      this.appliedProxySigByPartition.set(workspace.partition, sig)
      void session
        .fromPartition(workspace.partition, { cache: true })
        .forceReloadProxyConfig()
        .catch(() => {})
      return
    }
    if (prevSig === sig) {
      return
    }
    this.appliedProxySigByPartition.set(workspace.partition, sig)

    const ses = session.fromPartition(workspace.partition, { cache: true })
    this.ensurePartitionProxyBlockHook(workspace.partition, ses)

    if (config.mode === 'blocked') {
      this.blockedProxyReasonByPartition.set(
        workspace.partition,
        config.blockReason || '当前工作区代理不可用，已阻断网络以防直连泄露',
      )
      this.proxyAuthByPartition.delete(workspace.partition)
      await ses.clearAuthCache()
      await ses.closeAllConnections()
      await ses.setProxy({
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:1',
        proxyBypassRules: '',
      })
      return
    }

    this.blockedProxyReasonByPartition.delete(workspace.partition)
    if (config.auth) {
      const hostPortMatch = config.proxyRules?.match(/([a-zA-Z0-9.-]+):(\d+)/)
      this.proxyAuthByPartition.set(workspace.partition, {
        ...config.auth,
        ...(hostPortMatch?.[1] ? { host: hostPortMatch[1].toLowerCase() } : {}),
        ...(hostPortMatch?.[2] ? { port: Number(hostPortMatch[2]) } : {}),
      })
    } else {
      this.proxyAuthByPartition.delete(workspace.partition)
    }

    await ses.clearAuthCache()
    await ses.closeAllConnections()

    if (config.mode === 'direct') {
      await ses.setProxy({ mode: 'direct' })
    } else if (config.mode === 'system') {
      await ses.setProxy({ mode: 'system' })
    } else {
      await ses.setProxy({
        mode: 'fixed_servers',
        proxyRules: config.proxyRules,
        proxyBypassRules: config.proxyBypassRules ?? 'localhost,127.0.0.1,::1',
      })
    }
  }

  async loadIntoSession(partition: string, dirPath: string): Promise<string | null> {
    const ses = session.fromPartition(partition, { cache: true })
    const ext = await ses.extensions.loadExtension(dirPath, { allowFileAccess: false })
    return ext.id
  }

  async removeFromSession(partition: string, runtimeExtensionId: string): Promise<void> {
    const ses = session.fromPartition(partition, { cache: true })
    ses.extensions.removeExtension(runtimeExtensionId)
  }

  async openExtensionPopup(workspaceId: WorkspaceId, extensionId: string): Promise<void> {
    const ws = this.workspaceService.get(workspaceId)
    const ext = this.extensionService?.list().find((e) => e.id === extensionId)
    const runtimeId = this.extensionService?.getRuntimeExtensionId(workspaceId, extensionId)
    if (!ws || !ext || !runtimeId || !ext.popupPath) {
      throw new Error('该扩展未在当前工作区启用或没有 Popup 页面')
    }
    if (!isSafeExtensionRelativePath(ext.popupPath)) {
      throw new Error('扩展 Popup 页面路径存在安全风险，已拒绝打开')
    }

    const ses = session.fromPartition(ws.partition, { cache: true })
    const popupWin = new BaseWindow({
      width: 400,
      height: 540,
      autoHideMenuBar: true,
      title: `${ext.name} — ${ws.name}`,
      resizable: true,
    })
    if (process.platform !== 'darwin') {
      popupWin.setMenuBarVisibility(false)
    }
    const popupView = new WebContentsView({
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    const extPrefix = `chrome-extension://${runtimeId}/`
    popupView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    popupView.webContents.on('will-navigate', (event, navUrl) => {
      if (!navUrl.startsWith(extPrefix)) {
        event.preventDefault()
      }
    })
    popupWin.contentView.addChildView(popupView)
    const syncSize = (): void => {
      if (popupWin.isDestroyed()) return
      const [w, h] = popupWin.getContentSize()
      popupView.setBounds({ x: 0, y: 0, width: w ?? 400, height: h ?? 540 })
    }
    popupWin.on('resize', syncSize)
    popupWin.on('closed', () => {
      popupWin.removeListener('resize', syncSize)
      if (!popupView.webContents.isDestroyed()) {
        popupView.webContents.close({ waitForBeforeUnload: false })
      }
    })
    syncSize()
    await popupView.webContents.loadURL(`${extPrefix}${ext.popupPath.replace(/^\/+/, '')}`)
  }

  private ensureChromeCspInstalled(): void {
    if (this.chromeCspInstalled) return
    this.chromeCspInstalled = true

    const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
    let devOrigin = ''
    if (devUrl) {
      try {
        devOrigin = new URL(devUrl).origin
      } catch {
        devOrigin = ''
      }
    }

    const cspValue = devOrigin
      ? `default-src 'self' ${devOrigin}; script-src 'self' 'unsafe-inline' ${devOrigin}; style-src 'self' 'unsafe-inline' ${devOrigin}; img-src 'self' ${devOrigin} data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' ${devOrigin} ws: wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"

    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const headers = { ...(details.responseHeaders ?? {}) }
      headers['Content-Security-Policy'] = [cspValue]
      callback({ responseHeaders: headers })
    })
  }

  async createBrowserWindow(
    targetWorkspaceId?: WorkspaceId,
    waitBeforeAttachTab?: Promise<void>,
    options?: { safeRecoveryMode?: boolean },
  ): Promise<WindowId> {
    this.ensureChromeCspInstalled()
    const windowId = `win_${++this.windowSeq}`
    const workspaceId = targetWorkspaceId ?? this.workspaceService.getDefaultWorkspaceId()

    const baseWindow = new BaseWindow({
      width: 1380,
      height: 880,
      minWidth: 940,
      minHeight: 620,
      show: false,
      autoHideMenuBar: true,
      title: 'Mulspace',
    })
    if (process.platform !== 'darwin') {
      baseWindow.setMenuBarVisibility(false)
    }

    const chromeView = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })

    chromeView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    chromeView.webContents.on('will-navigate', (event, navUrl) => {
      const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
      if (devUrl) {
        try {
          if (new URL(navUrl).origin === new URL(devUrl).origin) return
        } catch {
          // Block malformed URL
        }
      } else if (navUrl.startsWith('file://')) {
        return
      }
      event.preventDefault()
    })

    baseWindow.contentView.addChildView(chromeView)
    const [initW, initH] = baseWindow.getContentSize()
    const managed: ManagedWindow = {
      id: windowId,
      baseWindow,
      chromeView,
      viewportBounds: {
        x: 64,
        y: 88,
        width: Math.max(300, (initW ?? 1380) - 64),
        height: Math.max(200, (initH ?? 880) - 116),
      },
      attachedTabId: null,
      mountedTabIds: new Set<TabId>(),
      lastBoundsByTab: new Map<TabId, ViewportBounds>(),
      overlayOpen: false,
      initialBoundsSynced: false,
      omniboxView: null,
      omniboxOpen: false,
      omniboxState: null,
      omniboxAnchor: null,
      omniboxLoadPromise: null,
      htmlFullscreenTabId: null,
      wasFullScreenBeforeHtmlFs: false,
    }

    this.windows.set(windowId, managed)
    this.chromeWebContentsToWindowId.set(chromeView.webContents.id, windowId)

    let chromeCrashCount = 0
    let chromeCrashWindowStart = 0
    chromeView.webContents.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return
      this.onCrashLog?.('chrome-render-process-gone', {
        windowId,
        reason: details.reason,
        exitCode: details.exitCode,
      })
      if (baseWindow.isDestroyed() || chromeView.webContents.isDestroyed()) return
      const now = Date.now()
      if (now - chromeCrashWindowStart > 30_000) {
        chromeCrashWindowStart = now
        chromeCrashCount = 0
      }
      if (chromeCrashCount >= 2) return
      chromeCrashCount += 1
      setTimeout(() => {
        if (baseWindow.isDestroyed() || chromeView.webContents.isDestroyed()) return
        chromeView.webContents.once('did-finish-load', () => {
          if (!baseWindow.isDestroyed()) {
            this.pushSnapshotToWindow(windowId, true)
          }
        })
        const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
        const loadTask = devUrl
          ? chromeView.webContents.loadURL(devUrl)
          : chromeView.webContents.loadFile(join(__dirname, '../renderer/index.html'))
        void loadTask.catch(() => undefined)
      }, 250)
    })

    chromeView.webContents.on('context-menu', (_event, params) => {
      const items = buildChromeContextMenuTemplate(
        {
          isEditable: params.isEditable,
          selectionText: params.selectionText,
          editFlags: params.editFlags,
        },
        {
          undo: () => chromeView.webContents.undo(),
          redo: () => chromeView.webContents.redo(),
          cut: () => chromeView.webContents.cut(),
          copy: () => chromeView.webContents.copy(),
          paste: () => chromeView.webContents.paste(),
          selectAll: () => chromeView.webContents.selectAll(),
        },
      )
      if (items.length > 0 && !baseWindow.isDestroyed()) {
        Menu.buildFromTemplate(items).popup({ window: baseWindow })
      }
    })

    chromeView.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      if (input.key === 'Escape' && managed.htmlFullscreenTabId) {
        event.preventDefault()
        this.handleLeaveHtmlFullScreen(managed.htmlFullscreenTabId, { exitDomFullscreen: true })
        return
      }
      if (managed.overlayOpen) return
      if (input.key === 'F5') {
        event.preventDefault()
        this.reloadFocusedTab(Boolean(input.control || input.shift || input.meta))
      } else if (input.key === 'F12') {
        event.preventDefault()
        this.openDevToolsFocusedTab()
      }
    })

    const syncChromeSize = (): void => {
      if (baseWindow.isDestroyed()) return
      const [w, h] = baseWindow.getContentSize()
      chromeView.setBounds({ x: 0, y: 0, width: w ?? 1380, height: h ?? 880 })
      if (managed.htmlFullscreenTabId) {
        this.syncHtmlFullscreenBounds(managed)
      }
      if (managed.omniboxOpen) {
        this.hideOmniboxPopup(windowId, true)
      }
    }

    baseWindow.on('resize', syncChromeSize)
    baseWindow.on('enter-full-screen', syncChromeSize)
    baseWindow.on('leave-full-screen', () => {
      if (managed.htmlFullscreenTabId) {
        this.handleLeaveHtmlFullScreen(managed.htmlFullscreenTabId, {
          skipWindowRestore: true,
          exitDomFullscreen: true,
        })
      }
      syncChromeSize()
    })
    baseWindow.on('blur', () => {
      if (managed.omniboxOpen) {
        this.hideOmniboxPopup(windowId, true)
      }
    })
    baseWindow.on('focus', () => {
      if (!managed.attachedTabId || managed.overlayOpen) return
      const view = this.tabViews.get(managed.attachedTabId)
      if (view && !view.webContents.isDestroyed()) {
        this.revealActiveView(managed.attachedTabId, view)
        view.webContents.setBackgroundThrottling(false)
        view.webContents.invalidate()
      }
    })
    let keepViewsAliveOnClose = false
    baseWindow.on('close', () => {
      const wsId = this.workspaceService.getActiveWorkspaceForWindow(windowId)
      void this.persistAndFlushWorkspace(wsId)
      keepViewsAliveOnClose =
        !this.isQuitting && (this.windows.size > 1 || process.platform === 'darwin')
      if (keepViewsAliveOnClose) {
        for (const mountedTabId of [...managed.mountedTabIds]) {
          const v = this.tabViews.get(mountedTabId)
          if (v) {
            v.setVisible(false)
            try {
              baseWindow.contentView.removeChildView(v)
            } catch {
              // Ignore
            }
          }
        }
        managed.mountedTabIds.clear()
      }
    })
    baseWindow.on('closed', () => {
      const attachedTabId = managed.attachedTabId
      const attachedTabWsId = attachedTabId ? this.tabIdToWorkspaceId.get(attachedTabId) : undefined
      for (const mountedTabId of [...managed.mountedTabIds]) {
        const v = this.tabViews.get(mountedTabId)
        if (v) {
          try {
            baseWindow.contentView.removeChildView(v)
          } catch {
            // Ignore
          }
        }
      }
      managed.mountedTabIds.clear()
      managed.lastBoundsByTab.clear()
      this.pendingSnapshotWindows.delete(windowId)
      const deferred = this.deferredSnapshotTimers.get(windowId)
      if (deferred) {
        clearTimeout(deferred)
        this.deferredSnapshotTimers.delete(windowId)
      }
      this.chromeWebContentsToWindowId.delete(chromeView.webContents.id)
      if (managed.omniboxView) {
        const omniView = managed.omniboxView
        managed.omniboxView = null
        managed.omniboxOpen = false
        managed.omniboxState = null
        managed.omniboxAnchor = null
        managed.omniboxLoadPromise = null
        try {
          baseWindow.contentView.removeChildView(omniView)
        } catch {
          // Ignore
        }
        if (!omniView.webContents.isDestroyed()) {
          this.chromeWebContentsToWindowId.delete(omniView.webContents.id)
          omniView.webContents.close({ waitForBeforeUnload: false })
        }
      }
      this.windows.delete(windowId)
      this.workspaceService.unbindWindow(windowId)

      if (!chromeView.webContents.isDestroyed()) {
        chromeView.webContents.close({ waitForBeforeUnload: false })
      }
      if (attachedTabId && !this.isTabAttachedElsewhere(attachedTabId, windowId)) {
        if (keepViewsAliveOnClose && attachedTabWsId) {
          void this.tabLifecycle.freezeWorkspaceViews(attachedTabWsId, windowId)
        } else if (attachedTabWsId) {
          void this.tabLifecycle.discardTab(attachedTabWsId, attachedTabId, true)
        } else {
          this.destroyView(attachedTabId)
        }
      }
    })

    syncChromeSize()
    await this.workspaceService.bindWindowToWorkspace(windowId, workspaceId)

    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
      await chromeView.webContents.loadURL(process.env['ELECTRON_RENDERER_URL'])
    } else {
      await chromeView.webContents.loadFile(join(__dirname, '../renderer/index.html'))
    }

    if (waitBeforeAttachTab) {
      await waitBeforeAttachTab
      this.cachedProxyStatus = null
      this.cachedExtensions = null
      this.cachedMcpHostStatus = null
    }

    // Show BaseWindow before creating/attaching workspace WebContentsView so macOS attaches an active, unthrottled surface
    baseWindow.show()
    await this.ensureActiveTabForWorkspace(
      workspaceId,
      windowId,
      Boolean(options?.safeRecoveryMode),
    )

    this.pushSnapshotToWindow(windowId, true)
    setTimeout(() => {
      if (!baseWindow.isDestroyed()) {
        this.ensureOmniboxView(managed)
      }
    }, 80)
    return windowId
  }

  getWindowCount(): number {
    return this.windows.size
  }

  getPrimaryWindowId(): WindowId | undefined {
    return this.getFocusedManagedWindow()?.id ?? this.windows.keys().next().value
  }

  getPrimaryBaseWindow(): BaseWindow | undefined {
    return this.windows.values().next().value?.baseWindow
  }

  getBaseWindowForSender(webContentsId: number): BaseWindow | undefined {
    const winId = this.chromeWebContentsToWindowId.get(webContentsId)
    if (winId) {
      return this.windows.get(winId)?.baseWindow
    }
    return this.getPrimaryBaseWindow()
  }

  /** Restores, shows, and focuses the primary window when a second instance launches. */
  focusPrimaryWindow(): void {
    const win = this.getPrimaryBaseWindow()
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) {
      win.restore()
    }
    win.show()
    win.focus()
  }

  registerAuxiliaryChromeWebContents(webContentsId: number): void {
    this.auxiliaryTrustedChromeIds.add(webContentsId)
  }

  unregisterAuxiliaryChromeWebContents(webContentsId: number): void {
    this.auxiliaryTrustedChromeIds.delete(webContentsId)
  }

  isTrustedChromeSender(sender: WebContents, senderFrame: WebFrameMain | null): boolean {
    if (sender.isDestroyed()) return false
    if (
      !this.chromeWebContentsToWindowId.has(sender.id) &&
      !this.auxiliaryTrustedChromeIds.has(sender.id)
    ) {
      return false
    }
    if (!senderFrame || senderFrame !== sender.mainFrame) return false

    const frameUrl = senderFrame.url || sender.getURL()
    const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
    if (devUrl) {
      try {
        return new URL(frameUrl).origin === new URL(devUrl).origin
      } catch {
        return false
      }
    }
    return frameUrl.startsWith('file://')
  }

  resolveWindowIdFromSender(webContentsId: number): WindowId {
    const winId = this.chromeWebContentsToWindowId.get(webContentsId)
    if (!winId) {
      throw new Error('Unauthorized IPC sender')
    }
    return winId
  }

  async switchWorkspace(windowId: WindowId, workspaceId: WorkspaceId): Promise<void> {
    if (this.windows.get(windowId)?.omniboxOpen) {
      this.hideOmniboxPopup(windowId, true)
    }
    const currentWsId = this.workspaceService.getActiveWorkspaceForWindow(windowId)
    if (currentWsId === workspaceId) return

    await this.workspaceService.bindWindowToWorkspace(windowId, workspaceId)
    await this.ensureActiveTabForWorkspace(workspaceId, windowId)
    await this.tabLifecycle.freezeWorkspaceViews(currentWsId, windowId)
    this.pushSnapshotToWindow(windowId)
  }

  setViewportBounds(windowId: WindowId, bounds: ViewportBounds): void {
    const win = this.windows.get(windowId)
    if (!win) return

    win.viewportBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(100, Math.round(bounds.width)),
      height: Math.max(100, Math.round(bounds.height)),
    }

    if (win.attachedTabId && !win.overlayOpen) {
      const view = this.tabViews.get(win.attachedTabId)
      if (view) {
        const effective = this.getEffectiveTabBounds(win, win.attachedTabId)
        view.setBounds(effective)
        win.lastBoundsByTab.set(win.attachedTabId, { ...effective })
        if (!win.initialBoundsSynced) {
          win.initialBoundsSynced = true
          this.revealActiveView(win.attachedTabId, view)
          view.webContents.setBackgroundThrottling(false)
          view.webContents.invalidate()
        }
      }
    }
  }

  setOverlayOpen(windowId: WindowId, open: boolean): void {
    const win = this.windows.get(windowId)
    if (!win || win.overlayOpen === open) return
    win.overlayOpen = open
    if (open && win.htmlFullscreenTabId) {
      this.handleLeaveHtmlFullScreen(win.htmlFullscreenTabId, { exitDomFullscreen: true })
    }
    if (open && win.omniboxOpen) {
      this.hideOmniboxPopup(windowId, true)
    }

    if (!win.attachedTabId) return
    const view = this.tabViews.get(win.attachedTabId)
    if (!view) return

    if (open) {
      view.setVisible(false)
    } else {
      const changed = this.mountViewInWindow(win, win.attachedTabId, view)
      this.revealActiveView(win.attachedTabId, view)
      view.webContents.setBackgroundThrottling(false)
      if (changed) {
        view.webContents.invalidate()
      }
      void this.flushPendingTabLoad(win.attachedTabId, view)
    }
  }

  getSnapshot(windowId: WindowId): BrowserWindowSnapshot {
    const win = this.windows.get(windowId)
    const activeWorkspaceId = this.workspaceService.getActiveWorkspaceForWindow(windowId)

    this.cachedWorkspaces ??= this.workspaceService.list()
    this.cachedThemes ??= defaultThemeRegistry.list()
    this.cachedExtensions ??= this.extensionService?.list() ?? []
    this.cachedProxyStatus ??= this.proxyService?.getStatus() ?? {
      coreKind: 'mihomo',
      binaryFound: false,
      binaryPath: null,
      running: false,
      controllerUrl: null,
      workspaceStatuses: {},
    }
    this.cachedMcpHostStatus ??= this.agentService?.getMcpHostStatus() ?? {
      running: false,
      endpointUrl: null,
      config: this.getSettings().mcpHost,
      clientSnippet: '{}',
    }
    this.cachedUpdateState ??= this.updateService?.getState() ?? {
      status: 'idle',
      currentVersion: '0.1.0',
      latestVersion: null,
      repoSlug: 'EastAndWeast/Mulspace',
    }

    const activeWorkspaceIdsAcrossWindows = new Set<WorkspaceId>([activeWorkspaceId])
    for (const otherWin of this.windows.values()) {
      activeWorkspaceIdsAcrossWindows.add(this.workspaceService.getActiveWorkspaceForWindow(otherWin.id))
    }

    const rawTabsByWorkspace = this.tabLifecycle.getAllTabsByWorkspace()
    const snapshotTabsByWorkspace: Record<WorkspaceId, Tab[]> = {}
    for (const [wsId, tabs] of Object.entries(rawTabsByWorkspace)) {
      if (activeWorkspaceIdsAcrossWindows.has(wsId)) {
        snapshotTabsByWorkspace[wsId] = tabs
      } else {
        snapshotTabsByWorkspace[wsId] = tabs.map((t) =>
          t.faviconUrl || t.snapshot?.faviconUrl
            ? {
                ...t,
                faviconUrl: undefined,
                ...(t.snapshot ? { snapshot: { ...t.snapshot, faviconUrl: undefined } } : {}),
              }
            : t,
        )
      }
    }

    const insecureCertByTab: Record<TabId, string> = {}
    for (const [tId, info] of this.allowedInsecureCertByTab.entries()) {
      insecureCertByTab[tId] = info.hostname
    }

    const zoomPercentByTab: Record<TabId, number> = {}
    for (const [tId, pct] of this.zoomPercentByTab.entries()) {
      zoomPercentByTab[tId] = pct
    }

    const rawSettings = this.getSettings()
    const maskedSettings: AppSettings = {
      ...rawSettings,
      mcpHost: {
        ...rawSettings.mcpHost,
        authToken: rawSettings.mcpHost.authToken ? '••••••••' : '',
      },
      llmProviders: rawSettings.llmProviders.map((p) => ({
        ...p,
        ...(p.apiKey ? { apiKey: '••••••••' } : {}),
      })),
    }

    const rawMcpStatus = this.cachedMcpHostStatus
    const redactedMcpStatus: BrowserWindowSnapshot['mcpHostStatus'] = {
      ...rawMcpStatus,
      config: {
        ...rawMcpStatus.config,
        authToken: rawMcpStatus.config.authToken ? '••••••••' : '',
      },
      clientSnippet: '(授权令牌已从广播快照隐藏，请在「AI Hub -> MCP」面板查看)',
      clientSnippets: undefined,
      ...(rawMcpStatus.tunnel
        ? {
            tunnel: {
              ...rawMcpStatus.tunnel,
              pairingPin: null,
            },
          }
        : {}),
    }

    return {
      windowId,
      activeWorkspaceId,
      activeTabId: win?.attachedTabId ?? this.tabLifecycle.getActiveTabId(activeWorkspaceId),
      workspaces: this.cachedWorkspaces,
      tabsByWorkspace: snapshotTabsByWorkspace,
      settings: maskedSettings,
      themes: this.cachedThemes,
      memorySummary: this.tabLifecycle.getMemorySummary(),
      proxyStatus: this.cachedProxyStatus,
      // Loaded on demand in ProxyManagerDialog via IPC_CHANNELS.PROXY_GET_DATA to avoid bloating frequent snapshots
      proxySubscriptions: [],
      proxyNodes: [],
      extensions: this.cachedExtensions,
      mcpHostStatus: redactedMcpStatus,
      updateState: this.cachedUpdateState,
      aiMessageSeq: this.aiMessageSeq,
      ...(this.moduleRegistry ? { modules: this.moduleRegistry.getState() } : {}),
      ...(Object.keys(insecureCertByTab).length > 0 ? { insecureCertByTab } : {}),
      ...(Object.keys(zoomPercentByTab).length > 0 ? { zoomPercentByTab } : {}),
    }
  }

  pushSnapshotToWindow(windowId: WindowId, immediate = true): void {
    if (!immediate) {
      if (this.pendingSnapshotWindows.has(windowId) || this.deferredSnapshotTimers.has(windowId)) {
        return
      }
      const timer = setTimeout(() => {
        this.deferredSnapshotTimers.delete(windowId)
        this.pushSnapshotToWindow(windowId, true)
      }, 50)
      this.deferredSnapshotTimers.set(windowId, timer)
      return
    }

    const deferred = this.deferredSnapshotTimers.get(windowId)
    if (deferred) {
      clearTimeout(deferred)
      this.deferredSnapshotTimers.delete(windowId)
    }

    if (this.pendingSnapshotWindows.has(windowId)) return
    this.pendingSnapshotWindows.add(windowId)
    queueMicrotask(() => {
      this.pendingSnapshotWindows.delete(windowId)
      const win = this.windows.get(windowId)
      if (!win || win.chromeView.webContents.isDestroyed()) return
      win.chromeView.webContents.send(IPC_CHANNELS.STATE_UPDATED, this.getSnapshot(windowId))
    })
  }

  // ---- ITabViewAdapter Implementation ----

  private getDefaultUserAgent(): string {
    return app.userAgentFallback
  }

  async createView(tab: Tab, workspace: Workspace): Promise<void> {
    if (this.tabViews.has(tab.id)) return

    const targetUrl = tab.snapshot?.url ?? tab.url
    const normalizedUrl = normalizeNavigationInput(targetUrl, this.getSettings().defaultSearchEngine)
    if (normalizedUrl === NEW_TAB_URL) {
      // Defer creating an actual Chromium WebContentsView until the tab navigates off Multab New Tab
      this.deferredNewTabSpecs.set(tab.id, { tab, workspace })
      this.tabIdToWorkspaceId.set(tab.id, workspace.id)
      return
    }

    await this.ensureSessionCookiesRestored(workspace)
    this.materializeTabView(tab, workspace, normalizedUrl)
  }

  private materializeTabView(tab: Tab, workspace: Workspace, initialUrl: string): WebContentsView {
    const ses = session.fromPartition(workspace.partition, { cache: true })
    this.ensureSessionPolicies(workspace.id, workspace.partition, ses)
    const effectiveUa = workspace.isolation.userAgent?.trim() || this.getDefaultUserAgent()
    const acceptLang = workspace.isolation.acceptLanguage?.trim() || undefined
    const uaSig = `${effectiveUa}|${acceptLang ?? ''}`
    if (this.appliedUaByPartition.get(workspace.partition) !== uaSig) {
      ses.setUserAgent(effectiveUa, acceptLang)
      this.appliedUaByPartition.set(workspace.partition, uaSig)
    }

    const view = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, '../preload/tab.cjs'),
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    })

    view.webContents.setWebRTCIPHandlingPolicy(workspace.isolation.webrtcPolicy)
    view.webContents.setAudioMuted(Boolean(tab.muted))
    view.webContents.setUserAgent(resolveEffectiveUserAgentForUrl(effectiveUa, initialUrl))

    this.tabViews.set(tab.id, view)
    this.webContentsIdToTabId.set(view.webContents.id, tab.id)
    this.tabIdToWorkspaceId.set(tab.id, workspace.id)
    this.wireWebContentsEvents(tab.id, workspace.id, view)
    this.pendingLoadUrls.set(tab.id, initialUrl)
    return view
  }

  private mountViewInWindow(win: ManagedWindow, tabId: TabId, view: WebContentsView): boolean {
    let changed = false
    for (const [otherWinId, otherWin] of this.windows.entries()) {
      if (otherWinId !== win.id && otherWin.mountedTabIds.has(tabId)) {
        try {
          otherWin.baseWindow.contentView.removeChildView(view)
        } catch {
          // Ignore
        }
        otherWin.mountedTabIds.delete(tabId)
        otherWin.lastBoundsByTab.delete(tabId)
        if (otherWin.attachedTabId === tabId) {
          otherWin.attachedTabId = null
        }
      }
    }
    if (!win.mountedTabIds.has(tabId)) {
      win.baseWindow.contentView.addChildView(view)
      win.mountedTabIds.add(tabId)
      if (win.omniboxView) {
        win.baseWindow.contentView.addChildView(win.omniboxView)
      }
      changed = true
    }
    const prevBounds = win.lastBoundsByTab.get(tabId)
    const cur = this.getEffectiveTabBounds(win, tabId)
    if (
      !prevBounds ||
      prevBounds.x !== cur.x ||
      prevBounds.y !== cur.y ||
      prevBounds.width !== cur.width ||
      prevBounds.height !== cur.height
    ) {
      view.setBounds(cur)
      win.lastBoundsByTab.set(tabId, { ...cur })
      changed = true
    }
    return changed
  }

  private getEffectiveTabBounds(win: ManagedWindow, tabId: TabId): ViewportBounds {
    const contentSize = win.baseWindow.isDestroyed()
      ? ([win.viewportBounds.width, win.viewportBounds.height] as [number, number])
      : (win.baseWindow.getContentSize() as [number, number])
    return computeEffectiveTabBounds(win, tabId, win.viewportBounds, contentSize)
  }

  private syncHtmlFullscreenBounds(win: ManagedWindow): void {
    const fsTabId = win.htmlFullscreenTabId
    if (!fsTabId || win.baseWindow.isDestroyed()) return
    const view = this.tabViews.get(fsTabId)
    if (!view || view.webContents.isDestroyed()) return
    const fullBounds = this.getEffectiveTabBounds(win, fsTabId)
    view.setBounds(fullBounds)
    win.lastBoundsByTab.set(fsTabId, { ...fullBounds })
    view.setVisible(true)
  }

  private handleEnterHtmlFullScreen(tabId: TabId): void {
    const win = [...this.windows.values()].find(
      (w) => !w.baseWindow.isDestroyed() && (w.attachedTabId === tabId || w.mountedTabIds.has(tabId)),
    )
    const view = this.tabViews.get(tabId)
    if (!win || !view || view.webContents.isDestroyed()) return

    if (win.omniboxOpen) {
      this.hideOmniboxPopup(win.id, true)
    }

    const { next, shouldEnterWindowFullScreen } = enterHtmlFullscreenState(
      win,
      tabId,
      win.baseWindow.isFullScreen(),
    )
    win.htmlFullscreenTabId = next.htmlFullscreenTabId
    win.wasFullScreenBeforeHtmlFs = next.wasFullScreenBeforeHtmlFs

    win.chromeView.setVisible(false)
    this.mountViewInWindow(win, tabId, view)

    if (shouldEnterWindowFullScreen) {
      win.baseWindow.setFullScreen(true)
    }

    this.syncHtmlFullscreenBounds(win)
    view.webContents.focus()
    view.webContents.invalidate()
  }

  private handleLeaveHtmlFullScreen(
    tabId: TabId,
    opts?: { skipWindowRestore?: boolean; exitDomFullscreen?: boolean },
  ): void {
    const win = [...this.windows.values()].find(
      (w) => !w.baseWindow.isDestroyed() && w.htmlFullscreenTabId === tabId,
    )
    if (!win) return

    const { changed, next, shouldExitWindowFullScreen } = leaveHtmlFullscreenState(
      win,
      tabId,
      opts?.skipWindowRestore,
    )
    if (!changed) return

    win.htmlFullscreenTabId = next.htmlFullscreenTabId
    win.wasFullScreenBeforeHtmlFs = next.wasFullScreenBeforeHtmlFs

    const view = this.tabViews.get(tabId)
    if (opts?.exitDomFullscreen && view && !view.webContents.isDestroyed()) {
      void view.webContents
        .executeJavaScript('if (document.fullscreenElement) document.exitFullscreen().catch(() => {})')
        .catch(() => undefined)
    }

    if (!win.chromeView.webContents.isDestroyed()) {
      const [w, h] = win.baseWindow.getContentSize()
      win.chromeView.setBounds({ x: 0, y: 0, width: w ?? 1380, height: h ?? 880 })
      win.chromeView.setVisible(true)
    }

    if (view && !view.webContents.isDestroyed() && win.attachedTabId === tabId && !win.overlayOpen) {
      view.setBounds(win.viewportBounds)
      win.lastBoundsByTab.set(tabId, { ...win.viewportBounds })
      this.revealActiveView(tabId, view)
      view.webContents.invalidate()
    }

    if (shouldExitWindowFullScreen && win.baseWindow.isFullScreen()) {
      win.baseWindow.setFullScreen(false)
    }
  }

  private shouldShowTabView(tabId: TabId, view: WebContentsView): boolean {
    if (this.pendingLoadUrls.has(tabId)) {
      return this.pendingLoadUrls.get(tabId) !== NEW_TAB_URL
    }
    const wcUrl = view.webContents.getURL()
    if (wcUrl) {
      return wcUrl !== NEW_TAB_URL
    }
    const workspaceId = this.tabIdToWorkspaceId.get(tabId)
    const tab = workspaceId ? this.tabLifecycle.getTab(workspaceId, tabId) : undefined
    return Boolean(tab?.url && tab.url !== NEW_TAB_URL)
  }

  private revealActiveView(tabId: TabId, view: WebContentsView): void {
    view.setVisible(this.shouldShowTabView(tabId, view))
  }

  private isViewMountedInAnyWindow(tabId: TabId): boolean {
    for (const win of this.windows.values()) {
      if (!win.baseWindow.isDestroyed() && win.mountedTabIds.has(tabId)) {
        return true
      }
    }
    return false
  }

  private async flushPendingTabLoad(tabId: TabId, view: WebContentsView): Promise<void> {
    const pendingUrl = this.pendingLoadUrls.get(tabId)
    if (!pendingUrl || !this.isViewMountedInAnyWindow(tabId) || view.webContents.isDestroyed()) {
      return
    }
    this.pendingLoadUrls.delete(tabId)
    const wsId = this.tabIdToWorkspaceId.get(tabId)
    const ws = wsId ? this.workspaceService.get(wsId) : undefined
    if (ws && !this.restoredSessionWorkspaces.has(ws.id)) {
      await this.ensureSessionCookiesRestored(ws)
    }
    if (view.webContents.isDestroyed()) return
    const blockReason = ws ? this.getWorkspaceProxyBlockReason(ws.id) : null
    if (blockReason && wsId && /^https?:\/\//i.test(pendingUrl)) {
      this.renderProxyBlockedErrorPage(wsId, tabId, view.webContents, pendingUrl, blockReason)
      return
    }
    this.scheduleTabLoadUrl(tabId, view.webContents, pendingUrl)
  }

  async attachView(tabId: TabId, windowId: WindowId): Promise<void> {
    const win = this.windows.get(windowId)
    if (!win) return

    if (win.htmlFullscreenTabId && win.htmlFullscreenTabId !== tabId) {
      this.handleLeaveHtmlFullScreen(win.htmlFullscreenTabId, { exitDomFullscreen: true })
    }

    const view = this.tabViews.get(tabId)
    const prevTabId = win.attachedTabId
    if (!view) {
      win.attachedTabId = tabId
      if (prevTabId && prevTabId !== tabId) {
        const oldView = this.tabViews.get(prevTabId)
        if (oldView) {
          oldView.setVisible(false)
          if (!oldView.webContents.isDestroyed()) {
            oldView.webContents.setBackgroundThrottling(true)
          }
        }
      }
      return
    }

    win.attachedTabId = tabId
    if (!win.overlayOpen) {
      const changed = this.mountViewInWindow(win, tabId, view)
      this.revealActiveView(tabId, view)
      view.webContents.setBackgroundThrottling(false)
      if (prevTabId && prevTabId !== tabId) {
        const oldView = this.tabViews.get(prevTabId)
        if (oldView) {
          oldView.setVisible(false)
          if (!oldView.webContents.isDestroyed()) {
            oldView.webContents.setBackgroundThrottling(true)
          }
        }
      }
      if (changed) {
        view.webContents.invalidate()
      }
      await this.flushPendingTabLoad(tabId, view)
    }
    const wsId = this.tabIdToWorkspaceId.get(tabId)
    if (wsId && !view.webContents.isDestroyed()) {
      this.meetingCopilotService?.onTabNavigatedOrActivated(tabId, wsId, view.webContents.getURL())
    }
  }

  hideView(tabId: TabId, windowId: WindowId): void {
    const win = this.windows.get(windowId)
    const view = this.tabViews.get(tabId)
    if (!win || !view) return
    if (win.htmlFullscreenTabId === tabId) {
      this.handleLeaveHtmlFullScreen(tabId, { exitDomFullscreen: true })
    }
    view.setVisible(false)
    if (win.attachedTabId === tabId) {
      win.attachedTabId = null
    }
  }

  detachView(tabId: TabId, windowId?: WindowId): void {
    const view = this.tabViews.get(tabId)
    if (!view) return

    const targets = windowId ? [this.windows.get(windowId)].filter(Boolean) : [...this.windows.values()]
    for (const win of targets) {
      if (!win) continue
      if (win.attachedTabId === tabId) {
        win.attachedTabId = null
      }
      win.mountedTabIds.delete(tabId)
      win.lastBoundsByTab.delete(tabId)
      try {
        win.baseWindow.contentView.removeChildView(view)
      } catch {
        // Ignore
      }
    }
  }

  destroyView(tabId: TabId): void {
    this.handleLeaveHtmlFullScreen(tabId)
    this.clearPendingPasswordPromptsForTab(tabId)
    this.detachView(tabId)
    const view = this.tabViews.get(tabId)
    if (view) {
      const wsId = this.tabIdToWorkspaceId.get(tabId)
      if (wsId) {
        this.historyService?.clearTabState(wsId, tabId)
      }
      this.permissionStore.clearTabTemporaryGrants(view.webContents.id)
      this.webContentsIdToTabId.delete(view.webContents.id)
      if (!view.webContents.isDestroyed()) {
        view.webContents.close({ waitForBeforeUnload: false })
      }
    }
    this.tabViews.delete(tabId)
    this.tabTranslateSeq.delete(tabId)
    this.deferredNewTabSpecs.delete(tabId)
    this.tabIdToWorkspaceId.delete(tabId)
    const removedCert = this.allowedInsecureCertByTab.get(tabId)
    this.allowedInsecureCertByTab.delete(tabId)
    if (removedCert) {
      this.closePartitionConnections(removedCert.partition)
    }
    this.pendingCertErrors.delete(tabId)
    this.pendingProxyActionTokens.delete(tabId)
    this.pendingLoadUrls.delete(tabId)
    this.failedTabUrls.delete(tabId)
    this.tabNavSeq.delete(tabId)
    this.aiBusyTabIds.delete(tabId)
    this.aiNavGuardUntilByTab.delete(tabId)
    this.zoomPercentByTab.delete(tabId)
  }

  private loadPersistedPermissions(): void {
    if (!this.permissionsFilePath) return
    try {
      const raw = readFileSync(this.permissionsFilePath, 'utf8')
      this.permissionStore.importPersistedData(JSON.parse(raw) as unknown)
    } catch {
      // Missing or invalid permissions file starts clean
    }
  }

  private persistPermissions(): void {
    if (!this.permissionsFilePath) return
    try {
      mkdirSync(dirname(this.permissionsFilePath), { recursive: true })
      const tmpPath = `${this.permissionsFilePath}.tmp`
      writeFileSync(
        tmpPath,
        JSON.stringify(this.permissionStore.exportPersistedData(), null, 2),
        { encoding: 'utf8', mode: 0o600 },
      )
      renameSync(tmpPath, this.permissionsFilePath)
    } catch {
      // Ignore transient disk write failure
    }
  }

  getNotificationPermissionForSender(
    sender: WebContents,
    senderFrame?: WebFrameMain | null,
  ): WebNotificationPermissionState {
    try {
      if (sender.isDestroyed()) return 'denied'
      const tabId = this.webContentsIdToTabId.get(sender.id)
      const workspaceId = tabId ? this.tabIdToWorkspaceId.get(tabId) : undefined
      if (!workspaceId) return 'denied'
      const topOrigin = normalizePermissionOrigin(sender.getURL())
      const frameOrigin = normalizePermissionOrigin(senderFrame?.url, sender.getURL())
      if (!frameOrigin || (topOrigin && frameOrigin !== topOrigin)) {
        return 'denied'
      }
      return resolveNotificationPermissionState(this.permissionStore, workspaceId, frameOrigin, sender.id)
    } catch {
      return 'denied'
    }
  }

  async requestNotificationPermissionForSender(
    sender: WebContents,
    senderFrame?: WebFrameMain | null,
  ): Promise<WebNotificationPermissionState> {
    if (sender.isDestroyed()) return 'denied'
    const tabId = this.webContentsIdToTabId.get(sender.id)
    const workspaceId = tabId ? this.tabIdToWorkspaceId.get(tabId) : undefined
    if (!workspaceId) return 'denied'
    const topOrigin = normalizePermissionOrigin(sender.getURL())
    const frameOrigin = normalizePermissionOrigin(senderFrame?.url, sender.getURL())
    if (!frameOrigin || (topOrigin && frameOrigin !== topOrigin)) {
      return 'denied'
    }
    if (!isSecureNotificationOrigin(frameOrigin)) {
      return 'denied'
    }
    const existing = this.permissionStore.getDecision(workspaceId, frameOrigin, 'notifications', sender.id)
    if (existing === 'granted') return 'granted'
    if (existing === 'denied') return 'denied'
    return this.promptWorkspacePermissionWithState(workspaceId, frameOrigin, 'notifications', sender.id)
  }

  private async promptWorkspacePermission(
    workspaceId: WorkspaceId,
    rawOrigin: string,
    permission: string,
    tabKey?: number,
  ): Promise<boolean> {
    const state = await this.promptWorkspacePermissionWithState(workspaceId, rawOrigin, permission, tabKey)
    return state === 'granted'
  }

  private async promptWorkspacePermissionWithState(
    workspaceId: WorkspaceId,
    rawOrigin: string,
    permission: string,
    tabKey?: number,
  ): Promise<WebNotificationPermissionState> {
    const origin = normalizePermissionOrigin(rawOrigin) || rawOrigin
    const cacheKey = `${workspaceId}|${tabKey ?? 'global'}|${origin}|${permission}`
    const existing = this.pendingPermissionPrompts.get(cacheKey)
    if (existing) return existing

    const task = (async (): Promise<WebNotificationPermissionState> => {
      const ws = this.workspaceService.get(workspaceId)
      const label = PERMISSION_LABELS[permission] ?? permission
      const host = (() => {
        try {
          return new URL(origin).host || origin
        } catch {
          return origin
        }
      })()
      const win = this.getFocusedManagedWindow()?.baseWindow
      const options = {
        type: 'question' as const,
        title: '网页权限请求',
        message: `工作区「${ws?.name ?? workspaceId}」中的网站 ${host} 请求「${label}」权限`,
        detail: '权限策略按工作区独立隔离，「仅本次允许」仅对当前标签页本次会话有效。',
        buttons: ['在本工作区允许', '仅本次允许', '拒绝', '暂不决定'],
        defaultId: 0,
        cancelId: 3,
      }
      const res = win && !win.isDestroyed()
        ? await dialog.showMessageBox(win, options)
        : await dialog.showMessageBox(options)

      if (res.response === 0) {
        this.permissionStore.grant(workspaceId, origin, permission)
        this.persistPermissions()
        return 'granted'
      }
      if (res.response === 1) {
        if (tabKey !== undefined) {
          this.permissionStore.grantOnce(workspaceId, tabKey, origin, permission)
        } else {
          this.permissionStore.grantOnce(workspaceId, 'session', origin, permission)
        }
        return 'granted'
      }
      if (res.response === 2) {
        this.permissionStore.deny(workspaceId, origin, permission)
        this.persistPermissions()
        return 'denied'
      }
      return 'default'
    })().finally(() => {
      this.pendingPermissionPrompts.delete(cacheKey)
    })

    this.pendingPermissionPrompts.set(cacheKey, task)
    return task
  }

  private getRegisteredExternalAppName(url: string): string {
    try {
      return app.getApplicationNameForProtocol(url).trim()
    } catch {
      return ''
    }
  }

  private async confirmExternalProtocolLaunch(
    workspaceId: WorkspaceId,
    rawUrl: string,
    sourceUrl: string,
    options: { fromOmnibox: boolean; sourceKey: string },
  ): Promise<boolean> {
    const parsed = parseExternalProtocolUrl(rawUrl)
    if (!parsed) return false

    const rawAppName = this.getRegisteredExternalAppName(parsed.url)
    if (!rawAppName) {
      if (options.fromOmnibox) {
        const win = this.getFocusedManagedWindow()?.baseWindow ?? this.getPrimaryBaseWindow()
        const msgOptions = {
          type: 'info' as const,
          title: '无法打开外部应用',
          message: `未找到可处理「${parsed.scheme}://」协议的本地应用`,
          detail: '请确认相关软件已安装并已在系统中注册该 URL Scheme。',
          buttons: ['确定'],
          defaultId: 0,
          cancelId: 0,
        }
        if (win && !win.isDestroyed()) {
          await dialog.showMessageBox(win, msgOptions)
        } else {
          await dialog.showMessageBox(msgOptions)
        }
        return false
      }
      if (process.platform !== 'linux') {
        return false
      }
    }

    let sourceOrigin = ''
    if (!options.fromOmnibox && sourceUrl) {
      try {
        const parsedSource = new URL(sourceUrl)
        if (parsedSource.protocol === 'http:' || parsedSource.protocol === 'https:') {
          sourceOrigin = normalizePermissionOrigin(sourceUrl)
        }
      } catch {
        sourceOrigin = ''
      }
    }

    const permKey = `external-protocol:${parsed.scheme}`
    if (
      sourceOrigin &&
      this.permissionStore.getDecision(workspaceId, sourceOrigin, permKey) === 'granted'
    ) {
      return true
    }

    const dedupeKey = `${workspaceId}|${options.sourceKey}|${parsed.url}`
    const existing = this.pendingExternalProtocolPrompts.get(dedupeKey)
    if (existing) return existing

    const now = Date.now()
    const recentAt = this.recentExternalProtocolRequests.get(dedupeKey)
    if (recentAt !== undefined && now - recentAt < 1200) {
      return false
    }
    this.recentExternalProtocolRequests.set(dedupeKey, now)

    const task = (async () => {
      const displayAppName = formatExternalAppDisplayName(rawAppName, parsed.scheme)
      const previewUrl = parsed.url.length > 240 ? `${parsed.url.slice(0, 240)}…` : parsed.url
      const sourceHost = (() => {
        if (options.fromOmnibox) return '地址栏'
        if (!sourceOrigin) return '当前页面'
        try {
          return new URL(sourceOrigin).host || sourceOrigin
        } catch {
          return sourceOrigin
        }
      })()

      const win = this.getFocusedManagedWindow()?.baseWindow ?? this.getPrimaryBaseWindow()
      const msgOptions = {
        type: 'question' as const,
        title: '打开外部应用',
        message: `要打开「${displayAppName}」吗？`,
        detail: `${
          options.fromOmnibox
            ? '你正在通过地址栏打开外部应用。'
            : `网站 ${sourceHost} 想要打开此应用。`
        }\n\n目标链接：${previewUrl}`,
        buttons: sourceOrigin
          ? ['取消', '打开', '在本工作区始终允许此协议']
          : ['取消', '打开'],
        defaultId: 0,
        cancelId: 0,
      }
      const res =
        win && !win.isDestroyed()
          ? await dialog.showMessageBox(win, msgOptions)
          : await dialog.showMessageBox(msgOptions)

      if (res.response === 2 && sourceOrigin) {
        this.permissionStore.grant(workspaceId, sourceOrigin, permKey)
        this.persistPermissions()
        return true
      }
      return res.response === 1
    })().finally(() => {
      this.pendingExternalProtocolPrompts.delete(dedupeKey)
      this.recentExternalProtocolRequests.set(dedupeKey, Date.now())
      if (this.recentExternalProtocolRequests.size > 64) {
        const cutoff = Date.now() - 5000
        for (const [k, ts] of this.recentExternalProtocolRequests) {
          if (ts < cutoff) this.recentExternalProtocolRequests.delete(k)
        }
      }
    })

    this.pendingExternalProtocolPrompts.set(dedupeKey, task)
    return task
  }

  private async handleExternalProtocolRequest(
    workspaceId: WorkspaceId,
    tabId: TabId | undefined,
    rawUrl: string,
    sourceUrl: string,
    options?: { fromOmnibox?: boolean },
  ): Promise<boolean> {
    if (tabId && this.isTabAiGuarded(tabId)) {
      return false
    }
    const allowed = await this.confirmExternalProtocolLaunch(workspaceId, rawUrl, sourceUrl, {
      fromOmnibox: Boolean(options?.fromOmnibox),
      sourceKey: tabId ?? 'global',
    })
    if (!allowed) return false
    try {
      await shell.openExternal(rawUrl.trim())
      return true
    } catch {
      return false
    }
  }

  async openExternalProtocolFromOmnibox(
    workspaceId: WorkspaceId,
    tabId: TabId,
    rawUrl: string,
  ): Promise<boolean> {
    return this.handleExternalProtocolRequest(workspaceId, tabId, rawUrl, '', { fromOmnibox: true })
  }

  private ensureSessionPolicies(
    workspaceId: WorkspaceId,
    partition: string,
    ses: Electron.Session,
  ): void {
    this.ensurePartitionProxyBlockHook(partition, ses)
    if (this.configuredSessionPartitions.has(partition)) return
    this.configuredSessionPartitions.add(partition)

    ses.on('will-download', (_event, item) => {
      this.downloadManager.attachDownload(workspaceId, item)
    })

    ses.cookies.on('changed', (_event, cookie) => {
      if (cookie.session === true || cookie.expirationDate === undefined) {
        this.scheduleSessionCookieSave(workspaceId)
      }
    })

    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      try {
        const ws = this.workspaceService.get(workspaceId)
        const baseUa = ws?.isolation.userAgent?.trim() || this.getDefaultUserAgent()
        const webContentsUrl =
          details.webContents && !details.webContents.isDestroyed()
            ? details.webContents.getURL()
            : undefined
        callback({
          requestHeaders: applyRequestUserAgentAndClientHints(
            details.requestHeaders,
            baseUa,
            this.getClientHintsForWorkspace(workspaceId),
            {
              requestUrl: details.url,
              webContentsUrl,
              referrer: details.referrer,
              resourceType: details.resourceType,
            },
          ),
        })
      } catch {
        callback({ requestHeaders: details.requestHeaders })
      }
    })

    if (shouldDisableWebAuthnForPlatform()) {
      ses.webRequest.onHeadersReceived((details, callback) => {
        try {
          if (!isWebAuthnPolicyTarget(details.resourceType, details.url)) {
            callback({})
            return
          }
          callback({
            responseHeaders: applyDisabledWebAuthnPermissionsPolicy(details.responseHeaders),
          })
        } catch {
          callback({})
        }
      })
    }

    this.installCertificateVerifyProc(partition, ses)

    ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
      try {
        const wcAlive = webContents && !webContents.isDestroyed()
        return this.permissionStore.checkPermission(
          workspaceId,
          permission,
          requestingOrigin,
          details,
          wcAlive ? webContents.getURL() : undefined,
          wcAlive ? webContents.id : undefined,
        )
      } catch {
        return false
      }
    })

    ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
      try {
        if (permission === 'openExternal') {
          const externalUrl =
            (details as Electron.OpenExternalPermissionRequest)?.externalURL ?? ''
          if (!isAllowedExternalProtocolUrl(externalUrl)) {
            callback(false)
            return
          }
          const wcAlive = Boolean(webContents && !webContents.isDestroyed())
          if (wcAlive && this.getAiGuardedTarget(webContents.id)) {
            callback(false)
            return
          }
          const sourceUrl = details?.requestingUrl || (wcAlive ? webContents.getURL() : '')
          const tabId = wcAlive ? this.webContentsIdToTabId.get(webContents.id) : undefined
          void this.confirmExternalProtocolLaunch(workspaceId, externalUrl, sourceUrl, {
            fromOmnibox: false,
            sourceKey: tabId ?? (wcAlive ? String(webContents.id) : 'session'),
          }).then(
            (allowed) => callback(allowed),
            () => callback(false),
          )
          return
        }
        if (AUTO_ALLOWED_PERMISSIONS.has(permission)) {
          callback(true)
          return
        }
        if (!PROMPTABLE_PERMISSIONS.has(permission)) {
          callback(false)
          return
        }
        const wcAlive = webContents && !webContents.isDestroyed()
        const wcUrl = wcAlive ? webContents.getURL() : undefined
        const wcId = wcAlive ? webContents.id : undefined
        const origin = normalizePermissionOrigin(details?.requestingUrl, wcUrl)
        if (!origin) {
          callback(false)
          return
        }
        const decision = this.permissionStore.getDecision(workspaceId, origin, permission, wcId)
        if (decision === 'granted') {
          callback(true)
          return
        }
        if (decision === 'denied') {
          callback(false)
          return
        }
        void this.promptWorkspacePermission(workspaceId, origin, permission, wcId).then(
          (allowed) => callback(allowed),
          () => callback(false),
        )
      } catch {
        callback(false)
      }
    })

    ses.on('select-hid-device', (event, _details, callback) => {
      event.preventDefault()
      callback(null)
    })
    ses.on('select-usb-device', (event, _details, callback) => {
      event.preventDefault()
      callback()
    })
    ses.on('select-serial-port', (event, _portList, _webContents, callback) => {
      event.preventDefault()
      callback('')
    })
  }

  setBackgroundThrottling(tabId: TabId, enabled: boolean): void {
    const view = this.tabViews.get(tabId)
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.setBackgroundThrottling(enabled)
    }
  }

  showProxyAuthFailedError(wc: WebContents, targetUrl: string, host: string, port: number): void {
    if (wc.isDestroyed()) return
    const matchedTabId = this.webContentsIdToTabId.get(wc.id)
    if (!matchedTabId) return

    const currentUrl = wc.getURL()
    if (currentUrl.startsWith('data:text/html')) return

    const resolvedUrl = targetUrl || currentUrl || `http://${host}:${port}/`
    const workspaceId = this.tabIdToWorkspaceId.get(matchedTabId)
    const ws = workspaceId ? this.workspaceService.get(workspaceId) : undefined
    this.failedTabUrls.set(matchedTabId, resolvedUrl)

    const html = buildLoadErrorHtml({
      url: resolvedUrl,
      errorCode: -127,
      errorDescription: `ERR_PROXY_AUTH_FAILED (HTTP 407 代理账号或密码错误: ${host}:${port})`,
      workspaceName: ws?.name ?? workspaceId ?? '',
      proxyMode: ws?.proxy.mode ?? 'custom',
    })

    if (workspaceId) {
      void this.tabLifecycle.updateTabMeta(workspaceId, matchedTabId, {
        loading: false,
        url: resolvedUrl,
        title: '代理服务器认证失败（HTTP 407）',
      })
    }

    this.scheduleTabLoadUrl(
      matchedTabId,
      wc,
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
      { stopFirst: true },
    )
  }

  async captureSnapshot(tabId: TabId): Promise<Partial<TabSnapshot> | null> {
    const view = this.tabViews.get(tabId)
    if (!view || view.webContents.isDestroyed()) return null
    if (view.webContents.isLoadingMainFrame() || view.webContents.isLoading()) {
      return {
        url: view.webContents.getURL(),
        title: view.webContents.getTitle(),
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const scroll = await Promise.race([
        view.webContents.executeJavaScript(
          '({ x: window.scrollX || 0, y: window.scrollY || 0 })',
        ) as Promise<{ x?: number; y?: number }>,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 500)
        }),
      ])
      return {
        url: view.webContents.getURL(),
        title: view.webContents.getTitle(),
        scrollX: scroll?.x ?? 0,
        scrollY: scroll?.y ?? 0,
      }
    } catch {
      return {
        url: view.webContents.getURL(),
        title: view.webContents.getTitle(),
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  navigate(tabId: TabId, urlOrQuery: string): void {
    const targetUrl = normalizeNavigationInput(urlOrQuery, this.getSettings().defaultSearchEngine)
    let view = this.tabViews.get(tabId)
    let resolvedWorkspace: Workspace | undefined
    if (!view) {
      if (targetUrl === NEW_TAB_URL) return
      const spec = this.deferredNewTabSpecs.get(tabId)
      this.deferredNewTabSpecs.delete(tabId)
      const workspaceId = spec?.workspace.id ?? this.tabIdToWorkspaceId.get(tabId)
      const workspace = spec?.workspace ?? (workspaceId ? this.workspaceService.get(workspaceId) : undefined)
      const tab = spec?.tab ?? (workspaceId ? this.tabLifecycle.getTab(workspaceId, tabId) : undefined)
      if (!workspace || !tab) return
      resolvedWorkspace = workspace

      view = this.materializeTabView(tab, workspace, targetUrl)
      this.pendingLoadUrls.delete(tabId)
      for (const win of this.windows.values()) {
        if (win.attachedTabId === tabId && !win.overlayOpen) {
          this.mountViewInWindow(win, tabId, view)
          view.setVisible(true)
          view.webContents.setBackgroundThrottling(false)
        }
      }
    } else {
      const wsId = this.tabIdToWorkspaceId.get(tabId)
      resolvedWorkspace = wsId ? this.workspaceService.get(wsId) : undefined
    }

    const activeView = view
    const performLoad = (): void => {
      if (activeView.webContents.isDestroyed()) return
      const blockReason = resolvedWorkspace ? this.getWorkspaceProxyBlockReason(resolvedWorkspace.id) : null
      if (blockReason && resolvedWorkspace && /^https?:\/\//i.test(targetUrl)) {
        this.renderProxyBlockedErrorPage(
          resolvedWorkspace.id,
          tabId,
          activeView.webContents,
          targetUrl,
          blockReason,
        )
        return
      }
      if (resolvedWorkspace) {
        this.syncWebContentsUserAgentForUrl(activeView.webContents, resolvedWorkspace.id, targetUrl)
      }
      this.bumpTabNavSeq(tabId)
      void activeView.webContents.loadURL(targetUrl).catch(() => undefined)
    }

    if (resolvedWorkspace && !this.restoredSessionWorkspaces.has(resolvedWorkspace.id)) {
      void this.ensureSessionCookiesRestored(resolvedWorkspace).finally(performLoad)
      return
    }
    performLoad()
  }

  goBack(tabId: TabId): void {
    const view = this.tabViews.get(tabId)
    if (view && !view.webContents.isDestroyed() && view.webContents.navigationHistory.canGoBack()) {
      view.webContents.navigationHistory.goBack()
    }
  }

  goForward(tabId: TabId): void {
    const view = this.tabViews.get(tabId)
    if (view && !view.webContents.isDestroyed() && view.webContents.navigationHistory.canGoForward()) {
      view.webContents.navigationHistory.goForward()
    }
  }

  reload(tabId: TabId, ignoreCache = false): void {
    const view = this.tabViews.get(tabId)
    if (!view || view.webContents.isDestroyed()) return
    this.bumpTabNavSeq(tabId)
    const failedUrl = this.failedTabUrls.get(tabId)
    if (failedUrl && view.webContents.getURL().startsWith('data:text/html')) {
      const wsId = this.tabIdToWorkspaceId.get(tabId)
      if (wsId) {
        this.syncWebContentsUserAgentForUrl(view.webContents, wsId, failedUrl)
      }
      void view.webContents
        .loadURL(
          failedUrl,
          ignoreCache
            ? { extraHeaders: 'Cache-Control: no-cache\nPragma: no-cache\n' }
            : undefined,
        )
        .catch(() => undefined)
      return
    }
    if (ignoreCache) {
      view.webContents.reloadIgnoringCache()
    } else {
      view.webContents.reload()
    }
  }

  async clearCacheAndReload(workspaceId: WorkspaceId, tabId: TabId): Promise<void> {
    const ws = this.workspaceService.get(workspaceId)
    if (ws) {
      await session.fromPartition(ws.partition, { cache: true }).clearCache()
    }
    this.reload(tabId, true)
  }

  revokeTabCertBypass(tabId: TabId): void {
    const existing = this.allowedInsecureCertByTab.get(tabId)
    const removed = this.allowedInsecureCertByTab.delete(tabId)
    if (!removed) return
    for (const winId of this.windows.keys()) {
      this.pushSnapshotToWindow(winId, true)
    }
    const partition =
      existing?.partition ??
      (() => {
        const wsId = this.tabIdToWorkspaceId.get(tabId)
        return wsId ? this.workspaceService.get(wsId)?.partition : undefined
      })()
    if (partition) {
      const ses = session.fromPartition(partition, { cache: true })
      this.installCertificateVerifyProc(partition, ses)
      void ses.closeAllConnections().catch(() => undefined).finally(() => {
        this.reload(tabId, true)
      })
      return
    }
    this.reload(tabId, true)
  }

  async toggleMute(workspaceId: WorkspaceId, tabId: TabId): Promise<void> {
    const tab = this.tabLifecycle.getTab(workspaceId, tabId)
    if (!tab) return
    const nextMuted = !tab.muted
    const view = this.tabViews.get(tabId)
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.setAudioMuted(nextMuted)
    }
    await this.tabLifecycle.updateTabMeta(workspaceId, tabId, { muted: nextMuted })
  }

  showTabContextMenu(windowId: WindowId, workspaceId: WorkspaceId, tabId: TabId): void {
    const win = this.windows.get(windowId)
    const tab = this.tabLifecycle.getTab(workspaceId, tabId)
    if (!win || win.baseWindow.isDestroyed() || !tab) return
    const tabs = this.tabLifecycle.getTabs(workspaceId)
    const items = buildTabContextMenuTemplate(
      {
        pinned: tab.pinned,
        muted: tab.muted,
        canClose: tabs.length > 1,
      },
      {
        reload: () => this.reload(tabId, false),
        hardReload: () => this.reload(tabId, true),
        clearCacheAndReload: () => void this.clearCacheAndReload(workspaceId, tabId),
        duplicate: () =>
          void this.tabLifecycle.createTab({ workspaceId, url: tab.url, activate: true }, windowId),
        togglePin: () =>
          void this.tabLifecycle.updateTabMeta(workspaceId, tabId, { pinned: !tab.pinned }),
        toggleMute: () => void this.toggleMute(workspaceId, tabId),
        openDevTools: () => this.openDevTools(tabId),
        close: () => {
          void this.tabLifecycle.closeTab(workspaceId, tabId, windowId).then((next) => {
            if (!next) {
              return this.tabLifecycle.createTab({ workspaceId, activate: true }, windowId)
            }
            return undefined
          })
        },
      },
    )
    Menu.buildFromTemplate(items).popup({ window: win.baseWindow })
  }

  showReloadMenu(windowId: WindowId, workspaceId: WorkspaceId, tabId: TabId): void {
    const win = this.windows.get(windowId)
    if (!win || win.baseWindow.isDestroyed()) return
    const items = buildReloadMenuTemplate({
      reload: () => this.reload(tabId, false),
      hardReload: () => this.reload(tabId, true),
      clearCacheAndReload: () => void this.clearCacheAndReload(workspaceId, tabId),
    })
    Menu.buildFromTemplate(items).popup({ window: win.baseWindow })
  }

  showRailToolsMenu(
    windowId: WindowId,
    anchor?: { x: number; y: number },
  ): Promise<RailToolsMenuAction | null> {
    const win = this.windows.get(windowId)
    if (!win || win.baseWindow.isDestroyed()) return Promise.resolve(null)
    return new Promise((resolve) => {
      let settled = false
      const finish = (action: RailToolsMenuAction | null): void => {
        if (settled) return
        settled = true
        resolve(action)
      }
      const template: Electron.MenuItemConstructorOptions[] = [
        {
          label: '安全防控中心（指纹与隐私隔离）',
          click: () => finish('security'),
        },
        {
          label: '应用与功能市场',
          click: () => finish('market'),
        },
      ]
      if (this.moduleRegistry?.isEnabled('ai-assistant') ?? true) {
        template.push({
          label: 'AI 与 MCP 中心',
          click: () => finish('ai-hub'),
        })
      }
      if (this.moduleRegistry?.isEnabled('proxy-manager') ?? true) {
        template.push({
          label: '网络代理配置',
          click: () => finish('proxy'),
        })
      }
      template.push(
        {
          label: '意见反馈 / 问题上报',
          click: () => finish('feedback'),
        },
        { type: 'separator' },
        {
          label: '在新窗口打开当前工作区',
          click: () => finish('open-new-window'),
        },
        {
          label: '编辑当前工作区',
          click: () => finish('edit-workspace'),
        },
        {
          label: '回收后台标签内存',
          click: () => finish('sweep-memory'),
        },
      )
      const menu = Menu.buildFromTemplate(template)
      menu.popup({
        window: win.baseWindow,
        ...(anchor ? { x: Math.round(anchor.x), y: Math.round(anchor.y) } : {}),
        callback: () => {
          setTimeout(() => finish(null), 50)
        },
      })
    })
  }

  private getFocusedManagedWindow(): ManagedWindow | undefined {
    return (
      [...this.windows.values()].find((w) => !w.baseWindow.isDestroyed() && w.baseWindow.isFocused()) ??
      this.windows.values().next().value
    )
  }

  isFocusedWindowOverlayOpen(): boolean {
    const win = this.getFocusedManagedWindow()
    return Boolean(win?.overlayOpen)
  }

  private getFocusedContext(): { win: ManagedWindow; workspaceId: WorkspaceId; tab: Tab | undefined } | null {
    const win = this.getFocusedManagedWindow()
    if (!win || win.baseWindow.isDestroyed() || win.overlayOpen) return null
    const workspaceId = this.workspaceService.getActiveWorkspaceForWindow(win.id)
    const activeTabId = this.tabLifecycle.getActiveTabId(workspaceId)
    const tab = activeTabId ? this.tabLifecycle.getTab(workspaceId, activeTabId) : undefined
    return { win, workspaceId, tab }
  }

  async createTabInFocusedWindow(): Promise<void> {
    const ctx = this.getFocusedContext()
    if (!ctx) return
    await this.tabLifecycle.createTab({ workspaceId: ctx.workspaceId, activate: true }, ctx.win.id)
  }

  async closeFocusedTab(): Promise<void> {
    const ctx = this.getFocusedContext()
    if (!ctx?.tab) return
    const next = await this.tabLifecycle.closeTab(ctx.workspaceId, ctx.tab.id, ctx.win.id)
    if (!next) {
      await this.tabLifecycle.createTab({ workspaceId: ctx.workspaceId, activate: true }, ctx.win.id)
    }
  }

  reloadFocusedTab(ignoreCache = false): void {
    const ctx = this.getFocusedContext()
    if (ctx?.tab) this.reload(ctx.tab.id, ignoreCache)
  }

  async clearCacheAndReloadFocusedTab(): Promise<void> {
    const ctx = this.getFocusedContext()
    if (ctx?.tab) await this.clearCacheAndReload(ctx.workspaceId, ctx.tab.id)
  }

  goBackFocusedTab(): void {
    const ctx = this.getFocusedContext()
    if (ctx?.tab) this.goBack(ctx.tab.id)
  }

  goForwardFocusedTab(): void {
    const ctx = this.getFocusedContext()
    if (ctx?.tab) this.goForward(ctx.tab.id)
  }

  openDevToolsFocusedTab(): void {
    const ctx = this.getFocusedContext()
    if (ctx?.tab) {
      this.openDevTools(ctx.tab.id, ctx.win.id)
    } else if (ctx?.win) {
      this.openDevTools('', ctx.win.id)
    }
  }

  async toggleMuteFocusedTab(): Promise<void> {
    const ctx = this.getFocusedContext()
    if (ctx?.tab) await this.toggleMute(ctx.workspaceId, ctx.tab.id)
  }

  setTabZoom(tabId: TabId, mode: TabZoomMode): number {
    const view = this.tabViews.get(tabId)
    if (!view || view.webContents.isDestroyed()) return 100
    const nextFactor = stepZoomFactor(view.webContents.getZoomFactor(), mode)
    view.webContents.setZoomFactor(nextFactor)
    const pct = Math.round(nextFactor * 100)
    if (pct === 100) {
      this.zoomPercentByTab.delete(tabId)
    } else {
      this.zoomPercentByTab.set(tabId, pct)
    }
    for (const winId of this.windows.keys()) {
      this.pushSnapshotToWindow(winId, true)
    }
    return pct
  }

  adjustZoomFocusedTab(mode: TabZoomMode): void {
    const ctx = this.getFocusedContext()
    if (!ctx?.tab) return
    this.setTabZoom(ctx.tab.id, mode)
  }

  focusFocusedOmnibox(): void {
    const win = this.getFocusedManagedWindow()
    if (!win || win.overlayOpen || win.chromeView.webContents.isDestroyed()) return
    win.chromeView.webContents.focus()
    win.chromeView.webContents.send(IPC_CHANNELS.CHROME_FOCUS_OMNIBOX)
  }

  triggerBookmarkFocusedTab(): void {
    const win = this.getFocusedManagedWindow()
    if (!win || win.overlayOpen || win.chromeView.webContents.isDestroyed()) return
    win.chromeView.webContents.focus()
    win.chromeView.webContents.send(IPC_CHANNELS.CHROME_TOGGLE_BOOKMARK)
  }

  triggerOpenHistoryFocusedWindow(): void {
    const win = this.getFocusedManagedWindow()
    if (!win || win.overlayOpen || win.chromeView.webContents.isDestroyed()) return
    if (win.omniboxOpen) {
      this.hideOmniboxPopup(win.id, true)
    }
    win.chromeView.webContents.focus()
    win.chromeView.webContents.send(IPC_CHANNELS.OPEN_HISTORY_DIALOG)
  }

  private ensureOmniboxView(win: ManagedWindow): WebContentsView {
    if (win.omniboxView && !win.omniboxView.webContents.isDestroyed()) {
      return win.omniboxView
    }
    const omniboxView = new WebContentsView({
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    omniboxView.setBackgroundColor('#00000000')
    omniboxView.setVisible(false)
    omniboxView.setBounds({ x: 0, y: 0, width: 1, height: 1 })
    omniboxView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    omniboxView.webContents.on('will-navigate', (event, navUrl) => {
      const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
      if (devUrl) {
        try {
          if (new URL(navUrl).origin === new URL(devUrl).origin) return
        } catch {
          // Block malformed URL
        }
      } else if (navUrl.startsWith('file://')) {
        return
      }
      event.preventDefault()
    })

    win.omniboxView = omniboxView
    this.chromeWebContentsToWindowId.set(omniboxView.webContents.id, win.id)
    win.baseWindow.contentView.addChildView(omniboxView)

    const loadPromise = (async () => {
      const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
      if (devUrl) {
        const target = new URL(devUrl)
        target.searchParams.set('surface', 'omnibox')
        await omniboxView.webContents.loadURL(target.toString())
      } else {
        await omniboxView.webContents.loadFile(join(__dirname, '../renderer/index.html'), {
          query: { surface: 'omnibox' },
        })
      }
    })().catch(() => undefined)
    win.omniboxLoadPromise = loadPromise
    return omniboxView
  }

  hideOmniboxPopup(windowId: WindowId, notifyChrome = false): void {
    const win = this.windows.get(windowId)
    if (!win) return
    win.omniboxOpen = false
    win.omniboxAnchor = null
    const closedState: OmniboxPopupState = {
      open: false,
      query: '',
      selectedIndex: -1,
      suggestions: [],
      theme: win.omniboxState?.theme,
      workspaceId: win.omniboxState?.workspaceId,
    }
    win.omniboxState = closedState
    if (win.omniboxView && !win.omniboxView.webContents.isDestroyed()) {
      win.omniboxView.setVisible(false)
      win.omniboxView.webContents.send(IPC_CHANNELS.OMNIBOX_POPUP_UPDATED, closedState)
    }
    if (notifyChrome && !win.chromeView.webContents.isDestroyed()) {
      win.chromeView.webContents.send(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, {
        type: 'close',
      } satisfies OmniboxPopupAction)
    }
  }

  async updateOmniboxPopup(windowId: WindowId, input: OmniboxPopupUpdateInput): Promise<void> {
    const win = this.windows.get(windowId)
    if (!win || win.baseWindow.isDestroyed()) return
    const nextState: OmniboxPopupState = {
      open: input.open,
      query: input.query,
      selectedIndex: input.selectedIndex,
      suggestions: input.suggestions,
      theme: input.theme,
      workspaceId: input.workspaceId,
    }
    win.omniboxState = nextState
    win.omniboxAnchor = input.anchor ?? win.omniboxAnchor

    if (!input.open || input.suggestions.length === 0 || !win.omniboxAnchor || win.overlayOpen) {
      this.hideOmniboxPopup(windowId, false)
      return
    }

    const wasOpen = win.omniboxOpen
    const omniboxView = this.ensureOmniboxView(win)
    await win.omniboxLoadPromise?.catch(() => undefined)

    const latest = win.omniboxState
    const anchor = win.omniboxAnchor
    if (
      win.baseWindow.isDestroyed() ||
      omniboxView.webContents.isDestroyed() ||
      !latest?.open ||
      latest.suggestions.length === 0 ||
      !anchor ||
      win.overlayOpen
    ) {
      return
    }

    const [rawW, rawH] = win.baseWindow.getContentSize()
    const contentW = rawW ?? 1380
    const contentH = rawH ?? 880
    const shadowPad = 10
    const rowHeight = 42
    const footerHeight = 32
    const cardPad = 12
    const desiredHeight = latest.suggestions.length * rowHeight + footerHeight + cardPad + shadowPad + 4
    const y = Math.max(36, Math.round(anchor.y))
    const maxHeight = Math.max(180, contentH - y - 12)
    const height = Math.min(desiredHeight, maxHeight)
    const x = Math.max(4, Math.round(anchor.x - shadowPad))
    const width = Math.min(Math.max(340, Math.round(anchor.width + shadowPad * 2)), Math.max(340, contentW - x - 4))

    if (!wasOpen) {
      win.baseWindow.contentView.addChildView(omniboxView)
    }
    win.omniboxOpen = true
    omniboxView.setBounds({ x, y, width, height })
    omniboxView.setVisible(true)
    omniboxView.webContents.send(IPC_CHANNELS.OMNIBOX_POPUP_UPDATED, latest)
  }

  getOmniboxPopupState(windowId: WindowId): OmniboxPopupState | null {
    return this.windows.get(windowId)?.omniboxState ?? null
  }

  async handleOmniboxPopupAction(windowId: WindowId, action: OmniboxPopupAction): Promise<void> {
    const win = this.windows.get(windowId)
    if (!win || win.baseWindow.isDestroyed()) return

    switch (action.type) {
      case 'select': {
        this.hideOmniboxPopup(windowId, false)
        if (!win.chromeView.webContents.isDestroyed()) {
          win.chromeView.webContents.send(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, action)
        }
        break
      }
      case 'delete-history': {
        await this.historyService?.deleteEntry(action.workspaceId, action.entryId)
        if (!win.chromeView.webContents.isDestroyed()) {
          win.chromeView.webContents.send(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, {
            type: 'history-deleted',
            entryId: action.entryId,
          } satisfies OmniboxPopupAction)
          win.chromeView.webContents.focus()
        }
        break
      }
      case 'delete-search-history': {
        await this.historyService?.deleteSearchEntry(action.workspaceId, action.entryId)
        if (!win.chromeView.webContents.isDestroyed()) {
          win.chromeView.webContents.send(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, {
            type: 'search-history-deleted',
            entryId: action.entryId,
          } satisfies OmniboxPopupAction)
          win.chromeView.webContents.focus()
        }
        break
      }
      case 'open-history': {
        this.hideOmniboxPopup(windowId, false)
        if (!win.chromeView.webContents.isDestroyed()) {
          win.chromeView.webContents.focus()
          win.chromeView.webContents.send(IPC_CHANNELS.OPEN_HISTORY_DIALOG)
        }
        break
      }
      case 'close': {
        this.hideOmniboxPopup(windowId, true)
        break
      }
      default:
        break
    }
  }

  openDevTools(tabId: TabId, windowId?: WindowId): void {
    const view = tabId ? this.tabViews.get(tabId) : undefined
    const targetWindow =
      (windowId ? this.windows.get(windowId) : undefined) ?? this.getFocusedManagedWindow()
    const targetWc =
      view && !view.webContents.isDestroyed() && this.shouldShowTabView(tabId, view)
        ? view.webContents
        : targetWindow?.chromeView.webContents

    if (!targetWc || targetWc.isDestroyed()) return
    if (targetWc.isDevToolsOpened()) {
      targetWc.closeDevTools()
    } else {
      targetWc.openDevTools({ mode: 'detach', activate: true })
    }
  }

  getWorkspaceSession(workspaceId: WorkspaceId): Electron.Session {
    const ws = this.workspaceService.get(workspaceId)
    const partition = ws?.partition ?? `persist:ws-${workspaceId}`
    return session.fromPartition(partition, { cache: true })
  }

  getWorkspaceProxyBlockReason(workspaceId: WorkspaceId): string | null {
    const ws = this.workspaceService.get(workspaceId)
    if (!ws) return null
    const partitionReason = this.blockedProxyReasonByPartition.get(ws.partition)
    if (partitionReason) return partitionReason
    const status = this.proxyService?.getStatus().workspaceStatuses[workspaceId]
    if (status?.blocked) {
      return status.error || '当前工作区代理不可用，已阻断网络以防直连泄露'
    }
    return null
  }

  isWorkspaceProxyBlocked(workspaceId: WorkspaceId): boolean {
    return this.getWorkspaceProxyBlockReason(workspaceId) !== null
  }

  createWorkspaceFetch(workspaceId: WorkspaceId): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const blockedReason = this.getWorkspaceProxyBlockReason(workspaceId)
      if (blockedReason) {
        throw new Error(`工作区代理未就绪，已阻断联网请求：${blockedReason}`)
      }
      const ses = this.getWorkspaceSession(workspaceId)
      try {
        return await ses.fetch(
          input as Parameters<typeof ses.fetch>[0],
          init as Parameters<typeof ses.fetch>[1],
        )
      } catch (err) {
        const ws = this.workspaceService.get(workspaceId)
        const proxyMode = ws?.proxy.mode ?? 'system'
        if (proxyMode === 'system' && !this.isWorkspaceProxyBlocked(workspaceId)) {
          const partition = ws?.partition ?? `persist:ws-${workspaceId}`
          const now = Date.now()
          const lastReload = this.lastSystemProxyReloadAtByPartition.get(partition) ?? 0
          if (now - lastReload >= 10_000) {
            this.lastSystemProxyReloadAtByPartition.set(partition, now)
            if (!this.systemProxyExplicitPartitions.has(partition)) {
              await ses.setProxy({ mode: 'system' }).catch(() => {})
              this.systemProxyExplicitPartitions.add(partition)
            }
            await ses.forceReloadProxyConfig().catch(() => {})
            if (!init?.signal?.aborted) {
              return ses.fetch(
                input as Parameters<typeof ses.fetch>[0],
                init as Parameters<typeof ses.fetch>[1],
              )
            }
          }
        }
        throw err
      }
    }) as typeof fetch
  }

  getActiveWorkspaceIdForSender(sender?: WebContents): WorkspaceId {
    if (sender) {
      const winId = this.chromeWebContentsToWindowId.get(sender.id)
      if (winId) {
        return this.workspaceService.getActiveWorkspaceForWindow(winId)
      }
    }
    const focused = this.getFocusedManagedWindow()
    if (focused) {
      return this.workspaceService.getActiveWorkspaceForWindow(focused.id)
    }
    const firstWin = this.windows.values().next().value
    if (firstWin) {
      return this.workspaceService.getActiveWorkspaceForWindow(firstWin.id)
    }
    return this.workspaceService.getDefaultWorkspaceId()
  }

  async fetchWorkspaceIconDataUrl(
    workspaceId: WorkspaceId,
    rawUrl: string,
    maxBytes = MAX_FAVICON_DATA_URL_BYTES,
  ): Promise<string | null> {
    if (!rawUrl || !rawUrl.trim()) return null
    if (this.isWorkspaceProxyBlocked(workspaceId) && /^https?:\/\//i.test(rawUrl.trim())) {
      return null
    }
    return this.workspaceIconCache.resolve(workspaceId, rawUrl, this.createWorkspaceFetch(workspaceId), maxBytes)
  }

  private renderProxyBlockedErrorPage(
    workspaceId: WorkspaceId,
    tabId: TabId,
    wc: WebContents,
    targetUrl: string,
    reason: string,
  ): void {
    if (wc.isDestroyed()) return
    const ws = this.workspaceService.get(workspaceId)
    const token = randomUUID()
    this.pendingProxyActionTokens.set(tabId, token)
    this.failedTabUrls.set(tabId, targetUrl)
    const html = buildLoadErrorHtml({
      url: targetUrl,
      errorCode: -20,
      errorDescription: 'ERR_PROXY_FAIL_CLOSED',
      workspaceName: ws?.name ?? workspaceId,
      proxyMode: ws?.proxy.mode ?? 'managed-node',
      proxyBlockedReason: reason,
      openProxySettingsUrl: `http://mulspace.internal/open-proxy-settings?token=${encodeURIComponent(token)}`,
    })
    void this.tabLifecycle.updateTabMeta(workspaceId, tabId, {
      loading: false,
      url: targetUrl,
      title: '代理未就绪，已阻断访问',
    })
    this.scheduleTabLoadUrl(
      tabId,
      wc,
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
      { stopFirst: true },
    )
  }

  async clearWorkspaceData(workspaceId: WorkspaceId): Promise<void> {
    const timer = this.sessionCookieSaveTimers.get(workspaceId)
    if (timer) {
      clearTimeout(timer)
      this.sessionCookieSaveTimers.delete(workspaceId)
    }
    this.restoredSessionWorkspaces.delete(workspaceId)
    this.workspaceIconCache.clearWorkspace(workspaceId)
    this.clearPendingPasswordPromptsForWorkspace(workspaceId)
    const ses = this.getWorkspaceSession(workspaceId)
    await Promise.allSettled([
      ses.closeAllConnections(),
      ses.clearStorageData(),
      ses.clearCache(),
      ses.clearAuthCache(),
      this.sessionCookieStore.clearWorkspace(workspaceId),
    ])
  }

  private broadcastPasswordPrompt(): void {
    const now = Date.now()
    let latest: PasswordSavePrompt | null = null
    for (const [id, item] of [...this.pendingPasswordPrompts.entries()]) {
      if (now > item.expiresAt) {
        clearTimeout(item.timer)
        this.pendingPasswordPrompts.delete(id)
        continue
      }
      latest = item.prompt
    }
    for (const win of this.windows.values()) {
      if (!win.chromeView.webContents.isDestroyed()) {
        win.chromeView.webContents.send(IPC_CHANNELS.PASSWORD_PROMPT_UPDATED, latest)
      }
    }
  }

  private clearPendingPasswordPromptsForTab(tabId: TabId): void {
    let changed = false
    for (const [id, item] of [...this.pendingPasswordPrompts.entries()]) {
      if (item.prompt.tabId === tabId) {
        clearTimeout(item.timer)
        this.pendingPasswordPrompts.delete(id)
        changed = true
      }
    }
    if (changed) this.broadcastPasswordPrompt()
  }

  private clearPendingPasswordPromptsForWorkspace(workspaceId: WorkspaceId): void {
    let changed = false
    for (const [id, item] of [...this.pendingPasswordPrompts.entries()]) {
      if (item.prompt.workspaceId === workspaceId) {
        clearTimeout(item.timer)
        this.pendingPasswordPrompts.delete(id)
        changed = true
      }
    }
    if (changed) this.broadcastPasswordPrompt()
  }

  private clearAllPendingPasswordPrompts(): void {
    for (const item of this.pendingPasswordPrompts.values()) {
      clearTimeout(item.timer)
    }
    this.pendingPasswordPrompts.clear()
  }

  async handleTabPasswordCandidate(
    sender: WebContents,
    senderFrame: WebFrameMain | null,
    payload: unknown,
  ): Promise<void> {
    if (sender.isDestroyed()) return
    if (!senderFrame || senderFrame !== sender.mainFrame) return
    if (!this.passwordVault.isAvailable()) return
    if (this.moduleRegistry && !this.moduleRegistry.getTabPreloadFlags().passwordCapture) return

    const matchedTabId = this.webContentsIdToTabId.get(sender.id)
    if (!matchedTabId) return

    const workspaceId = this.tabIdToWorkspaceId.get(matchedTabId)
    if (!workspaceId) return
    if (this.pendingCertErrors.has(matchedTabId)) return

    if (!payload || typeof payload !== 'object') return
    const raw = payload as { username?: unknown; password?: unknown }
    const username = typeof raw.username === 'string' ? raw.username.trim() : ''
    const password = typeof raw.password === 'string' ? raw.password : ''
    if (username.length > 256 || password.length < 1 || password.length > 1024) {
      return
    }

    const norm = normalizeCredentialOrigin(sender.getURL())
    if (!norm) return

    const decision = await this.passwordVault.evaluateCandidate(
      workspaceId,
      norm.origin,
      username,
      password,
    )
    if (decision === 'ignored' || decision === 'exact-match') {
      this.clearPendingPasswordPromptsForTab(matchedTabId)
      return
    }

    for (const [id, item] of [...this.pendingPasswordPrompts.entries()]) {
      if (item.prompt.tabId === matchedTabId) {
        clearTimeout(item.timer)
        this.pendingPasswordPrompts.delete(id)
      }
    }

    const promptId = `pwp_${randomUUID()}`
    const prompt: PasswordSavePrompt = {
      promptId,
      workspaceId,
      tabId: matchedTabId,
      origin: norm.origin,
      host: norm.host,
      username,
      mode: decision === 'update' ? 'update' : 'save',
      isInsecureHttp: norm.isInsecureHttp,
    }
    const expiresAt = Date.now() + 90_000
    const timer = setTimeout(() => {
      if (this.pendingPasswordPrompts.delete(promptId)) {
        this.broadcastPasswordPrompt()
      }
    }, 90_000)

    this.pendingPasswordPrompts.set(promptId, { prompt, password, expiresAt, timer })
    this.broadcastPasswordPrompt()
  }

  async acceptPasswordPrompt(
    promptId: string,
    editedUsername?: string,
  ): Promise<PasswordEntrySummary | null> {
    const pending = this.pendingPasswordPrompts.get(promptId)
    if (!pending) return null

    clearTimeout(pending.timer)
    this.pendingPasswordPrompts.delete(promptId)
    this.broadcastPasswordPrompt()

    if (Date.now() > pending.expiresAt) return null

    const tab = this.tabLifecycle.getTab(pending.prompt.workspaceId, pending.prompt.tabId)
    const username =
      typeof editedUsername === 'string' ? editedUsername.trim() : pending.prompt.username

    return this.passwordVault.saveCredential({
      workspaceId: pending.prompt.workspaceId,
      origin: pending.prompt.origin,
      username,
      password: pending.password,
      title: tab?.title?.trim().slice(0, 256) || undefined,
    })
  }

  private resolveTrustedTabOrigin(
    sender: WebContents,
    senderFrame: WebFrameMain | null,
  ): {
    workspaceId: WorkspaceId
    tabId: TabId
    norm: { origin: string; host: string; isInsecureHttp: boolean }
  } | null {
    if (sender.isDestroyed()) return null
    if (!senderFrame || senderFrame !== sender.mainFrame) return null
    if (!this.passwordVault.isAvailable()) return null

    const tabId = this.webContentsIdToTabId.get(sender.id)
    if (!tabId) return null
    const workspaceId = this.tabIdToWorkspaceId.get(tabId)
    if (!workspaceId) return null
    if (this.pendingCertErrors.has(tabId)) return null

    const norm = normalizeCredentialOrigin(sender.getURL())
    if (!norm) return null
    const currentHost = norm.host.replace(/:\d+$/, '').toLowerCase()
    if (this.allowedInsecureCertByTab.get(tabId)?.hostname === currentHost) {
      return null
    }
    return { workspaceId, tabId, norm }
  }

  async listPasswordAutofillForSender(
    sender: WebContents,
    senderFrame: WebFrameMain | null,
  ): Promise<TabPasswordAutofillList> {
    if (this.moduleRegistry && !this.moduleRegistry.getTabPreloadFlags().passwordAutofill) {
      return { workspaceName: '', entries: [] }
    }
    const ctx = this.resolveTrustedTabOrigin(sender, senderFrame)
    if (!ctx) {
      return { workspaceName: '', entries: [] }
    }
    const entries = await this.passwordVault.listForOrigin(ctx.workspaceId, ctx.norm.origin)
    const workspaceName = this.workspaceService.get(ctx.workspaceId)?.name ?? '当前工作区'
    return { workspaceName, entries }
  }

  async fillPasswordAutofillForSender(
    sender: WebContents,
    senderFrame: WebFrameMain | null,
    entryId: string,
  ): Promise<PasswordFillResult> {
    const ctx = this.resolveTrustedTabOrigin(sender, senderFrame)
    if (!ctx) {
      return {
        ok: false,
        filledUsername: false,
        filledPassword: false,
        error: '当前页面状态不允许自动填充密码',
      }
    }
    return this.fillPasswordIntoTab(ctx.workspaceId, ctx.tabId, entryId)
  }

  async dismissPasswordPrompt(promptId: string, neverForOrigin = false): Promise<void> {
    const pending = this.pendingPasswordPrompts.get(promptId)
    if (!pending) return

    clearTimeout(pending.timer)
    this.pendingPasswordPrompts.delete(promptId)
    this.broadcastPasswordPrompt()

    if (neverForOrigin) {
      await this.passwordVault.addNeverSaveOrigin(pending.prompt.workspaceId, pending.prompt.origin)
    }
  }

  async fillPasswordIntoTab(
    workspaceId: WorkspaceId,
    tabId: TabId,
    entryId: string,
  ): Promise<PasswordFillResult> {
    if (this.tabIdToWorkspaceId.get(tabId) !== workspaceId) {
      return {
        ok: false,
        filledUsername: false,
        filledPassword: false,
        error: '标签页不属于当前工作区，已拒绝填充',
      }
    }
    const view = this.tabViews.get(tabId)
    if (!view || view.webContents.isDestroyed()) {
      return {
        ok: false,
        filledUsername: false,
        filledPassword: false,
        error: '当前标签页尚未打开网页或已销毁',
      }
    }
    if (this.pendingCertErrors.has(tabId)) {
      return {
        ok: false,
        filledUsername: false,
        filledPassword: false,
        error: '当前站点存在证书异常，出于安全限制已阻止填充密码',
      }
    }

    const cred = await this.passwordVault.getDecryptedCredential(workspaceId, entryId)
    if (!cred) {
      return {
        ok: false,
        filledUsername: false,
        filledPassword: false,
        error: '未找到对应工作区的凭据记录',
      }
    }

    const currentOrigin = normalizeCredentialOrigin(view.webContents.getURL())
    if (!currentOrigin || currentOrigin.origin !== cred.entry.origin) {
      return {
        ok: false,
        filledUsername: false,
        filledPassword: false,
        error: '当前页面域名与该凭据不匹配，出于安全限制已阻止填充',
      }
    }
    const currentHost = currentOrigin.host.replace(/:\d+$/, '').toLowerCase()
    if (this.allowedInsecureCertByTab.get(tabId)?.hostname === currentHost) {
      return {
        ok: false,
        filledUsername: false,
        filledPassword: false,
        error: '当前标签页曾跳过证书校验，出于安全限制已阻止填充密码',
      }
    }

    const script = `((user, pass, expectedOrigin) => {
      if (window.location.origin !== expectedOrigin) {
        return { ok: false, filledUsername: false, filledPassword: false, error: '当前页面域名发生变化，已阻止填充密码' };
      }
      const isEditableVisible = (el) => {
        if (!el || el.disabled || el.readOnly) return false;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const setNativeValue = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        el.focus();
        if (setter) {
          setter.call(el, val);
        } else {
          el.value = val;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const isUsernameCandidateEl = (inp) => {
        if (!isEditableVisible(inp)) return false;
        const t = (inp.getAttribute('type') || 'text').toLowerCase();
        if (!['', 'text', 'email', 'tel'].includes(t)) return false;
        const role = (inp.getAttribute('role') || '').toLowerCase();
        if (role === 'searchbox') return false;
        const auto = (inp.getAttribute('autocomplete') || '').toLowerCase();
        if (auto === 'one-time-code') return false;
        const hint = [inp.name, inp.id, inp.placeholder, inp.getAttribute('aria-label') || '', auto].join(' ');
        if (/otp|captcha|code|verify|sms|totp|search|query|keyword|filter|搜索|查找/i.test(hint)) return false;
        return true;
      };
      const isPasswordCandidateEl = (inp) =>
        Boolean(inp && inp.tagName === 'INPUT' && (inp.getAttribute('type') || '').toLowerCase() === 'password' && isEditableVisible(inp));
      const findBestUsernameEl = (scope, beforeEl) => {
        const allInputs = Array.from(scope.querySelectorAll('input'));
        const limitIdx = beforeEl ? allInputs.indexOf(beforeEl) : -1;
        const candidates = [];
        for (let i = 0; i < allInputs.length; i += 1) {
          const inp = allInputs[i];
          if (beforeEl && inp === beforeEl) continue;
          if (limitIdx >= 0 && i > limitIdx) continue;
          if (!isUsernameCandidateEl(inp)) continue;
          candidates.push(inp);
        }
        const preferred = candidates.find((inp) => {
          const auto = (inp.getAttribute('autocomplete') || '').toLowerCase();
          const t = (inp.getAttribute('type') || '').toLowerCase();
          return auto.includes('username') || auto.includes('email') || t === 'email';
        });
        return preferred || candidates[candidates.length - 1] || null;
      };
      const allPwInputs = Array.from(document.querySelectorAll('input[type="password"]')).filter(isEditableVisible);
      const activeEl = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
      let pwEl = null;
      let userEl = null;

      if (activeEl && isPasswordCandidateEl(activeEl)) {
        pwEl = activeEl;
        userEl = findBestUsernameEl(pwEl.form || document, pwEl);
      } else if (activeEl && isUsernameCandidateEl(activeEl)) {
        userEl = activeEl;
        const scope = userEl.form || document;
        const scopedPws = Array.from(scope.querySelectorAll('input[type="password"]')).filter(isEditableVisible);
        const scopedInputs = Array.from(scope.querySelectorAll('input'));
        const userIdx = scopedInputs.indexOf(userEl);
        pwEl =
          scopedPws.find((pw) => {
            const idx = scopedInputs.indexOf(pw);
            return userIdx < 0 || idx > userIdx;
          }) ||
          scopedPws[0] ||
          allPwInputs[0] ||
          null;
      } else {
        pwEl = allPwInputs[0] || null;
        if (pwEl) {
          userEl = findBestUsernameEl(pwEl.form || document, pwEl);
        } else if (user) {
          userEl = findBestUsernameEl(document, null);
        }
      }

      if (!pwEl && (!user || !userEl)) {
        return { ok: false, filledUsername: false, filledPassword: false, error: '当前页面未检测到可输入的账号或密码框' };
      }
      let filledUsername = false;
      let filledPassword = false;
      if (user && userEl) {
        setNativeValue(userEl, user);
        filledUsername = true;
      }
      if (pwEl) {
        setNativeValue(pwEl, pass);
        filledPassword = true;
      }
      if (!filledUsername && !filledPassword) {
        return { ok: false, filledUsername: false, filledPassword: false, error: '当前页面未检测到可输入的账号或密码框' };
      }
      return { ok: true, filledUsername, filledPassword };
    })(${JSON.stringify(cred.entry.username)}, ${JSON.stringify(cred.password)}, ${JSON.stringify(cred.entry.origin)})`

    try {
      const result = (await view.webContents.executeJavaScriptInIsolatedWorld(
        901,
        [{ code: script }],
        true,
      )) as PasswordFillResult
      if (result?.ok) {
        await this.passwordVault.touchLastUsed(workspaceId, entryId)
      }
      return result ?? { ok: false, filledUsername: false, filledPassword: false }
    } catch {
      return {
        ok: false,
        filledUsername: false,
        filledPassword: false,
        error: '向页面填充凭据时发生异常',
      }
    }
  }

  async copyPasswordToClipboard(workspaceId: WorkspaceId, entryId: string): Promise<boolean> {
    const cred = await this.passwordVault.getDecryptedCredential(workspaceId, entryId)
    if (!cred) return false

    await clipboard.writeText(cred.password)
    this.lastCopiedPassword = cred.password
    if (this.clipboardClearTimer) {
      clearTimeout(this.clipboardClearTimer)
    }
    this.clipboardClearTimer = setTimeout(() => {
      void (async () => {
        const expected = this.lastCopiedPassword
        const current = await clipboard.readText().catch(() => '')
        if (expected && current === expected) {
          clipboard.clear()
        }
        this.lastCopiedPassword = null
        this.clipboardClearTimer = null
      })()
    }, 30_000)
    return true
  }

  async revealPasswordCredential(
    workspaceId: WorkspaceId,
    entryId: string,
  ): Promise<string | null> {
    const cred = await this.passwordVault.getDecryptedCredential(workspaceId, entryId)
    return cred ? cred.password : null
  }

  async captureTabPage(
    windowId: WindowId,
    tabId: TabId,
    mode: CapturePageMode = 'full-page',
  ): Promise<CapturePageResult> {
    const view = this.tabViews.get(tabId)
    const win = this.windows.get(windowId) ?? this.getFocusedManagedWindow()
    const isWebTab = Boolean(view && !view.webContents.isDestroyed() && this.shouldShowTabView(tabId, view))
    const targetWc = isWebTab ? view!.webContents : win?.chromeView.webContents

    if (!targetWc || targetWc.isDestroyed()) {
      throw new Error('没有可截图的页面视图')
    }

    const captureFrame = async (): Promise<Electron.NativeImage> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const img = await targetWc.capturePage()
          if (!img.isEmpty()) return img
        } catch {
          // Retry once if surface is momentarily swapping
        }
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 120))
          if (targetWc.isDestroyed()) break
        }
      }
      return targetWc.capturePage()
    }

    if (mode === 'full-page' && isWebTab) {
      let prepared:
        | {
            kind: 'window' | 'container' | 'none'
            viewportWidth: number
            viewportHeight: number
            scrollHeight: number
            containerTop: number
            containerHeight: number
          }
        | undefined
      try {
        prepared = (await targetWc.executeJavaScriptInIsolatedWorld(LONG_CAPTURE_WORLD_ID, [
          { code: buildPrepareLongCaptureScript() },
        ])) as typeof prepared
      } catch {
        prepared = undefined
      }

      if (prepared && prepared.kind !== 'none') {
        const effectivePageH = Math.min(prepared.scrollHeight, MAX_FULL_PAGE_CSS_HEIGHT)
        const visibleH =
          prepared.kind === 'container' ? prepared.containerHeight : prepared.viewportHeight

        if (effectivePageH > visibleH + 20) {
          try {
            await new Promise((resolve) => setTimeout(resolve, 160))
            const firstImgRaw = await captureFrame()
            const firstRawSize = firstImgRaw.getSize()
            if (firstRawSize.width > 0 && firstRawSize.height > 0) {
              const dpr = win ? screen.getDisplayMatching(win.baseWindow.getBounds()).scaleFactor : 1
              const downsample = dpr > 1 && effectivePageH > 5000 ? 1 / dpr : 1
              const frame0Img =
                downsample < 1
                  ? firstImgRaw.resize({ width: Math.max(1, Math.round(firstRawSize.width * downsample)) })
                  : firstImgRaw
              const frame0Size = frame0Img.getSize()
              const targetPixelWidth = frame0Size.width

              const isContainer = prepared.kind === 'container'
              const crop0 = computeStitchCrop({
                frameHeightPx: frame0Size.height,
                viewportHeightCss: prepared.viewportHeight,
                actualScrollCss: 0,
                coveredBottomCss: 0,
                isFirstFrame: true,
                ...(isContainer
                  ? {
                      containerTopCss: prepared.containerTop,
                      containerHeightCss: prepared.containerHeight,
                    }
                  : {}),
              })

              const slices: BitmapSlice[] = [
                {
                  width: frame0Size.width,
                  height: frame0Size.height,
                  bitmap: frame0Img.toBitmap(),
                  cropTopPx: crop0.cropTopPx,
                  cropHeightPx: crop0.cropHeightPx,
                },
              ]
              let coveredBottomCss = crop0.nextCoveredBottomCss
              let prevActualY = 0
              let latestImg = frame0Img
              let latestMetrics = {
                viewportHeight: prepared.viewportHeight,
                containerTop: prepared.containerTop,
                containerHeight: prepared.containerHeight,
              }

              for (let step = 1; step < MAX_FULL_PAGE_FRAMES; step++) {
                if (targetWc.isDestroyed()) break
                if (coveredBottomCss >= Math.min(prepared.scrollHeight, MAX_FULL_PAGE_CSS_HEIGHT) - 2) {
                  break
                }
                if (step === 1) {
                  await targetWc
                    .executeJavaScriptInIsolatedWorld(LONG_CAPTURE_WORLD_ID, [
                      { code: HIDE_FIXED_OVERLAYS_SCRIPT },
                    ])
                    .catch(() => undefined)
                }

                const scrollRes = (await targetWc.executeJavaScriptInIsolatedWorld(
                  LONG_CAPTURE_WORLD_ID,
                  [{ code: buildScrollLongCaptureScript(coveredBottomCss) }],
                )) as {
                  actualY: number
                  scrollHeight: number
                  viewportHeight: number
                  containerTop: number
                  containerHeight: number
                } | null

                if (!scrollRes || scrollRes.actualY <= prevActualY + 1) {
                  break
                }
                prevActualY = scrollRes.actualY
                latestMetrics = {
                  viewportHeight: scrollRes.viewportHeight,
                  containerTop: scrollRes.containerTop,
                  containerHeight: scrollRes.containerHeight,
                }

                // Allow lazy-loaded images & compositor frame to paint cleanly
                await new Promise((resolve) => setTimeout(resolve, 180))
                if (targetWc.isDestroyed()) break

                const stepRaw = await captureFrame()
                const stepRawSize = stepRaw.getSize()
                if (stepRawSize.width <= 0 || stepRawSize.height <= 0) break

                const stepImg =
                  stepRawSize.width !== targetPixelWidth
                    ? stepRaw.resize({ width: targetPixelWidth })
                    : stepRaw
                const stepSize = stepImg.getSize()
                latestImg = stepImg

                const crop = computeStitchCrop({
                  frameHeightPx: stepSize.height,
                  viewportHeightCss: scrollRes.viewportHeight,
                  actualScrollCss: scrollRes.actualY,
                  coveredBottomCss,
                  isFirstFrame: false,
                  ...(isContainer
                    ? {
                        containerTopCss: scrollRes.containerTop,
                        containerHeightCss: scrollRes.containerHeight,
                      }
                    : {}),
                })
                coveredBottomCss = crop.nextCoveredBottomCss
                if (crop.cropHeightPx > 0) {
                  slices.push({
                    width: stepSize.width,
                    height: stepSize.height,
                    bitmap: stepImg.toBitmap(),
                    cropTopPx: crop.cropTopPx,
                    cropHeightPx: crop.cropHeightPx,
                  })
                }

                const cappedMax = Math.min(scrollRes.scrollHeight, MAX_FULL_PAGE_CSS_HEIGHT)
                if (coveredBottomCss >= cappedMax - 2) {
                  break
                }
              }

              // Include any bottom footer below an inner scroll container
              if (isContainer) {
                const latestSize = latestImg.getSize()
                const scaleY = latestSize.height / Math.max(1, latestMetrics.viewportHeight)
                const footerStartPx = Math.round(
                  (latestMetrics.containerTop + latestMetrics.containerHeight) * scaleY,
                )
                const footerHeightPx = latestSize.height - footerStartPx
                if (footerHeightPx > 4) {
                  slices.push({
                    width: latestSize.width,
                    height: latestSize.height,
                    bitmap: latestImg.toBitmap(),
                    cropTopPx: footerStartPx,
                    cropHeightPx: footerHeightPx,
                  })
                }
              }

              if (slices.length === 1) {
                return {
                  dataUrl: firstImgRaw.toDataURL(),
                  width: firstRawSize.width,
                  height: firstRawSize.height,
                }
              }

              const stitched = stitchBitmapSlices(slices)
              if (stitched.width > 0 && stitched.height > 0) {
                const outImg = nativeImage.createFromBitmap(stitched.bitmap, {
                  width: stitched.width,
                  height: stitched.height,
                })
                if (!outImg.isEmpty()) {
                  return {
                    dataUrl: outImg.toDataURL(),
                    width: stitched.width,
                    height: stitched.height,
                  }
                }
              }
            }
          } catch {
            // Fall through cleanly to viewport capture below
          } finally {
            if (!targetWc.isDestroyed()) {
              await targetWc
                .executeJavaScriptInIsolatedWorld(LONG_CAPTURE_WORLD_ID, [
                  { code: RESTORE_LONG_CAPTURE_SCRIPT },
                ])
                .catch(() => undefined)
            }
          }
        } else {
          // Short page (no scroll needed) -> clean up state and fall through to fast viewport capture
          if (!targetWc.isDestroyed()) {
            await targetWc
              .executeJavaScriptInIsolatedWorld(LONG_CAPTURE_WORLD_ID, [
                { code: RESTORE_LONG_CAPTURE_SCRIPT },
              ])
              .catch(() => undefined)
          }
        }
      }
    }

    const image = await captureFrame()
    const size = image.getSize()
    return {
      dataUrl: image.toDataURL(),
      width: size.width,
      height: size.height,
    }
  }

  async getTabSelectionText(tabId: TabId): Promise<string> {
    const view = this.tabViews.get(tabId)
    if (!view || view.webContents.isDestroyed() || !this.shouldShowTabView(tabId, view)) {
      return ''
    }
    try {
      const res = (await view.webContents.executeJavaScript(
        'window.getSelection()?.toString()?.trim() || ""',
      )) as unknown
      return typeof res === 'string' ? res : ''
    } catch {
      return ''
    }
  }

  async translateTabPage(
    workspaceId: WorkspaceId,
    tabId: TabId,
    targetLang: string,
    mode: TranslatePageMode,
  ): Promise<TranslatePageResult> {
    if (this.tabIdToWorkspaceId.get(tabId) !== workspaceId) {
      throw new Error('目标标签页不属于当前工作区')
    }
    if (!/^[a-zA-Z]{2,8}(-[a-zA-Z0-9]{2,8})*$/.test(targetLang.trim())) {
      throw new Error('不支持的目标语言格式')
    }
    const view = this.tabViews.get(tabId)
    if (!view || view.webContents.isDestroyed() || !this.shouldShowTabView(tabId, view)) {
      throw new Error('当前标签页为主页或尚未加载网页，请打开目标网页后再整页翻译')
    }
    const seq = (this.tabTranslateSeq.get(tabId) ?? 0) + 1
    this.tabTranslateSeq.set(tabId, seq)
    const startUrl = view.webContents.getURL()

    const rawItems = (await view.webContents.executeJavaScriptInIsolatedWorld(902, [
      { code: EXTRACT_PAGE_TEXTS_SCRIPT },
    ])) as Array<{
      id: number
      text: string
    }>
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return { translatedCount: 0, mode }
    }
    const items = rawItems
      .filter((item) => typeof item?.id === 'number' && typeof item?.text === 'string')
      .slice(0, 320)
      .map((item) => ({ id: item.id, text: item.text.slice(0, 4000) }))
    if (items.length === 0) {
      return { translatedCount: 0, mode }
    }
    const translated = await translateTexts(
      items.map((item) => item.text),
      targetLang.trim(),
      this.createWorkspaceFetch(workspaceId),
      workspaceId,
    )
    const currentView = this.tabViews.get(tabId)
    if (!currentView || currentView.webContents.isDestroyed()) {
      return { translatedCount: 0, mode }
    }
    if (this.tabTranslateSeq.get(tabId) !== seq) {
      return { translatedCount: 0, mode }
    }
    if (currentView.webContents.getURL() !== startUrl) {
      throw new Error('页面已跳转，请在新页面重新翻译')
    }
    const entries = items.map((item, idx) => ({
      id: item.id,
      translated: translated[idx] ?? item.text,
    }))
    const applied = (await currentView.webContents.executeJavaScriptInIsolatedWorld(902, [
      { code: buildApplyTranslationsScript(entries, mode) },
    ])) as number
    return {
      translatedCount: typeof applied === 'number' ? applied : entries.length,
      mode,
    }
  }

  async restoreTabPageTranslation(workspaceId: WorkspaceId, tabId: TabId): Promise<void> {
    if (this.tabIdToWorkspaceId.get(tabId) !== workspaceId) {
      throw new Error('目标标签页不属于当前工作区')
    }
    this.tabTranslateSeq.set(tabId, (this.tabTranslateSeq.get(tabId) ?? 0) + 1)
    const view = this.tabViews.get(tabId)
    if (!view || view.webContents.isDestroyed()) return
    await view.webContents.executeJavaScriptInIsolatedWorld(902, [
      { code: RESTORE_PAGE_TRANSLATIONS_SCRIPT },
    ])
  }

  async downloadChromeStoreCrx(workspaceId: WorkspaceId, extensionId: string): Promise<Buffer> {
    const prodVersion = process.versions.chrome || '134.0.0.0'
    const crxUrl = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=${encodeURIComponent(prodVersion)}&acceptformat=crx2,crx3&x=id%3D${encodeURIComponent(extensionId)}%26uc`
    const ses = this.getWorkspaceSession(workspaceId)
    const res = await ses.fetch(crxUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': this.getDefaultUserAgent(),
      },
    })
    if (!res.ok) {
      throw new Error(
        `从 Chrome 应用商店下载扩展失败 (HTTP ${res.status})。请检查当前工作区是否已开启可访问 Google 的代理，或先下载离线 .crx 安装`,
      )
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 16 || buf.subarray(0, 4).toString('ascii') !== 'Cr24') {
      throw new Error(
        '下载返回的不是有效的 CRX 扩展包，请确认扩展 ID 正确且当前工作区可正常访问 Chrome 应用商店',
      )
    }
    return buf
  }

  private isTabAttachedElsewhere(tabId: TabId, targetWindowId: WindowId): boolean {
    for (const [winId, win] of this.windows.entries()) {
      if (winId !== targetWindowId && win.attachedTabId === tabId) {
        return true
      }
    }
    return false
  }

  private async ensureActiveTabForWorkspace(
    workspaceId: WorkspaceId,
    windowId: WindowId,
    safeRecoveryMode = false,
  ): Promise<void> {
    const tabs = this.tabLifecycle.getTabs(workspaceId)
    if (tabs.length === 0) {
      await this.tabLifecycle.createTab({ workspaceId, activate: true }, windowId)
      return
    }
    if (safeRecoveryMode) {
      const safeTab = tabs.find(
        (t) =>
          t.url === NEW_TAB_URL &&
          (!t.snapshot?.url || t.snapshot.url === NEW_TAB_URL) &&
          !this.isTabAttachedElsewhere(t.id, windowId),
      )
      if (safeTab) {
        await this.tabLifecycle.activateTab(workspaceId, safeTab.id, windowId)
        return
      }
      await this.tabLifecycle.createTab({ workspaceId, url: NEW_TAB_URL, activate: true }, windowId)
      return
    }
    const activeId = this.tabLifecycle.getActiveTabId(workspaceId) ?? tabs[0]!.id
    if (this.isTabAttachedElsewhere(activeId, windowId)) {
      const sourceTab = tabs.find((t) => t.id === activeId)
      const fallbackUrl =
        sourceTab?.url && /^https?:\/\//i.test(sourceTab.url) ? sourceTab.url : undefined
      await this.tabLifecycle.createTab({ workspaceId, url: fallbackUrl, activate: true }, windowId)
      return
    }
    await this.tabLifecycle.activateTab(workspaceId, activeId, windowId)
  }

  private buildManagedOriginBarDataUrl(workspaceName: string, currentUrl: string): string {
    const escapeText = (raw: string): string =>
      raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')

    const trimmedUrl = (currentUrl || '').trim()
    let originText = trimmedUrl || 'about:blank'
    let lockSymbol = '⚠️'
    let lockColor = '#b91c1c'
    let lockTitle = '非 HTTPS 连接'

    if (!trimmedUrl || trimmedUrl.toLowerCase() === 'about:blank') {
      originText = 'about:blank'
      lockSymbol = '🌐'
      lockColor = '#475569'
      lockTitle = '空白页'
    } else if (trimmedUrl.toLowerCase().startsWith('blob:')) {
      const inner = trimmedUrl.slice('blob:'.length)
      try {
        const innerParsed = new URL(inner)
        const innerHttps = innerParsed.protocol === 'https:'
        const innerOrigin =
          innerParsed.origin && innerParsed.origin !== 'null' ? innerParsed.origin : inner
        originText = `blob · ${innerOrigin}`
        lockSymbol = innerHttps ? '🔒' : '⚠️'
        lockColor = innerHttps ? '#15803d' : '#b91c1c'
        lockTitle = innerHttps ? 'HTTPS 安全预览' : 'HTTP 预览'
      } catch {
        originText = 'blob'
      }
    } else {
      try {
        const parsed = new URL(trimmedUrl)
        const isHttps = parsed.protocol === 'https:'
        originText = parsed.origin && parsed.origin !== 'null' ? parsed.origin : trimmedUrl
        if (isHttps) {
          lockSymbol = '🔒'
          lockColor = '#15803d'
          lockTitle = 'HTTPS 安全连接'
        }
      } catch {
        originText = trimmedUrl
      }
    }

    const html = `<!doctype html>
<html>
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" />
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 36px; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif; }
    body {
      display: flex; align-items: center; gap: 8px; padding: 0 12px;
      background: #f1f5f9; color: #0f172a; border-bottom: 1px solid #cbd5e1;
      font-size: 12px; user-select: none; -webkit-user-select: none;
    }
    .ws {
      padding: 2px 8px; border-radius: 999px; background: #e2e8f0; color: #1e293b;
      font-weight: 600; flex-shrink: 0; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .lock { color: ${lockColor}; flex-shrink: 0; font-size: 12px; }
    .origin {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #334155;
    }
  </style>
</head>
<body>
  <span class="ws">${escapeText(workspaceName)}</span>
  <span class="lock" title="${lockTitle}">${lockSymbol}</span>
  <span class="origin">${escapeText(originText)}</span>
</body>
</html>`
    return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
  }

  private handleWebContentsWindowOpen(
    workspaceId: WorkspaceId,
    sourceTabId: TabId,
    details: Electron.HandlerDetails,
    sourceWc?: WebContents,
  ): Electron.WindowOpenHandlerResponse {
    const decision = resolveWindowOpenDecision({
      url: details.url,
      disposition: details.disposition,
      features: details.features,
      frameName: details.frameName,
      hasPostBody: Boolean(details.postBody),
    })
    if (decision.action === 'external') {
      if (!this.isTabAiGuarded(sourceTabId)) {
        const sourceUrl =
          (sourceWc && !sourceWc.isDestroyed() ? sourceWc.getURL() : '') ||
          details.referrer?.url ||
          ''
        void this.handleExternalProtocolRequest(workspaceId, sourceTabId, decision.url, sourceUrl)
      }
      return { action: 'deny' }
    }
    if (decision.action === 'deny') {
      return { action: 'deny' }
    }

    if (
      decision.action === 'popup' &&
      this.managedPopupWindows.size < BrowserWindowManager.MAX_MANAGED_POPUP_WINDOWS
    ) {
      const ses = this.getWorkspaceSession(workspaceId)
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: decision.width,
          height: decision.height,
          autoHideMenuBar: true,
          webPreferences: {
            preload: join(__dirname, '../preload/tab.cjs'),
            session: ses,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
        createWindow: (options) =>
          this.createManagedPopupWindow(workspaceId, sourceTabId, decision.url, decision, options),
      }
    }

    if (/^https?:\/\//i.test(decision.url)) {
      const targetWinId =
        [...this.windows.values()].find((w) => w.attachedTabId === sourceTabId)?.id ??
        this.windows.keys().next().value
      void this.tabLifecycle.createTab(
        {
          workspaceId,
          url: decision.url,
          activate: decision.action === 'tab' ? decision.activate : true,
        },
        targetWinId,
      )
    }
    return { action: 'deny' }
  }

  private createManagedPopupWindow(
    workspaceId: WorkspaceId,
    sourceTabId: TabId,
    initialUrl: string,
    size: { width: number; height: number; isOAuth: boolean },
    options: Electron.BrowserWindowConstructorOptions,
  ): WebContents {
    const ws = this.workspaceService.get(workspaceId)
    const workspaceName = ws?.name ?? workspaceId
    const ORIGIN_BAR_HEIGHT = 36
    const defaultTitlePrefix = size.isOAuth ? '安全登录' : '弹出窗口'

    const popupWin = new BaseWindow({
      width: size.width,
      height: size.height,
      minWidth: 360,
      minHeight: 400,
      autoHideMenuBar: true,
      title: `${defaultTitlePrefix} · ${workspaceName}`,
    })
    if (process.platform !== 'darwin') {
      popupWin.setMenuBarVisibility(false)
    }
    this.managedPopupWindows.add(popupWin)

    const originBarView = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        javascript: false,
      },
    })
    originBarView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    const popupView = new WebContentsView({
      webContents: (options as unknown as { webContents?: WebContents }).webContents,
      webPreferences: options.webPreferences,
    } as Electron.WebContentsViewConstructorOptions)

    popupWin.contentView.addChildView(originBarView)
    popupWin.contentView.addChildView(popupView)

    let popupHtmlFullscreen = false
    let popupWasFullScreen = false

    const syncBounds = (): void => {
      if (popupWin.isDestroyed()) return
      const [w, h] = popupWin.getContentSize()
      const width = Math.max(200, w ?? size.width)
      const height = Math.max(200, h ?? size.height)
      if (popupHtmlFullscreen) {
        originBarView.setVisible(false)
        popupView.setBounds({ x: 0, y: 0, width, height })
        return
      }
      originBarView.setVisible(true)
      originBarView.setBounds({ x: 0, y: 0, width, height: ORIGIN_BAR_HEIGHT })
      popupView.setBounds({
        x: 0,
        y: ORIGIN_BAR_HEIGHT,
        width,
        height: Math.max(100, height - ORIGIN_BAR_HEIGHT),
      })
    }
    syncBounds()
    popupWin.on('resize', syncBounds)
    popupWin.on('enter-full-screen', syncBounds)
    popupWin.on('leave-full-screen', () => {
      if (popupHtmlFullscreen) {
        popupHtmlFullscreen = false
        popupWasFullScreen = false
        if (!popupView.webContents.isDestroyed()) {
          void popupView.webContents
            .executeJavaScript('if (document.fullscreenElement) document.exitFullscreen().catch(() => {})')
            .catch(() => undefined)
        }
      }
      syncBounds()
    })

    if (!popupView.webContents.isDestroyed()) {
      popupView.webContents.on('enter-html-full-screen', () => {
        if (popupWin.isDestroyed()) return
        if (!popupHtmlFullscreen) {
          popupWasFullScreen = popupWin.isFullScreen()
        }
        popupHtmlFullscreen = true
        if (!popupWasFullScreen && !popupWin.isFullScreen()) {
          popupWin.setFullScreen(true)
        }
        syncBounds()
      })
      popupView.webContents.on('leave-html-full-screen', () => {
        if (popupWin.isDestroyed() || !popupHtmlFullscreen) return
        popupHtmlFullscreen = false
        const shouldExit = !popupWasFullScreen
        popupWasFullScreen = false
        syncBounds()
        if (shouldExit && popupWin.isFullScreen()) {
          popupWin.setFullScreen(false)
        }
      })
    }

    const updateOriginBar = (urlToShow: string): void => {
      if (popupWin.isDestroyed() || originBarView.webContents.isDestroyed()) return
      if (urlToShow.startsWith('data:text/html')) return
      void originBarView.webContents
        .loadURL(this.buildManagedOriginBarDataUrl(workspaceName, urlToShow))
        .catch(() => undefined)
    }
    updateOriginBar(initialUrl)

    const childWc = popupView.webContents
    const effectiveUa = ws?.isolation.userAgent?.trim() || this.getDefaultUserAgent()
    const loadDeferredPopupHtml = (html: string): void => {
      setImmediate(() => {
        if (!childWc || childWc.isDestroyed()) return
        void childWc
          .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
          .catch(() => undefined)
      })
    }

    if (childWc && !childWc.isDestroyed()) {
      try {
        childWc.setUserAgent(resolveEffectiveUserAgentForUrl(effectiveUa, initialUrl))
        if (ws?.isolation.webrtcPolicy) {
          childWc.setWebRTCIPHandlingPolicy(ws.isolation.webrtcPolicy)
        }
      } catch {
        // Ignore transient WebContents setup error
      }
      childWc.on('did-start-navigation', (details) => {
        if (details.isMainFrame && details.url && !details.url.startsWith('data:')) {
          this.syncWebContentsUserAgentForUrl(childWc, workspaceId, details.url)
        }
      })
      childWc.on('will-navigate', (event, navUrl) => {
        if (navUrl.startsWith('data:text/html')) return
        if (!isSafeWebNavigationUrl(navUrl, { allowAboutBlank: true, allowBlob: true })) {
          event.preventDefault()
          if (isAllowedExternalProtocolUrl(navUrl)) {
            void this.handleExternalProtocolRequest(
              workspaceId,
              sourceTabId,
              navUrl,
              childWc.getURL(),
            )
          }
          return
        }
        if (/^https?:\/\//i.test(navUrl)) {
          const blockReason = this.getWorkspaceProxyBlockReason(workspaceId)
          if (blockReason) {
            event.preventDefault()
            const html = buildLoadErrorHtml({
              url: navUrl,
              errorCode: -20,
              errorDescription: 'ERR_PROXY_FAIL_CLOSED',
              workspaceName,
              proxyMode: ws?.proxy.mode ?? 'managed-node',
              proxyBlockedReason: blockReason,
            })
            loadDeferredPopupHtml(html)
            return
          }
          this.syncWebContentsUserAgentForUrl(childWc, workspaceId, navUrl)
        }
        updateOriginBar(navUrl)
      })
      childWc.on('will-frame-navigate', (details) => {
        if (!details.isMainFrame && isAllowedExternalProtocolUrl(details.url)) {
          details.preventDefault()
          void this.handleExternalProtocolRequest(
            workspaceId,
            sourceTabId,
            details.url,
            childWc.getURL(),
          )
        }
      })
      childWc.on('will-redirect', (event, navUrl, _isInPlace, isMainFrame) => {
        if (!isMainFrame) return
        if (isAllowedExternalProtocolUrl(navUrl)) {
          event.preventDefault()
          void this.handleExternalProtocolRequest(
            workspaceId,
            sourceTabId,
            navUrl,
            childWc.getURL(),
          )
          return
        }
        if (/^https?:\/\//i.test(navUrl)) {
          this.syncWebContentsUserAgentForUrl(childWc, workspaceId, navUrl)
        }
      })
      childWc.on('did-navigate', (_e, navUrl) => updateOriginBar(navUrl))
      childWc.on('did-navigate-in-page', (_e, navUrl) => updateOriginBar(navUrl))
      childWc.on('did-redirect-navigation', (_e, navUrl) => updateOriginBar(navUrl))
      childWc.on('page-title-updated', (_e, title) => {
        if (popupWin.isDestroyed() || childWc.isDestroyed()) return
        if (childWc.getURL().startsWith('data:text/html')) return
        const safeTitle = sanitizeTabTitle(title)
        if (safeTitle) {
          popupWin.setTitle(`${safeTitle} · ${workspaceName}`)
        }
      })
      childWc.on('select-bluetooth-device', (event, _devices, callback) => {
        event.preventDefault()
        callback('')
      })
      childWc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (childWc.isDestroyed() || !isMainFrame) return
        if (errorCode === -3 || !validatedURL || validatedURL.startsWith('data:')) return
        const html = buildLoadErrorHtml({
          url: validatedURL,
          errorCode,
          errorDescription,
          workspaceName,
          proxyMode: ws?.proxy.mode ?? 'system',
        })
        loadDeferredPopupHtml(html)
      })
      childWc.on('render-process-gone', (_e, details) => {
        if (details.reason === 'clean-exit' || childWc.isDestroyed()) return
        const url = childWc.getURL()
        this.onCrashLog?.('popup-render-process-gone', {
          workspaceId,
          sourceTabId,
          url,
          reason: details.reason,
          exitCode: details.exitCode,
        })
        const html = buildTabCrashedHtml({
          url: url && !url.startsWith('data:') ? url : 'about:blank',
          reason: details.reason,
          exitCode: details.exitCode,
          workspaceName,
        })
        loadDeferredPopupHtml(html)
      })
      childWc.on('destroyed', () => {
        if (!popupWin.isDestroyed()) popupWin.close()
      })
      childWc.setWindowOpenHandler((nestedDetails) =>
        this.handleWebContentsWindowOpen(workspaceId, sourceTabId, nestedDetails, childWc),
      )
    }

    popupWin.on('closed', () => {
      this.managedPopupWindows.delete(popupWin)
      if (!originBarView.webContents.isDestroyed()) {
        originBarView.webContents.close({ waitForBeforeUnload: false })
      }
      if (childWc && !childWc.isDestroyed()) {
        childWc.close({ waitForBeforeUnload: false })
      }
    })

    return childWc
  }

  private wireWebContentsEvents(tabId: TabId, workspaceId: WorkspaceId, view: WebContentsView): void {
    const wc = view.webContents

    wc.setWindowOpenHandler((details) =>
      this.handleWebContentsWindowOpen(workspaceId, tabId, details, wc),
    )

    const syncNav = (inPage = false): void => {
      if (wc.isDestroyed()) return
      const currentUrl = wc.getURL()
      if (currentUrl.startsWith('data:text/html')) return
      if ([...this.windows.values()].some((win) => win.attachedTabId === tabId && !win.overlayOpen)) {
        this.revealActiveView(tabId, view)
      }
      this.pendingCertErrors.delete(tabId)
      this.failedTabUrls.delete(tabId)
      const certEntry = this.allowedInsecureCertByTab.get(tabId)
      if (certEntry) {
        const currentHost = normalizeCertHost(currentUrl)
        if (!currentHost || currentHost !== certEntry.hostname) {
          this.allowedInsecureCertByTab.delete(tabId)
          this.closePartitionConnections(certEntry.partition)
          for (const winId of this.windows.keys()) {
            this.pushSnapshotToWindow(winId, true)
          }
        }
      }
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, {
        url: currentUrl,
        title: currentUrl === NEW_TAB_URL ? '新标签页' : wc.getTitle() || currentUrl,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
      })
      if (currentUrl !== NEW_TAB_URL) {
        void this.historyService?.recordVisit(workspaceId, {
          url: currentUrl,
          title: wc.getTitle(),
          tabId,
          inPage,
        })
      }
      this.meetingCopilotService?.onTabNavigatedOrActivated(tabId, workspaceId, currentUrl)
    }

    wc.on('enter-html-full-screen', () => {
      this.handleEnterHtmlFullScreen(tabId)
    })

    wc.on('leave-html-full-screen', () => {
      this.handleLeaveHtmlFullScreen(tabId)
    })

    wc.on('dom-ready', () => {
      if (wc.isDestroyed()) return
      const attachedWin = [...this.windows.values()].find(
        (w) => !w.baseWindow.isDestroyed() && w.attachedTabId === tabId && !w.overlayOpen,
      )
      if (attachedWin) {
        this.revealActiveView(tabId, view)
        view.setBounds(this.getEffectiveTabBounds(attachedWin, tabId))
        wc.setBackgroundThrottling(false)
        wc.invalidate()
      }
    })

    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && details.url && !details.url.startsWith('data:')) {
        this.bumpTabNavSeq(tabId)
        this.syncWebContentsUserAgentForUrl(wc, workspaceId, details.url)
      }
    })

    wc.on('certificate-error', (event, url, error, certificate, callback, isMainFrame) => {
      if (wc.isDestroyed()) {
        // Do not call callback(false) synchronously here; let Electron deny safely on unwind.
        return
      }
      try {
        const hostname = normalizeCertHost(url)
        const partition = this.workspaceService.get(workspaceId)?.partition
        if (hostname && partition) {
          this.observedBadCertByPartitionHost.set(`${partition}|${hostname}`, {
            error,
            subject: certificate?.subjectName,
            issuer: certificate?.issuerName,
          })
        }
        const activeBypass = this.allowedInsecureCertByTab.get(tabId)
        if (
          hostname &&
          activeBypass &&
          activeBypass.hostname === hostname &&
          activeBypass.webContentsId === wc.id &&
          (!partition || activeBypass.partition === partition)
        ) {
          event.preventDefault()
          // Defer callback(true) to the next tick to prevent Electron 45 UAF SIGSEGV
          // when AllowCertificateError unwinds after synchronous subframe callback execution.
          setImmediate(() => {
            try {
              callback(true)
            } catch {
              // Ignore if navigation/WebContents already closed
            }
          })
          return
        }
        if (hostname && isMainFrame === true) {
          this.pendingCertErrors.set(tabId, {
            hostname,
            url,
            error,
            subject: certificate?.subjectName,
            issuer: certificate?.issuerName,
            token: randomUUID(),
          })
        }
        // Do NOT call event.preventDefault() or callback(false) synchronously here:
        // Electron denies the certificate cleanly on unwind, avoiding the Electron 45
        // subframe certificate-error UAF SIGSEGV.
      } catch {
        // Leave default Electron deny behavior intact
      }
    })

    wc.on('will-navigate', (event, navUrl) => {
      if (navUrl.startsWith('http://mulspace.internal/open-proxy-settings')) {
        event.preventDefault()
        let token = ''
        try {
          token = new URL(navUrl).searchParams.get('token') ?? ''
        } catch {
          return
        }
        const expected = this.pendingProxyActionTokens.get(tabId)
        if (!expected || !token || expected !== token) return
        const targetWin =
          [...this.windows.values()].find((w) => w.attachedTabId === tabId) ??
          this.getFocusedManagedWindow() ??
          this.windows.values().next().value
        if (targetWin && !targetWin.chromeView.webContents.isDestroyed()) {
          targetWin.chromeView.webContents.send(IPC_CHANNELS.CHROME_OPEN_PROXY_DIALOG)
        }
        return
      }
      if (navUrl.startsWith('http://mulspace.internal/proceed-unsafe')) {
        event.preventDefault()
        let token = ''
        try {
          token = new URL(navUrl).searchParams.get('token') ?? ''
        } catch {
          return
        }
        const pending = this.pendingCertErrors.get(tabId)
        if (!pending || !token || pending.token !== token) return

        const partition = this.workspaceService.get(workspaceId)?.partition ?? `persist:ws_${workspaceId}`
        this.bypassedBadCertPartitionHosts.add(`${partition}|${pending.hostname}`)
        this.allowedInsecureCertByTab.set(tabId, {
          hostname: pending.hostname,
          url: pending.url,
          partition,
          webContentsId: wc.id,
        })
        this.pendingCertErrors.delete(tabId)
        for (const winId of this.windows.keys()) {
          this.pushSnapshotToWindow(winId, true)
        }
        const ses = session.fromPartition(partition, { cache: true })
        this.installCertificateVerifyProc(partition, ses)
        void ses.closeAllConnections().catch(() => undefined).finally(() => {
          this.scheduleTabLoadUrl(tabId, wc, pending.url)
        })
        return
      }
      if (navUrl.startsWith('data:text/html')) return
      if (!isSafeWebNavigationUrl(navUrl, { allowAboutBlank: true, allowViewSource: true, allowBlob: true })) {
        event.preventDefault()
        if (isAllowedExternalProtocolUrl(navUrl)) {
          void this.handleExternalProtocolRequest(workspaceId, tabId, navUrl, wc.getURL())
        }
        return
      }
      if (/^https?:\/\//i.test(navUrl)) {
        if (this.isTabAiGuarded(tabId)) {
          try {
            if (isBlockedPrivateOrLocalHost(new URL(navUrl).hostname)) {
              event.preventDefault()
              return
            }
          } catch {
            event.preventDefault()
            return
          }
        }
        const blockReason = this.getWorkspaceProxyBlockReason(workspaceId)
        if (blockReason) {
          event.preventDefault()
          this.renderProxyBlockedErrorPage(workspaceId, tabId, wc, navUrl, blockReason)
          return
        }
        this.syncWebContentsUserAgentForUrl(wc, workspaceId, navUrl)
      }
    })

    wc.on('will-frame-navigate', (details) => {
      if (!details.isMainFrame && isAllowedExternalProtocolUrl(details.url)) {
        details.preventDefault()
        void this.handleExternalProtocolRequest(workspaceId, tabId, details.url, wc.getURL())
      }
    })

    wc.on('will-redirect', (event, navUrl, _isInPlace, isMainFrame) => {
      if (!isMainFrame) return
      if (isAllowedExternalProtocolUrl(navUrl)) {
        event.preventDefault()
        if (!this.isTabAiGuarded(tabId)) {
          void this.handleExternalProtocolRequest(workspaceId, tabId, navUrl, wc.getURL())
        }
        return
      }
      if (!this.isTabAiGuarded(tabId)) {
        if (/^https?:\/\//i.test(navUrl)) {
          this.syncWebContentsUserAgentForUrl(wc, workspaceId, navUrl)
        }
        return
      }
      if (!/^https?:\/\//i.test(navUrl)) {
        event.preventDefault()
        return
      }
      try {
        if (isBlockedPrivateOrLocalHost(new URL(navUrl).hostname)) {
          event.preventDefault()
          return
        }
      } catch {
        event.preventDefault()
        return
      }
      this.syncWebContentsUserAgentForUrl(wc, workspaceId, navUrl)
    })

    wc.on('did-navigate', () => syncNav(false))
    wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame !== false) {
        syncNav(true)
      }
    })
    wc.on('page-title-updated', (_e, title) => {
      if (wc.isDestroyed()) return
      const currentUrl = wc.getURL()
      if (currentUrl === NEW_TAB_URL) return
      const safeTitle = sanitizeTabTitle(title)
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, { title: safeTitle })
      void this.historyService?.updateMetadata(workspaceId, currentUrl, { title: safeTitle })
    })
    wc.on('page-favicon-updated', (_e, favicons) => {
      if (wc.isDestroyed()) return
      const rawFavicon = favicons[0]
      if (!rawFavicon) return
      const pageUrlAtEvent = wc.getURL()
      void this.fetchWorkspaceIconDataUrl(workspaceId, rawFavicon)
        .then((dataUrl) => {
          if (!dataUrl || wc.isDestroyed()) return
          const safeFavicon = sanitizeFaviconUrl(dataUrl)
          if (!safeFavicon) return
          const currentUrl = wc.getURL()
          let sameOrigin = currentUrl === pageUrlAtEvent
          if (!sameOrigin && currentUrl && pageUrlAtEvent) {
            try {
              sameOrigin = new URL(currentUrl).origin === new URL(pageUrlAtEvent).origin
            } catch {
              sameOrigin = false
            }
          }
          if (pageUrlAtEvent && currentUrl && !currentUrl.startsWith('data:') && !sameOrigin) return
          void this.tabLifecycle.updateTabMeta(workspaceId, tabId, { faviconUrl: safeFavicon })
          if (pageUrlAtEvent && !pageUrlAtEvent.startsWith('data:')) {
            void this.historyService?.updateMetadata(workspaceId, pageUrlAtEvent, {
              faviconUrl: safeFavicon,
            })
          }
        })
        .catch(() => undefined)
    })
    wc.on('did-start-loading', () => {
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, { loading: true })
    })
    wc.on('did-stop-loading', () => {
      if (wc.isDestroyed()) return
      const currentUrl = wc.getURL()
      if ([...this.windows.values()].some((win) => win.attachedTabId === tabId && !win.overlayOpen)) {
        this.revealActiveView(tabId, view)
      }
      if (!currentUrl || currentUrl.startsWith('data:text/html')) {
        void this.tabLifecycle.updateTabMeta(workspaceId, tabId, { loading: false })
        return
      }
      const pageTitle = currentUrl === NEW_TAB_URL ? '新标签页' : wc.getTitle() || currentUrl
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, {
        loading: false,
        url: currentUrl,
        title: pageTitle,
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
      })
      if (currentUrl !== NEW_TAB_URL) {
        void this.historyService?.recordVisit(workspaceId, {
          url: currentUrl,
          title: wc.getTitle(),
          tabId,
          inPage: false,
        })
      }
    })
    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (wc.isDestroyed() || !isMainFrame) return
      if (errorCode === -3 || !validatedURL || validatedURL.startsWith('data:')) return
      const ws = this.workspaceService.get(workspaceId)
      const blockReason = this.getWorkspaceProxyBlockReason(workspaceId)
      if (blockReason && /^https?:\/\//i.test(validatedURL)) {
        this.renderProxyBlockedErrorPage(workspaceId, tabId, wc, validatedURL, blockReason)
        return
      }

      let pendingCert = this.pendingCertErrors.get(tabId)
      if (!pendingCert && errorCode <= -200 && errorCode >= -217) {
        const hostname = normalizeCertHost(validatedURL)
        if (hostname) {
          pendingCert = {
            hostname,
            url: validatedURL,
            error: errorDescription,
            token: randomUUID(),
          }
          this.pendingCertErrors.set(tabId, pendingCert)
        }
      }

      this.failedTabUrls.set(tabId, validatedURL)
      const html = buildLoadErrorHtml({
        url: validatedURL,
        errorCode: pendingCert && errorCode === -20 ? -202 : errorCode,
        errorDescription: pendingCert ? pendingCert.error : errorDescription,
        workspaceName: ws?.name ?? workspaceId,
        proxyMode: ws?.proxy.mode ?? 'system',
        proceedUnsafeUrl: pendingCert
          ? `http://mulspace.internal/proceed-unsafe?token=${encodeURIComponent(pendingCert.token)}`
          : undefined,
        hostname: pendingCert?.hostname,
        certSubject: pendingCert?.subject,
        certIssuer: pendingCert?.issuer,
      })
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, {
        loading: false,
        url: validatedURL,
        title: pendingCert ? '您的连接不是私密连接（网站安全证书无效）' : '无法访问此网站',
      })
      this.scheduleTabLoadUrl(
        tabId,
        wc,
        `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
      )
    })
    wc.on('select-bluetooth-device', (event, _devices, callback) => {
      event.preventDefault()
      callback('')
    })
    wc.on('render-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit' || wc.isDestroyed()) return
      const wcUrl = wc.getURL()
      const currentTabUrl = this.tabLifecycle.getTab(workspaceId, tabId)?.url ?? ''
      const lastUrl =
        (wcUrl && !wcUrl.startsWith('data:') ? wcUrl : '') ||
        this.failedTabUrls.get(tabId) ||
        (currentTabUrl && !currentTabUrl.startsWith('data:') ? currentTabUrl : '')

      this.onCrashLog?.('tab-render-process-gone', {
        workspaceId,
        tabId,
        url: lastUrl,
        reason: details.reason,
        exitCode: details.exitCode,
      })

      if (lastUrl && !lastUrl.startsWith('data:')) {
        this.failedTabUrls.set(tabId, lastUrl)
      }
      const ws = this.workspaceService.get(workspaceId)
      const html = buildTabCrashedHtml({
        url: lastUrl || 'about:blank',
        reason: details.reason,
        exitCode: details.exitCode,
        workspaceName: ws?.name ?? workspaceId,
      })
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, {
        loading: false,
        ...(lastUrl ? { url: lastUrl } : {}),
        title: '页面进程异常退出',
      })
      this.scheduleTabLoadUrl(
        tabId,
        wc,
        `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
      )
    })
    wc.on('media-started-playing', () => {
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, { audible: true })
    })
    wc.on('media-paused', () => {
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, { audible: false })
    })
    wc.on('audio-state-changed', (event) => {
      void this.tabLifecycle.updateTabMeta(workspaceId, tabId, { audible: event.audible })
    })

    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const hostWin =
        [...this.windows.values()].find((w) => w.attachedTabId === tabId) ??
        this.getFocusedManagedWindow()
      if (hostWin?.overlayOpen) return
      if (input.key === 'F5') {
        event.preventDefault()
        this.reload(tabId, Boolean(input.control || input.shift || input.meta))
      } else if (input.key === 'F12') {
        event.preventDefault()
        this.openDevTools(tabId)
      }
    })

    wc.on('context-menu', (_event, params) => {
      if (wc.isDestroyed()) return
      const targetWin =
        [...this.windows.values()].find((w) => w.attachedTabId === tabId) ??
        this.windows.values().next().value
      if (!targetWin || targetWin.baseWindow.isDestroyed()) return

      const currentTab = this.tabLifecycle.getTab(workspaceId, tabId)
      const engineId = this.getSettings().defaultSearchEngine
      const engineLabel = getSearchEngineOption(engineId).shortLabel
      const pageUrl = wc.getURL()
      const items = buildPageContextMenuTemplate(
        {
          canGoBack: wc.navigationHistory.canGoBack(),
          canGoForward: wc.navigationHistory.canGoForward(),
          pageUrl,
          linkURL: params.linkURL,
          srcURL: params.srcURL,
          mediaType: params.mediaType,
          selectionText: params.selectionText,
          isEditable: params.isEditable,
          muted: Boolean(currentTab?.muted),
          searchEngineLabel: engineLabel,
          editFlags: params.editFlags,
        },
        {
          goBack: () => this.goBack(tabId),
          goForward: () => this.goForward(tabId),
          reload: () => this.reload(tabId, false),
          hardReload: () => this.reload(tabId, true),
          clearCacheAndReload: () => void this.clearCacheAndReload(workspaceId, tabId),
          openLinkInNewTab: (url) => {
            if (!isSafeWebNavigationUrl(url)) return
            void this.tabLifecycle.createTab({ workspaceId, url, activate: true }, targetWin.id)
          },
          copyText: (text) => {
            void clipboard.writeText(text)
          },
          copyImageAt: () => wc.copyImageAt(params.x, params.y),
          downloadUrl: (url) => {
            if (!isSafeWebNavigationUrl(url)) return
            wc.downloadURL(url)
          },
          searchSelection: (text) =>
            void this.tabLifecycle.createTab(
              {
                workspaceId,
                url: buildSearchQueryUrl(text, engineId),
                activate: true,
              },
              targetWin.id,
            ),
          undo: () => wc.undo(),
          redo: () => wc.redo(),
          cut: () => wc.cut(),
          copy: () => wc.copy(),
          paste: () => wc.paste(),
          pasteAndMatchStyle: () => wc.pasteAndMatchStyle(),
          deleteSelection: () => wc.delete(),
          selectAll: () => wc.selectAll(),
          toggleMute: () => void this.toggleMute(workspaceId, tabId),
          print: () => wc.print(),
          viewSource: (url) => {
            if (!isSafeWebNavigationUrl(url)) return
            void this.tabLifecycle.createTab(
              { workspaceId, url: `view-source:${url}`, activate: true },
              targetWin.id,
            )
          },
          inspectElement: () => wc.inspectElement(params.x, params.y),
        },
      )
      Menu.buildFromTemplate(items).popup({ window: targetWin.baseWindow })
    })
  }

  sendTabMeetingCommand(tabId: TabId, command: TabMeetingCommand): boolean {
    const view = this.tabViews.get(tabId)
    if (!view || view.webContents.isDestroyed()) return false
    view.webContents.send(IPC_CHANNELS.TAB_MEETING_COMMAND, command)
    return true
  }

  broadcastImStateSync(payload: { enabled: boolean; config: Record<string, unknown> }): void {
    for (const view of this.tabViews.values()) {
      if (view.webContents.isDestroyed()) continue
      const url = view.webContents.getURL()
      if (/^https:\/\/(?:app\.slack\.com|web\.telegram\.org|web\.whatsapp\.com)(?:\/|$)/i.test(url)) {
        view.webContents.send(IPC_CHANNELS.TAB_IM_STATE_SYNC, payload)
      }
    }
  }

  getTabInfo(tabId: TabId): { workspaceId: WorkspaceId; url: string } | null {
    const workspaceId = this.tabIdToWorkspaceId.get(tabId)
    if (!workspaceId) return null
    const view = this.tabViews.get(tabId)
    const tab = this.tabLifecycle?.getTab(workspaceId, tabId)
    const url =
      view && !view.webContents.isDestroyed()
        ? view.webContents.getURL() || tab?.url || ''
        : tab?.url || ''
    return { workspaceId, url }
  }

  findTabByWebContentsId(
    webContentsId: number,
  ): { tabId: TabId; workspaceId: WorkspaceId; url: string } | null {
    const tabId = this.webContentsIdToTabId.get(webContentsId)
    if (!tabId) return null
    const info = this.getTabInfo(tabId)
    if (!info) return null
    return { tabId, ...info }
  }

  getActiveTabForMeeting(): { workspaceId: WorkspaceId; tabId: TabId } | null {
    const focusedWin = this.getFocusedManagedWindow() ?? this.windows.values().next().value
    if (focusedWin?.attachedTabId) {
      const wsId = this.tabIdToWorkspaceId.get(focusedWin.attachedTabId)
      const view = this.tabViews.get(focusedWin.attachedTabId)
      const url = view && !view.webContents.isDestroyed() ? view.webContents.getURL() : ''
      if (wsId && /^https:\/\/meet\.google\.com\b/i.test(url)) {
        return { workspaceId: wsId, tabId: focusedWin.attachedTabId }
      }
    }
    for (const [tabId, view] of this.tabViews.entries()) {
      if (view.webContents.isDestroyed()) continue
      if (/^https:\/\/meet\.google\.com\b/i.test(view.webContents.getURL())) {
        const wsId = this.tabIdToWorkspaceId.get(tabId)
        if (wsId) return { workspaceId: wsId, tabId }
      }
    }
    if (focusedWin?.attachedTabId) {
      const wsId = this.tabIdToWorkspaceId.get(focusedWin.attachedTabId)
      if (wsId) return { workspaceId: wsId, tabId: focusedWin.attachedTabId }
    }
    return null
  }

  broadcastOpenMeetingDialog(): void {
    const targetWin = this.getFocusedManagedWindow() ?? this.windows.values().next().value
    if (!targetWin || targetWin.baseWindow.isDestroyed()) return
    targetWin.baseWindow.show()
    targetWin.baseWindow.focus()
    if (!targetWin.chromeView.webContents.isDestroyed()) {
      targetWin.chromeView.webContents.send(IPC_CHANNELS.MEETING_OPEN_CONFIG_DIALOG)
    }
  }
}
