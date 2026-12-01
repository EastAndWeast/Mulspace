import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { DownloadRecord } from '@wb/contracts'
import {
  DownloadManager,
  isDangerousDownloadFile,
  resolveUniqueDownloadPath,
  sanitizeDownloadFilename,
  type DownloadItemLike,
} from '../download-manager.js'

class MockDownloadItem extends EventEmitter implements DownloadItemLike {
  private savePath = ''
  private paused = false
  private resumable = true
  private receivedBytes = 0

  constructor(
    private readonly filename: string,
    private readonly url: string,
    private readonly totalBytes: number,
  ) {
    super()
  }

  getFilename(): string {
    return this.filename
  }
  getURL(): string {
    return this.url
  }
  getMimeType(): string {
    return 'application/octet-stream'
  }
  getTotalBytes(): number {
    return this.totalBytes
  }
  getReceivedBytes(): number {
    return this.receivedBytes
  }
  getSavePath(): string {
    return this.savePath
  }
  setSavePath(path: string): void {
    this.savePath = path
  }
  isPaused(): boolean {
    return this.paused
  }
  canResume(): boolean {
    return this.resumable
  }
  pause(): void {
    this.paused = true
  }
  resume(): void {
    this.paused = false
  }
  cancel(): void {
    this.resumable = false
    this.emit('done', {}, 'cancelled')
  }

  emitProgress(received: number): void {
    this.receivedBytes = received
    this.emit('updated', {}, 'progressing')
  }

  emitComplete(): void {
    this.receivedBytes = this.totalBytes
    this.resumable = false
    this.emit('done', {}, 'completed')
  }
}

describe('download-manager', () => {
  it('resolves non-colliding filenames cleanly', () => {
    const existing = new Set(['/tmp/dl/report.pdf', '/tmp/dl/report (1).pdf'])
    expect(resolveUniqueDownloadPath('/tmp/dl', 'new.zip', (p) => existing.has(p))).toBe(
      '/tmp/dl/new.zip',
    )
    expect(resolveUniqueDownloadPath('/tmp/dl', 'report.pdf', (p) => existing.has(p))).toBe(
      '/tmp/dl/report (2).pdf',
    )
    expect(resolveUniqueDownloadPath('/tmp/dl', '../bad:name?.dmg', () => false)).toBe(
      '/tmp/dl/bad_name_.dmg',
    )
  })

  it('tracks multiple simultaneous downloads with progress, pause/resume, cancel, and clearCompleted', () => {
    let latest: DownloadRecord[] = []
    const mgr = new DownloadManager({
      getDownloadsDir: () => '/tmp/dl',
      onChange: (records) => {
        latest = records
      },
      openPath: async () => '',
      showItemInFolder: () => undefined,
      existsFn: () => false,
    })

    const itemA = new MockDownloadItem('installer.dmg', 'https://example.com/a.dmg', 1000)
    const itemB = new MockDownloadItem('archive.zip', 'https://example.com/b.zip', 2000)

    const recA = mgr.attachDownload('ws_1', itemA)
    const recB = mgr.attachDownload('ws_2', itemB)
    expect(latest).toHaveLength(2)

    itemA.emitProgress(400)
    itemB.emitProgress(1000)

    mgr.pause(recA.id)
    expect(mgr.list().find((d) => d.id === recA.id)?.status).toBe('paused')
    mgr.resume(recA.id)
    expect(mgr.list().find((d) => d.id === recA.id)?.status).toBe('progressing')

    itemA.emitComplete()
    mgr.cancel(recB.id)

    const afterDone = mgr.list()
    expect(afterDone.find((d) => d.id === recA.id)?.status).toBe('completed')
    expect(afterDone.find((d) => d.id === recA.id)?.receivedBytes).toBe(1000)
    expect(afterDone.find((d) => d.id === recB.id)?.status).toBe('cancelled')

    const afterClear = mgr.clearCompleted()
    expect(afterClear).toHaveLength(0)
  })

  it('strips RTL/bidi spoof characters and flags dangerous executable download types', () => {
    expect(sanitizeDownloadFilename('invoice_\u202Egpj.exe')).toBe('invoice_gpj.exe')
    expect(sanitizeDownloadFilename('normal\u200F-doc.pdf')).toBe('normal-doc.pdf')
    expect(isDangerousDownloadFile('payload.command')).toBe(true)
    expect(isDangerousDownloadFile('installer.dmg')).toBe(true)
    expect(isDangerousDownloadFile('evil\u202Etxt.exe')).toBe(true)
    expect(isDangerousDownloadFile('report.pdf')).toBe(false)
    expect(isDangerousDownloadFile('archive.zip')).toBe(false)
  })
})
