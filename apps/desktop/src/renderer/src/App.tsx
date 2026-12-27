import {
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { HOME_CATEGORY_ID, NEW_TAB_URL } from '@wb/contracts'
import type {
  AgentAttachment,
  AgentMessage,
  AgentSessionSummary,
  BrowserWindowSnapshot,
  BuiltinFeatureModuleId,
  CapturePageMode,
  CapturePageResult,
  DownloadRecord,
  FeatureModuleConfigValue,
  FeatureModulesState,
  MeetingCopilotState,
  MultabItem,
  MultabPrefsPatch,
  MultabRolePackId,
  MultabRolePackInfo,
  MultabSearchEngineId,
  MultabState,
  MultabViewMode,
  MultabWallpaperGallery,
  PasswordSavePrompt,
  SaveMultabCategoryInput,
  SkillDefinition,
  Tab,
  Workspace,
} from '@wb/contracts'
import { Button, IconButton, ThemeProvider } from '@wb/ui-kit'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpCircle,
  Bot,
  Camera,
  ChevronDown,
  Code2,
  Compass,
  Download,
  FileText,
  Globe,
  Headphones,
  History,
  Home,
  KeyRound,
  Languages,
  LayoutGrid,
  MessageSquarePlus,
  Minus,
  Moon,
  Network,
  PanelRight,
  Paperclip,
  Pin,
  Plus,
  Puzzle,
  RotateCw,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Snowflake,
  Star,
  Store,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { AddressBar } from './components/AddressBar.js'
import type { AppMarketTab } from './components/AppMarketDialog.js'
import type { CapturedPreviewItem } from './components/CaptureEditorModal.js'
import { ConfirmDialog } from './components/ConfirmDialog.js'
import { ModuleErrorBoundary } from './components/ModuleErrorBoundary.js'
import type { MultabItemDraft } from './components/MultabItemDialog.js'
import { NewTabPage } from './components/NewTabPage.js'
import { WorkspaceGlyph } from './components/WorkspaceGlyph.js'
import { formatIpcError } from './utils/format-error.js'
import { formatRecDuration } from './utils/format-duration.js'
import { describeUpdateStatus, hasUpdateIndicator } from './utils/update-status.js'
import { getWallpaperRotationPool, pickNextWallpaperId } from './utils/wallpapers.js'
import {
  AI_ATTACHMENT_ACCEPT,
  MAX_AI_ATTACHMENTS,
  formatAttachmentSize,
  readFilesAsAgentAttachments,
} from './utils/ai-attachments.js'
import brandIcon from '../../../build/icon.svg'

const A2UISurface = lazy(() =>
  import('@wb/ui-kit').then((m) => ({ default: m.A2UISurface })),
)
const AiHubDialog = lazy(() =>
  import('./components/AiHubDialog.js').then((m) => ({ default: m.AiHubDialog })),
)
const CaptureCropOverlay = lazy(() =>
  import('./components/CaptureDialog.js').then((m) => ({ default: m.CaptureCropOverlay })),
)
const CaptureDialog = lazy(() =>
  import('./components/CaptureDialog.js').then((m) => ({ default: m.CaptureDialog })),
)
const CaptureEditorModal = lazy(() =>
  import('./components/CaptureEditorModal.js').then((m) => ({ default: m.CaptureEditorModal })),
)
const DownloadsDialog = lazy(() =>
  import('./components/DownloadsDialog.js').then((m) => ({ default: m.DownloadsDialog })),
)
const HistoryDialog = lazy(() =>
  import('./components/HistoryDialog.js').then((m) => ({ default: m.HistoryDialog })),
)
const AppMarketDialog = lazy(() =>
  import('./components/AppMarketDialog.js').then((m) => ({ default: m.AppMarketDialog })),
)
const MeetingCopilotDialog = lazy(() =>
  import('./components/MeetingCopilotDialog.js').then((m) => ({
    default: m.MeetingCopilotDialog,
  })),
)
const MultabItemDialog = lazy(() =>
  import('./components/MultabItemDialog.js').then((m) => ({ default: m.MultabItemDialog })),
)
const MultabSyncDialog = lazy(() =>
  import('./components/MultabSyncDialog.js').then((m) => ({ default: m.MultabSyncDialog })),
)
const PasswordsDialog = lazy(() =>
  import('./components/PasswordsDialog.js').then((m) => ({ default: m.PasswordsDialog })),
)
const RolePacksDialog = lazy(() =>
  import('./components/RolePacksDialog.js').then((m) => ({ default: m.RolePacksDialog })),
)
const ProxyManagerDialog = lazy(() =>
  import('./components/ProxyManagerDialog.js').then((m) => ({ default: m.ProxyManagerDialog })),
)
const SecurityGuardDialog = lazy(() =>
  import('./components/SecurityGuardDialog.js').then((m) => ({
    default: m.SecurityGuardDialog,
  })),
)
const SettingsDialog = lazy(() =>
  import('./components/SettingsDialog.js').then((m) => ({ default: m.SettingsDialog })),
)
const TranslateDialog = lazy(() =>
  import('./components/TranslateDialog.js').then((m) => ({ default: m.TranslateDialog })),
)
const UpdateDialog = lazy(() =>
  import('./components/UpdateDialog.js').then((m) => ({ default: m.UpdateDialog })),
)
const WallpaperDialog = lazy(() =>
  import('./components/WallpaperDialog.js').then((m) => ({ default: m.WallpaperDialog })),
)
const FeedbackDialog = lazy(() =>
  import('./components/FeedbackDialog.js').then((m) => ({ default: m.FeedbackDialog })),
)
const WorkspaceEditorDialog = lazy(() =>
  import('./components/WorkspaceEditorDialog.js').then((m) => ({
    default: m.WorkspaceEditorDialog,
  })),
)

interface TabDragSession {
  workspaceId: string
  tabId: string
  initialIndex: number
  currentIndex: number
  pointerStartX: number
  layoutAnchorX: number
  grabOffsetFromCenter: number
  minOffset: number
  maxOffset: number
  active: boolean
  minEpoch: number
  orderedIds: string[]
}

interface TabDragVisualState {
  tabId: string
  offsetX: number
  orderedIds: string[]
}

interface WorkspaceDragSession {
  workspaceId: string
  pointerId: number
  captureEl: HTMLDivElement
  initialIndex: number
  currentIndex: number
  pointerStartX: number
  pointerStartY: number
  layoutAnchorY: number
  grabOffsetFromCenterY: number
  minOffset: number
  maxOffset: number
  gap: number
  active: boolean
  minEpoch: number
  orderedIds: string[]
}

interface WorkspaceDragVisualState {
  workspaceId: string
  offsetY: number
  orderedIds: string[]
}

const TabSymbol = memo(function TabSymbol({
  loading,
  url,
  faviconUrl,
}: {
  loading: boolean
  url: string
  faviconUrl?: string
}) {
  const [faviconFailedUrl, setFaviconFailedUrl] = useState<string | null>(null)
  const safeFaviconUrl =
    faviconUrl && faviconUrl.startsWith('data:image/') ? faviconUrl : undefined

  if (loading) {
    return <span className="wb-tab__spinner" />
  }
  if (url === NEW_TAB_URL) {
    return <Compass size={13} strokeWidth={1.75} />
  }
  if (safeFaviconUrl && faviconFailedUrl !== safeFaviconUrl) {
    return (
      <img
        className="wb-tab__favicon"
        src={safeFaviconUrl}
        alt=""
        onError={() => setFaviconFailedUrl(safeFaviconUrl ?? null)}
      />
    )
  }
  return <Globe size={13} strokeWidth={1.75} />
})

const TabStripItem = memo(function TabStripItem({
  tab,
  workspaceId,
  isTabActive,
  isDragging,
  dragOffsetX,
  setTabElementRef,
  startTabDrag,
}: {
  tab: Tab
  workspaceId: string
  isTabActive: boolean
  isDragging: boolean
  dragOffsetX: number
  setTabElementRef: (tabId: string, node: HTMLDivElement | null) => void
  startTabDrag: (e: ReactPointerEvent<HTMLDivElement>, tab: Tab, isTabActive: boolean) => void
}) {
  return (
    <div
      ref={(node) => setTabElementRef(tab.id, node)}
      role="tab"
      tabIndex={0}
      aria-selected={isTabActive}
      className={`wb-tab ${isTabActive ? 'wb-tab--active' : ''} ${isDragging ? 'wb-tab--dragging' : ''}`}
      style={isDragging ? { transform: `translateX(${dragOffsetX}px)` } : undefined}
      onPointerDown={(e) => startTabDrag(e, tab, isTabActive)}
      onAuxClick={(e) => {
        if (e.button === 1 && !(e.target as HTMLElement).closest('button')) {
          e.preventDefault()
          void window.browserApi.closeTab(workspaceId, tab.id)
        }
      }}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !isTabActive) {
          e.preventDefault()
          void window.browserApi.activateTab(workspaceId, tab.id)
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        void window.browserApi.showTabContextMenu(workspaceId, tab.id)
      }}
    >
      <span className="wb-tab__symbol" aria-hidden="true">
        <TabSymbol loading={tab.loading} url={tab.url} faviconUrl={tab.faviconUrl} />
      </span>
      {tab.pinned ? <Pin size={11} className="wb-tab__meta-icon" /> : null}
      {tab.aiBusy ? <Bot size={12} className="wb-tab__meta-icon" /> : null}
      {tab.muted || tab.audible ? (
        <button
          type="button"
          className="wb-tab__audio"
          title={tab.muted ? '取消静音' : '静音此标签页'}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            void window.browserApi.toggleMuteTab(workspaceId, tab.id)
          }}
        >
          {tab.muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
        </button>
      ) : null}
      {tab.state === 'frozen' ? (
        <span className="wb-tab__meta-icon" title="后台休眠中（保留状态）">
          <Snowflake size={11} />
        </span>
      ) : null}
      {tab.state === 'discarded' ? (
        <span className="wb-tab__meta-icon" title="已释放内存（点击恢复）">
          <Moon size={11} />
        </span>
      ) : null}
      <span className="wb-tab__title">
        {tab.url === NEW_TAB_URL ? '新标签页' : tab.title || tab.url}
      </span>
      <button
        type="button"
        className="wb-tab__close"
        title="关闭标签"
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          void window.browserApi.closeTab(workspaceId, tab.id)
        }}
      >
        <X size={12} />
      </button>
    </div>
  )
})

export function App() {
  const [snapshot, setSnapshot] = useState<BrowserWindowSnapshot | null>(null)
  const [multabState, setMultabState] = useState<MultabState>({
    schemaVersion: 1,
    searchEngine: 'baidu',
    wallpaperEnabled: true,
    bingWallpaperEnabled: true,
    wallpaperId: 'bing:0',
    categories: [],
    items: [],
  })
  const [rolePacks, setRolePacks] = useState<MultabRolePackInfo[]>([])
  const [rolePacksDialogOpen, setRolePacksDialogOpen] = useState(false)
  const [wallpaperGallery, setWallpaperGallery] = useState<MultabWallpaperGallery>({
    bingWallpapers: [],
    customWallpaperDataUrl: null,
  })
  const [wallpaperDialogOpen, setWallpaperDialogOpen] = useState(false)
  const [aiSidebarOpen, setAiSidebarOpen] = useState(false)
  const [wsDialogOpen, setWsDialogOpen] = useState(false)
  const [editingWorkspace, setEditingWorkspace] = useState<Workspace | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false)
  const lastAutoPromptedUpdateRef = useRef<string | null>(null)
  const [feedbackDialogOpen, setFeedbackDialogOpen] = useState(false)
  const [proxyDialogOpen, setProxyDialogOpen] = useState(false)
  const [securityDialogOpen, setSecurityDialogOpen] = useState(false)
  const [marketDialogOpen, setMarketDialogOpen] = useState(false)
  const [marketInitialTab, setMarketInitialTab] = useState<AppMarketTab>('installed')
  const [aiHubOpen, setAiHubOpen] = useState(false)
  const [captureDialogOpen, setCaptureDialogOpen] = useState(false)
  const [meetingDialogOpen, setMeetingDialogOpen] = useState(false)
  const [meetingState, setMeetingState] = useState<MeetingCopilotState | null>(null)
  const [captureSaveDir, setCaptureSaveDir] = useState('')
  const [capturing, setCapturing] = useState(false)
  const captureInProgressRef = useRef(false)
  const [cropImage, setCropImage] = useState<{ dataUrl: string; width: number; height: number } | null>(null)
  const [capturedPreview, setCapturedPreview] = useState<CapturedPreviewItem | null>(null)
  const [translateDialogOpen, setTranslateDialogOpen] = useState(false)
  const [translatedTabIds, setTranslatedTabIds] = useState<Record<string, string>>({})
  const prevTabLoadingRef = useRef<Record<string, boolean>>({})
  const [downloads, setDownloads] = useState<DownloadRecord[]>([])
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [confirmDeleteCategoryId, setConfirmDeleteCategoryId] = useState<string | null>(null)
  const [hasUnseenDownloadDone, setHasUnseenDownloadDone] = useState(false)
  const [passwordsOpen, setPasswordsOpen] = useState(false)
  const [originPasswordCount, setOriginPasswordCount] = useState(0)
  const [pendingPasswordPrompt, setPendingPasswordPrompt] = useState<PasswordSavePrompt | null>(null)
  const [promptUsername, setPromptUsername] = useState('')
  const [savingPasswordPrompt, setSavingPasswordPrompt] = useState(false)
  const savingPasswordPromptRef = useRef(false)
  const [passwordRefreshSeq, setPasswordRefreshSeq] = useState(0)
  const [chromeToast, setChromeToast] = useState<string | null>(null)
  const [recording, setRecording] = useState(false)
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [multabItemDialogOpen, setMultabItemDialogOpen] = useState(false)
  const [editingMultabItem, setEditingMultabItem] = useState<MultabItem | null>(null)
  const [multabItemDraft, setMultabItemDraft] = useState<MultabItemDraft | null>(null)
  const [multabDefaultCatId, setMultabDefaultCatId] = useState<string | undefined>(undefined)
  const [multabDialogFromStar, setMultabDialogFromStar] = useState(false)
  const [multabSyncOpen, setMultabSyncOpen] = useState(false)

  const [agentMessages, setAgentMessages] = useState<AgentMessage[]>([])
  const [agentSessions, setAgentSessions] = useState<AgentSessionSummary[]>([])
  const [activeAgentSessionId, setActiveAgentSessionId] = useState<string | null>(null)
  const [sessionListOpen, setSessionListOpen] = useState(false)
  const [skills, setSkills] = useState<SkillDefinition[]>([])
  const [chatPrompt, setChatPrompt] = useState('')
  const [pendingAttachments, setPendingAttachments] = useState<AgentAttachment[]>([])
  const [composerDragOver, setComposerDragOver] = useState(false)
  const [previewImageAttachment, setPreviewImageAttachment] = useState<AgentAttachment | null>(null)
  const [agentBusy, setAgentBusy] = useState(false)
  const [dragState, setDragState] = useState<TabDragVisualState | null>(null)
  const [wsDragState, setWsDragState] = useState<WorkspaceDragVisualState | null>(null)

  const attachmentInputRef = useRef<HTMLInputElement | null>(null)
  const chatTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composerDragDepthRef = useRef(0)

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const railListRef = useRef<HTMLDivElement | null>(null)
  const tabbarRef = useRef<HTMLDivElement | null>(null)
  const tabElementsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const wsElementsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const dragSessionRef = useRef<TabDragSession | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const wsDragSessionRef = useRef<WorkspaceDragSession | null>(null)
  const wsDragCleanupRef = useRef<(() => void) | null>(null)
  const wsLongPressTimerRef = useRef<number | null>(null)
  const wsSuppressClickRef = useRef(false)
  const wsSuppressClickTimerRef = useRef<number | null>(null)
  const renderEpochRef = useRef(0)
  const toastTimerRef = useRef<number | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recordingStopPromiseRef = useRef<Promise<void> | null>(null)
  const recordStreamRef = useRef<MediaStream | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  const recordChunksRef = useRef<Blob[]>([])
  const recordTimerRef = useRef<number | null>(null)
  const seenDownloadIdsRef = useRef<Set<string>>(new Set())
  const completedDownloadIdsRef = useRef<Set<string>>(new Set())
  const downloadsOpenRef = useRef(false)
  const lastViewportBoundsRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  const viewportRafRef = useRef<number | null>(null)

  useEffect(() => {
    downloadsOpenRef.current = downloadsOpen
  }, [downloadsOpen])

  useLayoutEffect(() => {
    renderEpochRef.current += 1
  })

  useEffect(() => {
    void window.browserApi.getState().then(setSnapshot)
    void window.browserApi.getMultabState().then(setMultabState)
    void window.browserApi.listMultabRolePacks().then(setRolePacks).catch(() => undefined)
    void window.browserApi.listDownloads().then((initialDownloads) => {
      for (const item of initialDownloads) {
        seenDownloadIdsRef.current.add(item.id)
        if (item.status === 'completed') {
          completedDownloadIdsRef.current.add(item.id)
        }
      }
      setDownloads(initialDownloads)
    })
    const offSnapshot = window.browserApi.onStateUpdated((next) => {
      setSnapshot((prev) => {
        if (!prev) return next
        const sameWorkspaces =
          prev.workspaces.length === next.workspaces.length &&
          prev.workspaces.every(
            (w, i) =>
              w.id === next.workspaces[i]?.id &&
              w.updatedAt === next.workspaces[i]?.updatedAt &&
              w.activeTabId === next.workspaces[i]?.activeTabId,
          )
        const sameThemes =
          prev.themes.length === next.themes.length &&
          prev.themes.every((t, i) => t.id === next.themes[i]?.id && t.name === next.themes[i]?.name)
        return {
          ...next,
          workspaces: sameWorkspaces ? prev.workspaces : next.workspaces,
          themes: sameThemes ? prev.themes : next.themes,
        }
      })
    })
    const offMultab = window.browserApi.onMultabUpdated(setMultabState)
    const offPasswordPrompt = window.browserApi.onPasswordPromptUpdated((prompt) => {
      setPendingPasswordPrompt(prompt)
      setPromptUsername(prompt?.username ?? '')
    })
    const offDownloads = window.browserApi.onDownloadsUpdated((nextDownloads) => {
      for (const item of nextDownloads) {
        if (!seenDownloadIdsRef.current.has(item.id)) {
          seenDownloadIdsRef.current.add(item.id)
          if (item.status === 'progressing') {
            showChromeToast(`开始下载：${item.fileName}`)
          }
        }
        if (item.status === 'completed' && !completedDownloadIdsRef.current.has(item.id)) {
          completedDownloadIdsRef.current.add(item.id)
          if (!downloadsOpenRef.current) {
            setHasUnseenDownloadDone(true)
          }
          showChromeToast(`下载完成：${item.fileName}`)
        }
      }
      setDownloads(nextDownloads)
    })
    const offOpenProxyDialog = window.browserApi.onOpenProxyDialog(() => {
      if (proxyModuleEnabledRef.current) {
        setProxyDialogOpen(true)
      } else {
        setMarketInitialTab('installed')
        setMarketDialogOpen(true)
      }
    })
    void window.browserApi.getMeetingCopilotState().then(setMeetingState).catch(() => undefined)
    const offMeetingState = window.browserApi.onMeetingStateUpdated(setMeetingState)
    const offOpenMeetingDialog = window.browserApi.onOpenMeetingDialog(() => {
      if (meetingModuleEnabledRef.current) {
        setMeetingDialogOpen(true)
      } else {
        setMarketInitialTab('installed')
        setMarketDialogOpen(true)
      }
    })
    return () => {
      offSnapshot()
      offMultab()
      offPasswordPrompt()
      offDownloads()
      offOpenProxyDialog()
      offMeetingState()
      offOpenMeetingDialog()
    }
  }, [])

  const activeWorkspace = useMemo(() => {
    if (!snapshot) return null
    return (
      snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId) ??
      snapshot.workspaces[0] ??
      null
    )
  }, [snapshot])
  const activeWorkspaceIdRef = useRef('')
  activeWorkspaceIdRef.current = activeWorkspace?.id ?? ''

  const modulesState: FeatureModulesState = snapshot?.modules ?? {
    schemaVersion: 1,
    pureMode: false,
    modules: [],
  }
  const moduleById = useMemo(() => {
    const map = new Map<BuiltinFeatureModuleId, FeatureModulesState['modules'][number]>()
    for (const mod of modulesState.modules) {
      map.set(mod.manifest.id, mod)
    }
    return map
  }, [modulesState.modules])
  const isModuleEnabled = useCallback(
    (id: BuiltinFeatureModuleId): boolean =>
      moduleById.size === 0 ? true : (moduleById.get(id)?.enabled ?? true),
    [moduleById],
  )
  const aiModuleEnabled = isModuleEnabled('ai-assistant')
  const proxyModuleEnabled = isModuleEnabled('proxy-manager')
  const passwordModuleEnabled = isModuleEnabled('password-vault')
  const translateModuleEnabled = isModuleEnabled('page-translate')
  const captureModuleEnabled = isModuleEnabled('screen-capture')
  const todoModuleEnabled = isModuleEnabled('multab-todo')
  const extModuleEnabled = isModuleEnabled('chrome-extensions')
  const meetingModuleEnabled = isModuleEnabled('meeting-copilot')
  const showHomeTodoWidget =
    todoModuleEnabled && moduleById.get('multab-todo')?.config?.showHomeWidget !== false
  const showExtToolbarIcons =
    extModuleEnabled && moduleById.get('chrome-extensions')?.config?.showToolbarIcons !== false
  const proxyModuleEnabledRef = useRef(proxyModuleEnabled)
  proxyModuleEnabledRef.current = proxyModuleEnabled
  const meetingModuleEnabledRef = useRef(meetingModuleEnabled)
  meetingModuleEnabledRef.current = meetingModuleEnabled

  useEffect(() => {
    if (!aiModuleEnabled) {
      setAiSidebarOpen(false)
      setAiHubOpen(false)
    }
    if (!proxyModuleEnabled) setProxyDialogOpen(false)
    if (!passwordModuleEnabled) setPasswordsOpen(false)
    if (!translateModuleEnabled) setTranslateDialogOpen(false)
    if (!captureModuleEnabled) {
      setCaptureDialogOpen(false)
      setCropImage(null)
      setCapturedPreview(null)
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop()
        } catch {
          // ignore
        }
      }
      if (recordTimerRef.current) {
        window.clearInterval(recordTimerRef.current)
        recordTimerRef.current = null
      }
      recordStreamRef.current?.getTracks().forEach((t) => t.stop())
      micStreamRef.current?.getTracks().forEach((t) => t.stop())
      recordStreamRef.current = null
      micStreamRef.current = null
      recorderRef.current = null
      setRecording(false)
      setRecordingSeconds(0)
    }
    if (!meetingModuleEnabled) {
      setMeetingDialogOpen(false)
    }
  }, [
    aiModuleEnabled,
    proxyModuleEnabled,
    passwordModuleEnabled,
    translateModuleEnabled,
    captureModuleEnabled,
    meetingModuleEnabled,
  ])

  useEffect(() => {
    const tabsByWorkspace = snapshot?.tabsByWorkspace
    if (!tabsByWorkspace) return
    const currentTabs = new Map<string, { url: string; loading: boolean }>()
    const nextLoading: Record<string, boolean> = {}
    for (const tabs of Object.values(tabsByWorkspace)) {
      for (const tab of tabs) {
        currentTabs.set(tab.id, { url: tab.url, loading: tab.loading })
        nextLoading[tab.id] = tab.loading
      }
    }
    const prevLoading = prevTabLoadingRef.current
    prevTabLoadingRef.current = nextLoading

    setTranslatedTabIds((prev) => {
      let changed = false
      const next: Record<string, string> = {}
      for (const [id, translatedUrl] of Object.entries(prev)) {
        const cur = currentTabs.get(id)
        const justReloaded = Boolean(cur?.loading && !prevLoading[id])
        if (!cur || cur.url !== translatedUrl || justReloaded) {
          changed = true
          continue
        }
        next[id] = translatedUrl
      }
      return changed ? next : prev
    })
  }, [snapshot?.tabsByWorkspace])

  useEffect(() => {
    const u = snapshot?.updateState
    if (!u || u.managedByStore) return
    if (u.status !== 'available' && u.status !== 'downloaded') return
    const targetVer = u.latestVersion
    if (!targetVer) return
    const mode = u.remindMode ?? 'silent'
    if (mode === 'silent') return
    const dismissKey = `${targetVer}:${u.status}`
    const promptKey = `${mode}:${dismissKey}`
    if (lastAutoPromptedUpdateRef.current === promptKey) return
    if (mode === 'prompt') {
      try {
        if (window.localStorage.getItem('wb_dismissed_update_prompt_ver') === dismissKey) {
          return
        }
      } catch {
        // ignore storage errors
      }
    }
    lastAutoPromptedUpdateRef.current = promptKey
    setUpdateDialogOpen(true)
  }, [snapshot?.updateState])

  const closeUpdateDialog = useCallback((): void => {
    const u = snapshot?.updateState
    if (u?.latestVersion && u.remindMode === 'prompt') {
      try {
        window.localStorage.setItem(
          'wb_dismissed_update_prompt_ver',
          `${u.latestVersion}:${u.status}`,
        )
      } catch {
        // ignore storage errors
      }
    }
    setUpdateDialogOpen(false)
  }, [snapshot?.updateState])

  const openMarketDialog = useCallback((tab: AppMarketTab = 'installed'): void => {
    setMarketInitialTab(tab)
    setMarketDialogOpen(true)
  }, [])

  const applyModulesStateOptimistically = useCallback((next: FeatureModulesState): void => {
    setSnapshot((prev) => (prev ? { ...prev, modules: next } : prev))
  }, [])

  const handleToggleFeatureModule = useCallback(
    async (moduleId: BuiltinFeatureModuleId, enabled: boolean): Promise<void> => {
      const next = await window.browserApi.setFeatureModuleEnabled(moduleId, enabled)
      applyModulesStateOptimistically(next)
      const modName = next.modules.find((m) => m.manifest.id === moduleId)?.manifest.name ?? moduleId
      showChromeToast(`${enabled ? '已启用' : '已停用'}：${modName}`)
    },
    [applyModulesStateOptimistically],
  )

  const handleUpdateModuleConfig = useCallback(
    async (
      moduleId: BuiltinFeatureModuleId,
      patch: Record<string, FeatureModuleConfigValue>,
    ): Promise<void> => {
      const next = await window.browserApi.updateFeatureModuleConfig(moduleId, patch)
      applyModulesStateOptimistically(next)
      showChromeToast('模块配置已更新')
    },
    [applyModulesStateOptimistically],
  )

  const handleTogglePureMode = useCallback(
    async (enabled: boolean): Promise<void> => {
      const next = await window.browserApi.setFeatureModulesPureMode(enabled)
      applyModulesStateOptimistically(next)
      showChromeToast(enabled ? '已开启纯净模式，非核心功能已暂停' : '已退出纯净模式，已恢复原功能状态')
    },
    [applyModulesStateOptimistically],
  )

  const handleResetModules = useCallback(async (): Promise<void> => {
    const next = await window.browserApi.resetFeatureModules()
    applyModulesStateOptimistically(next)
    showChromeToast('已恢复默认模块配置')
  }, [applyModulesStateOptimistically])

  const handleReportModuleError = useCallback(
    (moduleId: BuiltinFeatureModuleId, message: string): void => {
      void window.browserApi
        .reportFeatureModuleError(moduleId, message)
        .then(applyModulesStateOptimistically)
        .catch(() => undefined)
    },
    [applyModulesStateOptimistically],
  )

  const handleOpenFeatureModule = useCallback(
    (moduleId: BuiltinFeatureModuleId): void => {
      switch (moduleId) {
        case 'ai-assistant':
          setAiSidebarOpen(true)
          break
        case 'proxy-manager':
          setProxyDialogOpen(true)
          break
        case 'password-vault':
          setPasswordsOpen(true)
          break
        case 'page-translate':
          setTranslateDialogOpen(true)
          break
        case 'screen-capture':
          setCaptureDialogOpen(true)
          break
        case 'chrome-extensions':
          openMarketDialog('extensions')
          break
        case 'meeting-copilot':
          setMeetingDialogOpen(true)
          break
        default:
          break
      }
    },
    [openMarketDialog],
  )

  useEffect(() => {
    if (!activeWorkspace) return
    let cancelled = false
    void window.browserApi
      .listMultabWallpapers(false, activeWorkspace.id)
      .then((gallery) => {
        if (!cancelled) {
          setWallpaperGallery(gallery)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [multabState.bingWallpaperEnabled ?? true, activeWorkspace?.id])

  const workspaceTabs: Tab[] = useMemo(() => {
    if (!snapshot || !activeWorkspace) return []
    return snapshot.tabsByWorkspace[activeWorkspace.id] ?? []
  }, [snapshot, activeWorkspace])

  const activeTab: Tab | null = useMemo(() => {
    if (!activeWorkspace || workspaceTabs.length === 0) return null
    return (
      (snapshot?.activeTabId ? workspaceTabs.find((t) => t.id === snapshot.activeTabId) : undefined) ??
      workspaceTabs.find((t) => t.state === 'active') ??
      workspaceTabs.find((t) => t.id === activeWorkspace.activeTabId) ??
      workspaceTabs[0] ??
      null
    )
  }, [activeWorkspace, workspaceTabs, snapshot?.activeTabId])

  useEffect(() => {
    setPendingAttachments([])
    setComposerDragOver(false)
    setSessionListOpen(false)
    composerDragDepthRef.current = 0
  }, [activeWorkspace?.id])

  const refreshAgentSessions = useCallback(async (wsId: string): Promise<void> => {
    try {
      const state = await window.browserApi.listAgentSessions(wsId)
      if (activeWorkspaceIdRef.current !== wsId) return
      setActiveAgentSessionId(state.activeSessionId)
      setAgentSessions(state.sessions)
    } catch {
      // ignore if workspace was removed
    }
  }, [])

  useEffect(() => {
    const el = chatTextareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`
  }, [chatPrompt, aiSidebarOpen])

  useEffect(() => {
    if (!previewImageAttachment) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPreviewImageAttachment(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [previewImageAttachment])

  useEffect(() => {
    if (!activeTab?.id) return
    tabElementsRef.current.get(activeTab.id)?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'nearest',
    })
  }, [activeTab?.id])

  useEffect(() => {
    if (!activeWorkspace || !aiSidebarOpen) return
    const wsId = activeWorkspace.id
    let cancelled = false
    void window.browserApi.getAgentMessages(wsId).then((msgs) => {
      if (!cancelled && activeWorkspaceIdRef.current === wsId) {
        setAgentMessages(msgs)
      }
    })
    void refreshAgentSessions(wsId)
    void window.browserApi.listSkills(wsId).then((list) => {
      if (!cancelled && activeWorkspaceIdRef.current === wsId) {
        setSkills(list)
      }
    })
    return () => {
      cancelled = true
    }
  }, [activeWorkspace?.id, snapshot?.aiMessageSeq, aiSidebarOpen, refreshAgentSessions])

  useEffect(() => {
    const wsId = activeWorkspace?.id
    const tabUrl = activeTab?.url
    if (!wsId || !tabUrl || !/^https?:\/\//i.test(tabUrl)) {
      setOriginPasswordCount(0)
      return
    }
    let cancelled = false
    void window.browserApi
      .listPasswordsForOrigin(wsId, tabUrl)
      .then((items) => {
        if (!cancelled) setOriginPasswordCount(items.length)
      })
      .catch(() => {
        if (!cancelled) setOriginPasswordCount(0)
      })
    return () => {
      cancelled = true
    }
  }, [activeWorkspace?.id, activeTab?.url, passwordRefreshSeq])

  const activePasswordPrompt = useMemo(() => {
    if (!pendingPasswordPrompt || !activeWorkspace || !activeTab) return null
    if (
      pendingPasswordPrompt.workspaceId === activeWorkspace.id &&
      pendingPasswordPrompt.tabId === activeTab.id
    ) {
      return pendingPasswordPrompt
    }
    return null
  }, [pendingPasswordPrompt, activeWorkspace?.id, activeTab?.id])

  const handleNavigate = useCallback(
    (input: string): void => {
      if (!activeWorkspace || !activeTab || !input.trim()) return
      void window.browserApi.navigateTab(activeWorkspace.id, activeTab.id, input)
    },
    [activeWorkspace?.id, activeTab?.id],
  )

  const handleSwitchWorkspace = useCallback((id: string): void => {
    void window.browserApi.switchWorkspace(id)
  }, [])

  const handleCreateWorkspace = useCallback((): void => {
    setEditingWorkspace(null)
    setWsDialogOpen(true)
  }, [])

  const tabCountsSignature = useMemo(() => {
    if (!snapshot) return ''
    return snapshot.workspaces
      .slice(0, 6)
      .map((w) => `${w.id}:${(snapshot.tabsByWorkspace[w.id] ?? []).length}`)
      .join('|')
  }, [snapshot])

  const tabCountsByWorkspace = useMemo(() => {
    const counts: Record<string, number> = {}
    if (!snapshot) return counts
    for (const w of snapshot.workspaces.slice(0, 6)) {
      counts[w.id] = (snapshot.tabsByWorkspace[w.id] ?? []).length
    }
    return counts
    // Only recompute when workspace list or tab counts change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabCountsSignature])

  const handleOpenInNewTab = useCallback(
    (url: string): void => {
      if (!activeWorkspace) return
      void window.browserApi.createTab(activeWorkspace.id, url, false)
    },
    [activeWorkspace?.id],
  )

  const handleOpenMultabAddItem = useCallback((categoryId?: string): void => {
    setEditingMultabItem(null)
    setMultabItemDraft(null)
    setMultabDefaultCatId(categoryId)
    setMultabDialogFromStar(false)
    setMultabItemDialogOpen(true)
  }, [])

  const handleEditMultabItem = useCallback((item: MultabItem): void => {
    setEditingMultabItem(item)
    setMultabItemDraft(null)
    setMultabDialogFromStar(false)
    setMultabItemDialogOpen(true)
  }, [])

  const handleDeleteMultabItem = useCallback((itemId: string): void => {
    void window.browserApi.deleteMultabItem(itemId)
  }, [])

  const handleReorderMultabItems = useCallback((categoryId: string, orderedIds: string[]): void => {
    void window.browserApi.reorderMultabItems(categoryId, orderedIds)
  }, [])

  const handleMoveMultabItem = useCallback(async (item: MultabItem, targetCategoryId: string): Promise<void> => {
    await window.browserApi.saveMultabItem({
      id: item.id,
      categoryId: targetCategoryId,
      title: item.title,
      url: item.url,
      iconUrl: item.iconUrl,
      iconBg: item.iconBg,
    })
  }, [])

  const handleReorderMultabCategories = useCallback((orderedIds: string[]): void => {
    void window.browserApi.reorderMultabCategories(orderedIds)
  }, [])

  const handleSaveMultabCategory = useCallback((input: SaveMultabCategoryInput): Promise<MultabState> => {
    return window.browserApi.saveMultabCategory(input)
  }, [])

  const handleDeleteMultabCategory = useCallback(async (categoryId: string): Promise<void> => {
    setConfirmDeleteCategoryId(categoryId)
  }, [])

  const handleChangeMultabEngine = useCallback((engine: MultabSearchEngineId): void => {
    void window.browserApi.updateMultabPrefs({ searchEngine: engine })
  }, [])

  const handleChangeMultabViewMode = useCallback((viewMode: MultabViewMode): void => {
    void window.browserApi.updateMultabPrefs({ viewMode })
  }, [])

  const handleUpdateMultabPrefs = useCallback((patch: MultabPrefsPatch): void => {
    void window.browserApi.updateMultabPrefs(patch)
  }, [])

  const handleOpenMultabSync = useCallback((): void => {
    setMultabSyncOpen(true)
  }, [])

  const handleOpenRolePacksDialog = useCallback((): void => {
    setRolePacksDialogOpen(true)
  }, [])

  const handleApplyRolePacks = useCallback(async (packIds: MultabRolePackId[]) => {
    const res = await window.browserApi.applyMultabRolePacks(packIds)
    setMultabState(res.state)
    const parts: string[] = []
    if (res.addedCategories > 0) parts.push(`新增 ${res.addedCategories} 个分组`)
    if (res.addedItems > 0) parts.push(`新增 ${res.addedItems} 个网址`)
    if (res.skippedDuplicates > 0) parts.push(`跳过 ${res.skippedDuplicates} 个重复`)
    showChromeToast(parts.length > 0 ? `已追加行业导航：${parts.join('，')}` : '所选导航网址已在工作台中')
    return res
  }, [])

  const handleOpenWallpaperDialog = useCallback((): void => {
    setWallpaperDialogOpen(true)
  }, [])

  const handleRefreshBingWallpapers = useCallback(async (): Promise<void> => {
    const fresh = await window.browserApi.listMultabWallpapers(true, activeWorkspace?.id)
    setWallpaperGallery(fresh)
  }, [activeWorkspace?.id])

  const handlePickCustomWallpaper = useCallback(async (): Promise<void> => {
    const picked = await window.browserApi.pickCustomWallpaper()
    if (!picked) return
    setWallpaperGallery((prev) => ({ ...prev, customWallpaperDataUrl: picked.dataUrl }))
    setMultabState(picked.state)
  }, [])

  const handleShuffleWallpaper = useCallback((): void => {
    const pool = getWallpaperRotationPool(
      wallpaperGallery,
      multabState.bingWallpaperEnabled ?? true,
    )
    const nextId = pickNextWallpaperId(pool, multabState.wallpaperId)
    if (!nextId) return
    void window.browserApi.updateMultabPrefs({
      wallpaperEnabled: true,
      wallpaperId: nextId,
      wallpaperLastRotatedAt: Date.now(),
    })
  }, [wallpaperGallery, multabState.wallpaperId, multabState.bingWallpaperEnabled])

  const syncViewportBounds = useCallback(() => {
    if (viewportRafRef.current !== null) {
      window.cancelAnimationFrame(viewportRafRef.current)
    }
    viewportRafRef.current = window.requestAnimationFrame(() => {
      viewportRafRef.current = null
      const el = viewportRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const next = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
      const prev = lastViewportBoundsRef.current
      if (
        prev &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.width === next.width &&
        prev.height === next.height
      ) {
        return
      }
      lastViewportBoundsRef.current = next
      void window.browserApi.setViewportBounds(next)
    })
  }, [])

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return
    syncViewportBounds()
    const observer = new ResizeObserver(() => syncViewportBounds())
    observer.observe(el)
    return () => {
      observer.disconnect()
      if (viewportRafRef.current !== null) {
        window.cancelAnimationFrame(viewportRafRef.current)
        viewportRafRef.current = null
      }
    }
  }, [
    syncViewportBounds,
    aiSidebarOpen,
    snapshot?.settings.themeId,
    Boolean(activePasswordPrompt),
  ])

  useEffect(() => {
    dragCleanupRef.current?.()
    dragCleanupRef.current = null
    dragSessionRef.current = null
    setDragState(null)
  }, [activeWorkspace?.id])

  useEffect(() => () => {
    dragCleanupRef.current?.()
    wsDragCleanupRef.current?.()
    if (wsLongPressTimerRef.current) window.clearTimeout(wsLongPressTimerRef.current)
    if (wsSuppressClickTimerRef.current) window.clearTimeout(wsSuppressClickTimerRef.current)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    if (recordTimerRef.current) window.clearInterval(recordTimerRef.current)
    recordStreamRef.current?.getTracks().forEach((t) => t.stop())
    micStreamRef.current?.getTracks().forEach((t) => t.stop())
  }, [])

  const showChromeToast = useCallback((message: string): void => {
    setChromeToast(message)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setChromeToast(null), 2600)
  }, [])

  const displayedTabs: Tab[] = useMemo(() => {
    if (!dragState || dragState.orderedIds.length !== workspaceTabs.length) {
      return workspaceTabs
    }
    const byId = new Map(workspaceTabs.map((t) => [t.id, t]))
    const ordered: Tab[] = []
    for (const id of dragState.orderedIds) {
      const match = byId.get(id)
      if (!match) return workspaceTabs
      ordered.push(match)
    }
    return ordered
  }, [workspaceTabs, dragState])

  const setTabElementRef = useCallback((tabId: string, node: HTMLDivElement | null) => {
    if (node) tabElementsRef.current.set(tabId, node)
    else tabElementsRef.current.delete(tabId)
  }, [])

  const tabDragCtxRef = useRef({ activeWorkspaceId: '', workspaceTabs: [] as Tab[] })
  tabDragCtxRef.current = {
    activeWorkspaceId: activeWorkspace?.id ?? '',
    workspaceTabs,
  }

  const startTabDrag = useCallback((e: React.PointerEvent<HTMLDivElement>, tab: Tab, isTabActive: boolean): void => {
    const { activeWorkspaceId: currentWsId, workspaceTabs: currentTabs } = tabDragCtxRef.current
    if (e.button !== 0 || !currentWsId) return
    if ((e.target as HTMLElement).closest('button')) return

    if (!isTabActive) {
      void window.browserApi.activateTab(currentWsId, tab.id)
    }

    if (currentTabs.length < 2) return

    const el = tabElementsRef.current.get(tab.id)
    const tabbarEl = tabbarRef.current
    if (!el || !tabbarEl) return

    dragCleanupRef.current?.()

    const orderedIds = currentTabs.map((t) => t.id)
    const initialIndex = orderedIds.indexOf(tab.id)
    if (initialIndex < 0) return

    const tabRect = el.getBoundingClientRect()
    const firstEl = tabElementsRef.current.get(orderedIds[0]!)
    const lastEl = tabElementsRef.current.get(orderedIds[orderedIds.length - 1]!)
    const minLeft = firstEl ? firstEl.getBoundingClientRect().left : tabbarEl.getBoundingClientRect().left
    const maxRight = lastEl ? lastEl.getBoundingClientRect().right : tabbarEl.getBoundingClientRect().right
    const gap = Number.parseFloat(getComputedStyle(tabbarEl).columnGap || '2') || 2

    const session: TabDragSession = {
      workspaceId: currentWsId,
      tabId: tab.id,
      initialIndex,
      currentIndex: initialIndex,
      pointerStartX: e.clientX,
      layoutAnchorX: e.clientX,
      grabOffsetFromCenter: e.clientX - (tabRect.left + tabRect.width / 2),
      minOffset: minLeft - tabRect.left,
      maxOffset: maxRight - tabRect.right,
      active: false,
      minEpoch: renderEpochRef.current,
      orderedIds,
    }
    dragSessionRef.current = session

    const handlePointerMove = (moveEvent: PointerEvent): void => {
      const current = dragSessionRef.current
      if (!current) return

      if (!current.active && Math.abs(moveEvent.clientX - current.pointerStartX) < 5) {
        return
      }
      current.active = true

      if (renderEpochRef.current >= current.minEpoch) {
        const visualCenter = moveEvent.clientX - current.grabOffsetFromCenter
        let swapped = false

        if (current.currentIndex > 0) {
          const prevId = current.orderedIds[current.currentIndex - 1]!
          const prevRect = tabElementsRef.current.get(prevId)?.getBoundingClientRect()
          if (prevRect && visualCenter < prevRect.left + prevRect.width / 2) {
            const nextOrder = [...current.orderedIds]
            ;[nextOrder[current.currentIndex - 1], nextOrder[current.currentIndex]] = [
              nextOrder[current.currentIndex]!,
              nextOrder[current.currentIndex - 1]!,
            ]
            const step = prevRect.width + gap
            current.orderedIds = nextOrder
            current.currentIndex -= 1
            current.layoutAnchorX -= step
            current.minOffset += step
            current.maxOffset += step
            current.minEpoch = renderEpochRef.current + 1
            swapped = true
          }
        }

        if (!swapped && current.currentIndex < current.orderedIds.length - 1) {
          const nextId = current.orderedIds[current.currentIndex + 1]!
          const nextRect = tabElementsRef.current.get(nextId)?.getBoundingClientRect()
          if (nextRect && visualCenter > nextRect.left + nextRect.width / 2) {
            const nextOrder = [...current.orderedIds]
            ;[nextOrder[current.currentIndex], nextOrder[current.currentIndex + 1]] = [
              nextOrder[current.currentIndex + 1]!,
              nextOrder[current.currentIndex]!,
            ]
            const step = nextRect.width + gap
            current.orderedIds = nextOrder
            current.currentIndex += 1
            current.layoutAnchorX += step
            current.minOffset -= step
            current.maxOffset -= step
            current.minEpoch = renderEpochRef.current + 1
          }
        }
      }

      const rawOffset = moveEvent.clientX - current.layoutAnchorX
      const clampedOffset = Math.max(current.minOffset - 12, Math.min(current.maxOffset + 12, rawOffset))
      setDragState({
        tabId: current.tabId,
        offsetX: clampedOffset,
        orderedIds: [...current.orderedIds],
      })
    }

    const finishDrag = (): void => {
      cleanup()
      const current = dragSessionRef.current
      dragSessionRef.current = null
      if (!current || !current.active || current.currentIndex === current.initialIndex) {
        setDragState(null)
        return
      }
      setDragState({
        tabId: current.tabId,
        offsetX: 0,
        orderedIds: [...current.orderedIds],
      })
      void window.browserApi
        .reorderTab(current.workspaceId, current.tabId, current.currentIndex)
        .finally(() => setDragState(null))
    }

    const cleanup = (): void => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
      window.removeEventListener('blur', finishDrag)
      dragCleanupRef.current = null
    }

    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', finishDrag)
    window.addEventListener('pointercancel', finishDrag)
    window.addEventListener('blur', finishDrag)
  }, [])

  const displayedWorkspaces: Workspace[] = useMemo(() => {
    const base = snapshot?.workspaces ?? []
    if (!wsDragState || wsDragState.orderedIds.length !== base.length) {
      return base
    }
    const byId = new Map(base.map((w) => [w.id, w]))
    const ordered: Workspace[] = []
    for (const id of wsDragState.orderedIds) {
      const match = byId.get(id)
      if (!match) return base
      ordered.push(match)
    }
    return ordered
  }, [snapshot?.workspaces, wsDragState])

  const startWorkspacePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    ws: Workspace,
  ): void => {
    if (e.button !== 0 || !snapshot || snapshot.workspaces.length < 2) return
    const itemWrap = wsElementsRef.current.get(ws.id)
    const railEl = railListRef.current
    if (!itemWrap || !railEl) return

    wsDragCleanupRef.current?.()
    if (wsLongPressTimerRef.current) {
      window.clearTimeout(wsLongPressTimerRef.current)
      wsLongPressTimerRef.current = null
    }
    if (wsSuppressClickTimerRef.current) {
      window.clearTimeout(wsSuppressClickTimerRef.current)
      wsSuppressClickTimerRef.current = null
    }
    wsSuppressClickRef.current = false

    const orderedIds = snapshot.workspaces.map((w) => w.id)
    const initialIndex = orderedIds.indexOf(ws.id)
    if (initialIndex < 0) return

    const itemRect = itemWrap.getBoundingClientRect()
    const firstEl = wsElementsRef.current.get(orderedIds[0]!)
    const lastEl = wsElementsRef.current.get(orderedIds[orderedIds.length - 1]!)
    const minTop = firstEl ? firstEl.getBoundingClientRect().top : railEl.getBoundingClientRect().top
    const maxBottom = lastEl
      ? lastEl.getBoundingClientRect().bottom
      : railEl.getBoundingClientRect().bottom
    const gap = Number.parseFloat(getComputedStyle(railEl).rowGap || '10') || 10

    const pointerId = e.pointerId
    try {
      itemWrap.setPointerCapture(pointerId)
    } catch {
      // Synthetic or already-ended pointer events may reject pointer capture
    }

    const session: WorkspaceDragSession = {
      workspaceId: ws.id,
      pointerId,
      captureEl: itemWrap,
      initialIndex,
      currentIndex: initialIndex,
      pointerStartX: e.clientX,
      pointerStartY: e.clientY,
      layoutAnchorY: e.clientY,
      grabOffsetFromCenterY: e.clientY - (itemRect.top + itemRect.height / 2),
      minOffset: minTop - itemRect.top,
      maxOffset: maxBottom - itemRect.bottom,
      gap,
      active: false,
      minEpoch: renderEpochRef.current,
      orderedIds,
    }
    wsDragSessionRef.current = session

    const activateDrag = (): void => {
      const current = wsDragSessionRef.current
      if (!current || current.active) return
      current.active = true
      wsSuppressClickRef.current = true
      setWsDragState({
        workspaceId: current.workspaceId,
        offsetY: 0,
        orderedIds: [...current.orderedIds],
      })
    }

    wsLongPressTimerRef.current = window.setTimeout(() => {
      wsLongPressTimerRef.current = null
      activateDrag()
    }, 260)

    const handlePointerMove = (moveEvent: PointerEvent): void => {
      const current = wsDragSessionRef.current
      if (!current || moveEvent.pointerId !== current.pointerId) return

      if (!current.active) {
        if (
          Math.hypot(
            moveEvent.clientX - current.pointerStartX,
            moveEvent.clientY - current.pointerStartY,
          ) < 5
        ) {
          return
        }
        if (wsLongPressTimerRef.current) {
          window.clearTimeout(wsLongPressTimerRef.current)
          wsLongPressTimerRef.current = null
        }
        activateDrag()
      }

      if (renderEpochRef.current >= current.minEpoch) {
        const visualCenter = moveEvent.clientY - current.grabOffsetFromCenterY
        let swapped = false

        if (current.currentIndex > 0) {
          const prevId = current.orderedIds[current.currentIndex - 1]!
          const prevRect = wsElementsRef.current.get(prevId)?.getBoundingClientRect()
          if (prevRect && visualCenter < prevRect.top + prevRect.height / 2) {
            const nextOrder = [...current.orderedIds]
            ;[nextOrder[current.currentIndex - 1], nextOrder[current.currentIndex]] = [
              nextOrder[current.currentIndex]!,
              nextOrder[current.currentIndex - 1]!,
            ]
            const step = prevRect.height + current.gap
            current.orderedIds = nextOrder
            current.currentIndex -= 1
            current.layoutAnchorY -= step
            current.minOffset += step
            current.maxOffset += step
            current.minEpoch = renderEpochRef.current + 1
            swapped = true
          }
        }

        if (!swapped && current.currentIndex < current.orderedIds.length - 1) {
          const nextId = current.orderedIds[current.currentIndex + 1]!
          const nextRect = wsElementsRef.current.get(nextId)?.getBoundingClientRect()
          if (nextRect && visualCenter > nextRect.top + nextRect.height / 2) {
            const nextOrder = [...current.orderedIds]
            ;[nextOrder[current.currentIndex], nextOrder[current.currentIndex + 1]] = [
              nextOrder[current.currentIndex + 1]!,
              nextOrder[current.currentIndex]!,
            ]
            const step = nextRect.height + current.gap
            current.orderedIds = nextOrder
            current.currentIndex += 1
            current.layoutAnchorY += step
            current.minOffset -= step
            current.maxOffset -= step
            current.minEpoch = renderEpochRef.current + 1
          }
        }
      }

      const rawOffset = moveEvent.clientY - current.layoutAnchorY
      const clampedOffset = Math.max(current.minOffset - 10, Math.min(current.maxOffset + 10, rawOffset))
      setWsDragState({
        workspaceId: current.workspaceId,
        offsetY: clampedOffset,
        orderedIds: [...current.orderedIds],
      })
    }

    const finishDrag = (endEvent?: PointerEvent | Event): void => {
      const current = wsDragSessionRef.current
      if (
        current &&
        endEvent &&
        'pointerId' in endEvent &&
        endEvent.pointerId !== current.pointerId
      ) {
        return
      }
      cleanup()
      wsDragSessionRef.current = null
      if (!current || !current.active) {
        setWsDragState(null)
        return
      }
      if (wsSuppressClickTimerRef.current) {
        window.clearTimeout(wsSuppressClickTimerRef.current)
      }
      wsSuppressClickTimerRef.current = window.setTimeout(() => {
        wsSuppressClickTimerRef.current = null
        wsSuppressClickRef.current = false
      }, 80)

      if (current.currentIndex === current.initialIndex) {
        setWsDragState(null)
        return
      }
      setWsDragState({
        workspaceId: current.workspaceId,
        offsetY: 0,
        orderedIds: [...current.orderedIds],
      })
      void window.browserApi
        .reorderWorkspaces(current.orderedIds)
        .then((nextWorkspaces) => {
          setSnapshot((prev) => (prev ? { ...prev, workspaces: nextWorkspaces } : prev))
        })
        .finally(() => {
          setWsDragState(null)
        })
    }

    const cleanup = (): void => {
      if (wsLongPressTimerRef.current) {
        window.clearTimeout(wsLongPressTimerRef.current)
        wsLongPressTimerRef.current = null
      }
      try {
        if (itemWrap.hasPointerCapture(pointerId)) {
          itemWrap.releasePointerCapture(pointerId)
        }
      } catch {
        // Ignore if pointer capture already released
      }
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
      window.removeEventListener('blur', finishDrag)
      wsDragCleanupRef.current = null
    }

    wsDragCleanupRef.current = cleanup
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', finishDrag)
    window.addEventListener('pointercancel', finishDrag)
    window.addEventListener('blur', finishDrag)
  }

  const bookmarksByNormalizedUrl = useMemo(() => {
    const map = new Map<string, MultabItem>()
    for (const item of multabState.items) {
      if (item.deletedAt) continue
      try {
        map.set(new URL(item.url).toString(), item)
      } catch {
        map.set(item.url, item)
      }
    }
    return map
  }, [multabState.items])

  const currentTabBookmark = useMemo(() => {
    const rawUrl = activeTab?.url
    if (!rawUrl || rawUrl === NEW_TAB_URL || !/^https?:\/\//i.test(rawUrl)) return null
    let normalized = rawUrl
    try {
      normalized = new URL(rawUrl).toString()
    } catch {
      // Keep rawUrl
    }
    return bookmarksByNormalizedUrl.get(normalized) ?? bookmarksByNormalizedUrl.get(rawUrl) ?? null
  }, [activeTab?.url, bookmarksByNormalizedUrl])

  const openBookmarkModal = useCallback((): void => {
    const homeCategoryId =
      multabState.categories.find((c) => c.id === HOME_CATEGORY_ID)?.id ??
      multabState.categories[0]?.id
    if (activeTab && activeTab.url !== NEW_TAB_URL && /^https?:\/\//i.test(activeTab.url)) {
      if (currentTabBookmark) {
        setEditingMultabItem(currentTabBookmark)
        setMultabItemDraft(null)
      } else {
        setEditingMultabItem(null)
        setMultabItemDraft({
          title: activeTab.title || activeTab.url,
          url: activeTab.url,
          iconUrl: activeTab.faviconUrl,
          categoryId: homeCategoryId,
        })
      }
    } else {
      setEditingMultabItem(null)
      setMultabItemDraft(null)
      setMultabDefaultCatId(homeCategoryId)
    }
    setMultabDialogFromStar(true)
    setMultabItemDialogOpen(true)
  }, [activeTab, currentTabBookmark, multabState.categories])

  useEffect(() => {
    return window.browserApi.onToggleBookmark(() => {
      openBookmarkModal()
    })
  }, [openBookmarkModal])

  useEffect(() => {
    return window.browserApi.onOpenHistoryDialog(() => {
      setHistoryOpen(true)
    })
  }, [])

  const anyModalOpen =
    wsDialogOpen ||
    settingsOpen ||
    updateDialogOpen ||
    feedbackDialogOpen ||
    proxyDialogOpen ||
    securityDialogOpen ||
    marketDialogOpen ||
    aiHubOpen ||
    captureDialogOpen ||
    (meetingDialogOpen && meetingModuleEnabled && Boolean(meetingState)) ||
    Boolean(cropImage) ||
    Boolean(capturedPreview) ||
    Boolean(previewImageAttachment) ||
    translateDialogOpen ||
    downloadsOpen ||
    historyOpen ||
    passwordsOpen ||
    multabItemDialogOpen ||
    multabSyncOpen ||
    rolePacksDialogOpen ||
    wallpaperDialogOpen ||
    Boolean(confirmDeleteCategoryId)

  const activeTabInsecureCertHost =
    activeTab && snapshot?.insecureCertByTab ? snapshot.insecureCertByTab[activeTab.id] : undefined

  const activeDownloads = useMemo(
    () => downloads.filter((d) => d.status === 'progressing' || d.status === 'paused'),
    [downloads],
  )

  const aggregateDownloadPct = useMemo(() => {
    const knownTotal = activeDownloads.filter((d) => d.totalBytes > 0)
    if (knownTotal.length === 0) return null
    const received = knownTotal.reduce((acc, d) => acc + d.receivedBytes, 0)
    const total = knownTotal.reduce((acc, d) => acc + d.totalBytes, 0)
    return total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null
  }, [activeDownloads])
  useEffect(() => {
    void window.browserApi.setOverlayOpen(anyModalOpen)
  }, [anyModalOpen])

  useEffect(() => {
    void window.browserApi
      .getCaptureSaveDir()
      .then(setCaptureSaveDir)
      .catch(() => undefined)
  }, [snapshot?.settings.captureSaveDir])

  const captureCurrentPage = async (mode: CapturePageMode): Promise<CapturePageResult> => {
    if (!activeWorkspace || !activeTab) {
      throw new Error('没有可截图的活动标签页')
    }
    if (captureInProgressRef.current) {
      throw new Error('正在处理上一张截图，请稍候')
    }
    captureInProgressRef.current = true
    setCapturing(true)
    try {
      setCaptureDialogOpen(false)
      await window.browserApi.setOverlayOpen(false)
      await new Promise((resolve) => window.setTimeout(resolve, 200))
      if (mode === 'full-page' && !showNewTab) {
        showChromeToast('正在滚动截取长图，请稍候…')
      }
      return await window.browserApi.capturePage(activeWorkspace.id, activeTab.id, mode)
    } finally {
      captureInProgressRef.current = false
      setCapturing(false)
    }
  }

  const formatCaptureStamp = (): string => {
    const d = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
      d.getMinutes(),
    )}${pad(d.getSeconds())}`
  }

  const getPathBasename = (filePath: string): string => {
    const parts = filePath.split(/[/\\]/)
    return parts[parts.length - 1] || filePath
  }

  const copyCapturedScreenshot = async (
    dataUrl: string,
    label: string,
    dims?: { width: number; height: number },
  ): Promise<void> => {
    try {
      const ok = await window.browserApi.copyCapturedImage(dataUrl)
      if (!ok) {
        throw new Error('写入剪贴板失败')
      }
      showChromeToast(`${label}已复制到剪贴板${dims ? `（${dims.width}×${dims.height}）` : ''}`)
    } catch (err) {
      showChromeToast(formatIpcError(err) || '写入剪贴板失败，请重试')
      throw err
    }
  }

  const downloadCapturedScreenshot = async (
    dataUrl: string,
    prefix: 'long' | 'shot' | 'crop',
    label: string,
    dims?: { width: number; height: number },
  ): Promise<void> => {
    try {
      const suggested = `mulspace-${prefix}-${formatCaptureStamp()}.png`
      const savedPath = await window.browserApi.saveCapturedImage(dataUrl, suggested)
      const sizeText = dims ? ` · ${dims.width}×${dims.height}` : ''
      if (savedPath) {
        showChromeToast(`${label}已下载（${getPathBasename(savedPath)}${sizeText}）`)
      } else {
        showChromeToast(`${label}已保存到本地`)
      }
    } catch (err) {
      showChromeToast(`保存失败：${formatIpcError(err)}`)
      throw err
    }
  }

  const handleCaptureLongPage = async (): Promise<void> => {
    try {
      const captured = await captureCurrentPage('full-page')
      setCapturedPreview({
        dataUrl: captured.dataUrl,
        prefix: 'long',
        label: '长截图',
        width: captured.width,
        height: captured.height,
        startInEditMode: false,
      })
    } catch (err) {
      showChromeToast(formatIpcError(err))
    }
  }

  const handleCaptureViewport = async (): Promise<void> => {
    try {
      const captured = await captureCurrentPage('viewport')
      setCapturedPreview({
        dataUrl: captured.dataUrl,
        prefix: 'shot',
        label: '截屏',
        width: captured.width,
        height: captured.height,
        startInEditMode: false,
      })
    } catch (err) {
      showChromeToast(formatIpcError(err))
    }
  }

  const handleStartRegionCapture = async (): Promise<void> => {
    try {
      const captured = await captureCurrentPage('viewport')
      setCropImage({
        dataUrl: captured.dataUrl,
        width: captured.width,
        height: captured.height,
      })
    } catch (err) {
      showChromeToast(formatIpcError(err))
    }
  }

  const handlePickCaptureSaveDir = async (): Promise<void> => {
    const picked = await window.browserApi.pickCaptureSaveDir()
    if (picked) {
      setCaptureSaveDir(picked)
      showChromeToast(`保存位置已更新：${picked}`)
    }
  }

  const handleOpenCaptureSaveDir = async (): Promise<void> => {
    await window.browserApi.openCaptureSaveDir()
  }

  const cleanupRecordingStreams = (): void => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current)
      recordTimerRef.current = null
    }
    recordStreamRef.current?.getTracks().forEach((t) => t.stop())
    micStreamRef.current?.getTracks().forEach((t) => t.stop())
    recordStreamRef.current = null
    micStreamRef.current = null
    recorderRef.current = null
    setRecording(false)
    setRecordingSeconds(0)
  }

  const handleStartRecording = async (sourceId: string, includeMic: boolean): Promise<void> => {
    if (recording) return
    const desktopStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
        },
      } as unknown as MediaTrackConstraints,
    })
    recordStreamRef.current = desktopStream

    try {
      const tracks: MediaStreamTrack[] = [...desktopStream.getVideoTracks()]
      let hasAudioTrack = false
      if (includeMic) {
        try {
          const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
          micStreamRef.current = micStream
          const audioTracks = micStream.getAudioTracks()
          tracks.push(...audioTracks)
          hasAudioTrack = audioTracks.length > 0
        } catch {
          showChromeToast('未授予麦克风权限，将以纯画面继续录屏')
        }
      }

      const combined = new MediaStream(tracks)
      const candidates = hasAudioTrack
        ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
        : ['video/webm;codecs=vp9', 'video/webm']
      const mimeType =
        candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? 'video/webm'
      const recorder = new MediaRecorder(combined, { mimeType })
      recordChunksRef.current = []

      let resolveStopSave: (() => void) | null = null
      recordingStopPromiseRef.current = new Promise<void>((resolve) => {
        resolveStopSave = resolve
      })

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordChunksRef.current.push(ev.data)
        }
      }

      recorder.onerror = () => {
        recordChunksRef.current = []
        cleanupRecordingStreams()
        resolveStopSave?.()
        resolveStopSave = null
        recordingStopPromiseRef.current = null
        showChromeToast('录屏过程发生异常，已自动停止')
      }

      recorder.onstop = () => {
        const chunks = [...recordChunksRef.current]
        recordChunksRef.current = []
        cleanupRecordingStreams()
        if (chunks.length === 0) {
          resolveStopSave?.()
          resolveStopSave = null
          recordingStopPromiseRef.current = null
          return
        }
        const blob = new Blob(chunks, { type: mimeType })
        void blob
          .arrayBuffer()
          .then(async (buffer) => {
            const savedPath = await window.browserApi.saveRecordedVideo(new Uint8Array(buffer))
            if (savedPath) {
              showChromeToast(`录屏已保存（${getPathBasename(savedPath)}）`)
            }
          })
          .catch((err) => {
            showChromeToast(`录屏保存失败：${formatIpcError(err)}`)
          })
          .finally(() => {
            resolveStopSave?.()
            resolveStopSave = null
            recordingStopPromiseRef.current = null
          })
      }

      desktopStream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (recorder.state !== 'inactive') {
          recorder.stop()
        }
      })

      recorderRef.current = recorder
      recorder.start(1000)
      setRecording(true)
      setRecordingSeconds(0)
      recordTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => prev + 1)
      }, 1000)
      showChromeToast('已开始录屏，点击底部状态栏红色按钮可随时结束')
    } catch (err) {
      recordingStopPromiseRef.current = null
      cleanupRecordingStreams()
      throw err
    }
  }

  const handleStopRecording = async (): Promise<void> => {
    const rec = recorderRef.current
    const waitSave = recordingStopPromiseRef.current
    if (!rec || rec.state === 'inactive') {
      cleanupRecordingStreams()
      return
    }
    rec.stop()
    if (waitSave) {
      await waitSave
    }
  }

  if (!snapshot || !activeWorkspace) {
    return (
      <div className="wb-launch" role="status">
        <img src={brandIcon} width="32" height="32" alt="" />
        <span>正在启动 Mulspace…</span>
      </div>
    )
  }

  const dynamicSeed = snapshot.settings.followWorkspaceColor
    ? activeWorkspace.seedColor
    : snapshot.settings.customSeedColor

  const showNewTab = activeTab?.url === NEW_TAB_URL
  const openWorkspaceEditor = (workspace: Workspace | null): void => {
    setEditingWorkspace(workspace)
    setWsDialogOpen(true)
  }

  const wsProxyStatus = snapshot.proxyStatus.workspaceStatuses[activeWorkspace.id]
  const proxyLabel = wsProxyStatus?.blocked
    ? '代理已阻断'
    : wsProxyStatus?.mode === 'managed-node' && wsProxyStatus.nodeName
      ? `${wsProxyStatus.nodeName}${wsProxyStatus.latencyMs ? ` · ${wsProxyStatus.latencyMs}ms` : ''}`
      : wsProxyStatus?.mode === 'custom'
        ? '自定义代理'
        : wsProxyStatus?.mode === 'system'
          ? '系统代理'
          : '直连'

  const activeWorkspaceExtensions = snapshot.extensions.filter((ext) => {
    if (ext.disabledWorkspaces.includes(activeWorkspace.id)) return false
    if (ext.enabledWorkspaces.includes(activeWorkspace.id)) return true
    return ext.enabledGlobally
  })

  const handleAddAttachments = async (fileList: FileList | File[]): Promise<void> => {
    const files = Array.from(fileList)
    if (files.length === 0) return
    const { attachments, errors } = await readFilesAsAgentAttachments(files, pendingAttachments.length)
    if (attachments.length > 0) {
      setPendingAttachments((prev) => [...prev, ...attachments].slice(0, MAX_AI_ATTACHMENTS))
    }
    if (errors[0]) {
      showChromeToast(errors[0])
    }
  }

  const handleChatPaste = (e: ReactClipboardEvent<HTMLTextAreaElement>): void => {
    const clipboard = e.clipboardData
    if (!clipboard) return
    const files: File[] = []
    for (const item of Array.from(clipboard.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) files.push(f)
      }
    }
    if (files.length === 0 && clipboard.files.length > 0) {
      files.push(...Array.from(clipboard.files))
    }
    if (files.length === 0) return
    if (!clipboard.getData('text/plain')) {
      e.preventDefault()
    }
    void handleAddAttachments(files)
  }

  const hasDraggedFiles = (e: ReactDragEvent<HTMLElement>): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files')

  const handleSidebarDragEnter = (e: ReactDragEvent<HTMLElement>): void => {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    composerDragDepthRef.current += 1
    setComposerDragOver(true)
  }

  const handleSidebarDragOver = (e: ReactDragEvent<HTMLElement>): void => {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }

  const handleSidebarDragLeave = (e: ReactDragEvent<HTMLElement>): void => {
    if (!hasDraggedFiles(e)) return
    composerDragDepthRef.current = Math.max(0, composerDragDepthRef.current - 1)
    if (composerDragDepthRef.current === 0) {
      setComposerDragOver(false)
    }
  }

  const handleSidebarDrop = (e: ReactDragEvent<HTMLElement>): void => {
    if (!hasDraggedFiles(e)) return
    e.preventDefault()
    composerDragDepthRef.current = 0
    setComposerDragOver(false)
    if (agentBusy) return
    void handleAddAttachments(e.dataTransfer.files)
  }

  const handleSendChat = async (
    promptText: string,
    explicitAttachments?: AgentAttachment[],
  ): Promise<void> => {
    const trimmedPrompt = promptText.trim()
    const attachmentsToSend = explicitAttachments ?? pendingAttachments
    if ((!trimmedPrompt && attachmentsToSend.length === 0) || agentBusy) return
    const wsId = activeWorkspace.id
    setAgentBusy(true)
    if (!explicitAttachments) {
      setChatPrompt('')
      setPendingAttachments([])
    }
    try {
      const updated = await window.browserApi.sendAgentMessage(
        wsId,
        trimmedPrompt,
        attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
      )
      if (activeWorkspaceIdRef.current === wsId) {
        setAgentMessages(updated)
        void refreshAgentSessions(wsId)
      }
    } catch (err) {
      if (!explicitAttachments && activeWorkspaceIdRef.current === wsId) {
        setChatPrompt(promptText)
        setPendingAttachments(attachmentsToSend)
      }
      showChromeToast(formatIpcError(err))
    } finally {
      setAgentBusy(false)
    }
  }

  const handleCreateAgentSession = async (): Promise<void> => {
    if (agentBusy) return
    const wsId = activeWorkspace.id
    try {
      const res = await window.browserApi.createAgentSession(wsId)
      if (activeWorkspaceIdRef.current !== wsId) return
      setActiveAgentSessionId(res.session.id)
      setAgentMessages(res.session.messages)
      setAgentSessions(res.sessions)
      setSessionListOpen(false)
    } catch (err) {
      showChromeToast(formatIpcError(err))
    }
  }

  const handleSwitchAgentSession = async (sessionId: string): Promise<void> => {
    if (agentBusy) return
    const wsId = activeWorkspace.id
    try {
      const res = await window.browserApi.switchAgentSession(wsId, sessionId)
      if (activeWorkspaceIdRef.current !== wsId) return
      setActiveAgentSessionId(res.session.id)
      setAgentMessages(res.session.messages)
      setAgentSessions(res.sessions)
      setSessionListOpen(false)
    } catch (err) {
      showChromeToast(formatIpcError(err))
    }
  }

  const handleDeleteAgentSession = async (sessionId: string): Promise<void> => {
    if (agentBusy) return
    const wsId = activeWorkspace.id
    try {
      const res = await window.browserApi.deleteAgentSession(wsId, sessionId)
      if (activeWorkspaceIdRef.current !== wsId) return
      setActiveAgentSessionId(res.activeSession.id)
      setAgentMessages(res.activeSession.messages)
      setAgentSessions(res.sessions)
    } catch (err) {
      showChromeToast(formatIpcError(err))
    }
  }

  return (
    <ThemeProvider
      themeId={snapshot.settings.themeId}
      mode={snapshot.settings.themeMode}
      themes={snapshot.themes}
      seedColorOverride={dynamicSeed}
    >
      <div className="wb-shell">
        <aside className="wb-rail" aria-label="账号工作区栏">
          <button
            type="button"
            className="wb-rail__brand"
            title="Mulspace · 新建标签页"
            aria-label="打开 Mulspace 新标签页"
            onClick={() => void window.browserApi.createTab(activeWorkspace.id)}
          >
            <img src={brandIcon} width="32" height="32" alt="" />
          </button>

          <div
            ref={railListRef}
            className={`wb-rail__list ${wsDragState ? 'wb-rail__list--dragging' : ''}`}
          >
            {displayedWorkspaces.map((ws) => {
              const isActive = ws.id === activeWorkspace.id
              const isWsDragging = wsDragState?.workspaceId === ws.id
              const tabCount = (snapshot.tabsByWorkspace[ws.id] ?? []).length
              return (
                <div
                  key={ws.id}
                  ref={(node) => {
                    if (node) wsElementsRef.current.set(ws.id, node)
                    else wsElementsRef.current.delete(ws.id)
                  }}
                  title={`${ws.name}（${tabCount} 个标签）· 按住拖动排序 · 右键编辑`}
                  className={`wb-rail__item-wrap ${isActive ? 'wb-rail__item-wrap--active' : ''} ${
                    isWsDragging ? 'wb-rail__item-wrap--dragging' : ''
                  }`}
                  style={
                    isWsDragging
                      ? ({
                          '--ws-accent': ws.seedColor,
                          transform: `translateY(${wsDragState.offsetY}px)`,
                        } as CSSProperties)
                      : ({ '--ws-accent': ws.seedColor } as CSSProperties)
                  }
                  onPointerDown={(e) => startWorkspacePointerDown(e, ws)}
                  onDragStart={(e) => e.preventDefault()}
                  onClick={() => {
                    if (wsSuppressClickRef.current) return
                    if (!isActive) {
                      void window.browserApi.switchWorkspace(ws.id)
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    openWorkspaceEditor(ws)
                  }}
                >
                  <span className="wb-rail__indicator" aria-hidden="true" />
                  <button
                    type="button"
                    draggable={false}
                    className={`wb-rail__item ${isActive ? 'wb-rail__item--active' : ''}`}
                    aria-current={isActive ? true : undefined}
                    aria-label={ws.name}
                  >
                    <WorkspaceGlyph value={ws.icon} size={18} />
                  </button>
                  <span className="wb-rail__label">{ws.name}</span>
                </div>
              )
            })}

            <IconButton
              className="wb-rail__add"
              title="新建独立账号工作区"
              onClick={() => openWorkspaceEditor(null)}
            >
              <Plus size={17} />
            </IconButton>
          </div>

          <div className="wb-rail__tools">
            <IconButton
              data-rail-more-tools="true"
              title="更多工具（安全 / 扩展 / AI / 代理 / 工作区）"
              onClick={async (e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                const action = await window.browserApi.showRailToolsMenu({
                  x: Math.round(rect.right + 4),
                  y: Math.round(rect.top),
                })
                if (!action) return
                switch (action) {
                  case 'security':
                    setSecurityDialogOpen(true)
                    break
                  case 'market':
                    openMarketDialog('installed')
                    break
                  case 'extensions':
                    openMarketDialog('extensions')
                    break
                  case 'ai-hub':
                    if (aiModuleEnabled) setAiHubOpen(true)
                    break
                  case 'proxy':
                    if (proxyModuleEnabled) setProxyDialogOpen(true)
                    break
                  case 'feedback':
                    setFeedbackDialogOpen(true)
                    break
                  case 'open-new-window':
                    void window.browserApi.openWorkspaceInNewWindow(activeWorkspace.id)
                    break
                  case 'edit-workspace':
                    openWorkspaceEditor(activeWorkspace)
                    break
                  case 'sweep-memory':
                    void window.browserApi.sweepMemoryNow().then(() => {
                      showChromeToast('已回收后台标签内存')
                    })
                    break
                }
              }}
            >
              <LayoutGrid size={16} />
            </IconButton>
            <IconButton
              className="wb-rail__update-btn"
              title={`软件更新：${describeUpdateStatus(snapshot.updateState)}`}
              active={updateDialogOpen}
              onClick={() => setUpdateDialogOpen(true)}
            >
              <ArrowUpCircle size={16} />
              {hasUpdateIndicator(snapshot.updateState) ? (
                <span
                  className={`wb-rail__update-dot ${
                    snapshot.updateState.status === 'downloaded'
                      ? 'wb-rail__update-dot--ready'
                      : ''
                  }`}
                  aria-hidden="true"
                />
              ) : null}
            </IconButton>
            <IconButton title="浏览器设置" onClick={() => setSettingsOpen(true)}>
              <Settings size={16} />
            </IconButton>
          </div>
        </aside>

        {/* Main Browser Chrome & Viewport */}
        <div className="wb-main-column">
          <div
            ref={tabbarRef}
            className={`wb-tabbar ${dragState ? 'wb-tabbar--dragging' : ''}`}
            role="tablist"
            aria-label="当前工作区标签页"
          >
            {displayedTabs.map((tab) => {
              const isTabActive = activeTab?.id === tab.id
              const isDragging = dragState?.tabId === tab.id
              return (
                <TabStripItem
                  key={tab.id}
                  tab={tab}
                  workspaceId={activeWorkspace.id}
                  isTabActive={isTabActive}
                  isDragging={isDragging}
                  dragOffsetX={isDragging ? dragState.offsetX : 0}
                  setTabElementRef={setTabElementRef}
                  startTabDrag={startTabDrag}
                />
              )
            })}
            <IconButton
              className="wb-tabbar__add"
              title="新建标签页 (⌘T)"
              onClick={() => void window.browserApi.createTab(activeWorkspace.id)}
            >
              <Plus size={15} />
            </IconButton>
          </div>

          <div className="wb-toolbar">
            <div className="wb-toolbar__nav">
              <IconButton
                title="后退"
                disabled={!activeTab?.canGoBack}
                onClick={() =>
                  activeTab && void window.browserApi.goBack(activeWorkspace.id, activeTab.id)
                }
              >
                <ArrowLeft size={16} />
              </IconButton>
              <IconButton
                title="前进"
                disabled={!activeTab?.canGoForward}
                onClick={() =>
                  activeTab && void window.browserApi.goForward(activeWorkspace.id, activeTab.id)
                }
              >
                <ArrowRight size={16} />
              </IconButton>
              <IconButton
                title="刷新（Shift+点击或右键强制刷新）"
                disabled={!activeTab}
                onClick={(e) =>
                  activeTab && void window.browserApi.reloadTab(activeWorkspace.id, activeTab.id, e.shiftKey)
                }
                onContextMenu={(e) => {
                  e.preventDefault()
                  if (activeTab) {
                    void window.browserApi.showReloadMenu(activeWorkspace.id, activeTab.id)
                  }
                }}
              >
                <RotateCw size={15} />
              </IconButton>
              <IconButton
                title="返回导航主页"
                active={showNewTab}
                disabled={!activeTab}
                onClick={() =>
                  activeTab &&
                  void window.browserApi.navigateTab(activeWorkspace.id, activeTab.id, NEW_TAB_URL)
                }
              >
                <Home size={15} />
              </IconButton>
            </div>

            <AddressBar
              workspaceId={activeWorkspace.id}
              tabId={activeTab?.id}
              tabUrl={activeTab?.url}
              themeId={snapshot.settings.themeId}
              themeMode={snapshot.settings.themeMode}
              seedColorOverride={dynamicSeed}
              overlayBlocked={anyModalOpen}
              onNavigate={handleNavigate}
              onActivateTab={(targetTabId) =>
                void window.browserApi.activateTab(activeWorkspace.id, targetTabId)
              }
              onOpenHistory={() => setHistoryOpen(true)}
            />

            <div className="wb-toolbar__tools">
              {activeTabInsecureCertHost && activeTab ? (
                <button
                  type="button"
                  className="wb-rec-pill"
                  title={`当前标签页临时放行了 ${activeTabInsecureCertHost} 的不安全证书，点击撤销`}
                  onClick={() =>
                    void window.browserApi.revokeTabCertBypass(activeWorkspace.id, activeTab.id)
                  }
                >
                  <span>不安全证书 · 撤销</span>
                </button>
              ) : null}
              <IconButton
                className={currentTabBookmark ? 'wb-toolbar-star--active' : undefined}
                title={
                  currentTabBookmark
                    ? '已收藏到 Multab（点击编辑） (⌘D)'
                    : showNewTab
                      ? '添加网站收藏到 Multab'
                      : '收藏当前网页到 Multab (⌘D)'
                }
                active={Boolean(currentTabBookmark)}
                onClick={openBookmarkModal}
              >
                <Star size={15} fill={currentTabBookmark ? 'currentColor' : 'none'} />
              </IconButton>

              {activeDownloads.length > 0 ? (
                <button
                  type="button"
                  className="wb-dl-pill"
                  title={`下载进度管理（${activeDownloads.length} 个任务进行中）`}
                  onClick={() => {
                    setHasUnseenDownloadDone(false)
                    setDownloadsOpen(true)
                  }}
                >
                  <svg className="wb-dl-ring" viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
                    <circle className="wb-dl-ring__track" cx="10" cy="10" r="7" />
                    <circle
                      className={`wb-dl-ring__fill ${aggregateDownloadPct === null ? 'wb-dl-ring__fill--spin' : ''}`}
                      cx="10"
                      cy="10"
                      r="7"
                      strokeDasharray={43.98}
                      strokeDashoffset={
                        aggregateDownloadPct === null
                          ? 28
                          : 43.98 * (1 - aggregateDownloadPct / 100)
                      }
                    />
                  </svg>
                  <span>
                    {aggregateDownloadPct !== null ? `${aggregateDownloadPct}%` : '下载中'}
                    {activeDownloads.length > 1 ? ` · ${activeDownloads.length}` : ''}
                  </span>
                </button>
              ) : (
                <IconButton
                  className="wb-dl-trigger"
                  title="下载进度管理"
                  active={downloadsOpen}
                  onClick={() => {
                    setHasUnseenDownloadDone(false)
                    setDownloadsOpen(true)
                  }}
                >
                  <Download size={15} />
                  {hasUnseenDownloadDone ? <span className="wb-dl-dot" aria-hidden="true" /> : null}
                </IconButton>
              )}

              <IconButton
                title="浏览历史"
                active={historyOpen}
                onClick={() => setHistoryOpen(true)}
              >
                <History size={15} />
              </IconButton>

              {passwordModuleEnabled ? (
              <IconButton
                className="wb-pw-trigger"
                title={
                  originPasswordCount > 0
                    ? `工作区密码（当前站点有 ${originPasswordCount} 个已保存账号，点击选择填充）`
                    : '工作区密码库'
                }
                active={passwordsOpen}
                onClick={() => setPasswordsOpen(true)}
              >
                <KeyRound size={15} />
                {originPasswordCount > 0 ? (
                  <span className="wb-pw-badge">
                    {originPasswordCount > 9 ? '9+' : originPasswordCount}
                  </span>
                ) : null}
              </IconButton>
              ) : null}
            </div>

            <div className="wb-toolbar__meta">
              <button
                type="button"
                className="wb-toolbar-chip wb-toolbar-chip--workspace"
                title={`当前工作区：${activeWorkspace.name}（分区 ${activeWorkspace.partition}）`}
                onClick={() => openWorkspaceEditor(activeWorkspace)}
              >
                <span className="wb-toolbar-chip__dot" style={{ backgroundColor: activeWorkspace.seedColor }} />
                <span>{activeWorkspace.name}</span>
              </button>

              {proxyModuleEnabled ? (
              <button
                type="button"
                className="wb-toolbar-chip wb-toolbar-chip--proxy"
                title={
                  wsProxyStatus?.blocked && wsProxyStatus.error
                    ? `代理已阻断：${wsProxyStatus.error} · 点击配置`
                    : `当前代理：${proxyLabel} · 点击配置`
                }
                onClick={() => setProxyDialogOpen(true)}
              >
                <Network size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{proxyLabel}</span>
              </button>
              ) : null}

              {showExtToolbarIcons
                ? activeWorkspaceExtensions.slice(0, 3).map((ext) => (
                    <IconButton
                      key={ext.id}
                      title={ext.name}
                      onClick={() =>
                        ext.popupPath
                          ? void window.browserApi.openExtensionPopup(activeWorkspace.id, ext.id)
                          : openMarketDialog('extensions')
                      }
                    >
                      <Puzzle size={14} />
                    </IconButton>
                  ))
                : null}

              {aiModuleEnabled ? (
              <IconButton
                title="AI 助手侧边栏"
                active={aiSidebarOpen}
                onClick={() => setAiSidebarOpen((prev) => !prev)}
              >
                <PanelRight size={16} />
              </IconButton>
              ) : null}
            </div>
          </div>

          {activePasswordPrompt && passwordModuleEnabled ? (
            <div className="wb-pw-banner" role="region" aria-label="保存登录密码提示">
              <div className="wb-pw-banner__lead">
                <KeyRound size={14} />
                <strong>
                  {activePasswordPrompt.mode === 'update' ? '更新已保存密码' : '保存登录密码'}
                </strong>
                <span className="wb-pw-banner__scope">
                  工作区「{activeWorkspace.name}」 · {activePasswordPrompt.host}
                </span>
                {activePasswordPrompt.isInsecureHttp ? (
                  <span className="wb-pw-warn">HTTP 非加密连接</span>
                ) : null}
              </div>
              <div className="wb-pw-banner__actions">
                <input
                  className="wb-pw-banner__user"
                  value={promptUsername}
                  onChange={(e) => setPromptUsername(e.target.value)}
                  placeholder="账号 / 邮箱（可选）"
                  aria-label="要保存的账号"
                  spellCheck={false}
                />
                <Button
                  variant="filled"
                  disabled={savingPasswordPrompt}
                  onClick={async () => {
                    if (savingPasswordPromptRef.current) return
                    savingPasswordPromptRef.current = true
                    setSavingPasswordPrompt(true)
                    try {
                      const saved = await window.browserApi.acceptPasswordPrompt(
                        activePasswordPrompt.promptId,
                        promptUsername,
                      )
                      if (saved) {
                        setPasswordRefreshSeq((n) => n + 1)
                        showChromeToast(
                          `已加密保存「${saved.username || saved.host}」到当前工作区`,
                        )
                      }
                    } catch (err) {
                      showChromeToast(formatIpcError(err))
                    } finally {
                      savingPasswordPromptRef.current = false
                      setSavingPasswordPrompt(false)
                    }
                  }}
                >
                  {activePasswordPrompt.mode === 'update' ? '更新' : '保存'}
                </Button>
                <Button
                  variant="tonal"
                  onClick={() =>
                    void window.browserApi.dismissPasswordPrompt(
                      activePasswordPrompt.promptId,
                      false,
                    )
                  }
                >
                  本次不保存
                </Button>
                <Button
                  variant="text"
                  onClick={() =>
                    void window.browserApi.dismissPasswordPrompt(
                      activePasswordPrompt.promptId,
                      true,
                    )
                  }
                >
                  本站不再提示
                </Button>
              </div>
            </div>
          ) : null}

          <div className="wb-content-row">
            <div
              ref={viewportRef}
              className="wb-viewport-slot"
              data-todo-enabled={todoModuleEnabled ? 'true' : 'false'}
            >
              {showNewTab ? (
                <NewTabPage
                  workspace={activeWorkspace}
                  workspaces={snapshot.workspaces}
                  tabCountsByWorkspace={tabCountsByWorkspace}
                  proxyLabel={proxyLabel}
                  multabState={multabState}
                  onNavigate={handleNavigate}
                  onOpenInNewTab={handleOpenInNewTab}
                  onSwitchWorkspace={handleSwitchWorkspace}
                  onCreateWorkspace={handleCreateWorkspace}
                  onOpenAddItem={handleOpenMultabAddItem}
                  onEditItem={handleEditMultabItem}
                  onDeleteItem={handleDeleteMultabItem}
                  onReorderItems={handleReorderMultabItems}
                  onMoveItemToCategory={handleMoveMultabItem}
                  onReorderCategories={handleReorderMultabCategories}
                  onSaveCategory={handleSaveMultabCategory}
                  onDeleteCategory={handleDeleteMultabCategory}
                  onChangeSearchEngine={handleChangeMultabEngine}
                  onChangeViewMode={handleChangeMultabViewMode}
                  onUpdatePrefs={handleUpdateMultabPrefs}
                  onOpenSyncDialog={handleOpenMultabSync}
                  rolePacks={rolePacks}
                  onOpenRolePacksDialog={handleOpenRolePacksDialog}
                  onApplyRolePacks={async (packIds) => {
                    await handleApplyRolePacks(packIds)
                  }}
                  wallpaperGallery={wallpaperGallery}
                  onOpenWallpaperDialog={handleOpenWallpaperDialog}
                  onShuffleWallpaper={handleShuffleWallpaper}
                  todoModuleEnabled={todoModuleEnabled}
                  showHomeTodoWidget={showHomeTodoWidget}
                />
              ) : null}
            </div>

            {aiSidebarOpen && aiModuleEnabled ? (
              <ModuleErrorBoundary
                moduleId="ai-assistant"
                moduleName="AI 浏览助手"
                compact
                onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
                onReportError={handleReportModuleError}
                onOpenFeedback={() => setFeedbackDialogOpen(true)}
                onClose={() => setAiSidebarOpen(false)}
              >
              <aside
                className={`wb-sidebar ${composerDragOver ? 'wb-sidebar--drag-over' : ''}`}
                aria-label="工作区 AI 助手侧边栏"
                onDragEnter={handleSidebarDragEnter}
                onDragOver={handleSidebarDragOver}
                onDragLeave={handleSidebarDragLeave}
                onDrop={handleSidebarDrop}
              >
                {composerDragOver ? (
                  <div className="wb-sidebar__drop-overlay" aria-hidden="true">
                    <span>松开鼠标添加图片或文本附件</span>
                  </div>
                ) : null}
                <div className="wb-sidebar__header">
                  <div className="wb-sidebar__identity">
                    <strong>浏览助手</strong>
                    <span>
                      <i className="wb-sidebar__ws-dot" style={{ backgroundColor: activeWorkspace.seedColor }} />
                      {activeWorkspace.name}
                    </span>
                  </div>
                  <div className="wb-sidebar__actions">
                    <IconButton
                      title="新建对话"
                      disabled={agentBusy}
                      onClick={() => void handleCreateAgentSession()}
                    >
                      <Plus size={14} />
                    </IconButton>
                    <IconButton title="AI / MCP 配置" onClick={() => setAiHubOpen(true)}>
                      <SlidersHorizontal size={14} />
                    </IconButton>
                    <IconButton
                      title="清空当前对话"
                      disabled={agentBusy}
                      onClick={() =>
                        void window.browserApi.clearAgentMessages(activeWorkspace.id).then(() => {
                          setAgentMessages([])
                          void refreshAgentSessions(activeWorkspace.id)
                        })
                      }
                    >
                      <Trash2 size={14} />
                    </IconButton>
                    <IconButton title="收起侧边栏" onClick={() => setAiSidebarOpen(false)}>
                      <X size={15} />
                    </IconButton>
                  </div>
                </div>

                {agentSessions.length > 0 ? (
                  <div className="wb-sidebar__session-bar">
                    <button
                      type="button"
                      className="wb-sidebar__session-trigger"
                      aria-expanded={sessionListOpen}
                      onClick={() => setSessionListOpen((prev) => !prev)}
                    >
                      <span className="wb-sidebar__session-title">
                        {agentSessions.find((s) => s.id === activeAgentSessionId)?.title || '新对话'}
                      </span>
                      <span className="wb-sidebar__session-count">{agentSessions.length}</span>
                      <ChevronDown
                        size={13}
                        style={{
                          transform: sessionListOpen ? 'rotate(180deg)' : undefined,
                          transition: 'transform 140ms ease',
                        }}
                      />
                    </button>

                    {sessionListOpen ? (
                      <div className="wb-sidebar__session-list" role="listbox" aria-label="本地会话列表">
                        {agentSessions.map((sess) => {
                          const isCurrent = sess.id === activeAgentSessionId
                          return (
                            <div
                              key={sess.id}
                              role="option"
                              aria-selected={isCurrent}
                              className={`wb-sidebar__session-item ${
                                isCurrent ? 'wb-sidebar__session-item--active' : ''
                              }`}
                            >
                              <button
                                type="button"
                                className="wb-sidebar__session-pick"
                                disabled={agentBusy}
                                onClick={() => void handleSwitchAgentSession(sess.id)}
                              >
                                <span className="wb-sidebar__session-pick-title">{sess.title}</span>
                                <span className="wb-sidebar__session-pick-meta">
                                  {sess.messageCount} 条
                                </span>
                              </button>
                              <button
                                type="button"
                                className="wb-sidebar__session-del"
                                aria-label={`删除会话 ${sess.title}`}
                                title="删除会话"
                                disabled={agentBusy}
                                onClick={() => void handleDeleteAgentSession(sess.id)}
                              >
                                <X size={12} />
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {skills.length > 0 ? (
                  <div className="wb-sidebar__skills">
                    {skills.slice(0, 4).map((skill) => (
                      <Button
                        key={skill.id}
                        variant="outlined"
                        disabled={agentBusy}
                        onClick={async () => {
                          const wsId = activeWorkspace.id
                          setAgentBusy(true)
                          try {
                            const updated = await window.browserApi.runSkill(wsId, skill.id)
                            if (activeWorkspaceIdRef.current === wsId) {
                              setAgentMessages(updated)
                              void refreshAgentSessions(wsId)
                            }
                          } catch (err) {
                            showChromeToast(formatIpcError(err))
                          } finally {
                            setAgentBusy(false)
                          }
                        }}
                      >
                        {skill.name}
                      </Button>
                    ))}
                  </div>
                ) : null}

                <div className="wb-sidebar__messages">
                  {agentMessages.length === 0 ? (
                    <div className="wb-sidebar__empty">
                      <strong>围绕当前页面提问</strong>
                      <p>对话与上下文仅限「{activeWorkspace.name}」工作区。</p>
                      <div className="wb-sidebar__empty-actions">
                        <Button
                          variant="tonal"
                          onClick={() => void handleSendChat('请读取并总结当前页面内容，检查工作区环境')}
                        >
                          总结当前页
                        </Button>
                        <Button variant="text" onClick={() => setAiHubOpen(true)}>
                          模型与 MCP
                        </Button>
                      </div>
                    </div>
                  ) : (
                    agentMessages.map((msg) => (
                      <div key={msg.id} className="wb-sidebar__msg-group">
                        <div
                          className={`wb-sidebar__msg ${
                            msg.role === 'user' ? 'wb-sidebar__msg--user' : 'wb-sidebar__msg--assistant'
                          }`}
                        >
                          {msg.attachments && msg.attachments.length > 0 ? (
                            <div className="wb-sidebar__msg-attachments">
                              {msg.attachments.map((att) =>
                                att.kind === 'image' && att.dataUrl ? (
                                  <button
                                    key={att.id}
                                    type="button"
                                    className="wb-sidebar__msg-img-btn"
                                    title={`查看大图：${att.name}`}
                                    onClick={() => setPreviewImageAttachment(att)}
                                  >
                                    <img
                                      className="wb-sidebar__msg-img"
                                      src={att.dataUrl}
                                      alt={att.name}
                                    />
                                  </button>
                                ) : (
                                  <div key={att.id} className="wb-sidebar__msg-file" title={att.name}>
                                    <FileText size={13} />
                                    <span className="wb-sidebar__msg-file-name">{att.name}</span>
                                    <span className="wb-sidebar__msg-file-size">
                                      {formatAttachmentSize(att.sizeBytes)}
                                      {att.truncated ? ' · 已截断' : ''}
                                    </span>
                                  </div>
                                ),
                              )}
                            </div>
                          ) : null}
                          {msg.content ? (
                            <div className="wb-sidebar__msg-text">{msg.content}</div>
                          ) : null}
                        </div>
                        {msg.a2uiCard ? (
                          <Suspense fallback={null}>
                            <A2UISurface
                              schema={msg.a2uiCard}
                              onAction={(act) => {
                                if (act === 'open-ai-hub') setAiHubOpen(true)
                                if (
                                  act === 'resume-after-takeover' ||
                                  act.startsWith('resume-after-takeover:')
                                ) {
                                  const resumeNonce = act.startsWith('resume-after-takeover:')
                                    ? act.slice('resume-after-takeover:'.length)
                                    : ''
                                  if (resumeNonce) {
                                    if (!agentBusy) {
                                      const wsId = activeWorkspace.id
                                      setAgentBusy(true)
                                      void window.browserApi
                                        .resolveAgentToolConfirmation(
                                          wsId,
                                          `takeover:${resumeNonce}`,
                                          true,
                                        )
                                        .then((updated) => {
                                          if (activeWorkspaceIdRef.current === wsId) {
                                            setAgentMessages(updated)
                                            void refreshAgentSessions(wsId)
                                          }
                                        })
                                        .catch((err) => showChromeToast(formatIpcError(err)))
                                        .finally(() => setAgentBusy(false))
                                    }
                                  } else {
                                    void handleSendChat('我已完成人工验证，请继续读取当前页面。')
                                  }
                                }
                                if (act.startsWith('confirm-tool:') || act.startsWith('reject-tool:')) {
                                  const approved = act.startsWith('confirm-tool:')
                                  const nonce = act.slice(act.indexOf(':') + 1)
                                  if (!nonce || agentBusy) return
                                  const wsId = activeWorkspace.id
                                  setAgentBusy(true)
                                  void window.browserApi
                                    .resolveAgentToolConfirmation(wsId, nonce, approved)
                                    .then((updated) => {
                                      if (activeWorkspaceIdRef.current === wsId) {
                                        setAgentMessages(updated)
                                        void refreshAgentSessions(wsId)
                                      }
                                    })
                                    .catch((err) => showChromeToast(formatIpcError(err)))
                                    .finally(() => setAgentBusy(false))
                                }
                              }}
                            />
                          </Suspense>
                        ) : null}
                      </div>
                    ))
                  )}
                </div>

                <form
                  className="wb-sidebar__composer"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void handleSendChat(chatPrompt)
                  }}
                >
                  <input
                    ref={attachmentInputRef}
                    type="file"
                    multiple
                    accept={AI_ATTACHMENT_ACCEPT}
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const files = e.target.files
                      if (files && files.length > 0) {
                        void handleAddAttachments(files)
                      }
                      e.target.value = ''
                    }}
                  />
                  {pendingAttachments.length > 0 ? (
                    <div className="wb-sidebar__attachments" aria-label="待发送附件列表">
                      {pendingAttachments.map((att) => (
                        <div key={att.id} className="wb-sidebar__att-chip" title={att.name}>
                          {att.kind === 'image' && att.dataUrl ? (
                            <button
                              type="button"
                              className="wb-sidebar__att-thumb-btn"
                              onClick={() => setPreviewImageAttachment(att)}
                              title="预览图片"
                            >
                              <img
                                className="wb-sidebar__att-thumb"
                                src={att.dataUrl}
                                alt={att.name}
                              />
                            </button>
                          ) : (
                            <span className="wb-sidebar__att-file-icon" aria-hidden="true">
                              <FileText size={14} />
                            </span>
                          )}
                          <div className="wb-sidebar__att-meta">
                            <span className="wb-sidebar__att-name">{att.name}</span>
                            <span className="wb-sidebar__att-size">
                              {formatAttachmentSize(att.sizeBytes)}
                              {att.truncated ? ' · 已截断' : ''}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="wb-sidebar__att-remove"
                            aria-label={`移除 ${att.name}`}
                            title="移除附件"
                            onClick={() =>
                              setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id))
                            }
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  <div className="wb-sidebar__composer-row">
                    <IconButton
                      type="button"
                      disabled={agentBusy || pendingAttachments.length >= MAX_AI_ATTACHMENTS}
                      title="添加图片或文本附件（支持粘贴截图 / 拖放文件）"
                      onClick={() => attachmentInputRef.current?.click()}
                    >
                      <Paperclip size={15} />
                    </IconButton>
                    <textarea
                      ref={chatTextareaRef}
                      className="wb-sidebar__textarea"
                      rows={1}
                      value={chatPrompt}
                      onChange={(e) => setChatPrompt(e.target.value)}
                      onPaste={handleChatPaste}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          if (!agentBusy) {
                            void handleSendChat(chatPrompt)
                          }
                        }
                      }}
                      aria-label="给浏览助手发消息"
                      placeholder={
                        agentBusy
                          ? '正在思考…可先输入下一条提问'
                          : '提问或分析…（支持粘贴图片、拖入文本文件，Shift+Enter 换行）'
                      }
                    />
                    <IconButton
                      type="submit"
                      disabled={agentBusy || (!chatPrompt.trim() && pendingAttachments.length === 0)}
                      title="发送"
                    >
                      <Send size={14} />
                    </IconButton>
                  </div>
                </form>
              </aside>
              </ModuleErrorBoundary>
            ) : null}
          </div>

          <footer className="wb-statusbar" aria-label="底部状态与快捷工具栏">
            <div className="wb-statusbar__left">
              <button
                type="button"
                className="wb-statusbar__btn"
                title={`当前共有 ${snapshot.memorySummary.totalTabs} 个标签页（${snapshot.memorySummary.activeTabs} 个活跃），点击一键回收后台内存`}
                onClick={() =>
                  void window.browserApi.sweepMemoryNow().then(() => {
                    showChromeToast('已回收后台标签内存')
                  })
                }
              >
                <span>
                  {snapshot.memorySummary.activeTabs}/{snapshot.memorySummary.totalTabs} 活跃标签 · 内存清理
                </span>
              </button>
            </div>

            <div className="wb-statusbar__right">
              {recording ? (
                <button
                  type="button"
                  className="wb-rec-pill wb-statusbar__rec-pill"
                  title="点击停止录屏并保存视频"
                  onClick={() => void handleStopRecording()}
                >
                  <span className="wb-rec-pill__dot" aria-hidden="true" />
                  <span>{formatRecDuration(recordingSeconds)} 停止</span>
                </button>
              ) : captureModuleEnabled ? (
                <button
                  type="button"
                  className={`wb-statusbar__btn ${captureDialogOpen ? 'is-active' : ''}`}
                  title="截图 / 屏幕录制"
                  disabled={capturing}
                  onClick={() => setCaptureDialogOpen(true)}
                >
                  <Camera size={13} />
                  <span>截图</span>
                </button>
              ) : null}

              {translateModuleEnabled ? (
              <button
                type="button"
                className={`wb-statusbar__btn ${
                  translateDialogOpen ||
                  Boolean(activeTab?.id && translatedTabIds[activeTab.id] === activeTab.url)
                    ? 'is-active'
                    : ''
                }`}
                title="网页翻译"
                onClick={() => setTranslateDialogOpen(true)}
              >
                <Languages size={13} />
                <span>翻译</span>
              </button>
              ) : null}

              {meetingModuleEnabled ? (
              <button
                type="button"
                className={`wb-statusbar__btn ${
                  meetingDialogOpen || meetingState?.active ? 'is-active' : ''
                }`}
                title="Google Meet 实时双语同传与 AI 语音表达助手"
                onClick={() => {
                  if (meetingState) {
                    setMeetingDialogOpen(true)
                    return
                  }
                  void window.browserApi
                    .getMeetingCopilotState()
                    .then((st) => {
                      setMeetingState(st)
                      setMeetingDialogOpen(true)
                    })
                    .catch((err) => {
                      showChromeToast(`同传服务暂不可用：${formatIpcError(err)}`)
                    })
                }}
              >
                <Headphones size={13} />
                <span>{meetingState?.active ? '同传中' : '同传'}</span>
                <span className="wb-beta-pill">Beta</span>
              </button>
              ) : null}

              <button
                type="button"
                className={`wb-statusbar__btn wb-statusbar__btn--icon ${activeTab?.pinned ? 'is-active' : ''}`}
                title={activeTab?.pinned ? '取消固定标签' : '固定当前标签'}
                disabled={!activeTab}
                onClick={() =>
                  activeTab && void window.browserApi.togglePinTab(activeWorkspace.id, activeTab.id)
                }
              >
                <Pin size={13} />
              </button>

              <button
                type="button"
                className={`wb-statusbar__btn wb-statusbar__btn--icon ${activeTab?.muted ? 'is-active' : ''}`}
                title={activeTab?.muted ? '取消静音 (⌘⇧M)' : '静音当前标签 (⌘⇧M)'}
                disabled={!activeTab || showNewTab}
                onClick={() =>
                  activeTab && void window.browserApi.toggleMuteTab(activeWorkspace.id, activeTab.id)
                }
              >
                {activeTab?.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>

              <button
                type="button"
                className="wb-statusbar__btn wb-statusbar__btn--icon"
                title="开发者工具"
                disabled={!activeTab}
                onClick={() =>
                  activeTab && void window.browserApi.openDevTools(activeWorkspace.id, activeTab.id)
                }
              >
                <Code2 size={13} />
              </button>

              <button
                type="button"
                className={`wb-statusbar__btn wb-statusbar__btn--icon ${securityDialogOpen ? 'is-active' : ''}`}
                title="安全防控中心（指纹与隐私隔离）"
                onClick={() => setSecurityDialogOpen(true)}
              >
                <ShieldCheck size={13} />
              </button>

              <button
                type="button"
                className={`wb-statusbar__btn ${feedbackDialogOpen ? 'is-active' : ''}`}
                title="意见反馈 / 问题上报（直达开发者）"
                onClick={() => setFeedbackDialogOpen(true)}
              >
                <MessageSquarePlus size={13} />
                <span>反馈</span>
              </button>

              <button
                type="button"
                className={`wb-statusbar__btn ${marketDialogOpen ? 'is-active' : ''}`}
                title="应用与功能市场（管理内置功能、Chrome 扩展与纯净模式）"
                onClick={() => openMarketDialog('installed')}
              >
                <Store size={13} />
                <span>市场</span>
              </button>

              <span className="wb-statusbar__sep" aria-hidden="true" />

              {(() => {
                const zoomPct = activeTab ? (snapshot.zoomPercentByTab?.[activeTab.id] ?? 100) : 100
                const canZoom = Boolean(activeTab && !showNewTab)
                return (
                  <div className="wb-statusbar__zoom" role="group" aria-label="页面缩放">
                    <button
                      type="button"
                      className="wb-statusbar__btn wb-statusbar__btn--icon"
                      title="缩小页面 (Ctrl+- / ⌘-)"
                      disabled={!canZoom || zoomPct <= 25}
                      onClick={() =>
                        activeTab &&
                        void window.browserApi.setTabZoom(activeWorkspace.id, activeTab.id, 'out')
                      }
                    >
                      <Minus size={12} />
                    </button>
                    <button
                      type="button"
                      className={`wb-statusbar__btn wb-statusbar__zoom-val ${zoomPct !== 100 ? 'is-active' : ''}`}
                      title="点击恢复 100% 实际大小 (Ctrl+0 / ⌘0)"
                      disabled={!canZoom}
                      onClick={() =>
                        activeTab &&
                        void window.browserApi.setTabZoom(activeWorkspace.id, activeTab.id, 'reset')
                      }
                    >
                      {zoomPct}%
                    </button>
                    <button
                      type="button"
                      className="wb-statusbar__btn wb-statusbar__btn--icon"
                      title="放大页面 (Ctrl+= / ⌘+)"
                      disabled={!canZoom || zoomPct >= 300}
                      onClick={() =>
                        activeTab &&
                        void window.browserApi.setTabZoom(activeWorkspace.id, activeTab.id, 'in')
                      }
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                )
              })()}
            </div>
          </footer>
        </div>
      </div>

      <Suspense fallback={null}>
        {wsDialogOpen ? (
          <WorkspaceEditorDialog
            open={wsDialogOpen}
            workspace={editingWorkspace}
            canDelete={snapshot.workspaces.length > 1}
            onClose={() => setWsDialogOpen(false)}
            onCreate={async (input) => {
              await window.browserApi.createWorkspace(input)
            }}
            onUpdate={async (wsId, input) => {
              await window.browserApi.updateWorkspace(wsId, input)
            }}
            onDelete={async (wsId) => {
              await window.browserApi.deleteWorkspace(wsId)
            }}
          />
        ) : null}

        {proxyDialogOpen && proxyModuleEnabled ? (
          <ModuleErrorBoundary
            moduleId="proxy-manager"
            moduleName="全局网络代理"
            onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
            onReportError={handleReportModuleError}
            onOpenFeedback={() => setFeedbackDialogOpen(true)}
            onClose={() => setProxyDialogOpen(false)}
          >
          <ProxyManagerDialog
            open={proxyDialogOpen}
            workspace={activeWorkspace}
            proxyStatus={snapshot.proxyStatus}
            subscriptions={snapshot.proxySubscriptions}
            nodes={snapshot.proxyNodes}
            defaultBinaryPath={snapshot.settings.proxyCoreBinaryPath}
            onClose={() => setProxyDialogOpen(false)}
            onImport={async (input) => {
              await window.browserApi.importProxySubscription(input)
            }}
            onDeleteSubscription={async (subId) => {
              await window.browserApi.deleteProxySubscription(subId)
            }}
            onTestLatency={async (nodeId) => {
              await window.browserApi.testProxyNodeLatency(nodeId)
            }}
            onSetWorkspaceProxy={async (wsId, binding) => {
              await window.browserApi.setWorkspaceProxy(wsId, binding)
            }}
            onSetBinaryPath={async (p) => {
              await window.browserApi.setProxyBinaryPath(p)
            }}
          />
          </ModuleErrorBoundary>
        ) : null}

        {marketDialogOpen ? (
          <AppMarketDialog
            open={marketDialogOpen}
            initialTab={marketInitialTab}
            modulesState={modulesState}
            extensions={snapshot.extensions}
            activeWorkspace={activeWorkspace}
            onClose={() => setMarketDialogOpen(false)}
            onToggleModule={handleToggleFeatureModule}
            onUpdateModuleConfig={handleUpdateModuleConfig}
            onTogglePureMode={handleTogglePureMode}
            onResetModules={handleResetModules}
            onOpenFeatureModule={handleOpenFeatureModule}
            onOpenChromeWebStore={() =>
              void window.browserApi.createTab(
                activeWorkspace.id,
                'https://chromewebstore.google.com/',
                true,
              )
            }
            onInstallFromStore={async (urlOrId) => {
              await window.browserApi.installExtensionFromStore(activeWorkspace.id, urlOrId)
            }}
            onInstallFolder={async () => {
              const folder = await window.browserApi.pickExtensionFolder()
              if (folder) await window.browserApi.installExtensionFromFolder(folder)
            }}
            onInstallCrx={async () => {
              const file = await window.browserApi.pickCrxFile()
              if (file) await window.browserApi.installExtensionFromCrx(file)
            }}
            onToggleForWorkspace={async (extId, enabled) => {
              await window.browserApi.toggleExtensionForWorkspace(extId, activeWorkspace.id, enabled)
            }}
            onOpenPopup={async (extId) => {
              await window.browserApi.openExtensionPopup(activeWorkspace.id, extId)
            }}
            onRemove={async (extId) => {
              await window.browserApi.removeExtension(extId)
            }}
            onOpenRolePacks={() => setRolePacksDialogOpen(true)}
            onOpenWallpapers={() => setWallpaperDialogOpen(true)}
            onToast={showChromeToast}
          />
        ) : null}

        {securityDialogOpen ? (
          <SecurityGuardDialog
            open={securityDialogOpen}
            workspaces={snapshot.workspaces}
            activeWorkspace={activeWorkspace}
            onClose={() => setSecurityDialogOpen(false)}
            onUpdateIsolation={async (wsId, isolation) => {
              await window.browserApi.updateWorkspace(wsId, { isolation })
            }}
            onClearWorkspaceData={async (wsId) => {
              await window.browserApi.clearWorkspaceData(wsId)
            }}
          />
        ) : null}

        {aiHubOpen && aiModuleEnabled ? (
          <ModuleErrorBoundary
            moduleId="ai-assistant"
            moduleName="AI 能力中心"
            onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
            onReportError={handleReportModuleError}
            onOpenFeedback={() => setFeedbackDialogOpen(true)}
            onClose={() => setAiHubOpen(false)}
          >
          <AiHubDialog
            open={aiHubOpen}
            workspaces={snapshot.workspaces}
            activeWorkspace={activeWorkspace}
            settings={snapshot.settings}
            mcpHostStatus={snapshot.mcpHostStatus}
            onClose={() => setAiHubOpen(false)}
            onUpdateSettings={async (patch) => {
              await window.browserApi.updateSettings(patch)
            }}
            onRunSkillInWorkspace={async (skillId) => {
              const wsId = activeWorkspace.id
              setAiSidebarOpen(true)
              setAgentBusy(true)
              try {
                const updated = await window.browserApi.runSkill(wsId, skillId)
                if (activeWorkspaceIdRef.current === wsId) {
                  setAgentMessages(updated)
                  void refreshAgentSessions(wsId)
                }
              } catch (err) {
                showChromeToast(formatIpcError(err))
              } finally {
                setAgentBusy(false)
              }
            }}
          />
          </ModuleErrorBoundary>
        ) : null}

        {settingsOpen ? (
          <SettingsDialog
            open={settingsOpen}
            settings={snapshot.settings}
            themes={snapshot.themes}
            memorySummary={snapshot.memorySummary}
            updateState={snapshot.updateState}
            extensionsEnabled={extModuleEnabled}
            onClose={() => setSettingsOpen(false)}
            onUpdateSettings={async (patch) => {
              await window.browserApi.updateSettings(patch)
            }}
            onSweepMemory={async () => {
              try {
                await window.browserApi.sweepMemoryNow()
                showChromeToast('已休眠闲置后台标签页，释放内存完成')
              } catch (err) {
                showChromeToast(formatIpcError(err))
              }
            }}
            onCheckForUpdates={async () => {
              await window.browserApi.checkForUpdates()
            }}
            onOpenUpdateCenter={() => setUpdateDialogOpen(true)}
            onOpenWallpaperDialog={() => setWallpaperDialogOpen(true)}
            onOpenExtensions={() => openMarketDialog('installed')}
            onOpenChromeWebStore={() =>
              void window.browserApi.createTab(
                activeWorkspace.id,
                'https://chromewebstore.google.com/',
                true,
              )
            }
          />
        ) : null}

        {updateDialogOpen ? (
          <UpdateDialog
            open={updateDialogOpen}
            updateState={snapshot.updateState}
            settings={snapshot.settings}
            onClose={closeUpdateDialog}
            onUpdateSettings={async (patch) => {
              await window.browserApi.updateSettings(patch)
            }}
            onCheckForUpdates={async () => {
              await window.browserApi.checkForUpdates()
            }}
            onDownloadNow={async () => {
              await window.browserApi.downloadUpdateNow()
            }}
            onCancelDownload={async () => {
              await window.browserApi.cancelUpdateDownload()
            }}
            onInstallNow={async () => window.browserApi.installDownloadedUpdate()}
            onOpenExternalDownload={async () => {
              await window.browserApi.openUpdateDownload()
            }}
            onToast={showChromeToast}
          />
        ) : null}

        {feedbackDialogOpen ? (
          <FeedbackDialog
            open={feedbackDialogOpen}
            activeTabUrl={activeTab?.url}
            onClose={() => setFeedbackDialogOpen(false)}
            onToast={showChromeToast}
          />
        ) : null}

        {translateDialogOpen && translateModuleEnabled ? (
          <ModuleErrorBoundary
            moduleId="page-translate"
            moduleName="网页翻译"
            onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
            onReportError={handleReportModuleError}
            onOpenFeedback={() => setFeedbackDialogOpen(true)}
            onClose={() => setTranslateDialogOpen(false)}
          >
          <TranslateDialog
            open={translateDialogOpen}
            workspaceId={activeWorkspace.id}
            tabId={activeTab?.id}
            hasWebPage={Boolean(activeTab && activeTab.url !== NEW_TAB_URL && /^https?:\/\//i.test(activeTab.url))}
            isPageTranslated={Boolean(
              activeTab?.id && translatedTabIds[activeTab.id] === activeTab.url,
            )}
            defaultTargetLang={snapshot.settings.translateTargetLang}
            defaultMode={snapshot.settings.translateMode}
            onClose={() => setTranslateDialogOpen(false)}
            onUpdatePrefs={async (patch) => {
              await window.browserApi.updateSettings(patch)
            }}
            onPageTranslatedChange={(targetTabId, translated) => {
              let targetUrl: string | null = null
              for (const tabs of Object.values(snapshot.tabsByWorkspace)) {
                const found = tabs.find((t) => t.id === targetTabId)
                if (found) {
                  targetUrl = found.url
                  break
                }
              }
              setTranslatedTabIds((prev) => {
                if (translated && targetUrl) {
                  if (prev[targetTabId] === targetUrl) return prev
                  return { ...prev, [targetTabId]: targetUrl }
                }
                if (!(targetTabId in prev)) return prev
                const next = { ...prev }
                delete next[targetTabId]
                return next
              })
            }}
            onToast={showChromeToast}
          />
          </ModuleErrorBoundary>
        ) : null}

        {multabItemDialogOpen ? (
          <MultabItemDialog
            open={multabItemDialogOpen}
            workspaceId={activeWorkspace.id}
            categories={multabState.categories}
            editingItem={editingMultabItem}
            initialDraft={multabItemDraft}
            defaultCategoryId={multabDefaultCatId}
            anchorTopRight={multabDialogFromStar}
            onClose={() => setMultabItemDialogOpen(false)}
            onSave={async (input) => {
              await window.browserApi.saveMultabItem(input)
              showChromeToast(editingMultabItem ? '已保存书签修改' : '已添加到 Multab 收藏')
            }}
            onDelete={async (itemId) => {
              await window.browserApi.deleteMultabItem(itemId)
            }}
          />
        ) : null}

        {rolePacksDialogOpen ? (
          <RolePacksDialog
            open={rolePacksDialogOpen}
            packs={rolePacks}
            multabState={multabState}
            workspaceId={activeWorkspace.id}
            onClose={() => setRolePacksDialogOpen(false)}
            onApply={handleApplyRolePacks}
            onToast={showChromeToast}
          />
        ) : null}

        {wallpaperDialogOpen ? (
          <WallpaperDialog
            open={wallpaperDialogOpen}
            multabState={multabState}
            gallery={wallpaperGallery}
            onClose={() => setWallpaperDialogOpen(false)}
            onUpdatePrefs={handleUpdateMultabPrefs}
            onShuffleWallpaper={handleShuffleWallpaper}
            onRefreshBingWallpapers={handleRefreshBingWallpapers}
            onPickCustomWallpaper={handlePickCustomWallpaper}
            onToast={showChromeToast}
          />
        ) : null}

        {multabSyncOpen ? (
          <MultabSyncDialog
            open={multabSyncOpen}
            multabState={multabState}
            onClose={() => setMultabSyncOpen(false)}
          />
        ) : null}

        {downloadsOpen ? (
          <DownloadsDialog
            open={downloadsOpen}
            downloads={downloads}
            workspaces={snapshot.workspaces}
            onClose={() => setDownloadsOpen(false)}
            onPause={async (id) => {
              await window.browserApi.pauseDownload(id)
            }}
            onResume={async (id) => {
              await window.browserApi.resumeDownload(id)
            }}
            onCancel={async (id) => {
              await window.browserApi.cancelDownload(id)
            }}
            onRetry={async (id) => {
              await window.browserApi.retryDownload(id)
            }}
            onOpenFile={async (id) => {
              const errMsg = await window.browserApi.openDownloadFile(id)
              if (errMsg) showChromeToast(`无法打开文件：${errMsg}`)
            }}
            onShowInFolder={async (id) => {
              await window.browserApi.showDownloadInFolder(id)
            }}
            onRemove={async (id) => {
              await window.browserApi.removeDownloadRecord(id)
            }}
            onClearCompleted={async () => {
              await window.browserApi.clearCompletedDownloads()
            }}
          />
        ) : null}

        {historyOpen ? (
          <HistoryDialog
            open={historyOpen}
            workspace={activeWorkspace}
            onClose={() => setHistoryOpen(false)}
            onNavigate={handleNavigate}
            onOpenInNewTab={handleOpenInNewTab}
            onToast={showChromeToast}
          />
        ) : null}

        {passwordsOpen && passwordModuleEnabled ? (
          <ModuleErrorBoundary
            moduleId="password-vault"
            moduleName="密码保险箱"
            onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
            onReportError={handleReportModuleError}
            onOpenFeedback={() => setFeedbackDialogOpen(true)}
            onClose={() => setPasswordsOpen(false)}
          >
          <PasswordsDialog
            open={passwordsOpen}
            workspace={activeWorkspace}
            activeTab={activeTab}
            onClose={() => setPasswordsOpen(false)}
            onFillEntry={async (entryId) => {
              if (!activeTab) return
              const res = await window.browserApi.fillPasswordCredential(
                activeWorkspace.id,
                activeTab.id,
                entryId,
              )
              if (res.ok) {
                setPasswordsOpen(false)
                setPasswordRefreshSeq((n) => n + 1)
                const msg =
                  res.filledUsername && res.filledPassword
                    ? '已填充账号与密码'
                    : res.filledUsername
                      ? '已填充账号'
                      : '已填充密码'
                showChromeToast(msg)
              } else {
                showChromeToast(res.error || '当前页面无法填充密码')
              }
            }}
            onChanged={() => setPasswordRefreshSeq((n) => n + 1)}
            onToast={showChromeToast}
          />
          </ModuleErrorBoundary>
        ) : null}
        {captureDialogOpen && captureModuleEnabled ? (
          <ModuleErrorBoundary
            moduleId="screen-capture"
            moduleName="截图与录屏"
            onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
            onReportError={handleReportModuleError}
            onOpenFeedback={() => setFeedbackDialogOpen(true)}
            onClose={() => setCaptureDialogOpen(false)}
          >
          <CaptureDialog
            open={captureDialogOpen}
            recording={recording}
            recordingSeconds={recordingSeconds}
            saveDir={captureSaveDir}
            onClose={() => setCaptureDialogOpen(false)}
            onCaptureLongPage={handleCaptureLongPage}
            onCaptureViewport={handleCaptureViewport}
            onStartRegionCapture={handleStartRegionCapture}
            onStartRecording={handleStartRecording}
            onStopRecording={handleStopRecording}
            onPickSaveDir={handlePickCaptureSaveDir}
            onOpenSaveDir={handleOpenCaptureSaveDir}
          />
          </ModuleErrorBoundary>
        ) : null}

        {cropImage ? (
          <ModuleErrorBoundary
            moduleId="screen-capture"
            moduleName="区域截图"
            onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
            onReportError={handleReportModuleError}
            onOpenFeedback={() => setFeedbackDialogOpen(true)}
            onClose={() => setCropImage(null)}
          >
          <CaptureCropOverlay
            imageDataUrl={cropImage.dataUrl}
            initialDims={{ width: cropImage.width, height: cropImage.height }}
            onClose={() => setCropImage(null)}
            onCopyDataUrl={async (dataUrl, dims) => {
              await copyCapturedScreenshot(dataUrl, '选区截图', dims)
            }}
            onDownloadDataUrl={async (dataUrl, dims) => {
              await downloadCapturedScreenshot(dataUrl, 'crop', '选区截图', dims)
            }}
            onEditDataUrl={(dataUrl, dims) => {
              setCapturedPreview({
                dataUrl,
                prefix: 'crop',
                label: '选区截图',
                width: dims.width,
                height: dims.height,
                startInEditMode: true,
              })
            }}
            onPreviewDataUrl={(dataUrl, dims) => {
              setCapturedPreview({
                dataUrl,
                prefix: 'crop',
                label: '选区截图',
                width: dims.width,
                height: dims.height,
                startInEditMode: false,
              })
            }}
          />
          </ModuleErrorBoundary>
        ) : null}

        {capturedPreview && captureModuleEnabled ? (
          <ModuleErrorBoundary
            moduleId="screen-capture"
            moduleName="截图预览与编辑"
            onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
            onReportError={handleReportModuleError}
            onOpenFeedback={() => setFeedbackDialogOpen(true)}
            onClose={() => setCapturedPreview(null)}
          >
            <CaptureEditorModal
              item={capturedPreview}
              saveDir={captureSaveDir}
              onClose={() => setCapturedPreview(null)}
              onCopyDataUrl={async (dataUrl, item, dims) => {
                await copyCapturedScreenshot(dataUrl, item.label, dims)
              }}
              onDownloadDataUrl={async (dataUrl, item, dims) => {
                await downloadCapturedScreenshot(dataUrl, item.prefix, item.label, dims)
              }}
            />
          </ModuleErrorBoundary>
        ) : null}

        {meetingDialogOpen && meetingModuleEnabled && meetingState ? (
          <ModuleErrorBoundary
            moduleId="meeting-copilot"
            moduleName="会议同传助手"
            onDisableModule={(id) => void handleToggleFeatureModule(id, false)}
            onReportError={handleReportModuleError}
            onOpenFeedback={() => setFeedbackDialogOpen(true)}
            onClose={() => setMeetingDialogOpen(false)}
          >
            <MeetingCopilotDialog
              open={meetingDialogOpen}
              state={meetingState}
              activeWorkspace={activeWorkspace}
              activeTab={activeTab}
              onClose={() => setMeetingDialogOpen(false)}
              onToast={showChromeToast}
            />
          </ModuleErrorBoundary>
        ) : null}

        <ConfirmDialog
          open={Boolean(confirmDeleteCategoryId)}
          title="确认删除书签分组"
          description="确定要删除该 Multab 分组及其中收藏的站点吗？"
          confirmLabel="确认删除"
          danger
          onCancel={() => setConfirmDeleteCategoryId(null)}
          onConfirm={async () => {
            if (!confirmDeleteCategoryId) return
            const targetId = confirmDeleteCategoryId
            setConfirmDeleteCategoryId(null)
            await window.browserApi.deleteMultabCategory(targetId)
          }}
        />
      </Suspense>

      {previewImageAttachment?.dataUrl ? (
        <div
          className="wb-image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`图片预览：${previewImageAttachment.name}`}
          onClick={() => setPreviewImageAttachment(null)}
        >
          <div className="wb-image-lightbox__inner" onClick={(e) => e.stopPropagation()}>
            <div className="wb-image-lightbox__bar">
              <span>{previewImageAttachment.name}</span>
              <IconButton title="关闭预览" onClick={() => setPreviewImageAttachment(null)}>
                <X size={16} />
              </IconButton>
            </div>
            <img
              className="wb-image-lightbox__img"
              src={previewImageAttachment.dataUrl}
              alt={previewImageAttachment.name}
            />
          </div>
        </div>
      ) : null}

      {chromeToast ? <div className="wb-chrome-toast">{chromeToast}</div> : null}
    </ThemeProvider>
  )
}
