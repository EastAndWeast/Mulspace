import { type CSSProperties, memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildSearchQueryUrl,
  getSearchEngineOption,
  HOME_CATEGORY_ID,
  SEARCH_ENGINE_OPTIONS,
  type MultabCategory,
  type MultabItem,
  type MultabPrefsPatch,
  type MultabRolePackId,
  type MultabRolePackInfo,
  type MultabSearchEngineId,
  type MultabState,
  type MultabTodoCard,
  type MultabTodoColumn,
  type MultabViewMode,
  type MultabWallpaperGallery,
  type MultabWidgetColSpan,
  type MultabWidgetId,
  type MultabWidgetLayout,
  type OmniboxSuggestion,
  type SaveMultabCategoryInput,
  type Workspace,
} from '@wb/contracts'
import {
  ArrowRight,
  ArrowUpRight,
  Bookmark,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Columns3,
  Copy,
  ExternalLink,
  FolderPlus,
  Globe,
  Image,
  Layers,
  LayoutGrid,
  List,
  ListTodo,
  Maximize2,
  Minimize2,
  NotebookPen,
  PanelTopClose,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shuffle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { MultabCategoryIcon, multabCategoryPickerIcons } from './MultabCategoryIcon.js'
import { MultabTodoBoard } from './MultabTodoBoard.js'
import { useWorkspaceIconUrl } from '../hooks/useWorkspaceIconUrl.js'
import {
  addCardToTodoColumn,
  clampWidgetHeight,
  clearAllCompletedTodoCards,
  clearCompletedInTodoColumn,
  cycleWidgetColSpan,
  deleteTodoCard,
  resolveTodoColumns,
  TODO_COLUMN_COLORS,
  toggleTodoCard,
} from '../utils/multab-todos.js'
import {
  getWallpaperRotationPool,
  pickNextWallpaperId,
  resolveActiveWallpaper,
  shouldRotateWallpaper,
} from '../utils/wallpapers.js'

const WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六']

function formatClockParts(date: Date): { time: string; dateLabel: string } {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const month = date.getMonth() + 1
  const day = date.getDate()
  const weekday = WEEKDAYS_ZH[date.getDay()] ?? '一'
  return {
    time: `${hh}:${mm}`,
    dateLabel: `${month}月${day}日 · 星期${weekday}`,
  }
}

const SEARCH_ENGINE_BADGE: Record<MultabSearchEngineId, { glyph: string; color: string }> = {
  baidu: { glyph: '百', color: '#2932E1' },
  bing: { glyph: 'B', color: '#008373' },
  google: { glyph: 'G', color: '#4285F4' },
  sogou: { glyph: '搜', color: '#FF6D00' },
  so360: { glyph: '360', color: '#19B955' },
  duckduckgo: { glyph: 'D', color: '#DE5833' },
  github: { glyph: 'GH', color: '#24292F' },
}

const ClockDisplay = memo(function ClockDisplay({ onToggleFocus }: { onToggleFocus?: () => void }) {
  const [parts, setParts] = useState(() => formatClockParts(new Date()))

  useEffect(() => {
    const id = window.setInterval(() => {
      const next = formatClockParts(new Date())
      setParts((prev) =>
        prev.time === next.time && prev.dateLabel === next.dateLabel ? prev : next,
      )
    }, 15_000)
    return () => window.clearInterval(id)
  }, [])

  return (
    <div
      className="wb-multab__clock-wrap"
      role={onToggleFocus ? 'button' : undefined}
      tabIndex={onToggleFocus ? 0 : undefined}
      title={onToggleFocus ? '点击切换专注模式' : undefined}
      onClick={onToggleFocus}
      onKeyDown={
        onToggleFocus
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onToggleFocus()
              }
            }
          : undefined
      }
    >
      <div className="wb-multab__clock">{parts.time}</div>
      <div className="wb-multab__date">{parts.dateLabel}</div>
    </div>
  )
})

function looksLikeUrl(input: string): boolean {
  const trimmed = input.trim()
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) return true
  if (/^localhost(:\d+)?(\/.*)?$/i.test(trimmed)) return true
  if (/^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(trimmed)) return true
  return !trimmed.includes(' ') && trimmed.includes('.')
}

function getDisplayHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '')
  } catch {
    return rawUrl
  }
}

function getMonogram(title: string, url: string): string {
  const cleanTitle = title.trim()
  if (cleanTitle) return cleanTitle.slice(0, 1).toUpperCase()
  return getDisplayHost(url).slice(0, 1).toUpperCase() || 'W'
}

function deriveDefaultFaviconUrl(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.origin}/favicon.ico`
    }
  } catch {
    // Ignore malformed URLs
  }
  return undefined
}

interface MultabEntryProps {
  workspaceId: string
  item: MultabItem
  viewMode: MultabViewMode
  isDragging: boolean
  onOpenCurrent: (url: string) => void
  onOpenNewTab: (url: string) => void
  onEdit: (item: MultabItem) => void
  onDelete: (itemId: string) => void
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>, item: MultabItem) => void
  onPointerStart: (e: React.PointerEvent<HTMLDivElement>, item: MultabItem) => void
  registerRef: (id: string, node: HTMLDivElement | null) => void
}

function MultabEntry({
  workspaceId,
  item,
  viewMode,
  isDragging,
  onOpenCurrent,
  onOpenNewTab,
  onEdit,
  onDelete,
  onContextMenu,
  onPointerStart,
  registerRef,
}: MultabEntryProps) {
  const [iconLoaded, setIconLoaded] = useState(false)
  const [iconFailed, setIconFailed] = useState(false)
  const [iconFullBleed, setIconFullBleed] = useState(false)
  const targetIconUrl = item.iconUrl?.trim() || deriveDefaultFaviconUrl(item.url)
  const resolvedIconUrl = useWorkspaceIconUrl(workspaceId, targetIconUrl)
  useEffect(() => {
    setIconLoaded(false)
    setIconFailed(false)
    setIconFullBleed(false)
  }, [resolvedIconUrl])

  const host = getDisplayHost(item.url)
  const canTryFavicon = Boolean(resolvedIconUrl && !iconFailed)
  const showFavicon = canTryFavicon && iconLoaded

  const commonProps = {
    ref: (node: HTMLDivElement | null) => registerRef(item.id, node),
    'data-multab-item-id': item.id,
    role: 'button' as const,
    tabIndex: 0,
    draggable: false,
    onDragStart: (e: React.DragEvent<HTMLDivElement>) => e.preventDefault(),
    title: `${item.title}\n${item.url}`,
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onPointerStart(e, item),
    onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      e.stopPropagation()
      onContextMenu(e, item)
    },
    onClick: (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.metaKey || e.ctrlKey) {
        onOpenNewTab(item.url)
      } else {
        onOpenCurrent(item.url)
      }
    },
    onAuxClick: (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button === 1) {
        e.preventDefault()
        onOpenNewTab(item.url)
      }
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onOpenCurrent(item.url)
      }
    },
  }

  const quickActions = (
    <div className="wb-multab__card-actions">
      <button
        type="button"
        className="wb-multab__card-btn"
        title="编辑"
        aria-label={`编辑 ${item.title}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onEdit(item)
        }}
      >
        <Pencil size={11} />
      </button>
      <button
        type="button"
        className="wb-multab__card-btn"
        title="移除"
        aria-label={`移除 ${item.title}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onDelete(item.id)
        }}
      >
        <X size={11} />
      </button>
    </div>
  )

  if (viewMode === 'icons') {
    return (
      <div
        {...commonProps}
        className={`wb-multab__tile ${isDragging ? 'wb-multab__card--dragging' : ''}`}
      >
        <div
          className={`wb-multab__tile-box ${showFavicon ? 'wb-multab__tile-box--favicon' : 'wb-multab__tile-box--mono'} ${
            showFavicon && iconFullBleed ? 'wb-multab__tile-box--full' : ''
          }`}
          style={{ backgroundColor: showFavicon ? undefined : item.iconBg || '#1F5AE0' }}
        >
          {quickActions}
          {!showFavicon ? (
            <span className="wb-multab__tile-mono">{getMonogram(item.title, item.url)}</span>
          ) : null}
          {canTryFavicon && resolvedIconUrl ? (
            <img
              src={resolvedIconUrl}
              alt=""
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
              style={showFavicon ? undefined : { position: 'absolute', opacity: 0, pointerEvents: 'none' }}
              onLoad={(e) => {
                const { naturalWidth, naturalHeight } = e.currentTarget
                const isSvg = resolvedIconUrl.startsWith('data:image/svg+xml')
                if (isSvg || naturalWidth > 1) {
                  const isSquareHiRes =
                    !isSvg &&
                    naturalWidth >= 64 &&
                    naturalHeight >= 64 &&
                    Math.abs(naturalWidth - naturalHeight) <= Math.max(4, naturalWidth * 0.15)
                  setIconFullBleed(isSquareHiRes)
                  setIconLoaded(true)
                } else {
                  setIconFailed(true)
                }
              }}
              onError={() => setIconFailed(true)}
            />
          ) : null}
        </div>
        <span className="wb-multab__tile-title">{item.title}</span>
      </div>
    )
  }

  return (
    <div
      {...commonProps}
      className={`wb-multab__card ${isDragging ? 'wb-multab__card--dragging' : ''}`}
    >
      {quickActions}
      <span
        className={`wb-multab__card-icon ${showFavicon ? 'wb-multab__card-icon--favicon' : 'wb-multab__card-icon--mono'} ${
          showFavicon && iconFullBleed ? 'wb-multab__card-icon--full' : ''
        }`}
        style={!showFavicon ? { backgroundColor: item.iconBg || '#1F5AE0' } : undefined}
      >
        {!showFavicon ? <span>{getMonogram(item.title, item.url)}</span> : null}
        {canTryFavicon && resolvedIconUrl ? (
          <img
            src={resolvedIconUrl}
            alt=""
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
            style={showFavicon ? undefined : { position: 'absolute', opacity: 0, pointerEvents: 'none' }}
            onLoad={(e) => {
              const { naturalWidth, naturalHeight } = e.currentTarget
              const isSvg = resolvedIconUrl.startsWith('data:image/svg+xml')
              if (isSvg || naturalWidth > 1) {
                const isSquareHiRes =
                  !isSvg &&
                  naturalWidth >= 64 &&
                  naturalHeight >= 64 &&
                  Math.abs(naturalWidth - naturalHeight) <= Math.max(4, naturalWidth * 0.15)
                setIconFullBleed(isSquareHiRes)
                setIconLoaded(true)
              } else {
                setIconFailed(true)
              }
            }}
            onError={() => setIconFailed(true)}
          />
        ) : null}
      </span>

      <span className="wb-multab__card-meta">
        <span className="wb-multab__card-title">{item.title}</span>
        <span className="wb-multab__card-host">{host}</span>
      </span>
    </div>
  )
}

function RecentItemBadge({ item, workspaceId }: { item: MultabItem; workspaceId: string }) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const targetIconUrl = item.iconUrl?.trim() || deriveDefaultFaviconUrl(item.url)
  const resolvedIconUrl = useWorkspaceIconUrl(workspaceId, targetIconUrl)
  useEffect(() => {
    setLoaded(false)
    setFailed(false)
  }, [resolvedIconUrl])
  const canTryFavicon = Boolean(resolvedIconUrl && !failed)
  const showFavicon = canTryFavicon && loaded
  return (
    <span
      className="wb-multab__recent-badge"
      style={!showFavicon ? { backgroundColor: item.iconBg || '#1F5AE0' } : undefined}
    >
      {!showFavicon ? <span>{getMonogram(item.title, item.url)}</span> : null}
      {canTryFavicon && resolvedIconUrl ? (
        <img
          src={resolvedIconUrl}
          alt=""
          style={showFavicon ? undefined : { position: 'absolute', opacity: 0, pointerEvents: 'none' }}
          onLoad={(e) => {
            if (resolvedIconUrl.startsWith('data:image/svg+xml') || e.currentTarget.naturalWidth > 1) {
              setLoaded(true)
            } else {
              setFailed(true)
            }
          }}
          onError={() => setFailed(true)}
        />
      ) : null}
    </span>
  )
}

type MultabContextMenuState =
  | { x: number; y: number; kind: 'item'; item: MultabItem }
  | { x: number; y: number; kind: 'category'; category: MultabCategory }
  | { x: number; y: number; kind: 'canvas' }

interface NewTabPageProps {
  workspace: Workspace
  workspaces: Workspace[]
  tabCountsByWorkspace: Record<string, number>
  proxyLabel: string
  multabState: MultabState
  onNavigate: (input: string) => void
  onOpenInNewTab: (url: string) => void
  onSwitchWorkspace: (id: string) => void
  onCreateWorkspace: () => void
  onOpenAddItem: (categoryId?: string) => void
  onEditItem: (item: MultabItem) => void
  onDeleteItem: (itemId: string) => void
  onReorderItems: (categoryId: string, orderedIds: string[]) => void
  onMoveItemToCategory: (item: MultabItem, targetCategoryId: string) => Promise<void>
  onReorderCategories: (orderedIds: string[]) => void
  onSaveCategory: (input: SaveMultabCategoryInput) => Promise<MultabState>
  onDeleteCategory: (categoryId: string) => Promise<void>
  onChangeSearchEngine: (engine: MultabSearchEngineId) => void
  onChangeViewMode: (mode: MultabViewMode) => void
  onUpdatePrefs: (patch: MultabPrefsPatch) => void
  onOpenSyncDialog: () => void
  rolePacks: MultabRolePackInfo[]
  onOpenRolePacksDialog: () => void
  onApplyRolePacks: (packIds: MultabRolePackId[]) => Promise<void>
  wallpaperGallery: MultabWallpaperGallery
  onOpenWallpaperDialog: () => void
  onShuffleWallpaper: () => void
  todoModuleEnabled?: boolean
  showHomeTodoWidget?: boolean
}

export const NewTabPage = memo(function NewTabPage({
  workspace,
  proxyLabel,
  multabState,
  onNavigate,
  onOpenInNewTab,
  onOpenAddItem,
  onEditItem,
  onDeleteItem,
  onReorderItems,
  onMoveItemToCategory,
  onReorderCategories,
  onSaveCategory,
  onDeleteCategory,
  onChangeSearchEngine,
  onChangeViewMode,
  onUpdatePrefs,
  onOpenSyncDialog,
  rolePacks,
  onOpenRolePacksDialog,
  onApplyRolePacks,
  wallpaperGallery,
  onOpenWallpaperDialog,
  onShuffleWallpaper,
  todoModuleEnabled = true,
  showHomeTodoWidget = true,
}: NewTabPageProps) {
  const [query, setQuery] = useState('')
  const [searchMode, setSearchMode] = useState<'bookmarks' | 'web'>('web')
  const [searchFocused, setSearchFocused] = useState(false)
  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [activeMatchIdx, setActiveMatchIdx] = useState(-1)
  const [webSuggestions, setWebSuggestions] = useState<OmniboxSuggestion[]>([])
  const suggestSeqRef = useRef(0)
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(HOME_CATEGORY_ID)
  const [todoBoardOpen, setTodoBoardOpen] = useState(false)
  const [focusMode, setFocusMode] = useState(false)

  useEffect(() => {
    if (!todoModuleEnabled && todoBoardOpen) {
      setTodoBoardOpen(false)
    }
  }, [todoBoardOpen, todoModuleEnabled])

  // Resizable home widgets
  const [resizingWidget, setResizingWidget] = useState<{
    id: MultabWidgetId
    colSpan: MultabWidgetColSpan
    heightPx: number
  } | null>(null)
  const widgetsGridRef = useRef<HTMLDivElement | null>(null)
  const resizeCleanupRef = useRef<(() => void) | null>(null)

  // Anchored New Group Popover
  const [newGroupPopOpen, setNewGroupPopOpen] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const [newGroupIcon, setNewGroupIcon] = useState('layers')

  // Inline / Anchored Category Rename
  const [renamingCatId, setRenamingCatId] = useState<string | null>(null)
  const [renameCatName, setRenameCatName] = useState('')

  // Bookmark Library Modal
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [libraryFilter, setLibraryFilter] = useState('')

  // Notes & Todo synced with debounce
  const [notesMode, setNotesMode] = useState<'todo' | 'text'>('todo')
  const [homeTodoColId, setHomeTodoColId] = useState<string>('all')
  const [todoInput, setTodoInput] = useState('')
  const [notesDraft, setNotesDraft] = useState(multabState.notes ?? '')
  const notesDraftRef = useRef(multabState.notes ?? '')
  notesDraftRef.current = notesDraft
  const latestMultabNotesRef = useRef(multabState.notes ?? '')
  latestMultabNotesRef.current = multabState.notes ?? ''
  const onUpdatePrefsRef = useRef(onUpdatePrefs)
  onUpdatePrefsRef.current = onUpdatePrefs
  const notesDirtyRef = useRef(false)
  const notesTimerRef = useRef<number | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const dragResetTimerRef = useRef<number | null>(null)

  const [dragOrderedIds, setDragOrderedIds] = useState<string[] | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTargetCatId, setDropTargetCatId] = useState<string | null>(null)
  const [dragOrderedCatIds, setDragOrderedCatIds] = useState<string[] | null>(null)
  const [draggingCatId, setDraggingCatId] = useState<string | null>(null)

  const [contextMenu, setContextMenu] = useState<MultabContextMenuState | null>(null)
  const [toast, setToast] = useState<string | null>(null)

  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const catRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const suppressClickRef = useRef(false)
  const suppressCatClickRef = useRef(false)
  const toastTimerRef = useRef<number | null>(null)

  const viewMode: MultabViewMode = multabState.viewMode ?? 'icons'
  const widgetsHidden = Boolean(multabState.widgetsHidden)
  const wallpaperEnabled = multabState.wallpaperEnabled ?? true
  const bingWallpaperEnabled = multabState.bingWallpaperEnabled ?? true
  const activeWallpaper = useMemo(
    () => resolveActiveWallpaper(multabState.wallpaperId, wallpaperGallery, bingWallpaperEnabled),
    [multabState.wallpaperId, wallpaperGallery, bingWallpaperEnabled],
  )
  const autoRotatedOnMountRef = useRef(false)

  useEffect(() => {
    const mode = multabState.wallpaperAutoRotate ?? 'daily'
    if (!wallpaperEnabled || mode === 'off') return
    if (mode === 'newtab' && autoRotatedOnMountRef.current) return
    const pool = getWallpaperRotationPool(wallpaperGallery, bingWallpaperEnabled)
    if (pool.length <= 1) return
    if (!shouldRotateWallpaper(mode, multabState.wallpaperLastRotatedAt)) return

    autoRotatedOnMountRef.current = true
    const nextId = pickNextWallpaperId(pool, multabState.wallpaperId)
    if (nextId) {
      onUpdatePrefs({
        wallpaperId: nextId,
        wallpaperLastRotatedAt: Date.now(),
      })
    }
  }, [
    wallpaperEnabled,
    bingWallpaperEnabled,
    multabState.wallpaperAutoRotate,
    multabState.wallpaperLastRotatedAt,
    multabState.wallpaperId,
    wallpaperGallery,
    onUpdatePrefs,
  ])

  useEffect(() => {
    if (!notesDirtyRef.current) {
      setNotesDraft(multabState.notes ?? '')
    }
  }, [multabState.notes])

  useEffect(() => {
    if (
      multabState.categories.length > 0 &&
      !multabState.categories.some((c) => c.id === selectedCategoryId)
    ) {
      const home = multabState.categories.find((c) => c.id === HOME_CATEGORY_ID)
      setSelectedCategoryId(home?.id ?? multabState.categories[0]!.id)
    }
  }, [multabState.categories, selectedCategoryId])

  const flushPendingNotes = (): void => {
    if (notesTimerRef.current) {
      window.clearTimeout(notesTimerRef.current)
      notesTimerRef.current = null
    }
    if (!notesDirtyRef.current) return
    notesDirtyRef.current = false
    const val = notesDraftRef.current
    if (val !== latestMultabNotesRef.current) {
      onUpdatePrefsRef.current({ notes: val })
    }
  }

  useEffect(() => () => {
    flushPendingNotes()
    dragCleanupRef.current?.()
    resizeCleanupRef.current?.()
    if (dragResetTimerRef.current) window.clearTimeout(dragResetTimerRef.current)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    if (notesTimerRef.current) window.clearTimeout(notesTimerRef.current)
  }, [])

  useEffect(() => {
    setActiveMatchIdx(-1)
  }, [query])

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (contextMenu) {
        setContextMenu(null)
      } else if (engineMenuOpen) {
        setEngineMenuOpen(false)
      } else if (libraryOpen) {
        setLibraryOpen(false)
      } else if (renamingCatId) {
        setRenamingCatId(null)
      } else if (newGroupPopOpen) {
        setNewGroupPopOpen(false)
      } else if (focusMode) {
        setFocusMode(false)
      }
    }
    window.addEventListener('keydown', onGlobalKeyDown)
    return () => window.removeEventListener('keydown', onGlobalKeyDown)
  }, [contextMenu, engineMenuOpen, libraryOpen, renamingCatId, newGroupPopOpen, focusMode])

  useEffect(() => {
    if (!newGroupPopOpen && !renamingCatId) return
    const close = (): void => {
      setNewGroupPopOpen(false)
      setRenamingCatId(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [newGroupPopOpen, renamingCatId])

  useEffect(() => {
    if (!engineMenuOpen) return
    const close = (): void => setEngineMenuOpen(false)
    window.addEventListener('pointerdown', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('resize', close)
    }
  }, [engineMenuOpen])

  useEffect(() => {
    if (!contextMenu) return
    const close = (): void => setContextMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('resize', close)
    }
  }, [contextMenu])

  const showToast = (message: string): void => {
    setToast(message)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2200)
  }

  const commitNotes = (value: string): void => {
    if (notesTimerRef.current) window.clearTimeout(notesTimerRef.current)
    notesDirtyRef.current = false
    if (value !== (multabState.notes ?? '')) {
      onUpdatePrefs({ notes: value })
    }
  }

  const handleNotesChange = (value: string): void => {
    setNotesDraft(value)
    notesDirtyRef.current = true
    if (notesTimerRef.current) window.clearTimeout(notesTimerRef.current)
    notesTimerRef.current = window.setTimeout(() => commitNotes(value), 450)
  }

  const categoryById = useMemo(
    () => new Map(multabState.categories.map((c) => [c.id, c])),
    [multabState.categories],
  )

  const orderedCategories = useMemo(() => {
    if (!dragOrderedCatIds || dragOrderedCatIds.length !== multabState.categories.length) {
      return multabState.categories
    }
    const ordered: MultabCategory[] = []
    for (const id of dragOrderedCatIds) {
      const found = categoryById.get(id)
      if (!found) return multabState.categories
      ordered.push(found)
    }
    return ordered
  }, [multabState.categories, dragOrderedCatIds, categoryById])

  const activeCategory = useMemo(
    () => categoryById.get(selectedCategoryId) ?? multabState.categories[0] ?? null,
    [categoryById, selectedCategoryId, multabState.categories],
  )

  const isHomeCategory = (activeCategory?.id ?? selectedCategoryId) === HOME_CATEGORY_ID

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of multabState.items) {
      counts.set(item.categoryId, (counts.get(item.categoryId) ?? 0) + 1)
    }
    return counts
  }, [multabState.items])

  const recentItems = useMemo(() => {
    return [...multabState.items]
      .sort((a, b) => Math.max(b.updatedAt, b.createdAt) - Math.max(a.updatedAt, a.createdAt))
      .slice(0, 12)
  }, [multabState.items])

  const effectiveTodoColumns = useMemo(
    () => resolveTodoColumns(multabState.todoColumns, multabState.notes),
    [multabState.todoColumns, multabState.notes],
  )

  const commitTodoColumns = (nextColumns: MultabTodoColumn[]): void => {
    onUpdatePrefs({ todoColumns: nextColumns })
  }

  const activeHomeTodoColId =
    homeTodoColId === 'all' || effectiveTodoColumns.some((col) => col.id === homeTodoColId)
      ? homeTodoColId
      : 'all'

  const homeTodoEntries = useMemo(() => {
    const entries: Array<{
      colId: string
      colTitle: string
      colColor?: string
      card: MultabTodoCard
    }> = []
    for (const col of effectiveTodoColumns) {
      if (activeHomeTodoColId !== 'all' && col.id !== activeHomeTodoColId) continue
      for (const card of col.items) {
        entries.push({
          colId: col.id,
          colTitle: col.title,
          colColor: col.color,
          card,
        })
      }
    }
    return entries
  }, [effectiveTodoColumns, activeHomeTodoColId])

  const doneTodoCount = useMemo(
    () => homeTodoEntries.filter((entry) => entry.card.done).length,
    [homeTodoEntries],
  )

  const pendingTodoCount = useMemo(() => {
    let pending = 0
    for (const col of effectiveTodoColumns) {
      for (const card of col.items) {
        if (!card.done) pending++
      }
    }
    return pending
  }, [effectiveTodoColumns])

  const getWidgetLayout = (id: MultabWidgetId): { colSpan: MultabWidgetColSpan; heightPx?: number } => {
    if (resizingWidget?.id === id) {
      return { colSpan: resizingWidget.colSpan, heightPx: resizingWidget.heightPx }
    }
    const saved = multabState.widgetLayouts?.[id]
    return {
      colSpan: saved?.colSpan ?? 1,
      heightPx: saved?.heightPx,
    }
  }

  const updateWidgetLayout = (id: MultabWidgetId, nextLayout: MultabWidgetLayout | null): void => {
    const nextLayouts = { ...(multabState.widgetLayouts ?? {}) }
    if (nextLayout === null) {
      delete nextLayouts[id]
    } else {
      nextLayouts[id] = nextLayout
    }
    onUpdatePrefs({ widgetLayouts: nextLayouts })
  }

  const startWidgetResize = (e: React.PointerEvent<HTMLButtonElement>, id: MultabWidgetId): void => {
    e.preventDefault()
    e.stopPropagation()
    resizeCleanupRef.current?.()

    const cardEl = e.currentTarget.closest('.wb-multab__widget') as HTMLElement | null
    const gridEl = widgetsGridRef.current
    if (!cardEl || !gridEl) return

    const cardRect = cardEl.getBoundingClientRect()
    const gridRect = gridEl.getBoundingClientRect()
    const startX = e.clientX
    const startY = e.clientY
    const startWidth = cardRect.width
    const startHeight = cardRect.height
    const singleColWidth = Math.max(180, gridRect.width / 3)

    let latestSpan: MultabWidgetColSpan = getWidgetLayout(id).colSpan
    let latestHeight = clampWidgetHeight(startHeight)
    setResizingWidget({ id, colSpan: latestSpan, heightPx: latestHeight })

    const onMove = (ev: PointerEvent): void => {
      const nextHeight = clampWidgetHeight(startHeight + (ev.clientY - startY))
      const targetWidth = Math.max(120, startWidth + (ev.clientX - startX))
      const ratio = targetWidth / singleColWidth
      const nextSpan: MultabWidgetColSpan = ratio >= 2.35 ? 3 : ratio >= 1.4 ? 2 : 1
      latestSpan = nextSpan
      latestHeight = nextHeight
      setResizingWidget({ id, colSpan: nextSpan, heightPx: nextHeight })
    }

    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
      resizeCleanupRef.current = null
    }

    const onUp = (): void => {
      cleanup()
      setResizingWidget(null)
      updateWidgetLayout(id, { colSpan: latestSpan, heightPx: latestHeight })
    }

    resizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('blur', onUp)
  }

  const visibleItems = useMemo(() => {
    const targetCatId = activeCategory?.id ?? selectedCategoryId
    const base = multabState.items.filter((i) => i.categoryId === targetCatId)
    if (!dragOrderedIds || dragOrderedIds.length !== base.length) {
      return base
    }
    const byId = new Map(base.map((i) => [i.id, i]))
    const ordered: MultabItem[] = []
    for (const id of dragOrderedIds) {
      const m = byId.get(id)
      if (!m) return base
      ordered.push(m)
    }
    return ordered
  }, [multabState.items, activeCategory?.id, selectedCategoryId, dragOrderedIds])

  const matchedBookmarks = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q || searchMode !== 'bookmarks') return []
    const targetCatId = activeCategory?.id ?? selectedCategoryId
    const pool = isHomeCategory
      ? multabState.items
      : multabState.items.filter((i) => i.categoryId === targetCatId)
    const scored: Array<{ item: MultabItem; score: number }> = []
    for (const item of pool) {
      const titleLower = item.title.toLowerCase()
      const hostLower = getDisplayHost(item.url).toLowerCase()
      const catNameLower = (categoryById.get(item.categoryId)?.name ?? '').toLowerCase()
      let score = 0
      if (titleLower.startsWith(q)) score = 4
      else if (titleLower.includes(q)) score = 3
      else if (hostLower.includes(q)) score = 2
      else if (catNameLower.includes(q) || item.url.toLowerCase().includes(q)) score = 1
      if (score > 0) scored.push({ item, score })
    }
    scored.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title))
    return scored.slice(0, 6).map((s) => s.item)
  }, [query, multabState.items, activeCategory?.id, selectedCategoryId, isHomeCategory, searchMode, categoryById])

  useEffect(() => {
    const trimmed = query.trim()
    if (searchMode !== 'web' || !searchFocused) {
      suggestSeqRef.current += 1
      setWebSuggestions([])
      return
    }
    const seq = ++suggestSeqRef.current
    if (!trimmed) {
      void window.browserApi
        .queryOmniboxSuggestions({
          workspaceId: workspace.id,
          query: '',
          includeRemote: false,
        })
        .then((localList) => {
          if (suggestSeqRef.current === seq) {
            setWebSuggestions(
              localList.filter((item) => item.kind === 'search-history').slice(0, 8),
            )
          }
        })
        .catch(() => undefined)
      return
    }
    void window.browserApi
      .queryOmniboxSuggestions({
        workspaceId: workspace.id,
        query: trimmed,
        includeRemote: false,
      })
      .then((localList) => {
        if (suggestSeqRef.current === seq) {
          setWebSuggestions(localList.slice(0, 8))
        }
      })
      .catch(() => undefined)

    const timer = window.setTimeout(() => {
      void window.browserApi
        .queryOmniboxSuggestions({
          workspaceId: workspace.id,
          query: trimmed,
          includeRemote: true,
        })
        .then((remoteList) => {
          if (suggestSeqRef.current === seq) {
            setWebSuggestions(remoteList.slice(0, 8))
          }
        })
        .catch(() => undefined)
    }, 140)

    return () => {
      window.clearTimeout(timer)
    }
  }, [query, searchMode, searchFocused, workspace.id])

  const libraryItems = useMemo(() => {
    const q = libraryFilter.trim().toLowerCase()
    if (!q) return multabState.items
    return multabState.items.filter((item) => {
      const cat = categoryById.get(item.categoryId)?.name ?? ''
      return (
        item.title.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        cat.toLowerCase().includes(q)
      )
    })
  }, [multabState.items, libraryFilter, categoryById])

  const clampMenuPos = (x: number, y: number, estHeight = 250): { x: number; y: number } => ({
    x: Math.max(8, Math.min(x, window.innerWidth - 224)),
    y: Math.max(8, Math.min(y, window.innerHeight - estHeight)),
  })

  const handleCardPointerStart = (e: React.PointerEvent<HTMLDivElement>, item: MultabItem): void => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('button')) return

    const targetCatId = activeCategory?.id ?? selectedCategoryId
    const sourceItems = multabState.items.filter((i) => i.categoryId === targetCatId)
    dragCleanupRef.current?.()
    if (dragResetTimerRef.current) {
      window.clearTimeout(dragResetTimerRef.current)
      dragResetTimerRef.current = null
    }
    const startX = e.clientX
    const startY = e.clientY
    let order = sourceItems.map((i) => i.id)
    let orderChanged = false
    let hoveredCatId: string | null = null
    let active = false

    const handleMove = (ev: PointerEvent): void => {
      if (!active && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) {
        return
      }
      if (!active) {
        active = true
        suppressClickRef.current = true
        setDraggingId(item.id)
        if (order.length >= 2) {
          setDragOrderedIds(order)
        }
      }

      // Drop target hit-test against left rail categories
      let foundCat: string | null = null
      for (const cat of multabState.categories) {
        if (cat.id === item.categoryId) continue
        const catNode = catRefs.current.get(cat.id)
        if (!catNode) continue
        const r = catNode.getBoundingClientRect()
        if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
          foundCat = cat.id
          break
        }
      }
      if (foundCat !== hoveredCatId) {
        hoveredCatId = foundCat
        setDropTargetCatId(foundCat)
      }

      if (!hoveredCatId && order.length >= 2) {
        for (const candidateId of order) {
          if (candidateId === item.id) continue
          const node = cardRefs.current.get(candidateId)
          if (!node) continue
          const r = node.getBoundingClientRect()
          if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
            const fromIdx = order.indexOf(item.id)
            const toIdx = order.indexOf(candidateId)
            if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
              const next = [...order]
              next.splice(fromIdx, 1)
              next.splice(toIdx, 0, item.id)
              order = next
              orderChanged = true
              setDragOrderedIds(next)
            }
            break
          }
        }
      }
    }

    const finish = (): void => {
      cleanup()
      setDraggingId(null)
      setDropTargetCatId(null)
      if (active) {
        if (hoveredCatId) {
          const targetCat = categoryById.get(hoveredCatId)
          void onMoveItemToCategory(item, hoveredCatId).then(() => {
            if (targetCat) showToast(`已移动到「${targetCat.name}」`)
          })
          setDragOrderedIds(null)
        } else if (orderChanged) {
          onReorderItems(targetCatId, order)
        } else {
          setDragOrderedIds(null)
        }
        if (dragResetTimerRef.current) window.clearTimeout(dragResetTimerRef.current)
        dragResetTimerRef.current = window.setTimeout(() => {
          dragResetTimerRef.current = null
          suppressClickRef.current = false
          setDragOrderedIds(null)
        }, 120)
      } else {
        setDragOrderedIds(null)
      }
    }

    const cleanup = (): void => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', finish)
      dragCleanupRef.current = null
    }

    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', finish)
  }

  const handleCategoryPointerStart = (e: React.PointerEvent<HTMLButtonElement>, cat: MultabCategory): void => {
    if (e.button !== 0 || multabState.categories.length < 2) return
    dragCleanupRef.current?.()
    if (dragResetTimerRef.current) {
      window.clearTimeout(dragResetTimerRef.current)
      dragResetTimerRef.current = null
    }
    const startX = e.clientX
    const startY = e.clientY
    let order = multabState.categories.map((c) => c.id)
    let orderChanged = false
    let active = false

    const handleMove = (ev: PointerEvent): void => {
      if (!active && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) {
        return
      }
      if (!active) {
        active = true
        suppressCatClickRef.current = true
        setDraggingCatId(cat.id)
        setDragOrderedCatIds(order)
      }
      for (const candidateId of order) {
        if (candidateId === cat.id) continue
        const node = catRefs.current.get(candidateId)
        if (!node) continue
        const r = node.getBoundingClientRect()
        if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
          const fromIdx = order.indexOf(cat.id)
          const toIdx = order.indexOf(candidateId)
          if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
            const next = [...order]
            next.splice(fromIdx, 1)
            next.splice(toIdx, 0, cat.id)
            order = next
            orderChanged = true
            setDragOrderedCatIds(next)
          }
          break
        }
      }
    }

    const finish = (): void => {
      cleanup()
      setDraggingCatId(null)
      if (active) {
        if (orderChanged) {
          onReorderCategories(order)
        }
        if (dragResetTimerRef.current) window.clearTimeout(dragResetTimerRef.current)
        dragResetTimerRef.current = window.setTimeout(() => {
          dragResetTimerRef.current = null
          suppressCatClickRef.current = false
          setDragOrderedCatIds(null)
        }, 120)
      } else {
        setDragOrderedCatIds(null)
      }
    }

    const cleanup = (): void => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', finish)
      dragCleanupRef.current = null
    }

    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', finish)
  }

  const handleCreateGroupSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const cleanName = newGroupName.trim()
    if (!cleanName) return
    const updated = await onSaveCategory({ name: cleanName, icon: newGroupIcon })
    const created = updated.categories.find((c) => c.name === cleanName)
    if (created) {
      setSelectedCategoryId(created.id)
    }
    setNewGroupName('')
    setNewGroupPopOpen(false)
    showToast(`已创建分组「${cleanName}」`)
  }

  const currentEngine = getSearchEngineOption(multabState.searchEngine)
  const currentEngineBadge = SEARCH_ENGINE_BADGE[currentEngine.id]

  const cycleSearchEngine = (): void => {
    const idx = SEARCH_ENGINE_OPTIONS.findIndex((opt) => opt.id === currentEngine.id)
    const next = SEARCH_ENGINE_OPTIONS[(idx + 1) % SEARCH_ENGINE_OPTIONS.length]!
    onChangeSearchEngine(next.id)
    showToast(`已切换搜索引擎：${next.shortLabel}`)
  }

  const resolveWebSuggestionTarget = (suggestion: OmniboxSuggestion): string | null => {
    if (suggestion.url) return suggestion.url
    if (suggestion.query) return buildSearchQueryUrl(suggestion.query, currentEngine.id)
    return null
  }

  const handleOpenWebSuggestion = (suggestion: OmniboxSuggestion, openInNewTab: boolean): void => {
    const target = resolveWebSuggestionTarget(suggestion)
    if (!target) return
    if (openInNewTab) {
      onOpenInNewTab(target)
      setSearchFocused(false)
    } else {
      onNavigate(target)
    }
  }

  const handleSearchSubmit = (event: React.FormEvent): void => {
    event.preventDefault()
    if (searchMode === 'web' && activeMatchIdx >= 0 && webSuggestions[activeMatchIdx]) {
      handleOpenWebSuggestion(webSuggestions[activeMatchIdx]!, false)
      return
    }
    if (searchMode === 'bookmarks' && activeMatchIdx >= 0 && matchedBookmarks[activeMatchIdx]) {
      onNavigate(matchedBookmarks[activeMatchIdx]!.url)
      return
    }
    const trimmed = query.trim()
    if (!trimmed) return
    if (searchMode === 'bookmarks' && matchedBookmarks.length > 0) {
      onNavigate(matchedBookmarks[0]!.url)
      return
    }
    if (looksLikeUrl(trimmed)) {
      onNavigate(trimmed)
    } else {
      onNavigate(buildSearchQueryUrl(trimmed, currentEngine.id))
    }
  }

  const activeSuggestionCount =
    searchMode === 'web' ? webSuggestions.length : matchedBookmarks.length
  const dropdownVisible =
    searchFocused &&
    activeSuggestionCount > 0 &&
    (searchMode === 'web' || query.trim().length > 0)

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (
      event.key === 'Tab' &&
      !event.shiftKey &&
      searchMode === 'web' &&
      !dropdownVisible &&
      !engineMenuOpen &&
      query.trim().length > 0
    ) {
      event.preventDefault()
      cycleSearchEngine()
      return
    }
    if (event.key === 'Escape') {
      setSearchFocused(false)
      setEngineMenuOpen(false)
      setActiveMatchIdx(-1)
      return
    }
    if (!dropdownVisible) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveMatchIdx((prev) => (prev + 1 < activeSuggestionCount ? prev + 1 : 0))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveMatchIdx((prev) => (prev > 0 ? prev - 1 : -1))
    } else if (event.key === 'Enter' && activeMatchIdx >= 0) {
      if (searchMode === 'web' && webSuggestions[activeMatchIdx]) {
        event.preventDefault()
        handleOpenWebSuggestion(webSuggestions[activeMatchIdx]!, event.metaKey || event.ctrlKey)
      } else if (searchMode === 'bookmarks' && matchedBookmarks[activeMatchIdx]) {
        event.preventDefault()
        const chosen = matchedBookmarks[activeMatchIdx]!
        if (event.metaKey || event.ctrlKey) {
          onOpenInNewTab(chosen.url)
          setSearchFocused(false)
        } else {
          onNavigate(chosen.url)
        }
      }
    }
  }

  return (
    <section
      className={`wb-start ${wallpaperEnabled ? 'wb-start--wallpaper' : 'wb-start--plain'}`}
      aria-label="Multab 个人网站工作台"
      onContextMenu={(e) => {
        const target = e.target as HTMLElement
        if (target.closest('input, textarea, select')) return
        e.preventDefault()
        setContextMenu({ ...clampMenuPos(e.clientX, e.clientY, 210), kind: 'canvas' })
      }}
    >
      {wallpaperEnabled ? (
        <div
          className="wb-start__bg"
          style={
            activeWallpaper.imageUrl
              ? { backgroundImage: `url(${activeWallpaper.imageUrl})` }
              : activeWallpaper.cssBackground
                ? { backgroundImage: activeWallpaper.cssBackground }
                : undefined
          }
          aria-hidden="true"
        />
      ) : null}

      {/* Left Narrow Bookmark Group Rail */}
      <aside
        className={`wb-multab-rail ${focusMode ? 'wb-multab-rail--hidden' : ''}`}
        aria-label="Multab 书签分组栏"
      >
        <div className="wb-multab-rail__list" role="tablist" aria-orientation="vertical" aria-label="网站子分类">
          {orderedCategories.map((cat) => {
            const active = !todoBoardOpen && (activeCategory?.id ?? selectedCategoryId) === cat.id
            const isDropTarget = dropTargetCatId === cat.id
            const isCatDragging = draggingCatId === cat.id
            return (
              <button
                key={cat.id}
                ref={(node) => {
                  if (node) catRefs.current.set(cat.id, node)
                  else catRefs.current.delete(cat.id)
                }}
                type="button"
                role="tab"
                data-multab-cat-id={cat.id}
                aria-selected={active}
                className={`wb-multab-rail__btn wb-multab__cat ${active ? 'wb-multab-rail__btn--active wb-multab__cat--active' : ''} ${
                  isDropTarget ? 'wb-multab__cat--drop-target' : ''
                } ${isCatDragging ? 'wb-multab__cat--dragging' : ''}`}
                onPointerDown={(e) => handleCategoryPointerStart(e, cat)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  setContextMenu({ ...clampMenuPos(e.clientX, e.clientY, 150), kind: 'category', category: cat })
                }}
                onClick={() => {
                  if (!suppressCatClickRef.current) {
                    setTodoBoardOpen(false)
                    setSelectedCategoryId(cat.id)
                    setNewGroupPopOpen(false)
                  }
                }}
                title={`${cat.name}（${categoryCounts.get(cat.id) ?? 0} 个书签）`}
              >
                <MultabCategoryIcon name={cat.icon} size={18} />
                <span>{cat.name}</span>
              </button>
            )
          })}

          <button
            type="button"
            data-multab-rail-add="true"
            className={`wb-multab-rail__btn wb-multab-rail__btn--add ${
              newGroupPopOpen ? 'wb-multab-rail__btn--active' : ''
            }`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              setNewGroupName('')
              setRenamingCatId(null)
              setNewGroupPopOpen((prev) => !prev)
            }}
            title="新建分组"
          >
            <Plus size={18} strokeWidth={1.85} />
            <span>新建分组</span>
          </button>
        </div>

        <div className="wb-multab-rail__bottom">
          <button
            type="button"
            data-multab-rail-todos="true"
            className={`wb-multab-rail__btn ${todoBoardOpen ? 'wb-multab-rail__btn--active' : ''}`}
            onClick={() => {
              flushPendingNotes()
              setTodoBoardOpen(true)
              setNewGroupPopOpen(false)
              setRenamingCatId(null)
              setLibraryOpen(false)
            }}
            title="多栏待办看板"
          >
            <ListTodo size={17} strokeWidth={1.75} />
            <span>待办</span>
            {pendingTodoCount > 0 ? (
              <em className="wb-multab-rail__badge">
                {pendingTodoCount > 99 ? '99+' : pendingTodoCount}
              </em>
            ) : null}
          </button>
          <button
            type="button"
            className="wb-multab-rail__btn"
            onClick={onOpenRolePacksDialog}
            title="按行业/角色一键扩充导航"
          >
            <Layers size={16} strokeWidth={1.75} />
            <span>场景包</span>
          </button>
          <button
            type="button"
            className={`wb-multab-rail__btn ${libraryOpen ? 'wb-multab-rail__btn--active' : ''}`}
            onClick={() => setLibraryOpen((prev) => !prev)}
            title="书签库"
          >
            <Bookmark size={17} strokeWidth={1.75} />
            <span>书签库</span>
          </button>
          <button
            type="button"
            className="wb-multab-rail__btn"
            onClick={onOpenSyncDialog}
            title="加密同步 / 导入导出"
          >
            <RefreshCw size={16} strokeWidth={1.75} />
            <span>同步</span>
          </button>
        </div>
      </aside>

      {/* Main Content Stage */}
      <div className="wb-start__scroll">
        <div className="wb-start__inner">
          {/* Top Bar */}
          <header className="wb-multab__topbar">
            <div
              className="wb-start__context"
              style={{ '--ws-accent': workspace.seedColor } as CSSProperties}
            >
              <span className="wb-start__context-dot" />
              <span>{workspace.name}</span>
              <span className="wb-start__context-sep">·</span>
              <span>{proxyLabel}</span>
            </div>

            <div className="wb-multab__top-capsule">
              {isHomeCategory && !focusMode && !todoBoardOpen ? (
                <button
                  type="button"
                  data-multab-toggle-widgets="true"
                  className={`wb-multab__pill-btn ${widgetsHidden ? 'wb-multab__pill-btn--active' : ''}`}
                  onClick={() => {
                    flushPendingNotes()
                    onUpdatePrefs({ widgetsHidden: !widgetsHidden })
                  }}
                  title={widgetsHidden ? '显示下方工作台组件' : '隐藏下方工作台组件'}
                >
                  <PanelTopClose size={13} strokeWidth={1.8} />
                  <span>{widgetsHidden ? '组件' : '收起'}</span>
                </button>
              ) : null}

              {!todoBoardOpen ? (
                <>
                  <div className="wb-multab__view-switch" role="group" aria-label="视图模式">
                    <button
                      type="button"
                      className={`wb-multab__view-btn ${viewMode === 'icons' ? 'wb-multab__view-btn--active' : ''}`}
                      aria-pressed={viewMode === 'icons'}
                      data-multab-view="icons"
                      title="图标网格视图"
                      onClick={() => onChangeViewMode('icons')}
                    >
                      <LayoutGrid size={13} />
                      <span>图标</span>
                    </button>
                    <button
                      type="button"
                      className={`wb-multab__view-btn ${viewMode === 'cards' ? 'wb-multab__view-btn--active' : ''}`}
                      aria-pressed={viewMode === 'cards'}
                      data-multab-view="cards"
                      title="详细卡片视图"
                      onClick={() => onChangeViewMode('cards')}
                    >
                      <List size={13} />
                      <span>卡片</span>
                    </button>
                  </div>

                  <span className="wb-multab__capsule-sep" aria-hidden="true" />
                </>
              ) : null}

              <button
                type="button"
                className="wb-multab__pill-btn wb-multab__pill-btn--icon"
                onClick={onShuffleWallpaper}
                title="随机切换壁纸"
                aria-label="随机切换壁纸"
              >
                <Shuffle size={13} />
              </button>

              <button
                type="button"
                className="wb-multab__pill-btn"
                onClick={onOpenWallpaperDialog}
                title="选择壁纸与自动更换频率"
              >
                <Image size={13} />
                <span>壁纸</span>
              </button>

              <button
                type="button"
                className={`wb-multab__pill-btn ${focusMode ? 'wb-multab__pill-btn--active' : ''}`}
                onClick={() => {
                  flushPendingNotes()
                  setFocusMode((prev) => !prev)
                }}
                title="专注模式（Esc 退出）"
              >
                {focusMode ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                <span>{focusMode ? '退出' : '专注'}</span>
              </button>
            </div>
          </header>

          {todoBoardOpen && !focusMode ? (
            <MultabTodoBoard
              columns={effectiveTodoColumns}
              onChangeColumns={commitTodoColumns}
              onBackHome={() => {
                setTodoBoardOpen(false)
                setSelectedCategoryId(HOME_CATEGORY_ID)
              }}
            />
          ) : (
            <>
              {/* Hero Clock & Date */}
              <div className={`wb-multab__hero ${focusMode ? 'wb-multab__hero--focus' : ''}`}>
            <ClockDisplay
              onToggleFocus={() => {
                flushPendingNotes()
                setFocusMode((prev) => !prev)
              }}
            />

            {/* Translucent Search Pill */}
            <div
              className="wb-start__search-wrap"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setSearchFocused(false)
                  setEngineMenuOpen(false)
                }
              }}
            >
              <form className="wb-start__search" onSubmit={handleSearchSubmit}>
                {searchMode === 'web' ? (
                  <button
                    type="button"
                    className="wb-multab__engine-trigger"
                    aria-haspopup="listbox"
                    aria-expanded={engineMenuOpen}
                    aria-label={`当前搜索引擎：${currentEngine.label}，点击切换`}
                    title={`${currentEngine.label}（点击选择，或按 Tab 快速切换）`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => setEngineMenuOpen((prev) => !prev)}
                  >
                    <span
                      className="wb-multab__engine-badge"
                      style={{ backgroundColor: currentEngineBadge.color }}
                    >
                      {currentEngineBadge.glyph}
                    </span>
                    <ChevronDown size={12} strokeWidth={2} />
                  </button>
                ) : (
                  <span className="wb-multab__search-lead" aria-hidden="true">
                    <Search size={16} strokeWidth={1.85} />
                  </span>
                )}
                <input
                  ref={searchInputRef}
                  autoFocus
                  aria-label="搜索或输入网址"
                  placeholder={
                    !isHomeCategory && searchMode === 'bookmarks'
                      ? `在「${activeCategory?.name ?? ''}」中搜索书签名称或网址…`
                      : searchMode === 'bookmarks'
                        ? '搜索已收藏书签名称、网址或分组…'
                        : `使用 ${currentEngine.label} 搜索，或直接输入网址…`
                  }
                  value={query}
                  onFocus={() => setSearchFocused(true)}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setSearchFocused(true)
                  }}
                  onKeyDown={handleSearchKeyDown}
                  spellCheck={false}
                />

                <div className="wb-multab__search-switch" role="group" aria-label="搜索范围">
                  <button
                    type="button"
                    className={searchMode === 'web' ? 'is-active' : ''}
                    onClick={() => {
                      setSearchMode('web')
                      searchInputRef.current?.focus()
                    }}
                  >
                    搜网页
                  </button>
                  <button
                    type="button"
                    className={searchMode === 'bookmarks' ? 'is-active' : ''}
                    onClick={() => {
                      setSearchMode('bookmarks')
                      setEngineMenuOpen(false)
                      searchInputRef.current?.focus()
                    }}
                  >
                    {isHomeCategory ? '搜书签' : '搜当前组'}
                  </button>
                </div>

                <button type="submit" className="wb-multab__search-go" aria-label="前往" disabled={!query.trim()}>
                  <ArrowRight size={15} strokeWidth={1.9} />
                </button>
              </form>

              {searchMode === 'web' && engineMenuOpen ? (
                <div
                  className="wb-multab__engine-pop"
                  role="listbox"
                  aria-label="选择搜索引擎"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <div className="wb-multab__search-pop-label">搜索引擎（输入时按 Tab 可快速轮换）</div>
                  <div className="wb-multab__engine-grid">
                    {SEARCH_ENGINE_OPTIONS.map((engine) => {
                      const badge = SEARCH_ENGINE_BADGE[engine.id]
                      const selected = engine.id === currentEngine.id
                      return (
                        <button
                          key={engine.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`wb-multab__engine-opt ${selected ? 'is-active' : ''}`}
                          onClick={() => {
                            onChangeSearchEngine(engine.id)
                            setEngineMenuOpen(false)
                          }}
                        >
                          <span
                            className="wb-multab__engine-badge"
                            style={{ backgroundColor: badge.color }}
                          >
                            {badge.glyph}
                          </span>
                          <span className="wb-multab__engine-opt-name">{engine.shortLabel}</span>
                          {selected ? <Check size={12} strokeWidth={2.4} /> : null}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : null}

              {dropdownVisible && !engineMenuOpen ? (
                <div
                  className="wb-multab__search-pop"
                  role="listbox"
                  aria-label={searchMode === 'web' ? '搜索推荐' : '匹配的 Multab 书签'}
                >
                  <div className="wb-multab__search-pop-head">
                    <div className="wb-multab__search-pop-label">
                      {searchMode === 'web'
                        ? query.trim()
                          ? `${currentEngine.shortLabel} 搜索推荐与直达（↑↓ 选择，Enter 前往）`
                          : '最近搜索记录（↑↓ 选择，Enter 搜索）'
                        : '匹配的书签（↑↓ 选择，Enter 直达）'}
                    </div>
                    {searchMode === 'web' &&
                    !query.trim() &&
                    webSuggestions.some((s) => s.kind === 'search-history') ? (
                      <button
                        type="button"
                        className="wb-multab__search-pop-clear"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          void window.browserApi.clearSearchHistory(workspace.id).then(() => {
                            setWebSuggestions((prev) =>
                              prev.filter((item) => item.kind !== 'search-history'),
                            )
                          })
                        }}
                      >
                        清空
                      </button>
                    ) : null}
                  </div>
                  {searchMode === 'web'
                    ? webSuggestions.map((s, idx) => {
                        const selected = idx === activeMatchIdx
                        const badgeText =
                          s.badge ||
                          (s.kind === 'remote-search'
                            ? '热搜推荐'
                            : s.kind === 'search-history'
                              ? '搜索记录'
                              : s.kind === 'search'
                                ? '搜索'
                                : s.kind === 'bookmark'
                                  ? '书签'
                                  : s.kind === 'history'
                                    ? '历史'
                                    : s.kind === 'open-tab'
                                      ? '已打开'
                                      : '前往网址')
                        return (
                          <div
                            key={s.id}
                            role="option"
                            aria-selected={selected}
                            className={`wb-multab__search-item ${
                              selected ? 'wb-multab__search-item--active' : ''
                            }`}
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => setActiveMatchIdx(idx)}
                            onClick={(e) =>
                              handleOpenWebSuggestion(s, e.metaKey || e.ctrlKey)
                            }
                          >
                            <span className="wb-multab__search-suggest-icon" aria-hidden="true">
                              {s.kind === 'url' ? (
                                <Globe size={13} />
                              ) : s.kind === 'bookmark' ? (
                                <Bookmark size={13} />
                              ) : s.kind === 'history' || s.kind === 'search-history' ? (
                                <Clock size={13} />
                              ) : (
                                <Search size={13} />
                              )}
                            </span>
                            <span className="wb-multab__search-item-title">{s.title}</span>
                            {s.subtitle ? (
                              <span className="wb-multab__search-item-host">{s.subtitle}</span>
                            ) : (
                              <span className="wb-multab__search-item-host" />
                            )}
                            <span className="wb-multab__search-item-cat">{badgeText}</span>
                            {s.kind === 'search-history' && s.searchHistoryEntryId ? (
                              <button
                                type="button"
                                className="wb-multab__search-item-remove"
                                title="删除此条搜索记录"
                                aria-label="删除此条搜索记录"
                                onMouseDown={(e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                }}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  const entryId = s.searchHistoryEntryId!
                                  void window.browserApi
                                    .deleteSearchHistoryEntry(workspace.id, entryId)
                                    .then(() => {
                                      setWebSuggestions((prev) =>
                                        prev.filter(
                                          (item) => item.searchHistoryEntryId !== entryId,
                                        ),
                                      )
                                    })
                                }}
                              >
                                <X size={12} />
                              </button>
                            ) : null}
                          </div>
                        )
                      })
                    : matchedBookmarks.map((item, idx) => {
                        const catName = categoryById.get(item.categoryId)?.name
                        const selected = idx === activeMatchIdx
                        return (
                          <button
                            key={item.id}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className={`wb-multab__search-item ${
                              selected ? 'wb-multab__search-item--active' : ''
                            }`}
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => setActiveMatchIdx(idx)}
                            onClick={(e) => {
                              if (e.metaKey || e.ctrlKey) {
                                onOpenInNewTab(item.url)
                                setSearchFocused(false)
                              } else {
                                onNavigate(item.url)
                              }
                            }}
                          >
                            <RecentItemBadge item={item} workspaceId={workspace.id} />
                            <span className="wb-multab__search-item-title">{item.title}</span>
                            <span className="wb-multab__search-item-host">
                              {getDisplayHost(item.url)}
                            </span>
                            {catName ? (
                              <span className="wb-multab__search-item-cat">{catName}</span>
                            ) : null}
                          </button>
                        )
                      })}
                </div>
              ) : null}
            </div>
          </div>

          {!focusMode ? (
            <>
              {/* First-launch compact role onboarding strip (dismissible, non-blocking) */}
              {isHomeCategory &&
              !multabState.roleOnboardingDismissed &&
              (multabState.appliedRolePacks?.length ?? 0) === 0 &&
              rolePacks.length > 0 ? (
                <div className="wb-multab__role-banner" role="region" aria-label="行业场景推荐">
                  <span className="wb-multab__role-banner-label">
                    <Sparkles size={13} /> 按你的工作场景一键扩充推荐导航：
                  </span>
                  <div className="wb-multab__role-banner-pills">
                    {rolePacks
                      .filter((p) => p.id !== 'general')
                      .map((pack) => (
                        <button
                          key={pack.id}
                          type="button"
                          className="wb-multab__role-pill"
                          onClick={() => void onApplyRolePacks([pack.id])}
                          title={pack.subtitle}
                        >
                          <span>+ {pack.badge}</span>
                        </button>
                      ))}
                    <button
                      type="button"
                      className="wb-multab__role-pill wb-multab__role-pill--more"
                      onClick={onOpenRolePacksDialog}
                    >
                      更多选择…
                    </button>
                  </div>
                  <button
                    type="button"
                    className="wb-multab__role-banner-close"
                    aria-label="暂不需要"
                    title="不再提示（随时可从左下角「场景包」打开）"
                    onClick={() => onUpdatePrefs({ roleOnboardingDismissed: true })}
                  >
                    <X size={13} />
                  </button>
                </div>
              ) : null}

              {/* Site Grid (iTab Rounded-Square Icons OR Detailed Cards) */}
              <div
                className={`wb-multab__grid ${
                  viewMode === 'icons' ? 'wb-multab__grid--icons' : 'wb-multab__grid--cards'
                }`}
              >
                {visibleItems.map((item) => (
                  <MultabEntry
                    key={item.id}
                    workspaceId={workspace.id}
                    item={item}
                    viewMode={viewMode}
                    isDragging={draggingId === item.id}
                    onOpenCurrent={(url) => {
                      if (!suppressClickRef.current) onNavigate(url)
                    }}
                    onOpenNewTab={(url) => {
                      if (!suppressClickRef.current) onOpenInNewTab(url)
                    }}
                    onEdit={onEditItem}
                    onDelete={onDeleteItem}
                    onContextMenu={(e, targetItem) => {
                      const otherCatCount = multabState.categories.filter((c) => c.id !== targetItem.categoryId).length
                      setContextMenu({
                        ...clampMenuPos(e.clientX, e.clientY, 240 + otherCatCount * 28),
                        kind: 'item',
                        item: targetItem,
                      })
                    }}
                    onPointerStart={handleCardPointerStart}
                    registerRef={(id, node) => {
                      if (node) cardRefs.current.set(id, node)
                      else cardRefs.current.delete(id)
                    }}
                  />
                ))}

                {viewMode === 'icons' ? (
                  <button
                    type="button"
                    className="wb-multab__tile wb-multab__tile--add"
                    onClick={() => onOpenAddItem(activeCategory?.id ?? selectedCategoryId)}
                  >
                    <span className="wb-multab__tile-box wb-multab__tile-box--add">
                      <Plus size={20} strokeWidth={1.7} />
                    </span>
                    <span className="wb-multab__tile-title">添加网址</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="wb-multab__card wb-multab__card--add"
                    onClick={() => onOpenAddItem(activeCategory?.id ?? selectedCategoryId)}
                  >
                    <span className="wb-multab__card-add-icon">
                      <Plus size={16} strokeWidth={1.8} />
                    </span>
                    <span className="wb-multab__card-meta">
                      <span className="wb-multab__card-title">添加网址</span>
                      <span className="wb-multab__card-host">保存到当前标签</span>
                    </span>
                  </button>
                )}
              </div>

              {/* Home Bento Widgets Row (User-Resizable) */}
              {isHomeCategory && !widgetsHidden ? (
                <div className="wb-multab__widgets" data-multab-widgets="true" ref={widgetsGridRef}>
                  {(() => {
                    const groupsLayout = getWidgetLayout('groups')
                    const recentLayout = getWidgetLayout('recent')
                    const notesLayout = getWidgetLayout('notes')
                    const targetAddColId =
                      activeHomeTodoColId !== 'all'
                        ? activeHomeTodoColId
                        : (effectiveTodoColumns[0]?.id ?? 'col_todo')
                    return (
                      <>
                        {/* Widget 1: Client / Group Quick Switch */}
                        <section
                          data-multab-widget-id="groups"
                          data-col-span={groupsLayout.colSpan}
                          className={`wb-multab__widget wb-multab__widget--span-${groupsLayout.colSpan} ${
                            resizingWidget?.id === 'groups' ? 'wb-multab__widget--resizing' : ''
                          }`}
                          style={groupsLayout.heightPx ? { height: `${groupsLayout.heightPx}px` } : undefined}
                        >
                          <div className="wb-multab__widget-head">
                            <span className="wb-multab__widget-title">
                              <BriefcaseBusiness size={14} /> 常用分组
                            </span>
                            <div className="wb-multab__widget-head-right">
                              <button
                                type="button"
                                className="wb-multab__widget-size-btn"
                                title={`切换卡片宽度（当前 ${groupsLayout.colSpan}/3 栏），或拖拽右下角自由缩放`}
                                onClick={() =>
                                  updateWidgetLayout('groups', {
                                    ...groupsLayout,
                                    colSpan: cycleWidgetColSpan(groupsLayout.colSpan),
                                  })
                                }
                              >
                                <Columns3 size={11} />
                                <span>{groupsLayout.colSpan}栏</span>
                              </button>
                              <button
                                type="button"
                                className="wb-multab__widget-btn"
                                title="新建分组"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={() => {
                                  setNewGroupName('')
                                  setRenamingCatId(null)
                                  setNewGroupPopOpen(true)
                                }}
                              >
                                <Plus size={13} />
                              </button>
                            </div>
                          </div>
                          <div className="wb-multab__widget-groups">
                            {orderedCategories.filter((c) => c.id !== HOME_CATEGORY_ID).length === 0 ? (
                              <div className="wb-multab__todo-empty">暂无自定义分组，点右上角 + 创建</div>
                            ) : (
                              orderedCategories
                                .filter((c) => c.id !== HOME_CATEGORY_ID)
                                .map((cat) => (
                                  <button
                                    key={cat.id}
                                    type="button"
                                    className="wb-multab__mini-group"
                                    data-multab-widget-group={cat.id}
                                    onClick={() => {
                                      setTodoBoardOpen(false)
                                      setSelectedCategoryId(cat.id)
                                    }}
                                  >
                                    <div className="wb-multab__mini-group-top">
                                      <MultabCategoryIcon name={cat.icon} size={15} />
                                      <ChevronRight size={13} />
                                    </div>
                                    <div>
                                      <div className="wb-multab__mini-group-name">{cat.name}</div>
                                      <div className="wb-multab__mini-group-count">
                                        {categoryCounts.get(cat.id) ?? 0} 个书签
                                      </div>
                                    </div>
                                  </button>
                                ))
                            )}
                          </div>
                          {resizingWidget?.id === 'groups' ? (
                            <span className="wb-multab__widget-size-pill">
                              {groupsLayout.colSpan} 栏 · {groupsLayout.heightPx}px
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className="wb-multab__widget-resize-handle"
                            aria-label="调整常用分组卡片大小（双击重置）"
                            title="拖拽调整卡片宽高（双击恢复默认）"
                            onPointerDown={(e) => startWidgetResize(e, 'groups')}
                            onDoubleClick={() => updateWidgetLayout('groups', null)}
                          />
                        </section>

                        {/* Widget 2: Recent Bookmarks */}
                        <section
                          data-multab-widget-id="recent"
                          data-col-span={recentLayout.colSpan}
                          className={`wb-multab__widget wb-multab__widget--span-${recentLayout.colSpan} ${
                            resizingWidget?.id === 'recent' ? 'wb-multab__widget--resizing' : ''
                          }`}
                          style={recentLayout.heightPx ? { height: `${recentLayout.heightPx}px` } : undefined}
                        >
                          <div className="wb-multab__widget-head">
                            <span className="wb-multab__widget-title">
                              <Clock size={14} /> 最近收藏
                            </span>
                            <div className="wb-multab__widget-head-right">
                              <button
                                type="button"
                                className="wb-multab__widget-size-btn"
                                title={`切换卡片宽度（当前 ${recentLayout.colSpan}/3 栏），或拖拽右下角自由缩放`}
                                onClick={() =>
                                  updateWidgetLayout('recent', {
                                    ...recentLayout,
                                    colSpan: cycleWidgetColSpan(recentLayout.colSpan),
                                  })
                                }
                              >
                                <Columns3 size={11} />
                                <span>{recentLayout.colSpan}栏</span>
                              </button>
                              <button
                                type="button"
                                className="wb-multab__widget-btn"
                                title="打开书签库"
                                onClick={() => setLibraryOpen(true)}
                              >
                                <ArrowUpRight size={13} />
                              </button>
                            </div>
                          </div>
                          <div className="wb-multab__recent-list">
                            {recentItems.length === 0 ? (
                              <div className="wb-multab__todo-empty">暂无收藏，点击「添加网址」开始整理</div>
                            ) : (
                              recentItems.map((item) => (
                                <button
                                  key={item.id}
                                  type="button"
                                  className="wb-multab__recent-row"
                                  onClick={() => onNavigate(item.url)}
                                >
                                  <RecentItemBadge item={item} workspaceId={workspace.id} />
                                  <span className="wb-multab__recent-title">{item.title}</span>
                                  <span className="wb-multab__recent-host">{getDisplayHost(item.url)}</span>
                                </button>
                              ))
                            )}
                          </div>
                          {resizingWidget?.id === 'recent' ? (
                            <span className="wb-multab__widget-size-pill">
                              {recentLayout.colSpan} 栏 · {recentLayout.heightPx}px
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className="wb-multab__widget-resize-handle"
                            aria-label="调整最近收藏卡片大小（双击重置）"
                            title="拖拽调整卡片宽高（双击恢复默认）"
                            onPointerDown={(e) => startWidgetResize(e, 'recent')}
                            onDoubleClick={() => updateWidgetLayout('recent', null)}
                          />
                        </section>

                        {/* Widget 3: Quick Note + Synced Multi-Column Todo Checklist */}
                        {todoModuleEnabled && showHomeTodoWidget ? (
                        <section
                          data-multab-widget-id="notes"
                          data-col-span={notesLayout.colSpan}
                          className={`wb-multab__widget wb-multab__widget--span-${notesLayout.colSpan} ${
                            resizingWidget?.id === 'notes' ? 'wb-multab__widget--resizing' : ''
                          }`}
                          style={notesLayout.heightPx ? { height: `${notesLayout.heightPx}px` } : undefined}
                        >
                          <div className="wb-multab__widget-head">
                            <span className="wb-multab__widget-title">
                              <NotebookPen size={14} /> 速记
                              {notesMode === 'todo' && homeTodoEntries.length > 0 ? (
                                <span className="wb-multab__todo-counter">
                                  {doneTodoCount}/{homeTodoEntries.length}
                                </span>
                              ) : null}
                            </span>
                            <div className="wb-multab__widget-head-right">
                              {notesMode === 'todo' && doneTodoCount > 0 ? (
                                <button
                                  type="button"
                                  className="wb-multab__todo-clear"
                                  title="清理已完成待办"
                                  onClick={() =>
                                    commitTodoColumns(
                                      activeHomeTodoColId === 'all'
                                        ? clearAllCompletedTodoCards(effectiveTodoColumns)
                                        : clearCompletedInTodoColumn(effectiveTodoColumns, activeHomeTodoColId),
                                    )
                                  }
                                >
                                  清已完成
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="wb-multab__widget-size-btn"
                                title={`切换卡片宽度（当前 ${notesLayout.colSpan}/3 栏），或拖拽右下角自由缩放`}
                                onClick={() =>
                                  updateWidgetLayout('notes', {
                                    ...notesLayout,
                                    colSpan: cycleWidgetColSpan(notesLayout.colSpan),
                                  })
                                }
                              >
                                <Columns3 size={11} />
                                <span>{notesLayout.colSpan}栏</span>
                              </button>
                              <button
                                type="button"
                                className="wb-multab__widget-btn"
                                data-multab-open-todo-board="true"
                                title="在多栏待办看板中展开编辑"
                                onClick={() => {
                                  flushPendingNotes()
                                  setTodoBoardOpen(true)
                                }}
                              >
                                <ArrowUpRight size={13} />
                              </button>
                              <div className="wb-multab__notes-tabs" role="group" aria-label="速记格式">
                                <button
                                  type="button"
                                  className={notesMode === 'todo' ? 'is-active' : ''}
                                  onClick={() => {
                                    flushPendingNotes()
                                    setNotesMode('todo')
                                  }}
                                >
                                  待办
                                </button>
                                <button
                                  type="button"
                                  className={notesMode === 'text' ? 'is-active' : ''}
                                  onClick={() => setNotesMode('text')}
                                >
                                  文本
                                </button>
                              </div>
                            </div>
                          </div>

                          {notesMode === 'todo' ? (
                            <div className="wb-multab__todo-wrap">
                              <div className="wb-multab__todo-col-pills" role="tablist" aria-label="按待办栏筛选">
                                <button
                                  type="button"
                                  className={activeHomeTodoColId === 'all' ? 'is-active' : ''}
                                  onClick={() => setHomeTodoColId('all')}
                                >
                                  全部
                                </button>
                                {effectiveTodoColumns.map((col) => (
                                  <button
                                    key={col.id}
                                    type="button"
                                    className={activeHomeTodoColId === col.id ? 'is-active' : ''}
                                    onClick={() => setHomeTodoColId(col.id)}
                                  >
                                    <span
                                      className="wb-multab__todo-col-dot"
                                      style={{ backgroundColor: col.color ?? TODO_COLUMN_COLORS[0] }}
                                    />
                                    <span>{col.title}</span>
                                  </button>
                                ))}
                              </div>

                              <form
                                className="wb-multab__todo-add"
                                onSubmit={(e) => {
                                  e.preventDefault()
                                  const clean = todoInput.trim()
                                  if (!clean) return
                                  commitTodoColumns(
                                    addCardToTodoColumn(effectiveTodoColumns, targetAddColId, clean),
                                  )
                                  setTodoInput('')
                                }}
                              >
                                <input
                                  value={todoInput}
                                  onChange={(e) => setTodoInput(e.target.value)}
                                  placeholder={
                                    activeHomeTodoColId === 'all'
                                      ? `添加到「${effectiveTodoColumns[0]?.title ?? '待处理'}」，回车保存…`
                                      : '添加待办，按回车保存…'
                                  }
                                  aria-label="添加待办"
                                />
                                <button type="submit" disabled={!todoInput.trim()} title="添加">
                                  <Plus size={13} />
                                </button>
                              </form>
                              <div className="wb-multab__todo-list">
                                {homeTodoEntries.length === 0 ? (
                                  <div className="wb-multab__todo-empty">
                                    暂无待办，可在此快速记录或点击右上角展开「待办看板」
                                  </div>
                                ) : (
                                  homeTodoEntries.map(({ colId, colTitle, colColor, card }) => (
                                    <div
                                      key={`${colId}-${card.id}`}
                                      className={`wb-multab__todo-item ${card.done ? 'is-done' : ''}`}
                                    >
                                      <button
                                        type="button"
                                        role="checkbox"
                                        aria-checked={card.done}
                                        className={`wb-multab__todo-box ${card.done ? 'is-checked' : ''}`}
                                        onClick={() =>
                                          commitTodoColumns(toggleTodoCard(effectiveTodoColumns, colId, card.id))
                                        }
                                        aria-label={card.done ? `标记未完成：${card.text}` : `标记已完成：${card.text}`}
                                      >
                                        {card.done ? <Check size={11} strokeWidth={2.8} /> : null}
                                      </button>
                                      <span
                                        className="wb-multab__todo-text"
                                        onClick={() =>
                                          commitTodoColumns(toggleTodoCard(effectiveTodoColumns, colId, card.id))
                                        }
                                      >
                                        {card.text}
                                      </span>
                                      {activeHomeTodoColId === 'all' ? (
                                        <span className="wb-multab__todo-col-tag" title={`所属栏：${colTitle}`}>
                                          <i style={{ backgroundColor: colColor ?? TODO_COLUMN_COLORS[0] }} />
                                          {colTitle}
                                        </span>
                                      ) : null}
                                      <button
                                        type="button"
                                        className="wb-multab__todo-del"
                                        title="删除待办"
                                        aria-label={`删除 ${card.text}`}
                                        onClick={() =>
                                          commitTodoColumns(deleteTodoCard(effectiveTodoColumns, colId, card.id))
                                        }
                                      >
                                        <X size={12} />
                                      </button>
                                    </div>
                                  ))
                                )}
                              </div>
                            </div>
                          ) : (
                            <textarea
                              className="wb-multab__notes"
                              aria-label="Multab 速记"
                              placeholder="自由备忘文本记录…"
                              value={notesDraft}
                              onChange={(e) => handleNotesChange(e.target.value)}
                              onBlur={() => commitNotes(notesDraft)}
                            />
                          )}
                          {resizingWidget?.id === 'notes' ? (
                            <span className="wb-multab__widget-size-pill">
                              {notesLayout.colSpan} 栏 · {notesLayout.heightPx}px
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className="wb-multab__widget-resize-handle"
                            aria-label="调整速记待办卡片大小（双击重置）"
                            title="拖拽调整卡片宽高（双击恢复默认）"
                            onPointerDown={(e) => startWidgetResize(e, 'notes')}
                            onDoubleClick={() => updateWidgetLayout('notes', null)}
                          />
                        </section>
                        ) : null}
                      </>
                    )
                  })()}
                </div>
              ) : null}
            </>
          ) : null}
          </>
          )}
        </div>
      </div>

      {/* Anchored Rename Group Popover (triggered via left-rail context menu) */}
      {renamingCatId ? (
        <div
          className="wb-multab__new-group-pop wb-multab__rename-pop"
          role="dialog"
          aria-label="重命名分组"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="wb-multab__pop-head">
            <span>
              <Pencil size={15} /> 重命名分组
            </span>
            <button
              type="button"
              className="wb-multab__pop-close"
              aria-label="关闭重命名分组"
              onClick={() => setRenamingCatId(null)}
            >
              <X size={14} />
            </button>
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              const targetCat = categoryById.get(renamingCatId)
              if (!targetCat || !renameCatName.trim()) return
              await onSaveCategory({
                id: targetCat.id,
                name: renameCatName.trim(),
                icon: targetCat.icon,
              })
              setRenamingCatId(null)
              showToast(`已重命名为「${renameCatName.trim()}」`)
            }}
          >
            <label className="wb-multab__pop-field">
              <span>新名称</span>
              <input
                autoFocus
                value={renameCatName}
                onChange={(e) => setRenameCatName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setRenamingCatId(null)
                  }
                }}
              />
            </label>
            <div className="wb-multab__pop-actions">
              <button
                type="button"
                className="wb-multab__pop-cancel"
                onClick={() => setRenamingCatId(null)}
              >
                取消
              </button>
              <button
                type="submit"
                className="wb-multab__pop-submit"
                disabled={!renameCatName.trim()}
              >
                保存名称
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Screen 3: Anchored New Group Popover */}
      {newGroupPopOpen ? (
        <div
          className="wb-multab__new-group-pop"
          role="dialog"
          aria-label="新建分组"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="wb-multab__pop-head">
            <span>
              <FolderPlus size={15} /> 新建分组
            </span>
            <button
              type="button"
              className="wb-multab__pop-close"
              aria-label="关闭新建分组"
              onClick={() => setNewGroupPopOpen(false)}
            >
              <X size={14} />
            </button>
          </div>
          <form onSubmit={(e) => void handleCreateGroupSubmit(e)}>
            <label className="wb-multab__pop-field">
              <span>分组名称</span>
              <input
                autoFocus
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="例如：北岸品牌 / 客户工作台"
              />
            </label>
            <div className="wb-multab__pop-field">
              <span>图标选择</span>
              <div className="wb-multab__icon-picker">
                {multabCategoryPickerIcons.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    title={label}
                    aria-label={`图标 ${label}`}
                    className={newGroupIcon === id ? 'is-selected' : ''}
                    onClick={() => setNewGroupIcon(id)}
                  >
                    <Icon size={16} strokeWidth={1.75} />
                  </button>
                ))}
              </div>
            </div>
            <div className="wb-multab__pop-actions">
              <button type="button" className="wb-multab__pop-cancel" onClick={() => setNewGroupPopOpen(false)}>
                取消
              </button>
              <button type="submit" className="wb-multab__pop-submit" disabled={!newGroupName.trim()}>
                创建分组
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Bookmark Library Modal */}
      {libraryOpen ? (
        <div
          className="wb-multab__library-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setLibraryOpen(false)
          }}
        >
          <div className="wb-multab__library-sheet" role="dialog" aria-label="书签库">
            <div className="wb-multab__pop-head">
              <span>
                <Bookmark size={15} /> 书签库 · 共 {multabState.items.length} 项
              </span>
              <button
                type="button"
                className="wb-multab__pop-close"
                aria-label="关闭书签库"
                onClick={() => setLibraryOpen(false)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="wb-multab__library-tools">
              <input
                autoFocus
                value={libraryFilter}
                onChange={(e) => setLibraryFilter(e.target.value)}
                placeholder="筛选书签名称、网址或分组…"
              />
              <button
                type="button"
                className="wb-multab__pop-submit"
                onClick={() => {
                  setLibraryOpen(false)
                  onOpenAddItem(activeCategory?.id ?? selectedCategoryId)
                }}
              >
                + 添加网址
              </button>
            </div>
            <div className="wb-multab__library-grid">
              {libraryItems.length === 0 ? (
                <div className="wb-multab__todo-empty">
                  {libraryFilter.trim()
                    ? '没有匹配的书签，试试其他关键词'
                    : '书签库还是空的，点击上方「+ 添加网址」开始收藏'}
                </div>
              ) : (
                libraryItems.map((item) => {
                  const catName = categoryById.get(item.categoryId)?.name ?? ''
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      className="wb-multab__library-row"
                      onClick={() => onNavigate(item.url)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          onNavigate(item.url)
                        }
                      }}
                    >
                      <RecentItemBadge item={item} workspaceId={workspace.id} />
                      <div className="wb-multab__library-meta">
                        <div>{item.title}</div>
                        <span>
                          {catName} · {getDisplayHost(item.url)}
                        </span>
                      </div>
                      <button
                        type="button"
                        title="编辑"
                        aria-label={`编辑 ${item.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setLibraryOpen(false)
                          onEditItem(item)
                        }}
                      >
                        <Pencil size={13} />
                      </button>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Custom In-Page Right-Click Context Menu */}
      {contextMenu ? (
        <div
          className="wb-multab__ctx-menu"
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {contextMenu.kind === 'item' ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetUrl = contextMenu.item.url
                  setContextMenu(null)
                  onNavigate(targetUrl)
                }}
              >
                <ArrowRight size={13} /> 当前标签页打开
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetUrl = contextMenu.item.url
                  setContextMenu(null)
                  onOpenInNewTab(targetUrl)
                }}
              >
                <ExternalLink size={13} /> 新标签页打开
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void navigator.clipboard?.writeText(contextMenu.item.url)
                  setContextMenu(null)
                  showToast('已复制网址')
                }}
              >
                <Copy size={13} /> 复制网址
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = contextMenu.item
                  setContextMenu(null)
                  onEditItem(target)
                }}
              >
                <Pencil size={13} /> 编辑书签…
              </button>

              {multabState.categories.some((c) => c.id !== contextMenu.item.categoryId) ? (
                <>
                  <div className="wb-multab__ctx-sep" />
                  <div className="wb-multab__ctx-heading">移动到分组</div>
                  {multabState.categories
                    .filter((c) => c.id !== contextMenu.item.categoryId)
                    .map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const targetItem = contextMenu.item
                          setContextMenu(null)
                          void onMoveItemToCategory(targetItem, cat.id).then(() => {
                            showToast(`已移动到「${cat.name}」`)
                          })
                        }}
                      >
                        <MultabCategoryIcon name={cat.icon} size={13} />
                        <span>{cat.name}</span>
                      </button>
                    ))}
                </>
              ) : null}

              <div className="wb-multab__ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="wb-multab__ctx-danger"
                onClick={() => {
                  const targetId = contextMenu.item.id
                  setContextMenu(null)
                  onDeleteItem(targetId)
                }}
              >
                <Trash2 size={13} /> 移除收藏
              </button>
            </>
          ) : null}

          {contextMenu.kind === 'category' ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const catId = contextMenu.category.id
                  setContextMenu(null)
                  onOpenAddItem(catId)
                }}
              >
                <Plus size={13} /> 在此分组添加网址
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const cat = contextMenu.category
                  setContextMenu(null)
                  setSelectedCategoryId(cat.id)
                  setNewGroupPopOpen(false)
                  setRenamingCatId(cat.id)
                  setRenameCatName(cat.name)
                }}
              >
                <Pencil size={13} /> 重命名分组
              </button>
              {contextMenu.category.id !== HOME_CATEGORY_ID && multabState.categories.length > 1 ? (
                <button
                  type="button"
                  role="menuitem"
                  className="wb-multab__ctx-danger"
                  onClick={() => {
                    const catId = contextMenu.category.id
                    setContextMenu(null)
                    void onDeleteCategory(catId)
                  }}
                >
                  <Trash2 size={13} /> 删除分组
                </button>
              ) : null}
            </>
          ) : null}

          {contextMenu.kind === 'canvas' ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null)
                  onOpenAddItem(activeCategory?.id ?? selectedCategoryId)
                }}
              >
                <Plus size={13} /> 添加网址…
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null)
                  setNewGroupName('')
                  setRenamingCatId(null)
                  setNewGroupPopOpen(true)
                }}
              >
                <FolderPlus size={13} /> 新建分组
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null)
                  onChangeViewMode(viewMode === 'icons' ? 'cards' : 'icons')
                }}
              >
                {viewMode === 'icons' ? <List size={13} /> : <LayoutGrid size={13} />}
                <span>{viewMode === 'icons' ? '切换为详细卡片视图' : '切换为图标网格视图'}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null)
                  onOpenWallpaperDialog()
                }}
              >
                <Image size={13} />
                <span>更换壁纸 / 自动轮播…</span>
              </button>
              <div className="wb-multab__ctx-sep" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null)
                  onOpenSyncDialog()
                }}
              >
                <RefreshCw size={13} /> 加密同步 / 导入
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {wallpaperEnabled && activeWallpaper.credit ? (
        <div className="wb-start__credit" title={activeWallpaper.credit}>
          {activeWallpaper.name}
        </div>
      ) : null}

      {toast ? <div className="wb-multab__toast">{toast}</div> : null}
    </section>
  )
})
