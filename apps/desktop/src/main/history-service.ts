import type { HistoryEntry, WorkspaceId } from '@wb/contracts'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

interface PersistedWorkspaceHistory {
  schemaVersion: 1
  workspaceId: WorkspaceId
  entries: HistoryEntry[]
}

export interface RecordVisitInput {
  url: string
  title?: string
  faviconUrl?: string
  visitedAt?: number
  tabId?: string
  inPage?: boolean
}

export interface UpdateHistoryMetadataInput {
  title?: string
  faviconUrl?: string
}

export const MAX_HISTORY_URL_LENGTH = 2048
export const MAX_HISTORY_TITLE_LENGTH = 512
const MAX_HISTORY_FAVICON_LENGTH = 2048
const VISIT_DEDUP_WINDOW_MS = 2_000
const FLUSH_DEBOUNCE_MS = 400

/** Returns true when a URL belongs in browsing history. */
export function isRecordableHistoryUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false
    }
    if (!parsed.hostname || parsed.hostname.toLowerCase() === 'mulspace.internal') {
      return false
    }
    return true
  } catch {
    return false
  }
}

/** Normalizes a recordable HTTP(S) URL for deduplication, returning null otherwise. */
export function normalizeHistoryUrl(rawUrl: string): string | null {
  if (!isRecordableHistoryUrl(rawUrl)) return null
  try {
    const parsed = new URL(rawUrl.trim())
    let normalized = parsed.toString()
    if (!parsed.hash && normalized.endsWith('#')) {
      normalized = normalized.slice(0, -1)
    }
    if (normalized.length > MAX_HISTORY_URL_LENGTH) {
      normalized = normalized.slice(0, MAX_HISTORY_URL_LENGTH)
    }
    return normalized
  } catch {
    return null
  }
}

function sanitizeHistoryTitle(rawTitle: string | undefined, fallbackUrl: string): string {
  const cleaned = rawTitle?.trim().slice(0, MAX_HISTORY_TITLE_LENGTH)
  return cleaned || fallbackUrl.slice(0, MAX_HISTORY_TITLE_LENGTH)
}

function sameOriginUrl(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

function isUrlLikeTitle(title: string, url: string): boolean {
  const cleanTitle = title.trim()
  if (!cleanTitle) return true
  if (cleanTitle === url) return true
  try {
    const parsed = new URL(url)
    return cleanTitle === parsed.host || cleanTitle === parsed.hostname
  } catch {
    return false
  }
}

/**
 * Workspace-isolated browsing history store persisted as per-workspace JSON files.
 */
export class HistoryService {
  private readonly cache = new Map<WorkspaceId, HistoryEntry[]>()
  private readonly pendingLoads = new Map<WorkspaceId, Promise<HistoryEntry[]>>()
  private readonly dirty = new Set<WorkspaceId>()
  private readonly flushTimers = new Map<WorkspaceId, ReturnType<typeof setTimeout>>()
  private readonly writeChains = new Map<WorkspaceId, Promise<void>>()
  private readonly lastEntryIdByTab = new Map<string, string>()

  constructor(
    private readonly historyDir: string,
    private readonly maxEntriesPerWorkspace = 1500,
  ) {}

  private getTabKey(workspaceId: WorkspaceId, tabId: string): string {
    return `${workspaceId}|${tabId}`
  }

  clearTabState(workspaceId: WorkspaceId, tabId: string): void {
    this.lastEntryIdByTab.delete(this.getTabKey(workspaceId, tabId))
  }

  private getFilePath(workspaceId: WorkspaceId): string {
    const safeId = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_')
    return join(this.historyDir, `history-${safeId}.json`)
  }

  private async loadWorkspace(workspaceId: WorkspaceId): Promise<HistoryEntry[]> {
    const cached = this.cache.get(workspaceId)
    if (cached) return cached

    const inflight = this.pendingLoads.get(workspaceId)
    if (inflight) return inflight

    const loadPromise = (async (): Promise<HistoryEntry[]> => {
      const filePath = this.getFilePath(workspaceId)
      try {
        const raw = await readFile(filePath, 'utf8')
        const parsed = JSON.parse(raw) as Partial<PersistedWorkspaceHistory>
        const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : []
        const sanitized: HistoryEntry[] = []
        let needsRewrite = false
        for (const item of rawEntries) {
          if (!item || typeof item.url !== 'string') {
            needsRewrite = true
            continue
          }
          const normalized = normalizeHistoryUrl(item.url)
          if (!normalized) {
            needsRewrite = true
            continue
          }
          if (normalized.length !== item.url.length) {
            needsRewrite = true
          }
          const rawTitle = typeof item.title === 'string' ? item.title : ''
          const cleanTitle = sanitizeHistoryTitle(rawTitle, normalized)
          if (rawTitle.trim().length > MAX_HISTORY_TITLE_LENGTH) {
            needsRewrite = true
          }
          const rawFav = typeof item.faviconUrl === 'string' ? item.faviconUrl.trim() : ''
          const cleanFav = rawFav.slice(0, MAX_HISTORY_FAVICON_LENGTH)
          if (rawFav.length > MAX_HISTORY_FAVICON_LENGTH) {
            needsRewrite = true
          }
          sanitized.push({
            id: typeof item.id === 'string' && item.id ? item.id : randomUUID(),
            workspaceId,
            url: normalized,
            title: cleanTitle,
            ...(cleanFav ? { faviconUrl: cleanFav } : {}),
            visitCount: typeof item.visitCount === 'number' && item.visitCount > 0 ? item.visitCount : 1,
            lastVisitedAt:
              typeof item.lastVisitedAt === 'number' && Number.isFinite(item.lastVisitedAt)
                ? item.lastVisitedAt
                : Date.now(),
            firstVisitedAt:
              typeof item.firstVisitedAt === 'number' && Number.isFinite(item.firstVisitedAt)
                ? item.firstVisitedAt
                : Date.now(),
          })
        }
        if (sanitized.length > this.maxEntriesPerWorkspace) {
          needsRewrite = true
        }
        sanitized.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
        const capped = sanitized.slice(0, this.maxEntriesPerWorkspace)
        this.cache.set(workspaceId, capped)
        if (needsRewrite) {
          this.dirty.add(workspaceId)
          void this.flushWorkspace(workspaceId)
        } else {
          const st = await stat(filePath).catch(() => null)
          if (st && (st.mode & 0o777) !== 0o600) {
            await chmod(filePath, 0o600).catch(() => undefined)
          }
        }
        return capped
      } catch {
        const empty: HistoryEntry[] = []
        this.cache.set(workspaceId, empty)
        return empty
      } finally {
        this.pendingLoads.delete(workspaceId)
      }
    })()

    this.pendingLoads.set(workspaceId, loadPromise)
    return loadPromise
  }

  private scheduleFlush(workspaceId: WorkspaceId): void {
    this.dirty.add(workspaceId)
    const existing = this.flushTimers.get(workspaceId)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.flushTimers.delete(workspaceId)
      void this.flushWorkspace(workspaceId)
    }, FLUSH_DEBOUNCE_MS)
    this.flushTimers.set(workspaceId, timer)
  }

  private async flushWorkspace(workspaceId: WorkspaceId): Promise<void> {
    if (!this.dirty.has(workspaceId)) return
    this.dirty.delete(workspaceId)
    const entries = this.cache.get(workspaceId) ?? []
    const payload: PersistedWorkspaceHistory = {
      schemaVersion: 1,
      workspaceId,
      entries: [...entries],
    }

    const prevChain = this.writeChains.get(workspaceId) ?? Promise.resolve()
    const nextChain = prevChain
      .catch(() => undefined)
      .then(async () => {
        await mkdir(this.historyDir, { recursive: true, mode: 0o700 })
        const filePath = this.getFilePath(workspaceId)
        const tmpPath = `${filePath}.${randomUUID()}.tmp`
        await writeFile(tmpPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 })
        await chmod(tmpPath, 0o600).catch(() => undefined)
        await rename(tmpPath, filePath)
        await chmod(filePath, 0o600).catch(() => undefined)
      })
      .catch(() => undefined)
    this.writeChains.set(workspaceId, nextChain)
    await nextChain
  }

  /** Records a page visit for the specified workspace. */
  async recordVisit(workspaceId: WorkspaceId, input: RecordVisitInput): Promise<HistoryEntry | null> {
    const normalized = normalizeHistoryUrl(input.url)
    if (!normalized) return null

    const entries = await this.loadWorkspace(workspaceId)
    const now = typeof input.visitedAt === 'number' && Number.isFinite(input.visitedAt)
      ? input.visitedAt
      : Date.now()
    const cleanTitle = input.title?.trim().slice(0, MAX_HISTORY_TITLE_LENGTH)
    const cleanFavicon = input.faviconUrl?.trim().slice(0, MAX_HISTORY_FAVICON_LENGTH)

    if (input.inPage && input.tabId) {
      const tabKey = this.getTabKey(workspaceId, input.tabId)
      const prevId = this.lastEntryIdByTab.get(tabKey)
      const prevEntry = prevId ? entries.find((entry) => entry.id === prevId) : undefined
      if (prevEntry && sameOriginUrl(prevEntry.url, normalized)) {
        prevEntry.url = normalized
        if (now > prevEntry.lastVisitedAt) {
          prevEntry.lastVisitedAt = now
        }
        if (
          cleanTitle &&
          (!isUrlLikeTitle(cleanTitle, normalized) || !prevEntry.title || isUrlLikeTitle(prevEntry.title, prevEntry.url))
        ) {
          prevEntry.title = cleanTitle
        }
        if (cleanFavicon) {
          prevEntry.faviconUrl = cleanFavicon
        }
        entries.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
        this.scheduleFlush(workspaceId)
        return { ...prevEntry }
      }
    }

    const existing = entries.find((entry) => entry.url === normalized)
    if (existing) {
      if (now - existing.lastVisitedAt >= VISIT_DEDUP_WINDOW_MS) {
        existing.visitCount += 1
      }
      if (now > existing.lastVisitedAt) {
        existing.lastVisitedAt = now
      }
      if (cleanTitle && (!isUrlLikeTitle(cleanTitle, normalized) || !existing.title || existing.title === normalized)) {
        existing.title = cleanTitle
      }
      if (cleanFavicon) {
        existing.faviconUrl = cleanFavicon
      }
      if (input.tabId) {
        this.lastEntryIdByTab.set(this.getTabKey(workspaceId, input.tabId), existing.id)
      }
      entries.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
      this.scheduleFlush(workspaceId)
      return { ...existing }
    }

    const created: HistoryEntry = {
      id: randomUUID(),
      workspaceId,
      url: normalized,
      title: sanitizeHistoryTitle(cleanTitle, normalized),
      ...(cleanFavicon ? { faviconUrl: cleanFavicon } : {}),
      visitCount: 1,
      lastVisitedAt: now,
      firstVisitedAt: now,
    }
    entries.unshift(created)
    if (input.tabId) {
      this.lastEntryIdByTab.set(this.getTabKey(workspaceId, input.tabId), created.id)
    }
    if (entries.length > this.maxEntriesPerWorkspace) {
      entries.sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
      entries.length = this.maxEntriesPerWorkspace
    }
    this.scheduleFlush(workspaceId)
    return { ...created }
  }

  /** Updates title or favicon metadata for an already-recorded URL without altering visit count. */
  async updateMetadata(
    workspaceId: WorkspaceId,
    rawUrl: string,
    input: UpdateHistoryMetadataInput,
  ): Promise<void> {
    const normalized = normalizeHistoryUrl(rawUrl)
    if (!normalized) return

    const entries = await this.loadWorkspace(workspaceId)
    const existing = entries.find((entry) => entry.url === normalized)
    if (!existing) return

    let changed = false
    const cleanTitle = input.title?.trim().slice(0, MAX_HISTORY_TITLE_LENGTH)
    if (
      cleanTitle &&
      cleanTitle !== existing.title &&
      (!isUrlLikeTitle(cleanTitle, normalized) || isUrlLikeTitle(existing.title, normalized))
    ) {
      existing.title = cleanTitle
      changed = true
    }
    const cleanFavicon = input.faviconUrl?.trim().slice(0, MAX_HISTORY_FAVICON_LENGTH)
    if (cleanFavicon && cleanFavicon !== existing.faviconUrl) {
      existing.faviconUrl = cleanFavicon
      changed = true
    }
    if (changed) {
      this.scheduleFlush(workspaceId)
    }
  }

  /** Lists workspace history entries ordered by most recent visit, optionally filtered by query tokens. */
  async list(workspaceId: WorkspaceId, query = '', limit = 200): Promise<HistoryEntry[]> {
    const entries = await this.loadWorkspace(workspaceId)
    const ordered = [...entries].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
    const tokens = query
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)

    const filtered =
      tokens.length === 0
        ? ordered
        : ordered.filter((entry) => {
            const haystack = `${entry.title} ${entry.url}`.toLowerCase()
            return tokens.every((tok) => haystack.includes(tok))
          })

    return filtered.slice(0, Math.max(1, limit)).map((entry) => ({ ...entry }))
  }

  /** Deletes a single history entry from the workspace. */
  async deleteEntry(workspaceId: WorkspaceId, entryId: string): Promise<void> {
    const entries = await this.loadWorkspace(workspaceId)
    const idx = entries.findIndex((entry) => entry.id === entryId)
    if (idx < 0) return
    entries.splice(idx, 1)
    this.scheduleFlush(workspaceId)
  }

  /** Removes all browsing history for the given workspace and deletes its persisted file. */
  async clearWorkspace(workspaceId: WorkspaceId): Promise<void> {
    const timer = this.flushTimers.get(workspaceId)
    if (timer) {
      clearTimeout(timer)
      this.flushTimers.delete(workspaceId)
    }
    this.dirty.delete(workspaceId)
    this.cache.set(workspaceId, [])
    const prefix = `${workspaceId}|`
    for (const k of this.lastEntryIdByTab.keys()) {
      if (k.startsWith(prefix)) {
        this.lastEntryIdByTab.delete(k)
      }
    }
    const prevChain = this.writeChains.get(workspaceId) ?? Promise.resolve()
    const nextChain = prevChain
      .catch(() => undefined)
      .then(async () => {
        await rm(this.getFilePath(workspaceId), { force: true })
      })
      .catch(() => undefined)
    this.writeChains.set(workspaceId, nextChain)
    await nextChain
  }

  /** Immediately flushes all dirty workspace history files to disk. */
  async flushAll(): Promise<void> {
    for (const [workspaceId, timer] of this.flushTimers.entries()) {
      clearTimeout(timer)
      this.flushTimers.delete(workspaceId)
      this.dirty.add(workspaceId)
    }
    const pendingIds = [...this.dirty]
    await Promise.all(pendingIds.map((workspaceId) => this.flushWorkspace(workspaceId)))
  }
}
