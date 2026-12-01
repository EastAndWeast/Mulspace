import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { DownloadRecord, DownloadStatus, WorkspaceId } from '@wb/contracts'

const BIDI_AND_CONTROL_RE = /[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g

export const DANGEROUS_DOWNLOAD_EXTENSIONS = new Set([
  '.app',
  '.dmg',
  '.pkg',
  '.mpkg',
  '.command',
  '.sh',
  '.zsh',
  '.bash',
  '.osa',
  '.scpt',
  '.applescript',
  '.workflow',
  '.action',
  '.exe',
  '.msi',
  '.msp',
  '.bat',
  '.cmd',
  '.com',
  '.scr',
  '.pif',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.ps1',
  '.hta',
  '.lnk',
  '.jar',
  '.reg',
  '.cpl',
  '.dll',
  '.so',
  '.dylib',
])

export function isDangerousDownloadFile(filePathOrName: string): boolean {
  const clean = filePathOrName.replace(BIDI_AND_CONTROL_RE, '').trim().toLowerCase()
  const ext = extname(clean)
  return Boolean(ext && DANGEROUS_DOWNLOAD_EXTENSIONS.has(ext))
}

export function sanitizeDownloadFilename(rawFileName: string): string {
  const noBidi = rawFileName.replace(BIDI_AND_CONTROL_RE, '').trim()
  const leaf = basename(noBidi.replace(/\\/g, '/'))
  const sanitized = leaf.replace(/[\\/:*?"<>|]/g, '_').replace(BIDI_AND_CONTROL_RE, '')
  return sanitized && sanitized !== '.' && sanitized !== '..' ? sanitized : 'download'
}

export function applyMacOsQuarantine(filePath: string): boolean {
  if (process.platform !== 'darwin' || !filePath || !existsSync(filePath)) {
    return false
  }
  const tsHex = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0')
  const val = `0083;${tsHex};Mulspace;${randomUUID().toUpperCase()}`
  try {
    execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', val, filePath], {
      stdio: 'ignore',
    })
    return true
  } catch {
    try {
      execFileSync('xattr', ['-w', 'com.apple.quarantine', val, filePath], {
        stdio: 'ignore',
      })
      return true
    } catch {
      return false
    }
  }
}

export interface DownloadItemLike {
  getFilename(): string
  getURL(): string
  getMimeType(): string
  getTotalBytes(): number
  getReceivedBytes(): number
  getSavePath(): string
  setSavePath(path: string): void
  isPaused(): boolean
  canResume(): boolean
  pause(): void
  resume(): void
  cancel(): void
  on(event: 'updated', listener: (event: unknown, state: 'progressing' | 'interrupted') => void): unknown
  on(event: 'done', listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown
}

export interface DownloadManagerOptions {
  getDownloadsDir: () => string
  onChange: (records: DownloadRecord[]) => void
  openPath: (filePath: string) => Promise<string>
  showItemInFolder: (filePath: string) => void
  triggerRetryUrl?: (workspaceId: WorkspaceId, url: string) => void
  existsFn?: (filePath: string) => boolean
  maxRecords?: number
}

export function resolveUniqueDownloadPath(
  dir: string,
  rawFileName: string,
  existsFn: (filePath: string) => boolean = existsSync,
): string {
  const cleanName = sanitizeDownloadFilename(rawFileName)
  const candidate = join(dir, cleanName)
  if (!existsFn(candidate)) {
    return candidate
  }
  const ext = extname(cleanName)
  const stem = ext ? cleanName.slice(0, -ext.length) : cleanName
  for (let i = 1; i < 1000; i++) {
    const next = join(dir, `${stem} (${i})${ext}`)
    if (!existsFn(next)) {
      return next
    }
  }
  return join(dir, `${stem}-${Date.now()}${ext}`)
}

export class DownloadManager {
  private readonly records = new Map<string, DownloadRecord>()
  private readonly activeItems = new Map<string, DownloadItemLike>()
  private readonly speedTrackers = new Map<string, { lastBytes: number; lastTs: number }>()
  private broadcastTimer: ReturnType<typeof setTimeout> | null = null
  private readonly maxRecords: number

  constructor(private readonly options: DownloadManagerOptions) {
    this.maxRecords = options.maxRecords ?? 100
  }

  attachDownload(workspaceId: WorkspaceId, item: DownloadItemLike): DownloadRecord {
    const id = `dl_${randomUUID().slice(0, 8)}`
    const now = Date.now()
    const rawFileName = item.getFilename() || 'download'
    const existingSavePath = item.getSavePath()
    const savePath =
      existingSavePath ||
      resolveUniqueDownloadPath(
        this.options.getDownloadsDir(),
        rawFileName,
        this.options.existsFn,
      )

    if (!existingSavePath) {
      item.setSavePath(savePath)
    }

    const record: DownloadRecord = {
      id,
      workspaceId,
      fileName: basename(savePath) || rawFileName,
      url: item.getURL(),
      savePath,
      mimeType: item.getMimeType() || 'application/octet-stream',
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      speedBytesPerSec: 0,
      status: item.isPaused() ? 'paused' : 'progressing',
      canResume: item.canResume(),
      isDangerous: isDangerousDownloadFile(savePath),
      startedAt: now,
      updatedAt: now,
    }
    let quarantined = applyMacOsQuarantine(savePath)

    this.records.set(id, record)
    this.activeItems.set(id, item)
    this.speedTrackers.set(id, { lastBytes: record.receivedBytes, lastTs: now })
    this.pruneOldRecords()
    this.emitNow()

    item.on('updated', (_ev, state) => {
      const rec = this.records.get(id)
      if (!rec) return
      const prevStatus = rec.status
      const ts = Date.now()
      const received = item.getReceivedBytes()
      const total = item.getTotalBytes()
      const tracker = this.speedTrackers.get(id)
      if (tracker) {
        const dtMs = ts - tracker.lastTs
        if (dtMs >= 250) {
          const delta = Math.max(0, received - tracker.lastBytes)
          rec.speedBytesPerSec = item.isPaused() ? 0 : Math.round((delta * 1000) / dtMs)
          tracker.lastBytes = received
          tracker.lastTs = ts
        } else if (item.isPaused()) {
          rec.speedBytesPerSec = 0
        }
      }

      const nextStatus: DownloadStatus = item.isPaused()
        ? 'paused'
        : state === 'interrupted'
          ? 'interrupted'
          : 'progressing'

      rec.receivedBytes = received
      rec.totalBytes = total
      rec.canResume = item.canResume()
      rec.status = nextStatus
      rec.updatedAt = ts
      if (item.getSavePath()) {
        rec.savePath = item.getSavePath()
        rec.fileName = basename(rec.savePath) || rec.fileName
        rec.isDangerous = isDangerousDownloadFile(rec.savePath)
      }
      if (!quarantined && rec.savePath) {
        quarantined = applyMacOsQuarantine(rec.savePath)
      }

      if (nextStatus !== prevStatus) {
        this.emitNow()
      } else {
        this.scheduleBroadcast()
      }
    })

    item.on('done', (_ev, state) => {
      this.activeItems.delete(id)
      this.speedTrackers.delete(id)
      const rec = this.records.get(id)
      if (!rec) return
      const ts = Date.now()
      rec.receivedBytes = item.getReceivedBytes()
      rec.totalBytes = item.getTotalBytes()
      rec.speedBytesPerSec = 0
      rec.canResume = false
      rec.updatedAt = ts
      if (item.getSavePath()) {
        rec.savePath = item.getSavePath()
        rec.fileName = basename(rec.savePath) || rec.fileName
        rec.isDangerous = isDangerousDownloadFile(rec.savePath)
      }
      if (state === 'completed') {
        rec.status = 'completed'
        rec.completedAt = ts
        if (rec.totalBytes === 0 && rec.receivedBytes > 0) {
          rec.totalBytes = rec.receivedBytes
        }
        applyMacOsQuarantine(rec.savePath)
      } else if (state === 'cancelled') {
        rec.status = 'cancelled'
      } else {
        rec.status = 'interrupted'
      }
      this.emitNow()
    })

    return structuredClone(record)
  }

  list(): DownloadRecord[] {
    return [...this.records.values()]
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((r) => structuredClone(r))
  }

  pause(downloadId: string): void {
    const item = this.activeItems.get(downloadId)
    const rec = this.records.get(downloadId)
    if (!item || !rec) return
    if (!item.isPaused()) {
      item.pause()
      rec.status = 'paused'
      rec.speedBytesPerSec = 0
      rec.updatedAt = Date.now()
      this.emitNow()
    }
  }

  resume(downloadId: string): void {
    const item = this.activeItems.get(downloadId)
    const rec = this.records.get(downloadId)
    if (!item || !rec) return
    if (item.canResume()) {
      item.resume()
      rec.status = 'progressing'
      rec.updatedAt = Date.now()
      this.emitNow()
    }
  }

  cancel(downloadId: string): void {
    const item = this.activeItems.get(downloadId)
    const rec = this.records.get(downloadId)
    if (item) {
      item.cancel()
    }
    if (rec && (rec.status === 'progressing' || rec.status === 'paused' || rec.status === 'interrupted')) {
      rec.status = 'cancelled'
      rec.speedBytesPerSec = 0
      rec.canResume = false
      rec.updatedAt = Date.now()
      this.activeItems.delete(downloadId)
      this.speedTrackers.delete(downloadId)
      this.emitNow()
    }
  }

  retry(downloadId: string): void {
    const rec = this.records.get(downloadId)
    if (!rec || !rec.url) return
    this.options.triggerRetryUrl?.(rec.workspaceId, rec.url)
  }

  openFile(downloadId: string): Promise<string> {
    const rec = this.records.get(downloadId)
    if (!rec?.savePath) return Promise.resolve('文件不存在')
    return this.options.openPath(rec.savePath)
  }

  showInFolder(downloadId: string): void {
    const rec = this.records.get(downloadId)
    if (rec?.savePath) {
      this.options.showItemInFolder(rec.savePath)
    }
  }

  remove(downloadId: string): DownloadRecord[] {
    if (this.activeItems.has(downloadId)) {
      this.cancel(downloadId)
    }
    this.records.delete(downloadId)
    this.emitNow()
    return this.list()
  }

  clearCompleted(): DownloadRecord[] {
    for (const [id, rec] of this.records.entries()) {
      if (rec.status === 'completed' || rec.status === 'cancelled' || rec.status === 'interrupted') {
        this.records.delete(id)
      }
    }
    this.emitNow()
    return this.list()
  }

  private pruneOldRecords(): void {
    if (this.records.size <= this.maxRecords) return
    const sorted = [...this.records.values()].sort((a, b) => a.startedAt - b.startedAt)
    for (const rec of sorted) {
      if (this.records.size <= this.maxRecords) break
      if (rec.status !== 'progressing' && rec.status !== 'paused') {
        this.records.delete(rec.id)
      }
    }
  }

  private scheduleBroadcast(): void {
    if (this.broadcastTimer) return
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null
      this.options.onChange(this.list())
    }, 180)
  }

  private emitNow(): void {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer)
      this.broadcastTimer = null
    }
    this.options.onChange(this.list())
  }
}
