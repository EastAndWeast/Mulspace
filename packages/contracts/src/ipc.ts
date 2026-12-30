import type {
  AgentAttachment,
  AgentMessage,
  AgentSession,
  AgentSessionSummary,
  AgentSessionsState,
  BatchJob,
  McpHostConfig,
  McpHostStatus,
  McpServerConfig,
  RunBatchJobInput,
  SkillDefinition,
} from './ai.js'
import type { InstalledExtension } from './extension.js'
import type { DownloadRecord } from './download.js'
import type {
  FeedbackDiagnosticsInfo,
  SubmitFeedbackInput,
  SubmitFeedbackResult,
} from './feedback.js'
import type {
  BuiltinFeatureModuleId,
  FeatureModuleConfigValue,
  FeatureModulesState,
} from './module.js'
import type {
  MeetingCopilotConfig,
  MeetingCopilotState,
  MeetingIncomingAudioEvent,
  MeetingRealtimeTranscriptCommit,
  MeetingSpeakOptions,
  MeetingSpeakResult,
  MeetingTestConnectionResult,
  MeetingTtsPreviewResult,
} from './meeting.js'
import type {
  HistoryEntry,
  OmniboxPopupAction,
  OmniboxPopupState,
  OmniboxPopupUpdateInput,
  OmniboxSuggestion,
  SearchHistoryEntry,
} from './history.js'
import type {
  PasswordEntrySummary,
  PasswordFillResult,
  PasswordSavePrompt,
  PasswordVaultStatus,
  SavePasswordCredentialInput,
  TabPasswordAutofillList,
} from './password.js'
import type {
  ApplyCustomPackResult,
  ApplyMultabRolePacksResult,
  ExportCustomPackInput,
  MultabImportResult,
  MultabPrefsPatch,
  MultabRolePackId,
  MultabRolePackInfo,
  MultabSiteMetadata,
  MultabState,
  MultabSyncPullResult,
  MultabSyncPushResult,
  MultabVaultSyncResult,
  MultabWallpaperGallery,
  SaveMultabCategoryInput,
  SaveMultabItemInput,
} from './multab.js'
import type { ImportProxySubscriptionInput, ProxyEngineStatus, ProxyNode, ProxySubscription } from './proxy.js'
import type { AppSettings, TranslatePageMode } from './storage.js'
import type { Tab, TabMemorySummary } from './tab.js'
import type { ThemeManifest } from './theme.js'
import type { UpdateInstallResult, UpdateState } from './update.js'
import type {
  CreateWorkspaceInput,
  TabId,
  UpdateWorkspaceInput,
  WindowId,
  Workspace,
  WorkspaceId,
  WorkspaceProxyBinding,
} from './workspace.js'

export interface ViewportBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface CaptureSourceItem {
  id: string
  name: string
  kind: 'window' | 'screen'
  thumbnailDataUrl: string
}

export type CapturePageMode = 'full-page' | 'viewport'

export interface CapturePageResult {
  dataUrl: string
  width: number
  height: number
}

export type { TranslatePageMode }

export type TabZoomMode = 'in' | 'out' | 'reset'

export type WebNotificationPermissionState = 'default' | 'granted' | 'denied'

export type RailToolsMenuAction =
  | 'security'
  | 'extensions'
  | 'market'
  | 'ai-hub'
  | 'proxy'
  | 'feedback'
  | 'open-new-window'
  | 'edit-workspace'
  | 'sweep-memory'

export interface TranslatePageResult {
  translatedCount: number
  mode: TranslatePageMode
}

export interface BrowserWindowSnapshot {
  windowId: WindowId
  activeWorkspaceId: WorkspaceId
  activeTabId?: TabId | null
  workspaces: Workspace[]
  tabsByWorkspace: Record<WorkspaceId, Tab[]>
  settings: AppSettings
  themes: ThemeManifest[]
  memorySummary: TabMemorySummary
  proxyStatus: ProxyEngineStatus
  proxySubscriptions: ProxySubscription[]
  proxyNodes: ProxyNode[]
  extensions: InstalledExtension[]
  mcpHostStatus: McpHostStatus
  updateState: UpdateState
  aiMessageSeq?: number
  storageRecoveryNotice?: string
  insecureCertByTab?: Record<TabId, string>
  zoomPercentByTab?: Record<TabId, number>
  modules?: FeatureModulesState
}

export const IPC_CHANNELS = {
  STATE_GET: 'wb:state:get',
  STATE_UPDATED: 'wb:state:updated',
  WORKSPACE_CREATE: 'wb:workspace:create',
  WORKSPACE_UPDATE: 'wb:workspace:update',
  WORKSPACE_REORDER: 'wb:workspace:reorder',
  WORKSPACE_DELETE: 'wb:workspace:delete',
  WORKSPACE_SWITCH: 'wb:workspace:switch',
  WORKSPACE_OPEN_WINDOW: 'wb:workspace:open-window',
  WORKSPACE_CLEAR_DATA: 'wb:workspace:clear-data',
  TAB_CREATE: 'wb:tab:create',
  TAB_ACTIVATE: 'wb:tab:activate',
  TAB_CLOSE: 'wb:tab:close',
  TAB_REORDER: 'wb:tab:reorder',
  TAB_NAVIGATE: 'wb:tab:navigate',
  TAB_BACK: 'wb:tab:back',
  TAB_FORWARD: 'wb:tab:forward',
  TAB_RELOAD: 'wb:tab:reload',
  TAB_CLEAR_CACHE_AND_RELOAD: 'wb:tab:clear-cache-reload',
  TAB_TOGGLE_MUTE: 'wb:tab:toggle-mute',
  TAB_PIN: 'wb:tab:pin',
  TAB_DISCARD: 'wb:tab:discard',
  TAB_RESTORE: 'wb:tab:restore',
  TAB_OPEN_DEVTOOLS: 'wb:tab:open-devtools',
  TAB_REVOKE_CERT_BYPASS: 'wb:tab:revoke-cert-bypass',
  TAB_SET_ZOOM: 'wb:tab:set-zoom',
  TAB_SHOW_CONTEXT_MENU: 'wb:tab:show-context-menu',
  TOOLBAR_SHOW_RELOAD_MENU: 'wb:toolbar:show-reload-menu',
  CHROME_SHOW_RAIL_TOOLS_MENU: 'wb:chrome:show-rail-tools-menu',
  CHROME_FOCUS_OMNIBOX: 'wb:chrome:focus-omnibox',
  CHROME_TOGGLE_BOOKMARK: 'wb:chrome:toggle-bookmark',
  CHROME_OPEN_PROXY_DIALOG: 'wb:chrome:open-proxy-dialog',
  OPEN_HISTORY_DIALOG: 'wb:ui:open-history-dialog',
  // History & Omnibox
  HISTORY_LIST: 'wb:history:list',
  HISTORY_DELETE: 'wb:history:delete',
  HISTORY_CLEAR: 'wb:history:clear',
  SEARCH_HISTORY_LIST: 'wb:search-history:list',
  SEARCH_HISTORY_DELETE: 'wb:search-history:delete',
  SEARCH_HISTORY_CLEAR: 'wb:search-history:clear',
  OMNIBOX_SUGGEST: 'wb:omnibox:suggest',
  OMNIBOX_POPUP_UPDATE: 'wb:omnibox:popup-update',
  OMNIBOX_POPUP_GET_STATE: 'wb:omnibox:popup-get-state',
  OMNIBOX_POPUP_UPDATED: 'wb:omnibox:popup-updated',
  OMNIBOX_POPUP_ACTION: 'wb:omnibox:popup-action',
  TAB_SWEEP_MEMORY: 'wb:tab:sweep-memory',
  VIEWPORT_SET_BOUNDS: 'wb:viewport:set-bounds',
  WINDOW_SET_OVERLAY_OPEN: 'wb:window:set-overlay-open',
  SETTINGS_GET: 'wb:settings:get',
  SETTINGS_UPDATE: 'wb:settings:update',
  MEMORY_SUMMARY_GET: 'wb:memory:summary',
  // Phase 2: Proxy
  PROXY_IMPORT_SUBSCRIPTION: 'wb:proxy:import-subscription',
  PROXY_DELETE_SUBSCRIPTION: 'wb:proxy:delete-subscription',
  PROXY_TEST_LATENCY: 'wb:proxy:test-latency',
  PROXY_SET_WORKSPACE: 'wb:proxy:set-workspace',
  PROXY_GET_STATUS: 'wb:proxy:get-status',
  PROXY_GET_DATA: 'wb:proxy:get-data',
  PROXY_SET_BINARY_PATH: 'wb:proxy:set-binary-path',
  // Phase 3: AI / Skills / MCP / Batch
  AI_SEND_MESSAGE: 'wb:ai:send-message',
  AI_RESOLVE_TOOL_CONFIRMATION: 'wb:ai:resolve-tool-confirmation',
  AI_GET_MESSAGES: 'wb:ai:get-messages',
  AI_CLEAR_MESSAGES: 'wb:ai:clear-messages',
  AI_LIST_SESSIONS: 'wb:ai:list-sessions',
  AI_CREATE_SESSION: 'wb:ai:create-session',
  AI_SWITCH_SESSION: 'wb:ai:switch-session',
  AI_DELETE_SESSION: 'wb:ai:delete-session',
  AI_RENAME_SESSION: 'wb:ai:rename-session',
  AI_LIST_SKILLS: 'wb:ai:list-skills',
  AI_SAVE_SKILL: 'wb:ai:save-skill',
  AI_DELETE_SKILL: 'wb:ai:delete-skill',
  AI_RUN_SKILL: 'wb:ai:run-skill',
  AI_LIST_MCP_SERVERS: 'wb:ai:list-mcp-servers',
  AI_SAVE_MCP_SERVER: 'wb:ai:save-mcp-server',
  AI_DELETE_MCP_SERVER: 'wb:ai:delete-mcp-server',
  AI_GET_MCP_HOST_STATUS: 'wb:ai:get-mcp-host-status',
  AI_UPDATE_MCP_HOST_CONFIG: 'wb:ai:update-mcp-host-config',
  AI_START_MCP_TUNNEL: 'wb:ai:start-mcp-tunnel',
  AI_STOP_MCP_TUNNEL: 'wb:ai:stop-mcp-tunnel',
  AI_ROTATE_MCP_TOKEN: 'wb:ai:rotate-mcp-token',
  AI_RUN_BATCH_JOB: 'wb:ai:run-batch-job',
  AI_LIST_BATCH_JOBS: 'wb:ai:list-batch-jobs',
  // Phase 4: Extensions
  EXT_LIST: 'wb:ext:list',
  EXT_PICK_FOLDER: 'wb:ext:pick-folder',
  EXT_PICK_CRX: 'wb:ext:pick-crx',
  EXT_INSTALL_FOLDER: 'wb:ext:install-folder',
  EXT_INSTALL_CRX: 'wb:ext:install-crx',
  EXT_TOGGLE_WORKSPACE: 'wb:ext:toggle-workspace',
  EXT_REMOVE: 'wb:ext:remove',
  EXT_OPEN_POPUP: 'wb:ext:open-popup',
  EXT_INSTALL_FROM_STORE: 'wb:ext:install-from-store',
  // Capture & Translation
  CAPTURE_PAGE: 'wb:capture:page',
  CAPTURE_COPY_IMAGE: 'wb:capture:copy-image',
  CAPTURE_SAVE_IMAGE: 'wb:capture:save-image',
  CAPTURE_LIST_SOURCES: 'wb:capture:list-sources',
  CAPTURE_SAVE_VIDEO: 'wb:capture:save-video',
  CAPTURE_GET_SAVE_DIR: 'wb:capture:get-save-dir',
  CAPTURE_PICK_SAVE_DIR: 'wb:capture:pick-save-dir',
  CAPTURE_OPEN_SAVE_DIR: 'wb:capture:open-save-dir',
  TRANSLATE_TEXT: 'wb:translate:text',
  TRANSLATE_PAGE: 'wb:translate:page',
  TRANSLATE_RESTORE_PAGE: 'wb:translate:restore-page',
  TAB_GET_SELECTION: 'wb:tab:get-selection',
  // Phase 5: Custom Themes & Auto-Update
  THEME_IMPORT_JSON: 'wb:theme:import-json',
  THEME_EXPORT_JSON: 'wb:theme:export-json',
  THEME_DELETE_CUSTOM: 'wb:theme:delete-custom',
  UPDATE_GET_STATE: 'wb:update:get-state',
  UPDATE_CHECK_NOW: 'wb:update:check-now',
  UPDATE_OPEN_DOWNLOAD: 'wb:update:open-download',
  UPDATE_DOWNLOAD_NOW: 'wb:update:download-now',
  UPDATE_CANCEL_DOWNLOAD: 'wb:update:cancel-download',
  UPDATE_INSTALL_NOW: 'wb:update:install-now',
  // Multab (Website Workbench, Bookmarks & 6-Digit Sync)
  MULTAB_GET_STATE: 'wb:multab:get-state',
  MULTAB_UPDATED: 'wb:multab:updated',
  MULTAB_SAVE_CATEGORY: 'wb:multab:save-category',
  MULTAB_DELETE_CATEGORY: 'wb:multab:delete-category',
  MULTAB_REORDER_CATEGORIES: 'wb:multab:reorder-categories',
  MULTAB_SAVE_ITEM: 'wb:multab:save-item',
  MULTAB_DELETE_ITEM: 'wb:multab:delete-item',
  MULTAB_REORDER_ITEMS: 'wb:multab:reorder-items',
  MULTAB_UPDATE_PREFS: 'wb:multab:update-prefs',
  MULTAB_TEST_RELAY: 'wb:multab:test-relay',
  MULTAB_SYNC_PUSH: 'wb:multab:sync-push',
  MULTAB_SYNC_PULL: 'wb:multab:sync-pull',
  MULTAB_SYNC_NOW: 'wb:multab:sync-now',
  MULTAB_SYNC_UNPAIR: 'wb:multab:sync-unpair',
  MULTAB_IMPORT_HTML_FILE: 'wb:multab:import-html-file',
  MULTAB_IMPORT_JSON_FILE: 'wb:multab:import-json-file',
  MULTAB_EXPORT_JSON_FILE: 'wb:multab:export-json-file',
  MULTAB_FETCH_SITE_META: 'wb:multab:fetch-site-meta',
  MULTAB_LIST_WALLPAPERS: 'wb:multab:list-wallpapers',
  MULTAB_PICK_CUSTOM_WALLPAPER: 'wb:multab:pick-custom-wallpaper',
  MULTAB_RESOLVE_ICON: 'wb:multab:resolve-icon',
  MULTAB_LIST_ROLE_PACKS: 'wb:multab:list-role-packs',
  MULTAB_APPLY_ROLE_PACKS: 'wb:multab:apply-role-packs',
  MULTAB_EXPORT_CUSTOM_PACK_TEXT: 'wb:multab:export-custom-pack-text',
  MULTAB_EXPORT_CUSTOM_PACK_FILE: 'wb:multab:export-custom-pack-file',
  MULTAB_IMPORT_CUSTOM_PACK_TEXT: 'wb:multab:import-custom-pack-text',
  MULTAB_IMPORT_CUSTOM_PACK_FILE: 'wb:multab:import-custom-pack-file',
  MULTAB_SUBSCRIBE_PACK_URL: 'wb:multab:subscribe-pack-url',
  MULTAB_REFRESH_PACK_SUBSCRIPTION: 'wb:multab:refresh-pack-subscription',
  MULTAB_REMOVE_PACK_SUBSCRIPTION: 'wb:multab:remove-pack-subscription',
  // Downloads Manager
  DOWNLOAD_LIST: 'wb:download:list',
  DOWNLOAD_UPDATED: 'wb:download:updated',
  DOWNLOAD_PAUSE: 'wb:download:pause',
  DOWNLOAD_RESUME: 'wb:download:resume',
  DOWNLOAD_CANCEL: 'wb:download:cancel',
  DOWNLOAD_RETRY: 'wb:download:retry',
  DOWNLOAD_OPEN_FILE: 'wb:download:open-file',
  DOWNLOAD_SHOW_IN_FOLDER: 'wb:download:show-in-folder',
  DOWNLOAD_REMOVE: 'wb:download:remove',
  DOWNLOAD_CLEAR_COMPLETED: 'wb:download:clear-completed',
  // Password Vault (Workspace-isolated, explicit click-to-fill)
  PASSWORD_LIST: 'wb:password:list',
  PASSWORD_LIST_FOR_ORIGIN: 'wb:password:list-for-origin',
  PASSWORD_SAVE: 'wb:password:save',
  PASSWORD_DELETE: 'wb:password:delete',
  PASSWORD_REVEAL: 'wb:password:reveal',
  PASSWORD_COPY: 'wb:password:copy',
  PASSWORD_FILL_TAB: 'wb:password:fill-tab',
  PASSWORD_PROMPT_UPDATED: 'wb:password:prompt-updated',
  PASSWORD_PROMPT_ACCEPT: 'wb:password:prompt-accept',
  PASSWORD_PROMPT_DISMISS: 'wb:password:prompt-dismiss',
  PASSWORD_REMOVE_NEVER_SAVE: 'wb:password:remove-never-save',
  TAB_PASSWORD_CANDIDATE: 'wb:tab:password-candidate',
  TAB_PASSWORD_AUTOFILL_LIST: 'wb:tab:password-autofill-list',
  TAB_PASSWORD_AUTOFILL_FILL: 'wb:tab:password-autofill-fill',
  TAB_NOTIFICATION_PERMISSION_GET: 'wb:tab:notification-permission-get',
  TAB_NOTIFICATION_PERMISSION_REQUEST: 'wb:tab:notification-permission-request',
  // Seamless Customer Feedback
  FEEDBACK_GET_DIAGNOSTICS: 'wb:feedback:get-diagnostics',
  FEEDBACK_SUBMIT: 'wb:feedback:submit',
  // Unified Feature & Extension Marketplace
  MODULES_LIST: 'wb:modules:list',
  MODULES_SET_ENABLED: 'wb:modules:set-enabled',
  MODULES_UPDATE_CONFIG: 'wb:modules:update-config',
  MODULES_SET_PURE_MODE: 'wb:modules:set-pure-mode',
  MODULES_RESET_DEFAULTS: 'wb:modules:reset-defaults',
  MODULES_REPORT_ERROR: 'wb:modules:report-error',
  TAB_GET_ENABLED_MODULES: 'wb:tab:get-enabled-modules',
  // Meeting Copilot (Google Meet real-time translation & virtual mic)
  MEETING_GET_STATE: 'wb:meeting:get-state',
  MEETING_START: 'wb:meeting:start',
  MEETING_STOP: 'wb:meeting:stop',
  MEETING_UPDATE_CONFIG: 'wb:meeting:update-config',
  MEETING_SET_OVERLAY_VISIBLE: 'wb:meeting:set-overlay-visible',
  MEETING_TRANSLATE_OUTGOING: 'wb:meeting:translate-outgoing',
  MEETING_TRANSCRIBE_AND_TRANSLATE_AUDIO: 'wb:meeting:transcribe-and-translate-audio',
  MEETING_SPEAK_TEXT_TO_MEET: 'wb:meeting:speak-text-to-meet',
  MEETING_PREVIEW_TTS: 'wb:meeting:preview-tts',
  MEETING_SEND_TO_CHAT: 'wb:meeting:send-to-chat',
  MEETING_SET_REAL_MIC_MUTED: 'wb:meeting:set-real-mic-muted',
  MEETING_ENABLE_CAPTIONS: 'wb:meeting:enable-captions',
  MEETING_CLEAR_TRANSCRIPT: 'wb:meeting:clear-transcript',
  MEETING_GENERATE_SUMMARY: 'wb:meeting:generate-summary',
  MEETING_TEST_CONNECTION: 'wb:meeting:test-connection',
  MEETING_OPEN_CONFIG_DIALOG: 'wb:meeting:open-config-dialog',
  MEETING_STATE_UPDATED: 'wb:meeting:state-updated',
  MEETING_INCOMING_AUDIO: 'wb:meeting:incoming-audio',
  MEETING_INJECT_PCM: 'wb:meeting:inject-pcm',
  MEETING_COMMIT_REALTIME_TURN: 'wb:meeting:commit-realtime-turn',
  TAB_MEETING_CAPTION: 'wb:tab:meeting-caption',
  TAB_MEETING_STATUS: 'wb:tab:meeting-status',
  TAB_MEETING_COMMAND: 'wb:tab:meeting-command',
  TAB_IM_GET_CONFIG: 'wb:tab:im-get-config',
  TAB_IM_UPDATE_CONFIG: 'wb:tab:im-update-config',
  TAB_IM_TRANSLATE_BATCH: 'wb:tab:im-translate-batch',
  TAB_IM_TRANSLATE_OUTGOING: 'wb:tab:im-translate-outgoing',
  TAB_IM_STATE_SYNC: 'wb:tab:im-state-sync',
} as const

export interface BrowserApi {
  getState(): Promise<BrowserWindowSnapshot>
  onStateUpdated(listener: (snapshot: BrowserWindowSnapshot) => void): () => void
  createWorkspace(input: CreateWorkspaceInput): Promise<Workspace>
  updateWorkspace(workspaceId: WorkspaceId, patch: UpdateWorkspaceInput): Promise<Workspace>
  reorderWorkspaces(orderedIds: WorkspaceId[]): Promise<Workspace[]>
  deleteWorkspace(workspaceId: WorkspaceId): Promise<void>
  switchWorkspace(workspaceId: WorkspaceId): Promise<void>
  openWorkspaceInNewWindow(workspaceId: WorkspaceId): Promise<WindowId>
  clearWorkspaceData(workspaceId: WorkspaceId): Promise<void>
  createTab(workspaceId: WorkspaceId, url?: string, activate?: boolean): Promise<Tab>
  activateTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  closeTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  reorderTab(workspaceId: WorkspaceId, tabId: TabId, toIndex: number): Promise<void>
  navigateTab(workspaceId: WorkspaceId, tabId: TabId, urlOrQuery: string): Promise<void>
  goBack(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  goForward(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  reloadTab(workspaceId: WorkspaceId, tabId: TabId, ignoreCache?: boolean): Promise<void>
  clearCacheAndReloadTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  toggleMuteTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  showTabContextMenu(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  showReloadMenu(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  onFocusOmnibox(listener: () => void): () => void
  onOpenProxyDialog(listener: () => void): () => void
  togglePinTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  discardTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  restoreTab(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  openDevTools(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  revokeTabCertBypass(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  setTabZoom(workspaceId: WorkspaceId, tabId: TabId, mode: TabZoomMode): Promise<number>
  showRailToolsMenu(anchor?: { x: number; y: number }): Promise<RailToolsMenuAction | null>
  sweepMemoryNow(): Promise<TabMemorySummary>
  setViewportBounds(bounds: ViewportBounds): Promise<void>
  setOverlayOpen(open: boolean): Promise<void>
  getSettings(): Promise<AppSettings>
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  getMemorySummary(): Promise<TabMemorySummary>
  // Phase 2: Proxy
  importProxySubscription(input: ImportProxySubscriptionInput): Promise<{ subscription: ProxySubscription; nodes: ProxyNode[] }>
  deleteProxySubscription(subscriptionId: string): Promise<void>
  testProxyNodeLatency(nodeId: string): Promise<number | null>
  setWorkspaceProxy(workspaceId: WorkspaceId, binding: WorkspaceProxyBinding): Promise<ProxyEngineStatus>
  getProxyStatus(): Promise<ProxyEngineStatus>
  getProxyData(): Promise<{ subscriptions: ProxySubscription[]; nodes: ProxyNode[] }>
  setProxyBinaryPath(binaryPath: string): Promise<ProxyEngineStatus>
  // Phase 3: AI / Skills / MCP / Batch
  sendAgentMessage(
    workspaceId: WorkspaceId,
    prompt: string,
    attachments?: AgentAttachment[],
  ): Promise<AgentMessage[]>
  resolveAgentToolConfirmation(
    workspaceId: WorkspaceId,
    nonce: string,
    approved: boolean,
  ): Promise<AgentMessage[]>
  getAgentMessages(workspaceId: WorkspaceId): Promise<AgentMessage[]>
  clearAgentMessages(workspaceId: WorkspaceId): Promise<void>
  listAgentSessions(workspaceId: WorkspaceId): Promise<AgentSessionsState>
  createAgentSession(
    workspaceId: WorkspaceId,
    title?: string,
  ): Promise<{ session: AgentSession; sessions: AgentSessionSummary[] }>
  switchAgentSession(
    workspaceId: WorkspaceId,
    sessionId: string,
  ): Promise<{ session: AgentSession; sessions: AgentSessionSummary[] }>
  deleteAgentSession(
    workspaceId: WorkspaceId,
    sessionId: string,
  ): Promise<{ activeSession: AgentSession; sessions: AgentSessionSummary[] }>
  renameAgentSession(
    workspaceId: WorkspaceId,
    sessionId: string,
    title: string,
  ): Promise<AgentSessionSummary[]>
  listSkills(workspaceId?: WorkspaceId): Promise<SkillDefinition[]>
  saveSkill(skill: SkillDefinition): Promise<SkillDefinition[]>
  deleteSkill(skillId: string): Promise<SkillDefinition[]>
  runSkill(workspaceId: WorkspaceId, skillId: string): Promise<AgentMessage[]>
  listMcpServers(workspaceId?: WorkspaceId): Promise<McpServerConfig[]>
  saveMcpServer(server: McpServerConfig): Promise<McpServerConfig[]>
  deleteMcpServer(serverId: string): Promise<McpServerConfig[]>
  getMcpHostStatus(): Promise<McpHostStatus>
  updateMcpHostConfig(patch: Partial<McpHostConfig>): Promise<McpHostStatus>
  startMcpTunnel(): Promise<McpHostStatus>
  stopMcpTunnel(): Promise<McpHostStatus>
  rotateMcpToken(): Promise<McpHostStatus>
  runBatchJob(input: RunBatchJobInput): Promise<BatchJob>
  listBatchJobs(): Promise<BatchJob[]>
  // Phase 4: Extensions
  listExtensions(): Promise<InstalledExtension[]>
  pickExtensionFolder(): Promise<string | null>
  pickCrxFile(): Promise<string | null>
  installExtensionFromFolder(folderPath: string): Promise<InstalledExtension>
  installExtensionFromCrx(crxPath: string): Promise<InstalledExtension>
  toggleExtensionForWorkspace(extensionId: string, workspaceId: WorkspaceId, enabled: boolean): Promise<InstalledExtension[]>
  removeExtension(extensionId: string): Promise<InstalledExtension[]>
  openExtensionPopup(workspaceId: WorkspaceId, extensionId: string): Promise<void>
  installExtensionFromStore(workspaceId: WorkspaceId, urlOrId: string): Promise<InstalledExtension>
  // Capture & Translation
  capturePage(workspaceId: WorkspaceId, tabId: TabId, mode?: CapturePageMode): Promise<CapturePageResult>
  copyCapturedImage(dataUrl: string): Promise<boolean>
  saveCapturedImage(dataUrl: string, suggestedName?: string): Promise<string | null>
  listCaptureSources(): Promise<CaptureSourceItem[]>
  saveRecordedVideo(bytes: Uint8Array, suggestedName?: string): Promise<string | null>
  getCaptureSaveDir(): Promise<string>
  pickCaptureSaveDir(): Promise<string | null>
  openCaptureSaveDir(): Promise<boolean>
  translateText(workspaceId: WorkspaceId, text: string, targetLang: string): Promise<string>
  translatePage(workspaceId: WorkspaceId, tabId: TabId, targetLang: string, mode: TranslatePageMode): Promise<TranslatePageResult>
  restoreTranslatedPage(workspaceId: WorkspaceId, tabId: TabId): Promise<void>
  getTabSelectionText(workspaceId: WorkspaceId, tabId: TabId): Promise<string>
  // Phase 5: Custom Themes & Auto-Update
  importThemeJson(jsonStr: string): Promise<ThemeManifest[]>
  exportThemeJson(themeId: string): Promise<string>
  deleteCustomTheme(themeId: string): Promise<ThemeManifest[]>
  getUpdateState(): Promise<UpdateState>
  checkForUpdates(): Promise<UpdateState>
  openUpdateDownload(): Promise<void>
  downloadUpdateNow(): Promise<UpdateState>
  cancelUpdateDownload(): Promise<UpdateState>
  installDownloadedUpdate(): Promise<UpdateInstallResult>
  // Multab
  onToggleBookmark(listener: () => void): () => void
  getMultabState(): Promise<MultabState>
  onMultabUpdated(listener: (state: MultabState) => void): () => void
  saveMultabCategory(input: SaveMultabCategoryInput): Promise<MultabState>
  deleteMultabCategory(categoryId: string): Promise<MultabState>
  reorderMultabCategories(orderedIds: string[]): Promise<MultabState>
  saveMultabItem(input: SaveMultabItemInput): Promise<MultabState>
  deleteMultabItem(itemId: string): Promise<MultabState>
  reorderMultabItems(categoryId: string, orderedIds: string[]): Promise<MultabState>
  updateMultabPrefs(patch: MultabPrefsPatch): Promise<MultabState>
  testMultabSyncRelay(relayUrl: string): Promise<{ ok: boolean; error?: string }>
  pushMultabSyncCode(relayUrl?: string): Promise<MultabSyncPushResult>
  pullMultabSyncCode(code: string, relayUrl?: string): Promise<MultabSyncPullResult>
  syncMultabNow(): Promise<MultabVaultSyncResult>
  unpairMultabSync(): Promise<MultabState>
  importMultabBookmarksHtml(): Promise<MultabImportResult | null>
  importMultabJson(): Promise<MultabImportResult | null>
  exportMultabJson(): Promise<boolean>
  fetchMultabSiteMeta(url: string, workspaceId?: WorkspaceId): Promise<MultabSiteMetadata>
  listMultabWallpapers(forceRefresh?: boolean, workspaceId?: WorkspaceId): Promise<MultabWallpaperGallery>
  pickCustomWallpaper(): Promise<{ dataUrl: string; state: MultabState } | null>
  resolveWorkspaceIcon(workspaceId: WorkspaceId, iconUrl: string): Promise<string | null>
  listMultabRolePacks(): Promise<MultabRolePackInfo[]>
  applyMultabRolePacks(packIds: MultabRolePackId[]): Promise<ApplyMultabRolePacksResult>
  exportCustomRolePackText(input: ExportCustomPackInput): Promise<string>
  exportCustomRolePackFile(input: ExportCustomPackInput): Promise<boolean>
  importCustomRolePackText(jsonText: string): Promise<ApplyCustomPackResult>
  importCustomRolePackFile(): Promise<ApplyCustomPackResult | null>
  subscribeMultabPackUrl(url: string, workspaceId?: WorkspaceId): Promise<ApplyCustomPackResult>
  refreshMultabPackSubscription(subscriptionId: string, workspaceId?: WorkspaceId): Promise<ApplyCustomPackResult>
  removeMultabPackSubscription(subscriptionId: string): Promise<MultabState>
  // Downloads Manager
  listDownloads(): Promise<DownloadRecord[]>
  onDownloadsUpdated(listener: (downloads: DownloadRecord[]) => void): () => void
  pauseDownload(downloadId: string): Promise<void>
  resumeDownload(downloadId: string): Promise<void>
  cancelDownload(downloadId: string): Promise<void>
  retryDownload(downloadId: string): Promise<void>
  openDownloadFile(downloadId: string): Promise<string>
  showDownloadInFolder(downloadId: string): Promise<void>
  removeDownloadRecord(downloadId: string): Promise<DownloadRecord[]>
  clearCompletedDownloads(): Promise<DownloadRecord[]>
  // Password Vault (Workspace-isolated, explicit click-to-fill)
  listPasswords(workspaceId: WorkspaceId): Promise<PasswordVaultStatus>
  listPasswordsForOrigin(workspaceId: WorkspaceId, url: string): Promise<PasswordEntrySummary[]>
  savePasswordCredential(input: SavePasswordCredentialInput): Promise<PasswordEntrySummary>
  deletePasswordCredential(workspaceId: WorkspaceId, entryId: string): Promise<PasswordVaultStatus>
  revealPasswordCredential(workspaceId: WorkspaceId, entryId: string): Promise<string | null>
  copyPasswordCredential(workspaceId: WorkspaceId, entryId: string): Promise<boolean>
  fillPasswordCredential(
    workspaceId: WorkspaceId,
    tabId: TabId,
    entryId: string,
  ): Promise<PasswordFillResult>
  onPasswordPromptUpdated(listener: (prompt: PasswordSavePrompt | null) => void): () => void
  acceptPasswordPrompt(promptId: string, username?: string): Promise<PasswordEntrySummary | null>
  dismissPasswordPrompt(promptId: string, neverForOrigin?: boolean): Promise<void>
  removePasswordNeverSaveOrigin(workspaceId: WorkspaceId, origin: string): Promise<PasswordVaultStatus>
  // History & Omnibox
  listHistory(workspaceId: WorkspaceId, query?: string, limit?: number): Promise<HistoryEntry[]>
  deleteHistoryEntry(workspaceId: WorkspaceId, entryId: string): Promise<void>
  clearHistory(workspaceId: WorkspaceId): Promise<void>
  listSearchHistory(workspaceId: WorkspaceId, query?: string, limit?: number): Promise<SearchHistoryEntry[]>
  deleteSearchHistoryEntry(workspaceId: WorkspaceId, entryId: string): Promise<void>
  clearSearchHistory(workspaceId: WorkspaceId): Promise<void>
  onOpenHistoryDialog(listener: () => void): () => void
  queryOmniboxSuggestions(input: {
    workspaceId: WorkspaceId
    activeTabId?: TabId | null
    query: string
    includeRemote?: boolean
  }): Promise<OmniboxSuggestion[]>
  updateOmniboxPopup(input: OmniboxPopupUpdateInput): Promise<void>
  getOmniboxPopupState(): Promise<OmniboxPopupState | null>
  onOmniboxPopupUpdated(listener: (state: OmniboxPopupState) => void): () => void
  sendOmniboxPopupAction(action: OmniboxPopupAction): Promise<void>
  onOmniboxPopupAction(listener: (action: OmniboxPopupAction) => void): () => void
  // Seamless Customer Feedback
  getFeedbackDiagnostics(): Promise<FeedbackDiagnosticsInfo>
  submitFeedback(input: SubmitFeedbackInput): Promise<SubmitFeedbackResult>
  // Unified Feature & Extension Marketplace
  listFeatureModules(): Promise<FeatureModulesState>
  setFeatureModuleEnabled(moduleId: BuiltinFeatureModuleId, enabled: boolean): Promise<FeatureModulesState>
  updateFeatureModuleConfig(
    moduleId: BuiltinFeatureModuleId,
    patch: Record<string, FeatureModuleConfigValue>,
  ): Promise<FeatureModulesState>
  setFeatureModulesPureMode(enabled: boolean): Promise<FeatureModulesState>
  resetFeatureModules(): Promise<FeatureModulesState>
  reportFeatureModuleError(moduleId: BuiltinFeatureModuleId, message: string): Promise<FeatureModulesState>
  // Meeting Copilot (Google Meet)
  getMeetingCopilotState(): Promise<MeetingCopilotState>
  startMeetingCopilot(workspaceId?: WorkspaceId, tabId?: TabId, showOverlay?: boolean): Promise<MeetingCopilotState>
  stopMeetingCopilot(): Promise<MeetingCopilotState>
  updateMeetingCopilotConfig(patch: Partial<MeetingCopilotConfig>): Promise<MeetingCopilotState>
  setMeetingOverlayVisible(visible: boolean): Promise<MeetingCopilotState>
  translateMeetingOutgoing(zhText: string, options?: MeetingSpeakOptions): Promise<MeetingSpeakResult>
  transcribeAndTranslateMeetingAudio(
    audioBase64: string,
    mimeType: string,
    options?: MeetingSpeakOptions,
  ): Promise<MeetingSpeakResult>
  speakMeetingTextToMeet(enText: string): Promise<boolean>
  previewMeetingTts(enText: string): Promise<MeetingTtsPreviewResult>
  sendMeetingTextToChat(text: string): Promise<boolean>
  setMeetingRealMicMuted(muted: boolean): Promise<boolean>
  triggerMeetCaptions(): Promise<boolean>
  clearMeetingTranscript(): Promise<MeetingCopilotState>
  generateMeetingSummary(): Promise<string>
  testMeetingConnection(stage: 'translate' | 'tts'): Promise<MeetingTestConnectionResult>
  openMeetingConfigDialog(): Promise<void>
  onMeetingStateUpdated(listener: (state: MeetingCopilotState) => void): () => void
  onMeetingIncomingAudio(listener: (payload: MeetingIncomingAudioEvent) => void): () => void
  injectMeetingPcmChunk(pcmBase64: string, sampleRate: number): void
  commitMeetingRealtimeTurn(payload: MeetingRealtimeTranscriptCommit): Promise<void>
  onOpenMeetingDialog(listener: () => void): () => void
}
