import { createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  createServiceToken,
  type IKernelContext,
  type IKernelModule,
  type UpdateAsset,
  type UpdateState,
} from '@wb/contracts'
import { matchReleaseAsset } from './asset-matcher.js'
import { isNewerVersion } from './semver.js'

export const UpdateServiceToken = createServiceToken<UpdateService>('UpdateService')

export const DEFAULT_GITHUB_REPO = 'EastAndWeast/Mulspace'

const MAX_UPDATE_BYTES = 512 * 1024 * 1024
const MAX_REDIRECT_HOPS = 5
const PROGRESS_THROTTLE_MS = 350

const ALLOWED_UPDATE_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

const ALLOWED_ASSET_EXTENSIONS = ['.exe', '.zip', '.dmg', '.appimage', '.tar.gz']

export function isAllowedUpdateDownloadUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (parsed.protocol.toLowerCase() !== 'https:') return false
  const host = parsed.hostname.toLowerCase()
  return ALLOWED_UPDATE_HOSTS.has(host) || host.endsWith('.githubusercontent.com')
}

export function sanitizeUpdateAssetName(name: string): string | null {
  const base = basename(name.trim())
  if (!base || base === '.' || base === '..') return null
  if (!/^[A-Za-z0-9._-]+$/.test(base)) return null
  const lower = base.toLowerCase()
  if (!ALLOWED_ASSET_EXTENSIONS.some((ext) => lower.endsWith(ext))) return null
  return base
}

interface GitHubReleasePayload {
  tag_name?: string
  name?: string
  body?: string
  html_url?: string
  published_at?: string
  assets?: Array<{
    name?: string
    browser_download_url?: string
    size?: number
  }>
}

export interface UpdateServiceOptions {
  currentVersion: string
  repoSlug?: string
  getAutoCheckEnabled?: () => boolean
  getAutoDownloadEnabled?: () => boolean
  disableScheduler?: boolean
  fetchFn?: typeof fetch
  platform?: NodeJS.Platform
  arch?: string
  downloadDir?: string
  isStoreManaged?: boolean
  isAllowedDownloadUrl?: (url: string) => boolean
}

export class UpdateService implements IKernelModule {
  readonly id = 'updater'

  private ctx?: IKernelContext
  private readonly repoSlug: string
  private readonly fetchFn: typeof fetch
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly isAllowedUrl: (url: string) => boolean
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private intervalTimer: ReturnType<typeof setInterval> | null = null
  private downloadPromise: Promise<UpdateState> | null = null
  private downloadAbortController: AbortController | null = null
  private state: UpdateState

  constructor(private readonly options: UpdateServiceOptions) {
    this.repoSlug = options.repoSlug ?? DEFAULT_GITHUB_REPO
    this.fetchFn = options.fetchFn ?? fetch
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.isAllowedUrl = options.isAllowedDownloadUrl ?? isAllowedUpdateDownloadUrl
    this.state = {
      status: options.isStoreManaged ? 'up-to-date' : 'idle',
      currentVersion: options.currentVersion,
      latestVersion: options.isStoreManaged ? options.currentVersion : null,
      releaseUrl: `https://github.com/${this.repoSlug}/releases`,
      repoSlug: this.repoSlug,
      managedByStore: Boolean(options.isStoreManaged),
    }
  }

  init(ctx: IKernelContext): void {
    this.ctx = ctx
    ctx.services.register(UpdateServiceToken, this)

    if (!this.options.disableScheduler && !this.options.isStoreManaged) {
      this.startupTimer = setTimeout(() => {
        if (this.options.getAutoCheckEnabled?.() ?? true) {
          void this.checkForUpdates()
        }
      }, 8_000)

      this.intervalTimer = setInterval(() => {
        if (this.options.getAutoCheckEnabled?.() ?? true) {
          void this.checkForUpdates()
        }
      }, 6 * 60 * 60 * 1000)
    }
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer)
      this.intervalTimer = null
    }
    if (this.downloadAbortController) {
      this.downloadAbortController.abort()
      this.downloadAbortController = null
    }
  }

  getState(): UpdateState {
    return structuredClone(this.state)
  }

  async checkForUpdates(): Promise<UpdateState> {
    if (this.options.isStoreManaged) {
      this.setState({
        status: 'up-to-date',
        currentVersion: this.options.currentVersion,
        latestVersion: this.options.currentVersion,
        releaseUrl: `https://github.com/${this.repoSlug}/releases`,
        matchedAsset: null,
        checkedAt: Date.now(),
        repoSlug: this.repoSlug,
        managedByStore: true,
      })
      return this.getState()
    }

    if (this.state.status === 'downloading' || this.state.status === 'installing') {
      return this.getState()
    }

    this.setState({
      ...this.state,
      status: 'checking',
      error: undefined,
    })

    const apiUrl = `https://api.github.com/repos/${this.repoSlug}/releases/latest`
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 12_000)

    try {
      const res = await this.fetchFn(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Mulspace/${this.options.currentVersion}`,
        },
        signal: controller.signal,
      })

      if (res.status === 404) {
        this.setState({
          status: 'up-to-date',
          currentVersion: this.options.currentVersion,
          latestVersion: this.options.currentVersion,
          releaseUrl: `https://github.com/${this.repoSlug}/releases`,
          matchedAsset: null,
          checkedAt: Date.now(),
          repoSlug: this.repoSlug,
        })
        return this.getState()
      }

      if (!res.ok) {
        throw new Error(`GitHub Releases 查询失败 (HTTP ${res.status})`)
      }

      const payload = (await res.json()) as GitHubReleasePayload
      const latestRaw = (payload.tag_name ?? '').replace(/^v/i, '') || this.options.currentVersion
      const assets: UpdateAsset[] = (payload.assets ?? [])
        .filter((a) => a.name && a.browser_download_url)
        .map((a) => ({
          name: a.name!,
          downloadUrl: a.browser_download_url!,
          sizeBytes: a.size ?? 0,
        }))

      const hasUpdate = isNewerVersion(this.options.currentVersion, latestRaw)
      const matchedAsset = hasUpdate ? matchReleaseAsset(assets, this.platform, this.arch) : null

      if (!hasUpdate) {
        this.setState({
          status: 'up-to-date',
          currentVersion: this.options.currentVersion,
          latestVersion: latestRaw,
          releaseName: payload.name ?? `v${latestRaw}`,
          releaseNotes: payload.body?.slice(0, 1500),
          releaseUrl: payload.html_url ?? `https://github.com/${this.repoSlug}/releases`,
          matchedAsset: null,
          publishedAt: payload.published_at,
          checkedAt: Date.now(),
          repoSlug: this.repoSlug,
          downloadProgress: undefined,
          downloadedBytes: undefined,
          totalBytes: undefined,
          downloadedFilePath: null,
          downloadedVersion: null,
        })
        return this.getState()
      }

      const cachedFile = await this.findCachedInstaller(matchedAsset)
      if (cachedFile) {
        this.setState({
          status: 'downloaded',
          currentVersion: this.options.currentVersion,
          latestVersion: latestRaw,
          releaseName: payload.name ?? `v${latestRaw}`,
          releaseNotes: payload.body?.slice(0, 1500),
          releaseUrl: payload.html_url ?? `https://github.com/${this.repoSlug}/releases`,
          matchedAsset,
          publishedAt: payload.published_at,
          checkedAt: Date.now(),
          repoSlug: this.repoSlug,
          downloadProgress: 100,
          downloadedBytes: cachedFile.size,
          totalBytes: matchedAsset?.sizeBytes || cachedFile.size,
          downloadedFilePath: cachedFile.path,
          downloadedVersion: latestRaw,
        })
        return this.getState()
      }

      this.setState({
        status: 'available',
        currentVersion: this.options.currentVersion,
        latestVersion: latestRaw,
        releaseName: payload.name ?? `v${latestRaw}`,
        releaseNotes: payload.body?.slice(0, 1500),
        releaseUrl: payload.html_url ?? `https://github.com/${this.repoSlug}/releases`,
        matchedAsset,
        publishedAt: payload.published_at,
        checkedAt: Date.now(),
        repoSlug: this.repoSlug,
        downloadProgress: undefined,
        downloadedBytes: undefined,
        totalBytes: matchedAsset?.sizeBytes || undefined,
        downloadedFilePath: null,
        downloadedVersion: null,
      })

      if (matchedAsset && this.options.downloadDir && (this.options.getAutoDownloadEnabled?.() ?? true)) {
        void this.downloadUpdate()
      }
    } catch (err) {
      this.setState({
        ...this.state,
        status: 'error',
        checkedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      clearTimeout(timeout)
    }

    return this.getState()
  }

  async downloadUpdate(): Promise<UpdateState> {
    if (this.options.isStoreManaged) {
      return this.getState()
    }
    if (this.downloadPromise) {
      return this.downloadPromise
    }

    const asset = this.state.matchedAsset
    const downloadDir = this.options.downloadDir
    if (!asset || !downloadDir) {
      throw new Error('当前平台没有可静默下载的更新包，请前往 GitHub Releases 页面下载')
    }

    const safeName = sanitizeUpdateAssetName(asset.name)
    if (!safeName) {
      throw new Error('更新包文件名未通过安全校验')
    }
    if (!this.isAllowedUrl(asset.downloadUrl)) {
      throw new Error('更新包下载地址不在安全域名白名单中')
    }

    const run = this.performDownload(asset, safeName, downloadDir).finally(() => {
      if (this.downloadPromise === run) {
        this.downloadPromise = null
      }
    })
    this.downloadPromise = run
    return run
  }

  cancelDownload(): UpdateState {
    if (this.downloadAbortController) {
      this.downloadAbortController.abort()
      this.downloadAbortController = null
    }
    if (this.state.status === 'downloading') {
      this.setState({
        ...this.state,
        status: 'available',
        error: undefined,
        downloadProgress: undefined,
        downloadedBytes: undefined,
        downloadedFilePath: null,
        downloadedVersion: null,
      })
    }
    return this.getState()
  }

  markInstalling(): UpdateState {
    this.setState({
      ...this.state,
      status: 'installing',
      error: undefined,
    })
    return this.getState()
  }

  private async findCachedInstaller(
    asset: UpdateAsset | null,
  ): Promise<{ path: string; size: number } | null> {
    if (!asset || !this.options.downloadDir) return null
    const safeName = sanitizeUpdateAssetName(asset.name)
    if (!safeName) return null
    const targetPath = join(this.options.downloadDir, safeName)
    try {
      const info = await stat(targetPath)
      if (!info.isFile() || info.size <= 0) return null
      if (asset.sizeBytes > 0 && info.size !== asset.sizeBytes) return null
      return { path: targetPath, size: info.size }
    } catch {
      return null
    }
  }

  private async cleanupStaleFiles(downloadDir: string, keepNames: Set<string>): Promise<void> {
    try {
      const entries = await readdir(downloadDir)
      await Promise.allSettled(
        entries
          .filter((name) => !keepNames.has(name))
          .map((name) => rm(join(downloadDir, name), { recursive: true, force: true })),
      )
    } catch {
      // ignore cleanup failures
    }
  }

  private async fetchWithValidatedRedirects(
    initialUrl: string,
    signal: AbortSignal,
  ): Promise<Response> {
    let currentUrl = initialUrl
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      if (!this.isAllowedUrl(currentUrl)) {
        throw new Error('更新跳转域名不在安全白名单中')
      }
      const res = await this.fetchFn(currentUrl, {
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': `Mulspace/${this.options.currentVersion}`,
        },
        redirect: 'manual',
        signal,
      })
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) {
          throw new Error(`更新下载重定向缺少目标地址 (HTTP ${res.status})`)
        }
        try {
          await res.body?.cancel()
        } catch {
          // ignore
        }
        currentUrl = new URL(location, currentUrl).toString()
        continue
      }
      if (!res.ok) {
        throw new Error(`下载更新失败 (HTTP ${res.status})`)
      }
      return res
    }
    throw new Error('下载更新重定向次数过多')
  }

  private async performDownload(
    asset: UpdateAsset,
    safeName: string,
    downloadDir: string,
  ): Promise<UpdateState> {
    await mkdir(downloadDir, { recursive: true })
    const targetPath = join(downloadDir, safeName)
    const partPath = join(downloadDir, `${safeName}.part`)

    const cached = await this.findCachedInstaller(asset)
    if (cached) {
      this.setState({
        ...this.state,
        status: 'downloaded',
        error: undefined,
        downloadProgress: 100,
        downloadedBytes: cached.size,
        totalBytes: asset.sizeBytes || cached.size,
        downloadedFilePath: cached.path,
        downloadedVersion: this.state.latestVersion,
      })
      return this.getState()
    }

    await this.cleanupStaleFiles(downloadDir, new Set([safeName, `${safeName}.part`]))
    await rm(partPath, { force: true }).catch(() => undefined)

    const abortController = new AbortController()
    this.downloadAbortController = abortController

    this.setState({
      ...this.state,
      status: 'downloading',
      error: undefined,
      downloadProgress: 0,
      downloadedBytes: 0,
      totalBytes: asset.sizeBytes || undefined,
      downloadedFilePath: null,
      downloadedVersion: null,
    })

    let writer: ReturnType<typeof createWriteStream> | null = null
    try {
      const res = await this.fetchWithValidatedRedirects(asset.downloadUrl, abortController.signal)
      const headerLength = Number(res.headers.get('content-length') || '0')
      const expectedTotal = asset.sizeBytes > 0 ? asset.sizeBytes : headerLength > 0 ? headerLength : 0
      if (expectedTotal > MAX_UPDATE_BYTES) {
        throw new Error('更新包体积超出安全限制 (512 MB)')
      }

      if (!res.body) {
        throw new Error('下载响应体为空')
      }

      writer = createWriteStream(partPath, { flags: 'w' })
      const reader = res.body.getReader()
      let receivedBytes = 0
      let lastEmitAt = 0
      let lastPct = -1

      const writeChunk = (chunk: Uint8Array): Promise<void> =>
        new Promise((resolve, reject) => {
          if (!writer) {
            reject(new Error('写入流已关闭'))
            return
          }
          const ok = writer.write(chunk, (err) => {
            if (err) reject(err)
          })
          if (ok) {
            resolve()
          } else {
            writer.once('drain', resolve)
          }
        })

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue

        receivedBytes += value.byteLength
        if (receivedBytes > MAX_UPDATE_BYTES) {
          await reader.cancel().catch(() => undefined)
          throw new Error('更新包体积超出安全限制 (512 MB)')
        }

        await writeChunk(value)

        const pct =
          expectedTotal > 0 ? Math.min(99, Math.floor((receivedBytes / expectedTotal) * 100)) : 0
        const now = Date.now()
        if (now - lastEmitAt >= PROGRESS_THROTTLE_MS || pct >= lastPct + 2) {
          lastEmitAt = now
          lastPct = pct
          this.setState({
            ...this.state,
            status: 'downloading',
            downloadProgress: pct,
            downloadedBytes: receivedBytes,
            totalBytes: expectedTotal || undefined,
          })
        }
      }

      await new Promise<void>((resolve, reject) => {
        if (!writer) {
          resolve()
          return
        }
        writer.once('error', reject)
        writer.end(() => resolve())
      })
      writer = null

      if (receivedBytes <= 0 || (asset.sizeBytes > 0 && receivedBytes !== asset.sizeBytes)) {
        await rm(partPath, { force: true }).catch(() => undefined)
        throw new Error(
          `安装包完整性校验失败（预期 ${asset.sizeBytes} 字节，实际 ${receivedBytes} 字节）`,
        )
      }

      await rename(partPath, targetPath)

      this.setState({
        ...this.state,
        status: 'downloaded',
        error: undefined,
        downloadProgress: 100,
        downloadedBytes: receivedBytes,
        totalBytes: expectedTotal || receivedBytes,
        downloadedFilePath: targetPath,
        downloadedVersion: this.state.latestVersion,
      })
    } catch (err) {
      if (writer) {
        await new Promise<void>((resolve) => {
          writer?.destroy()
          resolve()
        })
        writer = null
      }
      await rm(partPath, { force: true }).catch(() => undefined)

      if (abortController.signal.aborted) {
        this.setState({
          ...this.state,
          status: 'available',
          error: undefined,
          downloadProgress: undefined,
          downloadedBytes: undefined,
          downloadedFilePath: null,
          downloadedVersion: null,
        })
      } else {
        this.setState({
          ...this.state,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
          downloadProgress: undefined,
          downloadedBytes: undefined,
          downloadedFilePath: null,
          downloadedVersion: null,
        })
      }
    } finally {
      if (this.downloadAbortController === abortController) {
        this.downloadAbortController = null
      }
    }

    return this.getState()
  }

  private setState(next: UpdateState): void {
    this.state = next
    this.ctx?.events.emit('update:state-changed', { state: structuredClone(this.state) })
  }
}
