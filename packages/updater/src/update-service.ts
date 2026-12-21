import { createHash, timingSafeEqual } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'

const nodeRequire = createRequire(import.meta.url)
type RmFn = (path: string, options?: { recursive?: boolean; force?: boolean }) => Promise<void>
let cachedRemoveNoAsar: RmFn | null = null

async function removePathNoAsar(targetPath: string): Promise<void> {
  if (!cachedRemoveNoAsar) {
    try {
      const origFs = nodeRequire('original-fs') as { promises?: { rm?: RmFn } }
      if (typeof origFs?.promises?.rm === 'function') {
        cachedRemoveNoAsar = (p, opts) => origFs.promises!.rm!(p, opts)
      }
    } catch {
      // Plain Node/Vitest environment without Electron's original-fs
    }
    if (!cachedRemoveNoAsar) {
      cachedRemoveNoAsar = (p, opts) => rm(p, opts)
    }
  }
  await cachedRemoveNoAsar(targetPath, { recursive: true, force: true })
}
import {
  createServiceToken,
  type IKernelContext,
  type IKernelModule,
  type UpdateAsset,
  type UpdateRemindMode,
  type UpdateState,
} from '@wb/contracts'
import { matchReleaseAsset } from './asset-matcher.js'
import { isNewerVersion } from './semver.js'

export const UpdateServiceToken = createServiceToken<UpdateService>('UpdateService')

export const DEFAULT_GITHUB_REPO = 'EastAndWeast/Mulspace'
export const SHA512_MANIFEST_ASSET_NAME = 'SHA512SUMS.txt'

const MAX_UPDATE_BYTES = 512 * 1024 * 1024
const MAX_MANIFEST_BYTES = 256 * 1024
const MAX_REDIRECT_HOPS = 5
const PROGRESS_THROTTLE_MS = 350

/** Normalizes a 128-character hex SHA-512 string, or returns null if invalid. */
export function normalizeSha512Hex(raw: string): string | null {
  const clean = raw.trim().toLowerCase()
  return /^[a-f0-9]{128}$/.test(clean) ? clean : null
}

/** Constant-time equality comparison for two normalized SHA-512 hex strings. */
export function isSha512Equal(expectedHex: string, actualHex: string): boolean {
  const a = normalizeSha512Hex(expectedHex)
  const b = normalizeSha512Hex(actualHex)
  if (!a || !b) return false
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
}

/** Parses a standard `sha512sum` manifest text into a filename -> sha512 hex map. */
export function parseSha512Manifest(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^([A-Fa-f0-9]{128})\s+\*?(.+)$/.exec(line)
    if (!match) continue
    const digest = normalizeSha512Hex(match[1]!)
    const safeName = sanitizeUpdateAssetName(match[2]!)
    if (digest && safeName) {
      out.set(safeName, digest)
    }
  }
  return out
}

/** Computes the lowercase hex SHA-512 digest of a file on disk using streaming I/O. */
export function computeFileSha512(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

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

const RELEASE_POLICY_COMMENT_RE = /<!--\s*mulspace-update\s*:\s*([\s\S]*?)-->/i

export interface ParsedReleaseUpdatePolicy {
  remindMode: UpdateRemindMode
  remindTitle?: string
  remindMessage?: string
  cleanNotes?: string
}

/**
 * Extracts author-controlled push reminder metadata from GitHub release notes.
 * Supports `<!-- mulspace-update: {"remindMode":"force",...} -->` or `[force-update]` / `[prompt-update]`.
 */
export function parseReleaseUpdatePolicy(rawBody?: string): ParsedReleaseUpdatePolicy {
  if (!rawBody || typeof rawBody !== 'string') {
    return { remindMode: 'silent' }
  }

  let remindMode: UpdateRemindMode = 'silent'
  let remindTitle: string | undefined
  let remindMessage: string | undefined

  const match = RELEASE_POLICY_COMMENT_RE.exec(rawBody)
  if (match && match[1]) {
    try {
      const parsed = JSON.parse(match[1].trim()) as {
        remindMode?: unknown
        remindTitle?: unknown
        remindMessage?: unknown
      }
      if (
        parsed.remindMode === 'silent' ||
        parsed.remindMode === 'prompt' ||
        parsed.remindMode === 'force'
      ) {
        remindMode = parsed.remindMode
      }
      if (typeof parsed.remindTitle === 'string' && parsed.remindTitle.trim()) {
        remindTitle = parsed.remindTitle.trim().slice(0, 120)
      }
      if (typeof parsed.remindMessage === 'string' && parsed.remindMessage.trim()) {
        remindMessage = parsed.remindMessage.trim().slice(0, 500)
      }
    } catch {
      // Ignore malformed JSON directive
    }
  }

  const stripped = rawBody
    .replace(RELEASE_POLICY_COMMENT_RE, '')
    .replace(/\[(?:force-update|prompt-update|remind-update)\]/gi, '')
    .trim()

  if (remindMode === 'silent') {
    if (/\[force-update\]/i.test(rawBody)) {
      remindMode = 'force'
    } else if (/\[(?:prompt-update|remind-update)\]/i.test(rawBody)) {
      remindMode = 'prompt'
    }
  }

  return {
    remindMode,
    ...(remindTitle ? { remindTitle } : {}),
    ...(remindMessage ? { remindMessage } : {}),
    ...(stripped ? { cleanNotes: stripped } : {}),
  }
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
  private latestManifestUrl: string | null = null
  private latestManifestError: string | null = null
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
    const timeout = setTimeout(() => controller.abort(), 15_000)

    try {
      const res = await this.fetchFn(apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Mulspace/${this.options.currentVersion}`,
        },
        signal: controller.signal,
      })

      if (res.status === 404) {
        this.latestManifestUrl = null
        this.latestManifestError = null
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
      const policy = parseReleaseUpdatePolicy(payload.body)
      const assets: UpdateAsset[] = (payload.assets ?? [])
        .filter((a) => a.name && a.browser_download_url)
        .map((a) => ({
          name: a.name!,
          downloadUrl: a.browser_download_url!,
          sizeBytes: a.size ?? 0,
        }))

      this.latestManifestUrl = null
      this.latestManifestError = null
      const hasUpdate = isNewerVersion(this.options.currentVersion, latestRaw)
      const matchedAsset = hasUpdate ? matchReleaseAsset(assets, this.platform, this.arch) : null

      if (hasUpdate && matchedAsset && !matchedAsset.sha512) {
        const manifestAsset = (payload.assets ?? []).find(
          (a) => a.name === SHA512_MANIFEST_ASSET_NAME && a.browser_download_url,
        )
        if (manifestAsset?.browser_download_url && this.isAllowedUrl(manifestAsset.browser_download_url)) {
          this.latestManifestUrl = manifestAsset.browser_download_url
          const manifestController = new AbortController()
          const manifestTimeout = setTimeout(() => manifestController.abort(), 15_000)
          try {
            const manifestMap = await this.fetchSha512Manifest(
              this.latestManifestUrl,
              manifestController.signal,
            )
            const expected = manifestMap.get(matchedAsset.name)
            if (expected) {
              matchedAsset.sha512 = expected
            }
          } catch (manifestErr) {
            this.latestManifestError =
              manifestErr instanceof Error ? manifestErr.message : String(manifestErr)
          } finally {
            clearTimeout(manifestTimeout)
          }
        }
      }

      if (!hasUpdate) {
        this.setState({
          status: 'up-to-date',
          currentVersion: this.options.currentVersion,
          latestVersion: latestRaw,
          releaseName: payload.name ?? `v${latestRaw}`,
          releaseNotes: policy.cleanNotes?.slice(0, 1500),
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
          downloadedSha512: null,
          remindMode: undefined,
          remindTitle: undefined,
          remindMessage: undefined,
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
          releaseNotes: policy.cleanNotes?.slice(0, 1500),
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
          downloadedSha512: cachedFile.sha512,
          remindMode: policy.remindMode,
          remindTitle: policy.remindTitle,
          remindMessage: policy.remindMessage,
        })
        return this.getState()
      }

      this.setState({
        status: 'available',
        currentVersion: this.options.currentVersion,
        latestVersion: latestRaw,
        releaseName: payload.name ?? `v${latestRaw}`,
        releaseNotes: policy.cleanNotes?.slice(0, 1500),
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
        downloadedSha512: null,
        remindMode: policy.remindMode,
        remindTitle: policy.remindTitle,
        remindMessage: policy.remindMessage,
      })

      if (
        matchedAsset?.sha512 &&
        this.options.downloadDir &&
        (this.options.getAutoDownloadEnabled?.() ?? true)
      ) {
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

  /** Restores update state after an in-app install is cancelled, errors, or reveals a manual installer. */
  restoreDownloadedState(): UpdateState {
    if (this.state.status === 'installing') {
      this.setState({
        ...this.state,
        status: this.state.downloadedFilePath ? 'downloaded' : 'available',
        error: undefined,
      })
    }
    return this.getState()
  }

  private async fetchSha512Manifest(
    manifestUrl: string,
    signal: AbortSignal,
  ): Promise<Map<string, string>> {
    const res = await this.fetchWithValidatedRedirects(manifestUrl, signal, 'text/plain, */*')
    const contentLength = Number(res.headers.get('content-length') || '0')
    if (contentLength > MAX_MANIFEST_BYTES) {
      throw new Error('校验清单体积超出限制')
    }
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) {
      throw new Error('校验清单体积超出限制')
    }
    return parseSha512Manifest(text)
  }

  private async findCachedInstaller(
    asset: UpdateAsset | null,
  ): Promise<{ path: string; size: number; sha512: string } | null> {
    if (!asset || !this.options.downloadDir) return null
    const expectedSha512 = normalizeSha512Hex(asset.sha512 ?? '')
    if (!expectedSha512) return null

    const safeName = sanitizeUpdateAssetName(asset.name)
    if (!safeName) return null
    const targetPath = join(this.options.downloadDir, safeName)
    try {
      const info = await stat(targetPath)
      if (!info.isFile() || info.size <= 0) return null
      if (asset.sizeBytes > 0 && info.size !== asset.sizeBytes) {
        await rm(targetPath, { force: true }).catch(() => undefined)
        return null
      }
      const actualSha512 = await computeFileSha512(targetPath)
      if (!isSha512Equal(expectedSha512, actualSha512)) {
        await rm(targetPath, { force: true }).catch(() => undefined)
        return null
      }
      return { path: targetPath, size: info.size, sha512: actualSha512 }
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
          .map((name) => removePathNoAsar(join(downloadDir, name))),
      )
    } catch {
      // ignore cleanup failures
    }
  }

  private async fetchWithValidatedRedirects(
    initialUrl: string,
    signal: AbortSignal,
    acceptHeader = 'application/octet-stream',
  ): Promise<Response> {
    let currentUrl = initialUrl
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      if (!this.isAllowedUrl(currentUrl)) {
        throw new Error('更新跳转域名不在安全白名单中')
      }
      const res = await this.fetchFn(currentUrl, {
        headers: {
          Accept: acceptHeader,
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
        downloadedSha512: cached.sha512,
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
      downloadedSha512: null,
    })

    let writer: ReturnType<typeof createWriteStream> | null = null
    try {
      let expectedSha512 = normalizeSha512Hex(asset.sha512 ?? '')
      if (!expectedSha512 && this.latestManifestUrl && this.isAllowedUrl(this.latestManifestUrl)) {
        const retryController = new AbortController()
        const retryTimeout = setTimeout(() => retryController.abort(), 15_000)
        const onParentAbort = (): void => {
          retryController.abort()
        }
        abortController.signal.addEventListener('abort', onParentAbort, { once: true })
        try {
          const manifestMap = await this.fetchSha512Manifest(
            this.latestManifestUrl,
            retryController.signal,
          )
          const retried = manifestMap.get(asset.name)
          const normalized = retried ? normalizeSha512Hex(retried) : null
          if (normalized) {
            asset.sha512 = normalized
            if (this.state.matchedAsset && this.state.matchedAsset.name === asset.name) {
              this.state.matchedAsset.sha512 = normalized
            }
            this.latestManifestError = null
            expectedSha512 = normalized
          }
        } catch (retryErr) {
          const msg = retryErr instanceof Error ? retryErr.message : String(retryErr)
          this.latestManifestError = msg
          if (!abortController.signal.aborted) {
            throw new Error(`无法下载 SHA-512 校验清单（${msg}），请检查网络或系统代理后重试`)
          }
        } finally {
          clearTimeout(retryTimeout)
          abortController.signal.removeEventListener('abort', onParentAbort)
        }
      }
      if (!expectedSha512) {
        if (this.latestManifestError && !abortController.signal.aborted) {
          throw new Error(
            `无法下载 SHA-512 校验清单（${this.latestManifestError}），请检查网络或系统代理后重试`,
          )
        }
        throw new Error('发布版本缺少 SHA-512 校验清单，已拒绝下载安装包')
      }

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
      const hasher = createHash('sha512')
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

        hasher.update(value)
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

      const actualSha512 = hasher.digest('hex')
      if (!isSha512Equal(expectedSha512, actualSha512)) {
        await rm(partPath, { force: true }).catch(() => undefined)
        throw new Error('安装包 SHA-512 完整性校验失败，文件可能已损坏或被篡改')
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
        downloadedSha512: actualSha512,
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
          downloadedSha512: null,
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
          downloadedSha512: null,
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
