import { randomUUID } from 'node:crypto'
import {
  createServiceToken,
  DEFAULT_SEARCH_ENGINE_ID,
  HOME_CATEGORY_ID,
  isValidSearchEngineId,
  type ApplyCustomPackResult,
  type ApplyMultabRolePacksResult,
  type CustomPackCategorySpec,
  type CustomPackItemSpec,
  type CustomPackManifest,
  type ExportCustomPackInput,
  type IKernelContext,
  type IKernelModule,
  type IStorageRepository,
  type MultabCategory,
  type MultabImportResult,
  type MultabItem,
  type MultabPackSubscription,
  type MultabPrefsPatch,
  type MultabRolePackId,
  type MultabRolePackInfo,
  type MultabSearchEngineId,
  type MultabSiteMetadata,
  type MultabState,
  type MultabSyncPullResult,
  type MultabSyncPushResult,
  type MultabTodoCard,
  type MultabTodoColumn,
  type MultabVaultSyncResult,
  type MultabViewMode,
  type MultabWallpaperAutoRotate,
  type MultabWidgetColSpan,
  type MultabWidgetId,
  type MultabWidgetLayout,
  type MultabWidgetLayouts,
  type SaveMultabCategoryInput,
  type SaveMultabItemInput,
} from '@wb/contracts'
import {
  decryptPairingPayload,
  decryptVaultPayload,
  deriveSyncSlotId,
  encryptPairingPayload,
  encryptVaultPayload,
  formatPairingToken,
  generatePairingCode,
  generateVaultCredentials,
  deriveVaultAuthToken,
  parsePairingToken,
} from './multab-crypto.js'
import { parseChromeBookmarksHtml } from './multab-import.js'
import { fetchSiteMetadata, normalizeHttpUrl } from './multab-metadata.js'
import {
  createDefaultMultabSeed,
  getRolePackDefinition,
  getRolePackInfos,
  normalizeUrlForDedup,
} from './role-packs.js'

export const MultabServiceToken = createServiceToken<MultabService>('MultabService')

export const DEFAULT_SYNC_ENDPOINTS = [
  'https://sync.tianao1128.top',
  'https://sync.tianao1128.xyz',
] as const

const VALID_VIEW_MODES = new Set<MultabViewMode>(['icons', 'cards'])
const VALID_WALLPAPER_ROTATE = new Set<MultabWallpaperAutoRotate>(['off', 'newtab', 'hourly', 'daily'])
const SYNC_TTL_SECONDS = 300
const AUTO_SYNC_DEBOUNCE_MS = 2_500
const AUTO_SYNC_POLL_MS = 60_000

const STARTER_ICON_URLS: Record<string, string> = {
  item_hotel_douyin: 'https://life.douyin.com/favicon.ico',
  item_hotel_meituan: 'https://eb.meituan.com/favicon.ico',
  item_hotel_fliggy: 'https://ebooking.fliggy.com/favicon.ico',
  item_hotel_ctrip: 'https://ebooking.ctrip.com/favicon.ico',
  item_bing: 'https://www.bing.com/favicon.ico',
  item_bili: 'https://www.bilibili.com/favicon.ico',
  item_zhihu: 'https://static.zhihu.com/heifetz/favicon.ico',
  item_x: 'https://abs.twimg.com/favicons/twitter.3.ico',
  item_feishu: 'https://www.feishu.cn/favicon.ico',
  item_notion: 'https://www.notion.so/images/favicon.ico',
  item_gmail: 'https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico',
  item_github: 'https://github.githubassets.com/favicons/favicon.png',
  item_cf: 'https://dash.cloudflare.com/favicon.ico',
  item_juejin: 'https://lf-web-assets.juejin.cn/obj/juejin-web/xitu_juejin_web/static/favicons/favicon-32x32.png',
  item_deepseek: 'https://cdn.deepseek.com/chat/icon.png',
  item_chatgpt: 'https://openai.com/favicon.ico',
  item_claude: 'https://claude.ai/favicon.ico',
  item_ai_info: 'https://www.tianao1128.top/favicon.ico',
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const MAX_SMALL_JSON_BYTES = 16 * 1024
const MAX_PAIRING_JSON_BYTES = 768 * 1024
const MAX_VAULT_JSON_BYTES = 1_572_864 // 1.5 MiB
const MAX_CUSTOM_PACK_JSON_BYTES = 1_048_576 // 1 MiB
const MAX_PACK_CATEGORIES = 40
const MAX_PACK_ITEMS_PER_CAT = 200
const MAX_PACK_TOTAL_ITEMS = 1_500
const MAX_PACK_SUBSCRIPTIONS = 20

export function normalizePackSubscriptionUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('请输入场景包订阅链接')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('场景包链接格式无效，请输入完整的 http:// 或 https:// 地址')
  }
  const proto = parsed.protocol.toLowerCase()
  if (proto !== 'http:' && proto !== 'https:') {
    throw new Error('场景包订阅链接仅支持 http:// 或 https:// 协议')
  }
  if (parsed.username || parsed.password) {
    throw new Error('场景包订阅链接不能包含明文账号或密码')
  }
  return parsed.toString()
}

export function parseCustomPackManifest(rawText: string): CustomPackManifest {
  if (Buffer.byteLength(rawText, 'utf8') > MAX_CUSTOM_PACK_JSON_BYTES) {
    throw new Error('场景包 JSON 体积超过 1 MB 上限')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    throw new Error('场景包 JSON 格式无效，请检查语法')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('场景包内容必须是有效的 JSON 对象')
  }
  const obj = parsed as Record<string, unknown>
  if (obj.format !== undefined && obj.format !== 'mulspace-pack') {
    throw new Error('不是受支持的 Mulspace 场景包格式')
  }
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) {
    throw new Error('不支持的场景包版本')
  }
  if (!Array.isArray(obj.categories) || obj.categories.length === 0) {
    throw new Error('场景包缺少 categories 分组列表')
  }

  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 60) : '自定义场景包'
  const subtitle =
    typeof obj.subtitle === 'string' && obj.subtitle.trim() ? obj.subtitle.trim().slice(0, 160) : undefined
  const author =
    typeof obj.author === 'string' && obj.author.trim() ? obj.author.trim().slice(0, 60) : undefined
  const version =
    typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim().slice(0, 32) : undefined
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : undefined

  const categories: CustomPackCategorySpec[] = []
  let totalItems = 0

  for (const rawCat of obj.categories.slice(0, MAX_PACK_CATEGORIES)) {
    if (!rawCat || typeof rawCat !== 'object' || Array.isArray(rawCat)) continue
    const catRec = rawCat as Record<string, unknown>
    const catName = typeof catRec.name === 'string' ? catRec.name.trim().slice(0, 60) : ''
    if (!catName || !Array.isArray(catRec.items)) continue
    const icon =
      typeof catRec.icon === 'string' && catRec.icon.trim()
        ? catRec.icon.trim().slice(0, 32)
        : 'folder'

    const items: CustomPackItemSpec[] = []
    for (const rawItem of catRec.items.slice(0, MAX_PACK_ITEMS_PER_CAT)) {
      if (totalItems >= MAX_PACK_TOTAL_ITEMS) break
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue
      const itemRec = rawItem as Record<string, unknown>
      if (typeof itemRec.url !== 'string') continue
      let cleanUrl: string
      try {
        cleanUrl = normalizeHttpUrl(itemRec.url)
      } catch {
        continue
      }
      const title =
        typeof itemRec.title === 'string' && itemRec.title.trim()
          ? itemRec.title.trim().slice(0, 120)
          : cleanUrl
      const iconUrl = sanitizeMultabIconUrl(itemRec.iconUrl)
      const iconBg =
        typeof itemRec.iconBg === 'string' && SAFE_HEX_COLOR_RE.test(itemRec.iconBg)
          ? itemRec.iconBg
          : undefined
      items.push({
        title,
        url: cleanUrl,
        ...(iconUrl ? { iconUrl } : {}),
        ...(iconBg ? { iconBg } : {}),
      })
      totalItems++
    }
    if (items.length > 0) {
      categories.push({ name: catName, icon, items })
    }
    if (totalItems >= MAX_PACK_TOTAL_ITEMS) break
  }

  if (categories.length === 0 || totalItems === 0) {
    throw new Error('场景包中没有包含有效的 http/https 网址条目')
  }

  return {
    format: 'mulspace-pack',
    schemaVersion: 1,
    name,
    ...(subtitle ? { subtitle } : {}),
    ...(author ? { author } : {}),
    ...(version ? { version } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    categories,
  }
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const headerLen = Number(res.headers.get('content-length') || '0')
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    try {
      await res.body?.cancel()
    } catch {
      // ignore
    }
    throw new Error(`场景包响应体积超出 ${maxBytes} 字节安全上限`)
  }
  if (!res.body) {
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`场景包响应体积超出 ${maxBytes} 字节安全上限`)
    }
    return text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value || value.byteLength === 0) continue
    totalBytes += value.byteLength
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error(`场景包响应体积超出 ${maxBytes} 字节安全上限`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')
}

export function normalizeRelayUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) {
    throw new Error('请先配置同步中转服务地址')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('同步服务地址格式无效，请输入完整的 https:// 链接')
  }
  const proto = parsed.protocol.toLowerCase()
  const host = parsed.hostname.toLowerCase()
  if (proto === 'https:') {
    return parsed.toString().replace(/\/+$/, '')
  }
  if (proto === 'http:' && LOOPBACK_HOSTS.has(host)) {
    return parsed.toString().replace(/\/+$/, '')
  }
  throw new Error('同步服务仅允许 https:// 协议（仅本机回环地址可使用 http://）')
}

export async function readBoundedJson<T = unknown>(res: Response, maxBytes: number): Promise<T> {
  const headerLen = Number(res.headers.get('content-length') || '0')
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    try {
      await res.body?.cancel()
    } catch {
      // ignore
    }
    throw new Error(`同步响应体积超出 ${maxBytes} 字节安全上限`)
  }

  let rawText: string
  if (!res.body) {
    rawText = await res.text()
    if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
      throw new Error(`同步响应体积超出 ${maxBytes} 字节安全上限`)
    }
  } else {
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`同步响应体积超出 ${maxBytes} 字节安全上限`)
      }
      chunks.push(value)
    }
    rawText = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')
  }

  return JSON.parse(rawText || 'null') as T
}

const VALID_ROLE_PACK_IDS = new Set<MultabRolePackId>(['general', 'trade', 'hotel', 'qa', 'product'])
const VALID_WIDGET_IDS = new Set<MultabWidgetId>(['groups', 'recent', 'notes'])
const SAFE_TODO_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/
const SAFE_HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/
const CURRENT_BING_DEFAULT_VERSION = 1

function sanitizeWidgetLayouts(raw: unknown): MultabWidgetLayouts | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: MultabWidgetLayouts = {}
  let count = 0
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!VALID_WIDGET_IDS.has(key as MultabWidgetId)) continue
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue
    const rec = val as Record<string, unknown>
    const entry: MultabWidgetLayout = {}
    if (rec.colSpan === 1 || rec.colSpan === 2 || rec.colSpan === 3) {
      entry.colSpan = rec.colSpan as MultabWidgetColSpan
    }
    if (typeof rec.heightPx === 'number' && Number.isFinite(rec.heightPx)) {
      entry.heightPx = Math.max(160, Math.min(720, Math.round(rec.heightPx)))
    }
    if (entry.colSpan !== undefined || entry.heightPx !== undefined) {
      out[key as MultabWidgetId] = entry
      count++
    }
  }
  return count > 0 ? out : {}
}

function sanitizeTodoColumns(raw: unknown): MultabTodoColumn[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const cols: MultabTodoColumn[] = []
  const now = Date.now()
  for (const colRaw of raw.slice(0, 24)) {
    if (!colRaw || typeof colRaw !== 'object' || Array.isArray(colRaw)) continue
    const colObj = colRaw as Record<string, unknown>
    const id = typeof colObj.id === 'string' && SAFE_TODO_ID_RE.test(colObj.id) ? colObj.id : undefined
    const title = typeof colObj.title === 'string' ? colObj.title.trim().slice(0, 60) : ''
    if (!id || !title) continue
    const items: MultabTodoCard[] = []
    if (Array.isArray(colObj.items)) {
      for (const itemRaw of colObj.items.slice(0, 300)) {
        if (!itemRaw || typeof itemRaw !== 'object' || Array.isArray(itemRaw)) continue
        const itemObj = itemRaw as Record<string, unknown>
        const cardId =
          typeof itemObj.id === 'string' && SAFE_TODO_ID_RE.test(itemObj.id) ? itemObj.id : undefined
        const text = typeof itemObj.text === 'string' ? itemObj.text.trim().slice(0, 500) : ''
        if (!cardId || !text) continue
        items.push({
          id: cardId,
          text,
          done: Boolean(itemObj.done),
          createdAt:
            typeof itemObj.createdAt === 'number' && Number.isFinite(itemObj.createdAt)
              ? itemObj.createdAt
              : now,
          updatedAt:
            typeof itemObj.updatedAt === 'number' && Number.isFinite(itemObj.updatedAt)
              ? itemObj.updatedAt
              : now,
        })
      }
    }
    const color =
      typeof colObj.color === 'string' && SAFE_HEX_COLOR_RE.test(colObj.color) ? colObj.color : undefined
    cols.push({
      id,
      title,
      ...(color ? { color } : {}),
      items,
      createdAt:
        typeof colObj.createdAt === 'number' && Number.isFinite(colObj.createdAt) ? colObj.createdAt : now,
      updatedAt:
        typeof colObj.updatedAt === 'number' && Number.isFinite(colObj.updatedAt) ? colObj.updatedAt : now,
    })
  }
  return cols
}

function sanitizePackSubscriptions(raw: unknown): MultabPackSubscription[] {
  if (!Array.isArray(raw)) return []
  const out: MultabPackSubscription[] = []
  for (const entry of raw.slice(0, MAX_PACK_SUBSCRIPTIONS)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const rec = entry as Record<string, unknown>
    const id = typeof rec.id === 'string' && SAFE_TODO_ID_RE.test(rec.id) ? rec.id : undefined
    const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 60) : ''
    let cleanUrl: string | undefined
    if (typeof rec.url === 'string') {
      try {
        cleanUrl = normalizePackSubscriptionUrl(rec.url)
      } catch {
        cleanUrl = undefined
      }
    }
    if (!id || !name || !cleanUrl) continue
    out.push({
      id,
      name,
      ...(typeof rec.subtitle === 'string' && rec.subtitle.trim()
        ? { subtitle: rec.subtitle.trim().slice(0, 160) }
        : {}),
      ...(typeof rec.author === 'string' && rec.author.trim()
        ? { author: rec.author.trim().slice(0, 60) }
        : {}),
      ...(typeof rec.version === 'string' && rec.version.trim()
        ? { version: rec.version.trim().slice(0, 32) }
        : {}),
      url: cleanUrl,
      categoryCount:
        typeof rec.categoryCount === 'number' && Number.isFinite(rec.categoryCount)
          ? Math.max(0, Math.round(rec.categoryCount))
          : 0,
      itemCount:
        typeof rec.itemCount === 'number' && Number.isFinite(rec.itemCount)
          ? Math.max(0, Math.round(rec.itemCount))
          : 0,
      lastSyncedAt:
        typeof rec.lastSyncedAt === 'number' && Number.isFinite(rec.lastSyncedAt)
          ? rec.lastSyncedAt
          : Date.now(),
      ...(typeof rec.lastError === 'string' && rec.lastError.trim()
        ? { lastError: rec.lastError.trim().slice(0, 300) }
        : {}),
    })
  }
  return out
}

function ensureHomeCategory(
  categories: MultabCategory[],
  items: MultabItem[],
  now = Date.now(),
): boolean {
  const activeHome = categories.find((c) => c.id === HOME_CATEGORY_ID && !c.deletedAt)
  if (activeHome) {
    return false
  }
  const deletedHome = categories.find((c) => c.id === HOME_CATEGORY_ID)
  if (deletedHome) {
    deletedHome.deletedAt = undefined
    deletedHome.name = deletedHome.name || '主页'
    deletedHome.icon = 'home'
    deletedHome.order = 0
    deletedHome.updatedAt = now
    return true
  }

  for (const cat of categories) {
    cat.order += 1
  }
  categories.unshift({
    id: HOME_CATEGORY_ID,
    name: '主页',
    icon: 'home',
    order: 0,
    createdAt: now,
    updatedAt: now,
  })

  const existingHomeItems = items.filter((i) => !i.deletedAt && i.categoryId === HOME_CATEGORY_ID)
  if (existingHomeItems.length === 0) {
    const activeItems = items.filter((i) => !i.deletedAt)
    const pinned = activeItems
      .filter((i) => i.pinned)
      .sort((a, b) => (a.pinnedOrder ?? 999) - (b.pinnedOrder ?? 999) || a.order - b.order)
    const sourceItems = pinned.length > 0 ? pinned : activeItems.slice(0, 8)
    const existingIds = new Set(items.map((i) => i.id))
    sourceItems.forEach((src, idx) => {
      let nextId = `home_${src.id}`
      while (existingIds.has(nextId)) {
        nextId = `home_${randomUUID().slice(0, 8)}`
      }
      existingIds.add(nextId)
      items.push({
        id: nextId,
        categoryId: HOME_CATEGORY_ID,
        title: src.title,
        url: src.url,
        iconUrl: src.iconUrl,
        iconBg: src.iconBg,
        pinned: false,
        order: idx,
        createdAt: now,
        updatedAt: now,
      })
    })
  }
  return true
}

function createInitialMultabState(now = Date.now()): MultabState {
  const { categories, items } = createDefaultMultabSeed(now)

  return {
    schemaVersion: 1,
    searchEngine: DEFAULT_SEARCH_ENGINE_ID,
    viewMode: 'icons',
    widgetsHidden: false,
    wallpaperEnabled: true,
    bingWallpaperEnabled: true,
    bingDefaultVersion: CURRENT_BING_DEFAULT_VERSION,
    wallpaperId: 'bing:0',
    wallpaperAutoRotate: 'daily',
    wallpaperLastRotatedAt: now,
    wallpaperCustomFile: null,
    notes: '',
    widgetLayouts: {},
    appliedRolePacks: [],
    packSubscriptions: [],
    roleOnboardingDismissed: false,
    categories,
    items,
  }
}

export interface MultabServiceOptions {
  fetchFn?: typeof fetch
  syncEndpoints?: string[]
  disableAutoSync?: boolean
}

function sanitizeMultabIconUrl(raw?: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : undefined
    } catch {
      return undefined
    }
  }
  if (
    /^data:image\/(png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,/i.test(trimmed) &&
    trimmed.length <= 131072
  ) {
    return trimmed
  }
  return undefined
}

export class MultabService implements IKernelModule {
  readonly id = 'multab'

  private ctx?: IKernelContext
  private state: MultabState = createInitialMultabState()
  private readonly fetchFn: typeof fetch
  private readonly syncEndpoints: string[]
  private readonly disableAutoSync: boolean
  private dirtyForSync = false
  private syncInFlight: Promise<MultabVaultSyncResult> | null = null
  private syncDebounceTimer: ReturnType<typeof setTimeout> | null = null
  private syncStartupTimer: ReturnType<typeof setTimeout> | null = null
  private syncIntervalTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly storage: IStorageRepository,
    options: MultabServiceOptions = {},
  ) {
    this.fetchFn = options.fetchFn ?? fetch
    this.syncEndpoints =
      options.syncEndpoints && options.syncEndpoints.length > 0
        ? options.syncEndpoints.map((u) => normalizeRelayUrl(u))
        : [...DEFAULT_SYNC_ENDPOINTS]
    this.disableAutoSync = Boolean(options.disableAutoSync)
  }

  async init(ctx: IKernelContext): Promise<void> {
    this.ctx = ctx
    const persisted = await this.storage.loadState()
    if (persisted.multab && persisted.multab.schemaVersion === 1) {
      let hydrated = false
      const items = Array.isArray(persisted.multab.items) ? persisted.multab.items : []
      const deadStarterUrls = new Set([
        'https://chatgpt.com/favicon.ico',
        'https://chat.deepseek.com/favicon.svg',
        'https://github.githubassets.com/favicons/favicon.svg',
      ])
      for (const item of items) {
        if (
          !item.deletedAt &&
          STARTER_ICON_URLS[item.id] &&
          (item.iconUrl === undefined || deadStarterUrls.has(item.iconUrl))
        ) {
          item.iconUrl = STARTER_ICON_URLS[item.id]
          hydrated = true
        }
      }
      const categories = Array.isArray(persisted.multab.categories) ? persisted.multab.categories : []
      if (ensureHomeCategory(categories, items)) {
        hydrated = true
      }

      let bingWallpaperEnabled = Boolean(persisted.multab.bingWallpaperEnabled)
      let wallpaperId =
        typeof persisted.multab.wallpaperId === 'string' && persisted.multab.wallpaperId.trim()
          ? persisted.multab.wallpaperId.trim()
          : 'builtin:night-harbor'
      let bingDefaultVersion =
        typeof persisted.multab.bingDefaultVersion === 'number'
          ? persisted.multab.bingDefaultVersion
          : 0
      if (bingDefaultVersion < CURRENT_BING_DEFAULT_VERSION) {
        if (!bingWallpaperEnabled && (wallpaperId === 'builtin:night-harbor' || !wallpaperId)) {
          bingWallpaperEnabled = true
          wallpaperId = 'bing:0'
        }
        bingDefaultVersion = CURRENT_BING_DEFAULT_VERSION
        hydrated = true
      }

      const appliedRolePacks = Array.isArray(persisted.multab.appliedRolePacks)
        ? Array.from(
            new Set(
              persisted.multab.appliedRolePacks.filter((id): id is MultabRolePackId =>
                VALID_ROLE_PACK_IDS.has(id),
              ),
            ),
          )
        : []

      this.state = {
        schemaVersion: 1,
        searchEngine: isValidSearchEngineId(persisted.multab.searchEngine)
          ? persisted.multab.searchEngine
          : DEFAULT_SEARCH_ENGINE_ID,
        viewMode:
          persisted.multab.viewMode && VALID_VIEW_MODES.has(persisted.multab.viewMode)
            ? persisted.multab.viewMode
            : 'icons',
        widgetsHidden: Boolean(persisted.multab.widgetsHidden),
        wallpaperEnabled: persisted.multab.wallpaperEnabled ?? true,
        bingWallpaperEnabled,
        bingDefaultVersion,
        wallpaperId,
        wallpaperAutoRotate:
          persisted.multab.wallpaperAutoRotate &&
          VALID_WALLPAPER_ROTATE.has(persisted.multab.wallpaperAutoRotate)
            ? persisted.multab.wallpaperAutoRotate
            : 'daily',
        wallpaperLastRotatedAt:
          typeof persisted.multab.wallpaperLastRotatedAt === 'number'
            ? persisted.multab.wallpaperLastRotatedAt
            : Date.now(),
        wallpaperCustomFile:
          typeof persisted.multab.wallpaperCustomFile === 'string'
            ? persisted.multab.wallpaperCustomFile
            : null,
        notes: typeof persisted.multab.notes === 'string' ? persisted.multab.notes : '',
        todoColumns: sanitizeTodoColumns(persisted.multab.todoColumns),
        widgetLayouts: sanitizeWidgetLayouts(persisted.multab.widgetLayouts) ?? {},
        appliedRolePacks,
        packSubscriptions: sanitizePackSubscriptions(persisted.multab.packSubscriptions),
        roleOnboardingDismissed: Boolean(persisted.multab.roleOnboardingDismissed),
        syncRelayUrl: persisted.multab.syncRelayUrl,
        lastSyncedAt: persisted.multab.lastSyncedAt,
        syncVault:
          persisted.multab.syncVault &&
          typeof persisted.multab.syncVault.vaultId === 'string' &&
          typeof persisted.multab.syncVault.vaultKey === 'string'
            ? {
                vaultId: persisted.multab.syncVault.vaultId,
                vaultKey: persisted.multab.syncVault.vaultKey,
                revision:
                  typeof persisted.multab.syncVault.revision === 'number'
                    ? persisted.multab.syncVault.revision
                    : 0,
                pairedAt:
                  typeof persisted.multab.syncVault.pairedAt === 'number'
                    ? persisted.multab.syncVault.pairedAt
                    : Date.now(),
              }
            : null,
        categories,
        items,
      }
      if (hydrated) {
        await this.storage.saveMultab(this.state)
      }
    } else {
      this.state = createInitialMultabState()
      await this.storage.saveMultab(this.state)
    }
    this.ensureAutoSyncScheduler()
    ctx.services.register(MultabServiceToken, this)
  }

  dispose(): void {
    this.stopAutoSyncScheduler()
  }

  getState(): MultabState {
    const vault = this.state.syncVault
    return {
      schemaVersion: 1,
      searchEngine: this.state.searchEngine,
      viewMode: this.state.viewMode ?? 'icons',
      widgetsHidden: Boolean(this.state.widgetsHidden),
      wallpaperEnabled: this.state.wallpaperEnabled ?? true,
      bingWallpaperEnabled: Boolean(this.state.bingWallpaperEnabled),
      bingDefaultVersion: this.state.bingDefaultVersion ?? CURRENT_BING_DEFAULT_VERSION,
      wallpaperId: this.state.wallpaperId ?? 'bing:0',
      wallpaperAutoRotate: this.state.wallpaperAutoRotate ?? 'daily',
      wallpaperLastRotatedAt: this.state.wallpaperLastRotatedAt,
      wallpaperCustomFile: this.state.wallpaperCustomFile ?? null,
      notes: this.state.notes ?? '',
      ...(this.state.todoColumns ? { todoColumns: structuredClone(this.state.todoColumns) } : {}),
      widgetLayouts: this.state.widgetLayouts ? structuredClone(this.state.widgetLayouts) : {},
      appliedRolePacks: [...(this.state.appliedRolePacks ?? [])],
      packSubscriptions: structuredClone(this.state.packSubscriptions ?? []),
      roleOnboardingDismissed: Boolean(this.state.roleOnboardingDismissed),
      lastSyncedAt: this.state.lastSyncedAt,
      syncPaired: Boolean(vault),
      syncPairedAt: vault?.pairedAt,
      syncVaultHint: vault ? vault.vaultId.slice(0, 6) : undefined,
      categories: this.state.categories
        .filter((c) => !c.deletedAt)
        .sort((a, b) => a.order - b.order)
        .map((c) => structuredClone(c)),
      items: this.state.items
        .filter((item) => !item.deletedAt)
        .sort((a, b) => a.order - b.order)
        .map((item) => structuredClone(item)),
    }
  }

  async saveCategory(input: SaveMultabCategoryInput): Promise<MultabState> {
    const name = input.name.trim()
    if (!name) {
      throw new Error('分组名称不能为空')
    }
    const now = Date.now()
    const icon = input.icon?.trim() || 'folder'

    if (input.id) {
      const existing = this.state.categories.find((c) => c.id === input.id && !c.deletedAt)
      if (!existing) {
        throw new Error('分组不存在')
      }
      existing.name = name
      existing.icon = icon
      existing.updatedAt = now
    } else {
      const activeCats = this.state.categories.filter((c) => !c.deletedAt)
      const nextOrder = activeCats.length > 0 ? Math.max(...activeCats.map((c) => c.order)) + 1 : 0
      this.state.categories.push({
        id: `cat_${randomUUID().slice(0, 8)}`,
        name,
        icon,
        order: nextOrder,
        createdAt: now,
        updatedAt: now,
      })
    }

    await this.persistAndEmit()
    return this.getState()
  }

  async deleteCategory(categoryId: string): Promise<MultabState> {
    if (categoryId === HOME_CATEGORY_ID) {
      throw new Error('主页分组不可删除')
    }
    const activeCats = this.state.categories.filter((c) => !c.deletedAt)
    if (activeCats.length <= 1) {
      throw new Error('至少保留 1 个分组')
    }
    const target = this.state.categories.find((c) => c.id === categoryId && !c.deletedAt)
    if (!target) {
      return this.getState()
    }

    const now = Date.now()
    target.deletedAt = now
    target.updatedAt = now

    for (const item of this.state.items) {
      if (item.categoryId === categoryId && !item.deletedAt) {
        item.deletedAt = now
        item.updatedAt = now
      }
    }

    await this.persistAndEmit()
    return this.getState()
  }

  async reorderCategories(orderedIds: string[]): Promise<MultabState> {
    const rank = new Map(orderedIds.map((id, idx) => [id, idx]))
    const now = Date.now()
    let changed = false

    const activeCats = this.state.categories
      .filter((c) => !c.deletedAt)
      .sort((a, b) => {
        const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER
        const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER
        return ra - rb || a.order - b.order
      })

    activeCats.forEach((cat, idx) => {
      if (cat.order !== idx) {
        cat.order = idx
        cat.updatedAt = now
        changed = true
      }
    })

    if (changed) {
      await this.persistAndEmit()
    }
    return this.getState()
  }

  async saveItem(input: SaveMultabItemInput): Promise<MultabState> {
    const title = input.title.trim()
    if (!title) {
      throw new Error('网站名称不能为空')
    }
    const url = normalizeHttpUrl(input.url)
    const now = Date.now()
    const defaultFavicon = `${new URL(url).origin}/favicon.ico`

    let categoryId = input.categoryId
    if (!this.state.categories.some((c) => c.id === categoryId && !c.deletedAt)) {
      const firstActive = this.state.categories.find((c) => !c.deletedAt)
      if (!firstActive) {
        throw new Error('没有可用的分组')
      }
      categoryId = firstActive.id
    }

    if (input.id) {
      const existing = this.state.items.find((i) => i.id === input.id && !i.deletedAt)
      if (!existing) {
        throw new Error('收藏项不存在')
      }
      const movedCategory = existing.categoryId !== categoryId
      existing.categoryId = categoryId
      existing.title = title
      existing.url = url
      if (input.iconUrl !== undefined) existing.iconUrl = input.iconUrl.trim() || undefined
      if (input.iconBg !== undefined) existing.iconBg = input.iconBg || undefined
      if (input.pinned !== undefined) {
        existing.pinned = Boolean(input.pinned)
        if (existing.pinned && existing.pinnedOrder === undefined) {
          const pinnedSibs = this.state.items.filter(
            (i) => !i.deletedAt && i.pinned && i.id !== existing.id && i.pinnedOrder !== undefined,
          )
          existing.pinnedOrder =
            pinnedSibs.length > 0 ? Math.max(...pinnedSibs.map((s) => s.pinnedOrder!)) + 1 : 0
        }
      }
      if (movedCategory) {
        const sibs = this.state.items.filter((i) => i.categoryId === categoryId && !i.deletedAt && i.id !== existing.id)
        existing.order = sibs.length > 0 ? Math.max(...sibs.map((s) => s.order)) + 1 : 0
      }
      existing.updatedAt = now
    } else {
      const sibs = this.state.items.filter((i) => i.categoryId === categoryId && !i.deletedAt)
      const nextOrder = sibs.length > 0 ? Math.max(...sibs.map((s) => s.order)) + 1 : 0
      const pinnedSibs = this.state.items.filter((i) => !i.deletedAt && i.pinned && i.pinnedOrder !== undefined)
      const isPinned = Boolean(input.pinned)
      this.state.items.push({
        id: `item_${randomUUID().slice(0, 8)}`,
        categoryId,
        title,
        url,
        iconUrl: input.iconUrl === undefined ? defaultFavicon : input.iconUrl.trim() || undefined,
        iconBg: input.iconBg || '#1F5AE0',
        pinned: isPinned,
        pinnedOrder: isPinned
          ? pinnedSibs.length > 0
            ? Math.max(...pinnedSibs.map((s) => s.pinnedOrder!)) + 1
            : 0
          : undefined,
        order: nextOrder,
        createdAt: now,
        updatedAt: now,
      })
    }

    await this.persistAndEmit()
    return this.getState()
  }

  async deleteItem(itemId: string): Promise<MultabState> {
    const existing = this.state.items.find((i) => i.id === itemId && !i.deletedAt)
    if (!existing) {
      return this.getState()
    }
    const now = Date.now()
    existing.deletedAt = now
    existing.updatedAt = now
    await this.persistAndEmit()
    return this.getState()
  }

  async reorderItems(categoryId: string, orderedIds: string[]): Promise<MultabState> {
    const rank = new Map(orderedIds.map((id, idx) => [id, idx]))
    const now = Date.now()
    let changed = false

    const targetCategoryId = categoryId === 'home' ? HOME_CATEGORY_ID : categoryId
    const catItems = this.state.items
      .filter((i) => i.categoryId === targetCategoryId && !i.deletedAt)
      .sort((a, b) => {
        const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER
        const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER
        return ra - rb || a.order - b.order
      })

    catItems.forEach((item, idx) => {
      if (item.order !== idx) {
        item.order = idx
        item.updatedAt = now
        changed = true
      }
    })

    if (changed) {
      await this.persistAndEmit()
    }
    return this.getState()
  }

  async updatePrefs(patch: MultabPrefsPatch): Promise<MultabState> {
    let changed = false
    if (patch.searchEngine && isValidSearchEngineId(patch.searchEngine) && patch.searchEngine !== this.state.searchEngine) {
      this.state.searchEngine = patch.searchEngine
      changed = true
    }
    if (patch.viewMode && VALID_VIEW_MODES.has(patch.viewMode) && patch.viewMode !== (this.state.viewMode ?? 'icons')) {
      this.state.viewMode = patch.viewMode
      changed = true
    }
    if (patch.widgetsHidden !== undefined && Boolean(patch.widgetsHidden) !== Boolean(this.state.widgetsHidden)) {
      this.state.widgetsHidden = Boolean(patch.widgetsHidden)
      changed = true
    }
    if (patch.wallpaperEnabled !== undefined && Boolean(patch.wallpaperEnabled) !== (this.state.wallpaperEnabled ?? true)) {
      this.state.wallpaperEnabled = Boolean(patch.wallpaperEnabled)
      changed = true
    }
    if (
      patch.bingWallpaperEnabled !== undefined &&
      Boolean(patch.bingWallpaperEnabled) !== Boolean(this.state.bingWallpaperEnabled)
    ) {
      this.state.bingWallpaperEnabled = Boolean(patch.bingWallpaperEnabled)
      if (!this.state.bingWallpaperEnabled && this.state.wallpaperId?.startsWith('bing:')) {
        this.state.wallpaperId = 'builtin:night-harbor'
      }
      changed = true
    }
    if (typeof patch.wallpaperId === 'string' && patch.wallpaperId.trim() && patch.wallpaperId.trim() !== this.state.wallpaperId) {
      this.state.wallpaperId = patch.wallpaperId.trim()
      changed = true
    }
    if (
      patch.wallpaperAutoRotate &&
      VALID_WALLPAPER_ROTATE.has(patch.wallpaperAutoRotate) &&
      patch.wallpaperAutoRotate !== this.state.wallpaperAutoRotate
    ) {
      this.state.wallpaperAutoRotate = patch.wallpaperAutoRotate
      changed = true
    }
    if (
      typeof patch.wallpaperLastRotatedAt === 'number' &&
      Number.isFinite(patch.wallpaperLastRotatedAt) &&
      patch.wallpaperLastRotatedAt !== this.state.wallpaperLastRotatedAt
    ) {
      this.state.wallpaperLastRotatedAt = patch.wallpaperLastRotatedAt
      changed = true
    }
    if (patch.wallpaperCustomFile !== undefined && patch.wallpaperCustomFile !== this.state.wallpaperCustomFile) {
      this.state.wallpaperCustomFile = patch.wallpaperCustomFile
      changed = true
    }
    if (patch.notes !== undefined && patch.notes !== (this.state.notes ?? '')) {
      this.state.notes = patch.notes
      changed = true
    }
    if (patch.widgetLayouts !== undefined) {
      const nextLayouts = sanitizeWidgetLayouts(patch.widgetLayouts) ?? {}
      if (JSON.stringify(nextLayouts) !== JSON.stringify(this.state.widgetLayouts ?? {})) {
        this.state.widgetLayouts = nextLayouts
        changed = true
      }
    }
    if (patch.todoColumns !== undefined) {
      const nextColumns = sanitizeTodoColumns(patch.todoColumns) ?? []
      if (JSON.stringify(nextColumns) !== JSON.stringify(this.state.todoColumns ?? null)) {
        this.state.todoColumns = nextColumns
        changed = true
      }
    }
    if (
      patch.roleOnboardingDismissed !== undefined &&
      Boolean(patch.roleOnboardingDismissed) !== Boolean(this.state.roleOnboardingDismissed)
    ) {
      this.state.roleOnboardingDismissed = Boolean(patch.roleOnboardingDismissed)
      changed = true
    }
    if (patch.syncRelayUrl !== undefined) {
      const cleaned = patch.syncRelayUrl.trim().replace(/\/+$/, '') || undefined
      if (cleaned !== this.state.syncRelayUrl) {
        this.state.syncRelayUrl = cleaned
        changed = true
      }
    }
    if (changed) {
      await this.persistAndEmit()
    }
    return this.getState()
  }

  listRolePacks(): MultabRolePackInfo[] {
    return getRolePackInfos()
  }

  async applyRolePacks(packIds: MultabRolePackId[]): Promise<ApplyMultabRolePacksResult> {
    const uniquePacks = Array.from(
      new Set(packIds.filter((id): id is MultabRolePackId => VALID_ROLE_PACK_IDS.has(id))),
    )
    if (uniquePacks.length === 0) {
      throw new Error('请至少选择一个行业场景包')
    }

    const now = Date.now()
    let addedCategories = 0
    let addedItems = 0
    let skippedDuplicates = 0
    let stateChanged = false

    const activeCats = () => this.state.categories.filter((c) => !c.deletedAt)
    const activeItemsInCat = (catId: string) =>
      this.state.items.filter((i) => !i.deletedAt && i.categoryId === catId)

    for (const packId of uniquePacks) {
      const pack = getRolePackDefinition(packId)
      if (!pack) continue

      for (const seedCat of pack.categories) {
        let targetCat = activeCats().find(
          (c) =>
            c.id === seedCat.id ||
            c.name.trim().toLowerCase() === seedCat.name.trim().toLowerCase(),
        )
        if (!targetCat) {
          const existingSameId = this.state.categories.find((c) => c.id === seedCat.id)
          const nextOrder =
            activeCats().length > 0 ? Math.max(...activeCats().map((c) => c.order)) + 1 : 0
          targetCat = {
            id: existingSameId ? `cat_${randomUUID().slice(0, 8)}` : seedCat.id,
            name: seedCat.name,
            icon: seedCat.icon,
            order: nextOrder,
            createdAt: now,
            updatedAt: now,
          }
          this.state.categories.push(targetCat)
          addedCategories++
          stateChanged = true
        }

        const catItems = activeItemsInCat(targetCat.id)
        const existingNormUrls = new Set(catItems.map((i) => normalizeUrlForDedup(i.url)))
        let nextItemOrder =
          catItems.length > 0 ? Math.max(...catItems.map((i) => i.order)) + 1 : 0

        for (const seedItem of seedCat.items) {
          const url = normalizeHttpUrl(seedItem.url)
          const normKey = normalizeUrlForDedup(url)
          if (existingNormUrls.has(normKey)) {
            skippedDuplicates++
            continue
          }
          existingNormUrls.add(normKey)
          const origin = new URL(url).origin
          this.state.items.push({
            id: `item_${randomUUID().slice(0, 8)}`,
            categoryId: targetCat.id,
            title: seedItem.title,
            url,
            iconUrl: seedItem.iconUrl ?? `${origin}/favicon.ico`,
            iconBg: seedItem.iconBg,
            pinned: false,
            order: nextItemOrder++,
            createdAt: now,
            updatedAt: now,
          })
          addedItems++
          stateChanged = true
        }
      }
    }

    const prevApplied = this.state.appliedRolePacks ?? []
    const nextApplied = Array.from(new Set([...prevApplied, ...uniquePacks]))
    if (nextApplied.length !== prevApplied.length) {
      this.state.appliedRolePacks = nextApplied
      stateChanged = true
    }
    if (!this.state.roleOnboardingDismissed) {
      this.state.roleOnboardingDismissed = true
      stateChanged = true
    }

    if (stateChanged) {
      await this.persistAndEmit()
    }

    return {
      state: this.getState(),
      addedCategories,
      addedItems,
      skippedDuplicates,
    }
  }

  exportCustomPackJson(input: ExportCustomPackInput): string {
    const cleanName = input.name.trim().slice(0, 60)
    if (!cleanName) {
      throw new Error('请填写自定义场景包名称')
    }
    const wantedIds = new Set(input.categoryIds)
    const activeCats = this.state.categories
      .filter((c) => !c.deletedAt && wantedIds.has(c.id))
      .sort((a, b) => a.order - b.order)

    const categories: CustomPackCategorySpec[] = []
    let totalItems = 0

    for (const cat of activeCats.slice(0, MAX_PACK_CATEGORIES)) {
      const catItems = this.state.items
        .filter((i) => !i.deletedAt && i.categoryId === cat.id)
        .sort((a, b) => a.order - b.order)
        .slice(0, MAX_PACK_ITEMS_PER_CAT)
      if (catItems.length === 0) continue

      const specs: CustomPackItemSpec[] = catItems.map((item) => ({
        title: item.title,
        url: item.url,
        ...(item.iconUrl ? { iconUrl: item.iconUrl } : {}),
        ...(item.iconBg ? { iconBg: item.iconBg } : {}),
      }))
      totalItems += specs.length
      categories.push({
        name: cat.name,
        icon: cat.icon,
        items: specs,
      })
      if (totalItems >= MAX_PACK_TOTAL_ITEMS) break
    }

    if (categories.length === 0 || totalItems === 0) {
      throw new Error('所选分组暂无可导出的网址，请先勾选至少一个非空分组')
    }

    const manifest: CustomPackManifest = {
      format: 'mulspace-pack',
      schemaVersion: 1,
      name: cleanName,
      ...(input.subtitle?.trim() ? { subtitle: input.subtitle.trim().slice(0, 160) } : {}),
      ...(input.author?.trim() ? { author: input.author.trim().slice(0, 60) } : {}),
      updatedAt: Date.now(),
      categories,
    }
    return JSON.stringify(manifest, null, 2)
  }

  private applyParsedCustomPack(manifest: CustomPackManifest): {
    addedCategories: number
    addedItems: number
    skippedDuplicates: number
    totalCategories: number
    totalItems: number
    stateChanged: boolean
  } {
    const now = Date.now()
    let addedCategories = 0
    let addedItems = 0
    let skippedDuplicates = 0
    let stateChanged = false

    const activeNonHomeCats = () =>
      this.state.categories.filter((c) => !c.deletedAt && c.id !== HOME_CATEGORY_ID)
    const activeItemsInCat = (catId: string) =>
      this.state.items.filter((i) => !i.deletedAt && i.categoryId === catId)

    let totalManifestItems = 0

    for (const specCat of manifest.categories) {
      const cleanCatName = specCat.name.trim()
      if (!cleanCatName) continue

      let targetCat = activeNonHomeCats().find(
        (c) => c.name.trim().toLowerCase() === cleanCatName.toLowerCase(),
      )
      if (!targetCat) {
        const allActiveCats = this.state.categories.filter((c) => !c.deletedAt)
        const nextOrder =
          allActiveCats.length > 0 ? Math.max(...allActiveCats.map((c) => c.order)) + 1 : 0
        targetCat = {
          id: `cat_${randomUUID().slice(0, 8)}`,
          name: cleanCatName,
          icon: specCat.icon?.trim().slice(0, 32) || 'folder',
          order: nextOrder,
          createdAt: now,
          updatedAt: now,
        }
        this.state.categories.push(targetCat)
        addedCategories++
        stateChanged = true
      }

      const catItems = activeItemsInCat(targetCat.id)
      const existingNormUrls = new Set(catItems.map((i) => normalizeUrlForDedup(i.url)))
      let nextItemOrder =
        catItems.length > 0 ? Math.max(...catItems.map((i) => i.order)) + 1 : 0

      for (const specItem of specCat.items) {
        totalManifestItems++
        const url = normalizeHttpUrl(specItem.url)
        const normKey = normalizeUrlForDedup(url)
        if (existingNormUrls.has(normKey)) {
          skippedDuplicates++
          continue
        }
        existingNormUrls.add(normKey)
        const origin = new URL(url).origin
        this.state.items.push({
          id: `item_${randomUUID().slice(0, 8)}`,
          categoryId: targetCat.id,
          title: specItem.title,
          url,
          iconUrl: specItem.iconUrl ?? `${origin}/favicon.ico`,
          iconBg: specItem.iconBg ?? '#2563EB',
          pinned: false,
          order: nextItemOrder++,
          createdAt: now,
          updatedAt: now,
        })
        addedItems++
        stateChanged = true
      }
    }

    return {
      addedCategories,
      addedItems,
      skippedDuplicates,
      totalCategories: manifest.categories.length,
      totalItems: totalManifestItems,
      stateChanged,
    }
  }

  async importCustomPackJson(jsonText: string): Promise<ApplyCustomPackResult> {
    const manifest = parseCustomPackManifest(jsonText)
    const stats = this.applyParsedCustomPack(manifest)
    if (stats.stateChanged) {
      if (!this.state.roleOnboardingDismissed) {
        this.state.roleOnboardingDismissed = true
      }
      await this.persistAndEmit()
    }
    return {
      state: this.getState(),
      packName: manifest.name,
      addedCategories: stats.addedCategories,
      addedItems: stats.addedItems,
      skippedDuplicates: stats.skippedDuplicates,
    }
  }

  private async fetchPackManifest(rawUrl: string, fetchImpl?: typeof fetch): Promise<{ url: string; manifest: CustomPackManifest }> {
    const normalizedUrl = normalizePackSubscriptionUrl(rawUrl)
    const fetcher = fetchImpl ?? this.fetchFn
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12_000)
    try {
      const res = await fetcher(normalizedUrl, {
        method: 'GET',
        headers: { Accept: 'application/json, text/plain;q=0.8' },
        signal: controller.signal,
      })
      if (!res.ok) {
        throw new Error(`拉取场景包失败（HTTP ${res.status}）`)
      }
      const text = await readBoundedText(res, MAX_CUSTOM_PACK_JSON_BYTES)
      const manifest = parseCustomPackManifest(text)
      return { url: normalizedUrl, manifest }
    } finally {
      clearTimeout(timer)
    }
  }

  async subscribePackUrl(rawUrl: string, fetchImpl?: typeof fetch): Promise<ApplyCustomPackResult> {
    const { url, manifest } = await this.fetchPackManifest(rawUrl, fetchImpl)
    const now = Date.now()
    const stats = this.applyParsedCustomPack(manifest)

    const subs = [...(this.state.packSubscriptions ?? [])]
    const existingIdx = subs.findIndex((s) => s.url === url)
    if (existingIdx < 0 && subs.length >= MAX_PACK_SUBSCRIPTIONS) {
      throw new Error(`最多支持订阅 ${MAX_PACK_SUBSCRIPTIONS} 个场景包，请先移除不用的订阅`)
    }

    const nextSub: MultabPackSubscription = {
      id: existingIdx >= 0 ? subs[existingIdx]!.id : `packsub_${randomUUID().slice(0, 8)}`,
      name: manifest.name,
      ...(manifest.subtitle ? { subtitle: manifest.subtitle } : {}),
      ...(manifest.author ? { author: manifest.author } : {}),
      ...(manifest.version ? { version: manifest.version } : {}),
      url,
      categoryCount: stats.totalCategories,
      itemCount: stats.totalItems,
      lastSyncedAt: now,
    }

    if (existingIdx >= 0) {
      subs[existingIdx] = nextSub
    } else {
      subs.unshift(nextSub)
    }
    this.state.packSubscriptions = subs
    if (!this.state.roleOnboardingDismissed) {
      this.state.roleOnboardingDismissed = true
    }
    await this.persistAndEmit()

    return {
      state: this.getState(),
      packName: manifest.name,
      addedCategories: stats.addedCategories,
      addedItems: stats.addedItems,
      skippedDuplicates: stats.skippedDuplicates,
      subscription: structuredClone(nextSub),
    }
  }

  async refreshPackSubscription(
    subscriptionId: string,
    fetchImpl?: typeof fetch,
  ): Promise<ApplyCustomPackResult> {
    const subs = [...(this.state.packSubscriptions ?? [])]
    const idx = subs.findIndex((s) => s.id === subscriptionId)
    if (idx < 0) {
      throw new Error('场景包订阅不存在')
    }
    const target = subs[idx]!
    try {
      const { manifest } = await this.fetchPackManifest(target.url, fetchImpl)
      const now = Date.now()
      const stats = this.applyParsedCustomPack(manifest)
      const updatedSub: MultabPackSubscription = {
        ...target,
        name: manifest.name,
        subtitle: manifest.subtitle,
        author: manifest.author,
        version: manifest.version,
        categoryCount: stats.totalCategories,
        itemCount: stats.totalItems,
        lastSyncedAt: now,
        lastError: undefined,
      }
      subs[idx] = updatedSub
      this.state.packSubscriptions = subs
      await this.persistAndEmit()

      return {
        state: this.getState(),
        packName: manifest.name,
        addedCategories: stats.addedCategories,
        addedItems: stats.addedItems,
        skippedDuplicates: stats.skippedDuplicates,
        subscription: structuredClone(updatedSub),
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '同步场景包失败'
      subs[idx] = { ...target, lastError: message }
      this.state.packSubscriptions = subs
      await this.persistAndEmit()
      throw err
    }
  }

  async removePackSubscription(subscriptionId: string): Promise<MultabState> {
    const prev = this.state.packSubscriptions ?? []
    const next = prev.filter((s) => s.id !== subscriptionId)
    if (next.length !== prev.length) {
      this.state.packSubscriptions = next
      await this.persistAndEmit()
    }
    return this.getState()
  }

  fetchSiteMeta(rawUrl: string, fetchFnOverride?: typeof fetch): Promise<MultabSiteMetadata> {
    return fetchSiteMetadata(rawUrl, fetchFnOverride ?? this.fetchFn)
  }

  private resolveEndpoints(relayUrlInput?: string): string[] {
    if (relayUrlInput && relayUrlInput.trim()) {
      return [normalizeRelayUrl(relayUrlInput)]
    }
    return this.syncEndpoints
  }

  private ensureAutoSyncScheduler(): void {
    if (this.disableAutoSync || !this.state.syncVault) return
    if (!this.syncStartupTimer) {
      this.syncStartupTimer = setTimeout(() => {
        this.syncStartupTimer = null
        if (this.state.syncVault) {
          void this.syncVaultNow().catch(() => undefined)
        }
      }, 5_000)
    }
    if (!this.syncIntervalTimer) {
      this.syncIntervalTimer = setInterval(() => {
        if (this.state.syncVault) {
          void this.syncVaultNow().catch(() => undefined)
        }
      }, AUTO_SYNC_POLL_MS)
    }
  }

  private stopAutoSyncScheduler(): void {
    if (this.syncDebounceTimer) {
      clearTimeout(this.syncDebounceTimer)
      this.syncDebounceTimer = null
    }
    if (this.syncStartupTimer) {
      clearTimeout(this.syncStartupTimer)
      this.syncStartupTimer = null
    }
    if (this.syncIntervalTimer) {
      clearInterval(this.syncIntervalTimer)
      this.syncIntervalTimer = null
    }
  }

  private scheduleDebouncedSync(): void {
    if (this.disableAutoSync || !this.state.syncVault) return
    if (this.syncDebounceTimer) {
      clearTimeout(this.syncDebounceTimer)
    }
    this.syncDebounceTimer = setTimeout(() => {
      this.syncDebounceTimer = null
      if (this.state.syncVault) {
        void this.syncVaultNow().catch(() => undefined)
      }
    }, AUTO_SYNC_DEBOUNCE_MS)
  }

  async testSyncRelay(relayUrl?: string): Promise<{ ok: boolean; error?: string }> {
    const endpoints = this.resolveEndpoints(relayUrl)
    let lastErr = '连接超时或网络不可用'
    for (const endpoint of endpoints) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 6000)
      try {
        const res = await this.fetchFn(`${endpoint}/health`, { signal: controller.signal })
        if (!res.ok) {
          lastErr = `服务返回 HTTP ${res.status}`
          continue
        }
        const data = await readBoundedJson<{ ok?: boolean } | null>(res, MAX_SMALL_JSON_BYTES).catch(
          () => null,
        )
        if (!data?.ok) {
          lastErr = '该地址未返回有效的 Multab 同步服务响应'
          continue
        }
        return { ok: true }
      } catch (err) {
        lastErr = err instanceof Error ? `无法连接：${err.message}` : '连接超时或网络不可用'
      } finally {
        clearTimeout(timer)
      }
    }
    return { ok: false, error: lastErr }
  }

  async pushSyncCode(relayUrlInput?: string): Promise<MultabSyncPushResult> {
    const endpoints = this.resolveEndpoints(relayUrlInput)
    if (!this.state.syncVault) {
      const creds = generateVaultCredentials()
      this.state.syncVault = {
        vaultId: creds.vaultId,
        vaultKey: creds.vaultKey,
        revision: 0,
        pairedAt: Date.now(),
      }
    }
    const vault = this.state.syncVault

    // Best-effort ensure cloud vault has latest local data before pairing
    await this.pushVaultEnvelopeWithFailover(endpoints, vault).catch(() => undefined)

    const code = generatePairingCode()
    const slotId = deriveSyncSlotId(code)
    const pairingToken = formatPairingToken(slotId, code)
    const envelope = encryptPairingPayload(code, vault, this.state, slotId)

    let pushed = false
    let lastError = '同步服务暂不可用，请稍后重试'
    for (const endpoint of endpoints) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 10_000)
      try {
        const res = await this.fetchFn(`${endpoint}/v1/sync/push`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slotId,
            envelope,
            ttlSeconds: SYNC_TTL_SECONDS,
            burnAfterRead: true,
          }),
          signal: controller.signal,
        })
        if (!res.ok) {
          const body = await readBoundedJson<{ error?: string } | null>(
            res,
            MAX_SMALL_JSON_BYTES,
          ).catch(() => null)
          lastError = body?.error || `上传同步包失败（HTTP ${res.status}）`
          continue
        }
        pushed = true
        break
      } catch (err) {
        lastError = err instanceof Error ? err.message : lastError
      } finally {
        clearTimeout(timer)
      }
    }

    if (!pushed) {
      throw new Error(lastError)
    }

    const now = Date.now()
    this.state.lastSyncedAt = now
    this.ensureAutoSyncScheduler()
    await this.persistAndEmit(true)

    return {
      code,
      slotId,
      pairingToken,
      expiresAt: now + SYNC_TTL_SECONDS * 1000,
      categoryCount: this.state.categories.filter((c) => !c.deletedAt).length,
      itemCount: this.state.items.filter((i) => !i.deletedAt).length,
    }
  }

  async pullSyncCode(rawToken: string, relayUrlInput?: string): Promise<MultabSyncPullResult> {
    const endpoints = this.resolveEndpoints(relayUrlInput)
    const { slotId, code } = parsePairingToken(rawToken)

    let envelope: unknown = null
    let found = false
    let lastError = '配对口令不存在或已过期'

    for (const endpoint of endpoints) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 10_000)
      try {
        const res = await this.fetchFn(`${endpoint}/v1/sync/pull`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slotId }),
          signal: controller.signal,
        })
        if (!res.ok) {
          const body = await readBoundedJson<{ error?: string } | null>(
            res,
            MAX_SMALL_JSON_BYTES,
          ).catch(() => null)
          lastError =
            body?.error || (res.status === 404 ? '配对口令不存在或已过期' : `拉取失败（HTTP ${res.status}）`)
          continue
        }
        const data = await readBoundedJson<{ envelope?: unknown }>(res, MAX_PAIRING_JSON_BYTES)
        envelope = data.envelope
        found = true
        break
      } catch (err) {
        lastError = err instanceof Error ? err.message : lastError
      } finally {
        clearTimeout(timer)
      }
    }

    if (!found) {
      throw new Error(lastError)
    }

    const decoded = decryptPairingPayload(code, envelope, slotId)
    const stats = this.mergeRemoteState(decoded.snapshot)

    let paired = false
    if (decoded.kind === 'vault-pair-v2') {
      this.state.syncVault = {
        vaultId: decoded.vaultId,
        vaultKey: decoded.vaultKey,
        revision: 0,
        pairedAt: Date.now(),
      }
      paired = true

      const pullResult = await this.pullVaultEnvelopeWithFailover(endpoints, this.state.syncVault).catch(
        () => null,
      )
      if (pullResult) {
        const extra = this.mergeRemoteState(decryptVaultPayload(decoded.vaultKey, pullResult.envelope))
        stats.addedCategories += extra.addedCategories
        stats.updatedCategories += extra.updatedCategories
        stats.addedItems += extra.addedItems
        stats.updatedItems += extra.updatedItems
        this.state.syncVault.revision = pullResult.revision
      }

      // Always push merged snapshot back so Device A receives Device B's items automatically
      await this.pushVaultEnvelopeWithFailover(endpoints, this.state.syncVault).catch(() => undefined)
      this.dirtyForSync = false
      this.ensureAutoSyncScheduler()
    }

    this.state.lastSyncedAt = Date.now()
    await this.persistAndEmit(true)

    return {
      ...stats,
      paired,
      state: this.getState(),
    }
  }

  async syncVaultNow(relayUrlInput?: string): Promise<MultabVaultSyncResult> {
    if (!this.state.syncVault) {
      throw new Error('尚未配对任何同步设备，请先生成或粘贴配对口令')
    }
    if (this.syncInFlight) {
      return this.syncInFlight
    }
    const endpoints = this.resolveEndpoints(relayUrlInput)
    const run = this.performVaultSync(endpoints).finally(() => {
      if (this.syncInFlight === run) {
        this.syncInFlight = null
      }
    })
    this.syncInFlight = run
    return run
  }

  async unpairSyncVault(): Promise<MultabState> {
    this.state.syncVault = null
    this.dirtyForSync = false
    this.stopAutoSyncScheduler()
    await this.persistAndEmit(true)
    return this.getState()
  }

  private async performVaultSync(endpoints: string[]): Promise<MultabVaultSyncResult> {
    const vault = this.state.syncVault
    if (!vault) {
      throw new Error('尚未配对同步组')
    }

    let addedCategories = 0
    let updatedCategories = 0
    let addedItems = 0
    let updatedItems = 0

    const remote = await this.pullVaultEnvelopeWithFailover(endpoints, vault)
    let needsPush = this.dirtyForSync || vault.revision === 0
    if (remote) {
      const snapshot = decryptVaultPayload(vault.vaultKey, remote.envelope)
      const merged = this.mergeRemoteState(snapshot)
      addedCategories += merged.addedCategories
      updatedCategories += merged.updatedCategories
      addedItems += merged.addedItems
      updatedItems += merged.updatedItems
      vault.revision = remote.revision
      if (
        addedCategories > 0 ||
        updatedCategories > 0 ||
        addedItems > 0 ||
        updatedItems > 0
      ) {
        needsPush = true
      }
    }

    let pushed = false
    if (needsPush) {
      await this.pushVaultEnvelopeWithFailover(endpoints, vault)
      pushed = true
    }

    this.dirtyForSync = false
    this.state.lastSyncedAt = Date.now()
    await this.persistAndEmit(true)

    return {
      synced: true,
      pushed,
      addedCategories,
      updatedCategories,
      addedItems,
      updatedItems,
      state: this.getState(),
    }
  }

  private async pullVaultEnvelopeWithFailover(
    endpoints: string[],
    vault: { vaultId: string; vaultKey: string; revision: number },
  ): Promise<{ revision: number; envelope: unknown } | null> {
    const authToken = deriveVaultAuthToken(vault.vaultKey)
    let sawServerResponse = false
    let lastError = '云端同步服务暂时不可用'

    for (const endpoint of endpoints) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 10_000)
      try {
        const res = await this.fetchFn(
          `${endpoint}/v1/vault/${vault.vaultId}?sinceRevision=${vault.revision}`,
          {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${authToken}`,
            },
            signal: controller.signal,
          },
        )
        if (res.status === 204) {
          return null
        }
        if (res.status === 404) {
          sawServerResponse = true
          continue
        }
        if (res.status === 403) {
          throw new Error('同步密钥验证失败，请重新输入 6 位同步码配对')
        }
        if (!res.ok) {
          lastError = `拉取云端配置失败（HTTP ${res.status}）`
          continue
        }
        const data = await readBoundedJson<{ revision?: number; envelope?: unknown }>(
          res,
          MAX_VAULT_JSON_BYTES,
        )
        if (typeof data.revision !== 'number' || !data.envelope) {
          lastError = '云端返回的同步数据无效'
          continue
        }
        return { revision: data.revision, envelope: data.envelope }
      } catch (err) {
        if (err instanceof Error && err.message.includes('同步密钥验证失败')) {
          throw err
        }
        lastError = err instanceof Error ? err.message : lastError
      } finally {
        clearTimeout(timer)
      }
    }

    if (sawServerResponse) {
      return null
    }
    throw new Error(lastError)
  }

  private async pushVaultEnvelopeWithFailover(
    endpoints: string[],
    vault: { vaultId: string; vaultKey: string; revision: number },
  ): Promise<void> {
    const authToken = deriveVaultAuthToken(vault.vaultKey)
    let primarySuccessIndex = -1
    let lastError = '同步上传失败，请稍后重试'

    for (let idx = 0; idx < endpoints.length; idx++) {
      const endpoint = endpoints[idx]!
      for (let attempt = 0; attempt < 2; attempt++) {
        const envelope = encryptVaultPayload(vault.vaultKey, this.state)
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 10_000)
        try {
          const res = await this.fetchFn(`${endpoint}/v1/vault/${vault.vaultId}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              expectedRevision: vault.revision,
              envelope,
            }),
            signal: controller.signal,
          })

          if (res.status === 409) {
            const conflict = await readBoundedJson<{
              revision?: number
              envelope?: unknown
            } | null>(res, MAX_VAULT_JSON_BYTES).catch(() => null)
            if (typeof conflict?.revision === 'number' && conflict.envelope) {
              this.mergeRemoteState(decryptVaultPayload(vault.vaultKey, conflict.envelope))
              vault.revision = conflict.revision
              continue
            }
          }

          if (res.status === 403) {
            throw new Error('同步密钥验证失败，请重新配对')
          }

          if (!res.ok) {
            lastError = `同步上传失败（HTTP ${res.status}）`
            break
          }

          const okBody = await readBoundedJson<{ revision?: number }>(res, MAX_SMALL_JSON_BYTES)
          if (typeof okBody.revision === 'number') {
            vault.revision = okBody.revision
          } else {
            vault.revision += 1
          }
          primarySuccessIndex = idx
          break
        } catch (err) {
          if (err instanceof Error && err.message.includes('同步密钥验证失败')) {
            throw err
          }
          lastError = err instanceof Error ? err.message : lastError
          break
        } finally {
          clearTimeout(timer)
        }
      }
      if (primarySuccessIndex >= 0) break
    }

    if (primarySuccessIndex < 0) {
      throw new Error(lastError)
    }

    // Best-effort replicate encrypted blob to backup endpoints so failover stays warm
    if (endpoints.length > 1) {
      const mirrorEnvelope = encryptVaultPayload(vault.vaultKey, this.state)
      for (let i = 0; i < endpoints.length; i++) {
        if (i === primarySuccessIndex) continue
        const backupUrl = endpoints[i]!
        void this.fetchFn(`${backupUrl}/v1/vault/${vault.vaultId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            expectedRevision: vault.revision,
            minRevision: vault.revision,
            force: true,
            envelope: mirrorEnvelope,
          }),
        }).catch(() => undefined)
      }
    }
  }

  importChromeHtml(html: string): Promise<MultabImportResult> {
    const parsed = parseChromeBookmarksHtml(html)
    return this.applyImportedEntries(parsed)
  }

  exportJson(): string {
    return JSON.stringify(this.getState(), null, 2)
  }

  async importJson(jsonText: string): Promise<MultabImportResult> {
    let parsed: unknown
    try {
      parsed = JSON.parse(jsonText) as unknown
    } catch {
      throw new Error('JSON 文件格式无效')
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('JSON 内容不是有效的 Multab 配置对象')
    }
    const rec = parsed as Partial<MultabState>
    if (!Array.isArray(rec.categories) || !Array.isArray(rec.items)) {
      throw new Error('JSON 缺少 categories 或 items 字段')
    }

    const stats = this.mergeRemoteState({
      schemaVersion: 1,
      searchEngine: isValidSearchEngineId(rec.searchEngine)
        ? (rec.searchEngine as MultabSearchEngineId)
        : this.state.searchEngine,
      viewMode: rec.viewMode && VALID_VIEW_MODES.has(rec.viewMode) ? rec.viewMode : this.state.viewMode,
      widgetsHidden: typeof rec.widgetsHidden === 'boolean' ? rec.widgetsHidden : this.state.widgetsHidden,
      notes: typeof rec.notes === 'string' ? rec.notes : undefined,
      todoColumns: sanitizeTodoColumns(rec.todoColumns),
      categories: rec.categories,
      items: rec.items,
    })
    await this.persistAndEmit()

    return {
      addedCategories: stats.addedCategories,
      addedItems: stats.addedItems,
      state: this.getState(),
    }
  }

  private async applyImportedEntries(
    entries: Array<{ folder: string; title: string; url: string }>,
  ): Promise<MultabImportResult> {
    const now = Date.now()
    const catByName = new Map(
      this.state.categories
        .filter((c) => !c.deletedAt)
        .map((c) => [c.name.toLowerCase(), c]),
    )
    const existingKeys = new Set(
      this.state.items
        .filter((i) => !i.deletedAt)
        .map((i) => `${i.categoryId}|${i.url.toLowerCase()}`),
    )

    let nextCatOrder =
      this.state.categories.filter((c) => !c.deletedAt).reduce((m, c) => Math.max(m, c.order), -1) + 1
    let addedCategories = 0
    let addedItems = 0

    for (const entry of entries) {
      let cleanUrl: string
      try {
        cleanUrl = normalizeHttpUrl(entry.url)
      } catch {
        continue
      }

      const folderKey = entry.folder.trim().toLowerCase() || '导入书签'
      let cat = catByName.get(folderKey)
      if (!cat) {
        cat = {
          id: `cat_${randomUUID().slice(0, 8)}`,
          name: entry.folder.trim() || '导入书签',
          icon: 'folder',
          order: nextCatOrder++,
          createdAt: now,
          updatedAt: now,
        }
        this.state.categories.push(cat)
        catByName.set(folderKey, cat)
        addedCategories++
      }

      const dedupeKey = `${cat.id}|${cleanUrl.toLowerCase()}`
      if (existingKeys.has(dedupeKey)) continue
      existingKeys.add(dedupeKey)

      const sibCount = this.state.items.filter((i) => i.categoryId === cat!.id && !i.deletedAt).length
      this.state.items.push({
        id: `item_${randomUUID().slice(0, 8)}`,
        categoryId: cat.id,
        title: entry.title.trim() || cleanUrl,
        url: cleanUrl,
        iconBg: '#3C6E8F',
        order: sibCount,
        createdAt: now,
        updatedAt: now,
      })
      addedItems++
    }

    if (addedCategories > 0 || addedItems > 0) {
      await this.persistAndEmit()
    }

    return {
      addedCategories,
      addedItems,
      state: this.getState(),
    }
  }

  private mergeRemoteState(
    remote: Pick<
      MultabState,
      'schemaVersion' | 'searchEngine' | 'viewMode' | 'widgetsHidden' | 'notes' | 'todoColumns' | 'categories' | 'items'
    >,
  ): {
    addedCategories: number
    updatedCategories: number
    addedItems: number
    updatedItems: number
  } {
    const localCatsById = new Map(this.state.categories.map((c) => [c.id, c]))
    const localItemsById = new Map(this.state.items.map((i) => [i.id, i]))

    let addedCategories = 0
    let updatedCategories = 0
    let addedItems = 0
    let updatedItems = 0

    for (const rc of remote.categories) {
      if (!rc || typeof rc.id !== 'string' || typeof rc.name !== 'string') continue
      const safeCat: MultabCategory = {
        id: rc.id.slice(0, 64),
        name: rc.name.trim().slice(0, 60) || '未命名分组',
        icon: typeof rc.icon === 'string' ? rc.icon.slice(0, 32) : 'folder',
        order: typeof rc.order === 'number' && Number.isFinite(rc.order) ? rc.order : 0,
        createdAt: typeof rc.createdAt === 'number' ? rc.createdAt : Date.now(),
        updatedAt: typeof rc.updatedAt === 'number' ? rc.updatedAt : Date.now(),
        ...(typeof rc.deletedAt === 'number' ? { deletedAt: rc.deletedAt } : {}),
      }
      const lc = localCatsById.get(safeCat.id)
      if (!lc) {
        this.state.categories.push(safeCat)
        localCatsById.set(safeCat.id, safeCat)
        if (!safeCat.deletedAt) addedCategories++
      } else if (safeCat.updatedAt > (lc.updatedAt ?? 0)) {
        Object.assign(lc, safeCat)
        updatedCategories++
      }
    }

    for (const ri of remote.items) {
      if (!ri || typeof ri.id !== 'string' || typeof ri.url !== 'string') continue
      let safeUrl: string
      try {
        safeUrl = normalizeHttpUrl(ri.url)
      } catch {
        continue
      }
      const safeIcon = sanitizeMultabIconUrl(ri.iconUrl)
      const safeItem: MultabItem = {
        id: ri.id.slice(0, 64),
        categoryId: typeof ri.categoryId === 'string' ? ri.categoryId.slice(0, 64) : 'default',
        title: (typeof ri.title === 'string' ? ri.title.trim() : safeUrl).slice(0, 120) || safeUrl,
        url: safeUrl,
        ...(safeIcon ? { iconUrl: safeIcon } : {}),
        ...(typeof ri.iconBg === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(ri.iconBg)
          ? { iconBg: ri.iconBg }
          : {}),
        pinned: Boolean(ri.pinned),
        ...(typeof ri.pinnedOrder === 'number' && Number.isFinite(ri.pinnedOrder)
          ? { pinnedOrder: ri.pinnedOrder }
          : {}),
        order: typeof ri.order === 'number' && Number.isFinite(ri.order) ? ri.order : 0,
        createdAt: typeof ri.createdAt === 'number' ? ri.createdAt : Date.now(),
        updatedAt: typeof ri.updatedAt === 'number' ? ri.updatedAt : Date.now(),
        ...(typeof ri.deletedAt === 'number' ? { deletedAt: ri.deletedAt } : {}),
      }
      const li = localItemsById.get(safeItem.id)
      if (!li) {
        this.state.items.push(safeItem)
        localItemsById.set(safeItem.id, safeItem)
        if (!safeItem.deletedAt) addedItems++
      } else if (safeItem.updatedAt > (li.updatedAt ?? 0)) {
        Object.assign(li, safeItem)
        updatedItems++
      }
    }

    if (isValidSearchEngineId(remote.searchEngine)) {
      this.state.searchEngine = remote.searchEngine
    }
    if (remote.viewMode && VALID_VIEW_MODES.has(remote.viewMode)) {
      this.state.viewMode = remote.viewMode
    }
    if (typeof remote.widgetsHidden === 'boolean') {
      this.state.widgetsHidden = remote.widgetsHidden
    }
    if (typeof remote.notes === 'string' && remote.notes.trim() && !(this.state.notes ?? '').trim()) {
      this.state.notes = remote.notes
    }
    if (Array.isArray(remote.todoColumns) && remote.todoColumns.length > 0 && !this.state.todoColumns?.length) {
      const adopted = sanitizeTodoColumns(remote.todoColumns)
      if (adopted && adopted.length > 0) {
        this.state.todoColumns = adopted
      }
    }

    return { addedCategories, updatedCategories, addedItems, updatedItems }
  }

  private async persistAndEmit(skipAutoSync = false): Promise<void> {
    await this.storage.saveMultab(this.state)
    this.ctx?.events.emit('multab:updated', { state: this.getState() })
    if (!skipAutoSync && this.state.syncVault) {
      this.dirtyForSync = true
      this.scheduleDebouncedSync()
    }
  }
}
