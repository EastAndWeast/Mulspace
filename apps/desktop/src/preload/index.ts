import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC_CHANNELS,
  type AgentAttachment,
  type AppSettings,
  type BrowserApi,
  type BrowserWindowSnapshot,
  type BuiltinFeatureModuleId,
  type CapturePageMode,
  type CreateWorkspaceInput,
  type DownloadRecord,
  type ExportCustomPackInput,
  type FeatureModuleConfigValue,
  type ImportProxySubscriptionInput,
  type McpHostConfig,
  type McpServerConfig,
  type MeetingCopilotConfig,
  type MeetingCopilotState,
  type MeetingIncomingAudioEvent,
  type MeetingRealtimeTranscriptCommit,
  type MeetingSpeakOptions,
  type MultabPrefsPatch,
  type MultabRolePackId,
  type MultabState,
  type OmniboxPopupAction,
  type OmniboxPopupState,
  type OmniboxPopupUpdateInput,
  type PasswordSavePrompt,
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

const api: BrowserApi = {
  getState: () => ipcRenderer.invoke(IPC_CHANNELS.STATE_GET),
  onStateUpdated: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: BrowserWindowSnapshot): void => {
      listener(snapshot)
    }
    ipcRenderer.on(IPC_CHANNELS.STATE_UPDATED, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.STATE_UPDATED, wrapped)
  },
  createWorkspace: (input: CreateWorkspaceInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CREATE, input),
  updateWorkspace: (workspaceId: WorkspaceId, patch: UpdateWorkspaceInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_UPDATE, workspaceId, patch),
  reorderWorkspaces: (orderedIds: WorkspaceId[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_REORDER, orderedIds),
  deleteWorkspace: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_DELETE, workspaceId),
  switchWorkspace: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SWITCH, workspaceId),
  openWorkspaceInNewWindow: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_OPEN_WINDOW, workspaceId),
  clearWorkspaceData: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_CLEAR_DATA, workspaceId),
  createTab: (workspaceId: WorkspaceId, url?: string, activate?: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_CREATE, workspaceId, url, activate),
  activateTab: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_ACTIVATE, workspaceId, tabId),
  closeTab: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_CLOSE, workspaceId, tabId),
  reorderTab: (workspaceId: WorkspaceId, tabId: TabId, toIndex: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_REORDER, workspaceId, tabId, toIndex),
  navigateTab: (workspaceId: WorkspaceId, tabId: TabId, urlOrQuery: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_NAVIGATE, workspaceId, tabId, urlOrQuery),
  goBack: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_BACK, workspaceId, tabId),
  goForward: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_FORWARD, workspaceId, tabId),
  reloadTab: (workspaceId: WorkspaceId, tabId: TabId, ignoreCache?: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_RELOAD, workspaceId, tabId, ignoreCache),
  clearCacheAndReloadTab: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_CLEAR_CACHE_AND_RELOAD, workspaceId, tabId),
  toggleMuteTab: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_TOGGLE_MUTE, workspaceId, tabId),
  showTabContextMenu: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_SHOW_CONTEXT_MENU, workspaceId, tabId),
  showReloadMenu: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TOOLBAR_SHOW_RELOAD_MENU, workspaceId, tabId),
  onFocusOmnibox: (listener: () => void) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC_CHANNELS.CHROME_FOCUS_OMNIBOX, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHROME_FOCUS_OMNIBOX, wrapped)
  },
  onOpenProxyDialog: (listener: () => void) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC_CHANNELS.CHROME_OPEN_PROXY_DIALOG, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHROME_OPEN_PROXY_DIALOG, wrapped)
  },
  togglePinTab: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_PIN, workspaceId, tabId),
  discardTab: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_DISCARD, workspaceId, tabId),
  restoreTab: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_RESTORE, workspaceId, tabId),
  openDevTools: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_OPEN_DEVTOOLS, workspaceId, tabId),
  revokeTabCertBypass: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_REVOKE_CERT_BYPASS, workspaceId, tabId),
  setTabZoom: (workspaceId: WorkspaceId, tabId: TabId, mode: TabZoomMode) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_SET_ZOOM, workspaceId, tabId, mode),
  showRailToolsMenu: (anchor?: { x: number; y: number }) =>
    ipcRenderer.invoke(IPC_CHANNELS.CHROME_SHOW_RAIL_TOOLS_MENU, anchor),
  sweepMemoryNow: () => ipcRenderer.invoke(IPC_CHANNELS.TAB_SWEEP_MEMORY),
  setViewportBounds: (bounds: ViewportBounds) =>
    ipcRenderer.invoke(IPC_CHANNELS.VIEWPORT_SET_BOUNDS, bounds),
  setOverlayOpen: (open: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.WINDOW_SET_OVERLAY_OPEN, open),
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
  updateSettings: (patch: Partial<AppSettings>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_UPDATE, patch),
  getMemorySummary: () => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_SUMMARY_GET),
  // Phase 2: Proxy
  importProxySubscription: (input: ImportProxySubscriptionInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROXY_IMPORT_SUBSCRIPTION, input),
  deleteProxySubscription: (subscriptionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROXY_DELETE_SUBSCRIPTION, subscriptionId),
  testProxyNodeLatency: (nodeId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROXY_TEST_LATENCY, nodeId),
  setWorkspaceProxy: (workspaceId: WorkspaceId, binding: WorkspaceProxyBinding) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROXY_SET_WORKSPACE, workspaceId, binding),
  getProxyStatus: () => ipcRenderer.invoke(IPC_CHANNELS.PROXY_GET_STATUS),
  getProxyData: () => ipcRenderer.invoke(IPC_CHANNELS.PROXY_GET_DATA),
  setProxyBinaryPath: (binaryPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROXY_SET_BINARY_PATH, binaryPath),
  // Phase 3: AI / Skills / MCP / Batch
  sendAgentMessage: (workspaceId: WorkspaceId, prompt: string, attachments?: AgentAttachment[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_SEND_MESSAGE, workspaceId, prompt, attachments),
  resolveAgentToolConfirmation: (workspaceId: WorkspaceId, nonce: string, approved: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_RESOLVE_TOOL_CONFIRMATION, workspaceId, nonce, approved),
  getAgentMessages: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_GET_MESSAGES, workspaceId),
  clearAgentMessages: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_CLEAR_MESSAGES, workspaceId),
  listAgentSessions: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_LIST_SESSIONS, workspaceId),
  createAgentSession: (workspaceId: WorkspaceId, title?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_CREATE_SESSION, workspaceId, title),
  switchAgentSession: (workspaceId: WorkspaceId, sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_SWITCH_SESSION, workspaceId, sessionId),
  deleteAgentSession: (workspaceId: WorkspaceId, sessionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_DELETE_SESSION, workspaceId, sessionId),
  renameAgentSession: (workspaceId: WorkspaceId, sessionId: string, title: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_RENAME_SESSION, workspaceId, sessionId, title),
  listSkills: (workspaceId?: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_LIST_SKILLS, workspaceId),
  saveSkill: (skill: SkillDefinition) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_SAVE_SKILL, skill),
  deleteSkill: (skillId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_DELETE_SKILL, skillId),
  runSkill: (workspaceId: WorkspaceId, skillId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_RUN_SKILL, workspaceId, skillId),
  listMcpServers: (workspaceId?: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_LIST_MCP_SERVERS, workspaceId),
  saveMcpServer: (server: McpServerConfig) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_SAVE_MCP_SERVER, server),
  deleteMcpServer: (serverId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_DELETE_MCP_SERVER, serverId),
  getMcpHostStatus: () => ipcRenderer.invoke(IPC_CHANNELS.AI_GET_MCP_HOST_STATUS),
  updateMcpHostConfig: (patch: Partial<McpHostConfig>) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_UPDATE_MCP_HOST_CONFIG, patch),
  startMcpTunnel: () => ipcRenderer.invoke(IPC_CHANNELS.AI_START_MCP_TUNNEL),
  stopMcpTunnel: () => ipcRenderer.invoke(IPC_CHANNELS.AI_STOP_MCP_TUNNEL),
  rotateMcpToken: () => ipcRenderer.invoke(IPC_CHANNELS.AI_ROTATE_MCP_TOKEN),
  runBatchJob: (input: RunBatchJobInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_RUN_BATCH_JOB, input),
  listBatchJobs: () => ipcRenderer.invoke(IPC_CHANNELS.AI_LIST_BATCH_JOBS),
  // Phase 4: Extensions
  listExtensions: () => ipcRenderer.invoke(IPC_CHANNELS.EXT_LIST),
  pickExtensionFolder: () => ipcRenderer.invoke(IPC_CHANNELS.EXT_PICK_FOLDER),
  pickCrxFile: () => ipcRenderer.invoke(IPC_CHANNELS.EXT_PICK_CRX),
  installExtensionFromFolder: (folderPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXT_INSTALL_FOLDER, folderPath),
  installExtensionFromCrx: (crxPath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXT_INSTALL_CRX, crxPath),
  toggleExtensionForWorkspace: (extensionId: string, workspaceId: WorkspaceId, enabled: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXT_TOGGLE_WORKSPACE, extensionId, workspaceId, enabled),
  removeExtension: (extensionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXT_REMOVE, extensionId),
  openExtensionPopup: (workspaceId: WorkspaceId, extensionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXT_OPEN_POPUP, workspaceId, extensionId),
  installExtensionFromStore: (workspaceId: WorkspaceId, urlOrId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXT_INSTALL_FROM_STORE, workspaceId, urlOrId),
  // Capture & Translation
  capturePage: (workspaceId: WorkspaceId, tabId: TabId, mode?: CapturePageMode) =>
    ipcRenderer.invoke(IPC_CHANNELS.CAPTURE_PAGE, workspaceId, tabId, mode),
  copyCapturedImage: (dataUrl: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.CAPTURE_COPY_IMAGE, dataUrl),
  saveCapturedImage: (dataUrl: string, suggestedName?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.CAPTURE_SAVE_IMAGE, dataUrl, suggestedName),
  listCaptureSources: () => ipcRenderer.invoke(IPC_CHANNELS.CAPTURE_LIST_SOURCES),
  saveRecordedVideo: (bytes: Uint8Array, suggestedName?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.CAPTURE_SAVE_VIDEO, bytes, suggestedName),
  getCaptureSaveDir: () => ipcRenderer.invoke(IPC_CHANNELS.CAPTURE_GET_SAVE_DIR),
  pickCaptureSaveDir: () => ipcRenderer.invoke(IPC_CHANNELS.CAPTURE_PICK_SAVE_DIR),
  openCaptureSaveDir: () => ipcRenderer.invoke(IPC_CHANNELS.CAPTURE_OPEN_SAVE_DIR),
  translateText: (workspaceId: WorkspaceId, text: string, targetLang: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRANSLATE_TEXT, workspaceId, text, targetLang),
  translatePage: (workspaceId: WorkspaceId, tabId: TabId, targetLang: string, mode: TranslatePageMode) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRANSLATE_PAGE, workspaceId, tabId, targetLang, mode),
  restoreTranslatedPage: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TRANSLATE_RESTORE_PAGE, workspaceId, tabId),
  getTabSelectionText: (workspaceId: WorkspaceId, tabId: TabId) =>
    ipcRenderer.invoke(IPC_CHANNELS.TAB_GET_SELECTION, workspaceId, tabId),
  // Phase 5: Custom Themes & Auto-Update
  importThemeJson: (jsonStr: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THEME_IMPORT_JSON, jsonStr),
  exportThemeJson: (themeId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THEME_EXPORT_JSON, themeId),
  deleteCustomTheme: (themeId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.THEME_DELETE_CUSTOM, themeId),
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_GET_STATE),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECK_NOW),
  openUpdateDownload: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_OPEN_DOWNLOAD),
  downloadUpdateNow: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD_NOW),
  cancelUpdateDownload: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CANCEL_DOWNLOAD),
  installDownloadedUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL_NOW),
  // Multab
  onToggleBookmark: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC_CHANNELS.CHROME_TOGGLE_BOOKMARK, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.CHROME_TOGGLE_BOOKMARK, wrapped)
  },
  getMultabState: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_GET_STATE),
  onMultabUpdated: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: MultabState): void => {
      listener(state)
    }
    ipcRenderer.on(IPC_CHANNELS.MULTAB_UPDATED, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MULTAB_UPDATED, wrapped)
  },
  saveMultabCategory: (input: SaveMultabCategoryInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_SAVE_CATEGORY, input),
  deleteMultabCategory: (categoryId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_DELETE_CATEGORY, categoryId),
  reorderMultabCategories: (orderedIds: string[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_REORDER_CATEGORIES, orderedIds),
  saveMultabItem: (input: SaveMultabItemInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_SAVE_ITEM, input),
  deleteMultabItem: (itemId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_DELETE_ITEM, itemId),
  reorderMultabItems: (categoryId: string, orderedIds: string[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_REORDER_ITEMS, categoryId, orderedIds),
  updateMultabPrefs: (patch: MultabPrefsPatch) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_UPDATE_PREFS, patch),
  testMultabSyncRelay: (relayUrl: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_TEST_RELAY, relayUrl),
  pushMultabSyncCode: (relayUrl?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_SYNC_PUSH, relayUrl),
  pullMultabSyncCode: (code: string, relayUrl?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_SYNC_PULL, code, relayUrl),
  syncMultabNow: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_SYNC_NOW),
  unpairMultabSync: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_SYNC_UNPAIR),
  importMultabBookmarksHtml: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_IMPORT_HTML_FILE),
  importMultabJson: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_IMPORT_JSON_FILE),
  exportMultabJson: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_EXPORT_JSON_FILE),
  fetchMultabSiteMeta: (url: string, workspaceId?: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_FETCH_SITE_META, url, workspaceId),
  listMultabWallpapers: (forceRefresh?: boolean, workspaceId?: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_LIST_WALLPAPERS, forceRefresh, workspaceId),
  pickCustomWallpaper: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_PICK_CUSTOM_WALLPAPER),
  resolveWorkspaceIcon: (workspaceId: WorkspaceId, iconUrl: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_RESOLVE_ICON, workspaceId, iconUrl),
  listMultabRolePacks: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_LIST_ROLE_PACKS),
  applyMultabRolePacks: (packIds: MultabRolePackId[]) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_APPLY_ROLE_PACKS, packIds),
  exportCustomRolePackText: (input: ExportCustomPackInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_EXPORT_CUSTOM_PACK_TEXT, input),
  exportCustomRolePackFile: (input: ExportCustomPackInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_EXPORT_CUSTOM_PACK_FILE, input),
  importCustomRolePackText: (jsonText: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_IMPORT_CUSTOM_PACK_TEXT, jsonText),
  importCustomRolePackFile: () => ipcRenderer.invoke(IPC_CHANNELS.MULTAB_IMPORT_CUSTOM_PACK_FILE),
  subscribeMultabPackUrl: (url: string, workspaceId?: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_SUBSCRIBE_PACK_URL, url, workspaceId),
  refreshMultabPackSubscription: (subscriptionId: string, workspaceId?: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_REFRESH_PACK_SUBSCRIPTION, subscriptionId, workspaceId),
  removeMultabPackSubscription: (subscriptionId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MULTAB_REMOVE_PACK_SUBSCRIPTION, subscriptionId),
  // Downloads Manager
  listDownloads: () => ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_LIST),
  onDownloadsUpdated: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, records: DownloadRecord[]): void => {
      listener(records)
    }
    ipcRenderer.on(IPC_CHANNELS.DOWNLOAD_UPDATED, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.DOWNLOAD_UPDATED, wrapped)
  },
  pauseDownload: (downloadId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_PAUSE, downloadId),
  resumeDownload: (downloadId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_RESUME, downloadId),
  cancelDownload: (downloadId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_CANCEL, downloadId),
  retryDownload: (downloadId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_RETRY, downloadId),
  openDownloadFile: (downloadId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_OPEN_FILE, downloadId),
  showDownloadInFolder: (downloadId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_SHOW_IN_FOLDER, downloadId),
  removeDownloadRecord: (downloadId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_REMOVE, downloadId),
  clearCompletedDownloads: () => ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_CLEAR_COMPLETED),
  // Password Vault (Workspace-isolated, explicit click-to-fill)
  listPasswords: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_LIST, workspaceId),
  listPasswordsForOrigin: (workspaceId: WorkspaceId, url: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_LIST_FOR_ORIGIN, workspaceId, url),
  savePasswordCredential: (input: SavePasswordCredentialInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_SAVE, input),
  deletePasswordCredential: (workspaceId: WorkspaceId, entryId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_DELETE, workspaceId, entryId),
  revealPasswordCredential: (workspaceId: WorkspaceId, entryId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_REVEAL, workspaceId, entryId),
  copyPasswordCredential: (workspaceId: WorkspaceId, entryId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_COPY, workspaceId, entryId),
  fillPasswordCredential: (workspaceId: WorkspaceId, tabId: TabId, entryId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_FILL_TAB, workspaceId, tabId, entryId),
  onPasswordPromptUpdated: (listener) => {
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      prompt: PasswordSavePrompt | null,
    ): void => {
      listener(prompt)
    }
    ipcRenderer.on(IPC_CHANNELS.PASSWORD_PROMPT_UPDATED, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.PASSWORD_PROMPT_UPDATED, wrapped)
  },
  acceptPasswordPrompt: (promptId: string, username?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_PROMPT_ACCEPT, promptId, username),
  dismissPasswordPrompt: (promptId: string, neverForOrigin?: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_PROMPT_DISMISS, promptId, neverForOrigin),
  removePasswordNeverSaveOrigin: (workspaceId: WorkspaceId, origin: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PASSWORD_REMOVE_NEVER_SAVE, workspaceId, origin),
  // History & Omnibox
  listHistory: (workspaceId: WorkspaceId, query?: string, limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.HISTORY_LIST, workspaceId, query, limit),
  deleteHistoryEntry: (workspaceId: WorkspaceId, entryId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.HISTORY_DELETE, workspaceId, entryId),
  clearHistory: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.HISTORY_CLEAR, workspaceId),
  listSearchHistory: (workspaceId: WorkspaceId, query?: string, limit?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_HISTORY_LIST, workspaceId, query, limit),
  deleteSearchHistoryEntry: (workspaceId: WorkspaceId, entryId: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_HISTORY_DELETE, workspaceId, entryId),
  clearSearchHistory: (workspaceId: WorkspaceId) =>
    ipcRenderer.invoke(IPC_CHANNELS.SEARCH_HISTORY_CLEAR, workspaceId),
  onOpenHistoryDialog: (listener) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC_CHANNELS.OPEN_HISTORY_DIALOG, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.OPEN_HISTORY_DIALOG, wrapped)
  },
  queryOmniboxSuggestions: (input) => ipcRenderer.invoke(IPC_CHANNELS.OMNIBOX_SUGGEST, input),
  updateOmniboxPopup: (input: OmniboxPopupUpdateInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.OMNIBOX_POPUP_UPDATE, input),
  getOmniboxPopupState: () => ipcRenderer.invoke(IPC_CHANNELS.OMNIBOX_POPUP_GET_STATE),
  onOmniboxPopupUpdated: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: OmniboxPopupState): void => {
      listener(state)
    }
    ipcRenderer.on(IPC_CHANNELS.OMNIBOX_POPUP_UPDATED, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.OMNIBOX_POPUP_UPDATED, wrapped)
  },
  sendOmniboxPopupAction: (action: OmniboxPopupAction) =>
    ipcRenderer.invoke(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, action),
  onOmniboxPopupAction: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, action: OmniboxPopupAction): void => {
      listener(action)
    }
    ipcRenderer.on(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.OMNIBOX_POPUP_ACTION, wrapped)
  },
  getFeedbackDiagnostics: () => ipcRenderer.invoke(IPC_CHANNELS.FEEDBACK_GET_DIAGNOSTICS),
  submitFeedback: (input: SubmitFeedbackInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.FEEDBACK_SUBMIT, input),
  listFeatureModules: () => ipcRenderer.invoke(IPC_CHANNELS.MODULES_LIST),
  setFeatureModuleEnabled: (moduleId: BuiltinFeatureModuleId, enabled: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODULES_SET_ENABLED, moduleId, enabled),
  updateFeatureModuleConfig: (
    moduleId: BuiltinFeatureModuleId,
    patch: Record<string, FeatureModuleConfigValue>,
  ) => ipcRenderer.invoke(IPC_CHANNELS.MODULES_UPDATE_CONFIG, moduleId, patch),
  setFeatureModulesPureMode: (enabled: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODULES_SET_PURE_MODE, enabled),
  resetFeatureModules: () => ipcRenderer.invoke(IPC_CHANNELS.MODULES_RESET_DEFAULTS),
  reportFeatureModuleError: (moduleId: BuiltinFeatureModuleId, message: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MODULES_REPORT_ERROR, moduleId, message),
  // Meeting Copilot (Google Meet)
  getMeetingCopilotState: () => ipcRenderer.invoke(IPC_CHANNELS.MEETING_GET_STATE),
  startMeetingCopilot: (workspaceId?: WorkspaceId, tabId?: TabId, showOverlay?: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_START, workspaceId, tabId, showOverlay),
  stopMeetingCopilot: () => ipcRenderer.invoke(IPC_CHANNELS.MEETING_STOP),
  updateMeetingCopilotConfig: (patch: Partial<MeetingCopilotConfig>) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_UPDATE_CONFIG, patch),
  setMeetingOverlayVisible: (visible: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_SET_OVERLAY_VISIBLE, visible),
  translateMeetingOutgoing: (zhText: string, options?: MeetingSpeakOptions) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_TRANSLATE_OUTGOING, zhText, options),
  transcribeAndTranslateMeetingAudio: (
    audioBase64: string,
    mimeType: string,
    options?: MeetingSpeakOptions,
  ) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.MEETING_TRANSCRIBE_AND_TRANSLATE_AUDIO,
      audioBase64,
      mimeType,
      options,
    ),
  speakMeetingTextToMeet: (enText: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_SPEAK_TEXT_TO_MEET, enText),
  previewMeetingTts: (enText: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_PREVIEW_TTS, enText),
  sendMeetingTextToChat: (text: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_SEND_TO_CHAT, text),
  setMeetingRealMicMuted: (muted: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_SET_REAL_MIC_MUTED, muted),
  triggerMeetCaptions: () => ipcRenderer.invoke(IPC_CHANNELS.MEETING_ENABLE_CAPTIONS),
  clearMeetingTranscript: () => ipcRenderer.invoke(IPC_CHANNELS.MEETING_CLEAR_TRANSCRIPT),
  generateMeetingSummary: () => ipcRenderer.invoke(IPC_CHANNELS.MEETING_GENERATE_SUMMARY),
  testMeetingConnection: (stage: 'translate' | 'tts') =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_TEST_CONNECTION, stage),
  openMeetingConfigDialog: () => ipcRenderer.invoke(IPC_CHANNELS.MEETING_OPEN_CONFIG_DIALOG),
  onMeetingStateUpdated: (listener: (state: MeetingCopilotState) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: MeetingCopilotState): void => {
      listener(state)
    }
    ipcRenderer.on(IPC_CHANNELS.MEETING_STATE_UPDATED, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MEETING_STATE_UPDATED, wrapped)
  },
  onMeetingIncomingAudio: (listener: (payload: MeetingIncomingAudioEvent) => void) => {
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      payload: MeetingIncomingAudioEvent,
    ): void => {
      listener(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.MEETING_INCOMING_AUDIO, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MEETING_INCOMING_AUDIO, wrapped)
  },
  injectMeetingPcmChunk: (pcmBase64: string, sampleRate: number) => {
    ipcRenderer.send(IPC_CHANNELS.MEETING_INJECT_PCM, pcmBase64, sampleRate)
  },
  commitMeetingRealtimeTurn: (payload: MeetingRealtimeTranscriptCommit) =>
    ipcRenderer.invoke(IPC_CHANNELS.MEETING_COMMIT_REALTIME_TURN, payload),
  onOpenMeetingDialog: (listener: () => void) => {
    const wrapped = (): void => listener()
    ipcRenderer.on(IPC_CHANNELS.MEETING_OPEN_CONFIG_DIALOG, wrapped)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.MEETING_OPEN_CONFIG_DIALOG, wrapped)
  },
}

contextBridge.exposeInMainWorld('browserApi', api)
