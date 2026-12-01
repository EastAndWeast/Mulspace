export const GITHUB_RELEASES_URL = 'https://github.com/EastAndWeast/Mulspace/releases'
export const GITHUB_LATEST_API_URL =
  'https://api.github.com/repos/EastAndWeast/Mulspace/releases/latest'

export type DownloadPlatformId = 'mac-arm64' | 'mac-x64' | 'win-x64'

export interface ReleaseAssetEntry {
  filename: string
  url: string
  size?: number
  sha512?: string
}

export interface LatestReleaseManifest {
  version: string | null
  publishedAt: string | null
  source: 'r2' | 'github' | 'fallback'
  releaseUrl: string
  checksumsUrl?: string
  platforms: Partial<Record<DownloadPlatformId, ReleaseAssetEntry>>
}

export const FALLBACK_MANIFEST: LatestReleaseManifest = {
  version: null,
  publishedAt: null,
  source: 'fallback',
  releaseUrl: GITHUB_RELEASES_URL,
  platforms: {},
}

export function isDownloadPlatformId(value: string): value is DownloadPlatformId {
  return value === 'mac-arm64' || value === 'mac-x64' || value === 'win-x64'
}

export function isSafeReleaseFilename(name: string): boolean {
  if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) {
    return false
  }
  return /^[A-Za-z0-9._-]+\.(dmg|exe|zip|appx|txt)$/.test(name)
}

interface RawGitHubAsset {
  name?: unknown
  browser_download_url?: unknown
  size?: unknown
}

function toAssetEntry(asset: RawGitHubAsset | undefined): ReleaseAssetEntry | undefined {
  if (!asset) return undefined
  const name = typeof asset.name === 'string' ? asset.name : ''
  const url = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : ''
  if (!name || !url || !url.startsWith('https://')) return undefined
  return {
    filename: name,
    url,
    size: typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : undefined,
  }
}

export function buildManifestFromGitHubRelease(raw: unknown): LatestReleaseManifest {
  if (!raw || typeof raw !== 'object') {
    return { ...FALLBACK_MANIFEST, platforms: {} }
  }

  const record = raw as Record<string, unknown>
  const tagName = typeof record.tag_name === 'string' ? record.tag_name.trim() : ''
  const version = tagName ? tagName.replace(/^v/i, '') : null
  const publishedAt =
    typeof record.published_at === 'string' && record.published_at ? record.published_at : null
  const releaseUrl =
    typeof record.html_url === 'string' && record.html_url.startsWith('https://')
      ? record.html_url
      : GITHUB_RELEASES_URL

  const rawAssets = Array.isArray(record.assets) ? (record.assets as RawGitHubAsset[]) : []
  const validAssets = rawAssets
    .map((item) => ({
      raw: item,
      lower: typeof item?.name === 'string' ? item.name.toLowerCase() : '',
    }))
    .filter((item) => item.lower.length > 0)

  const findAsset = (predicate: (lower: string) => boolean): ReleaseAssetEntry | undefined => {
    const matched = validAssets.find((item) => predicate(item.lower))
    return toAssetEntry(matched?.raw)
  }

  const platforms: Partial<Record<DownloadPlatformId, ReleaseAssetEntry>> = {}

  const macArm64 =
    findAsset((name) => name.endsWith('.dmg') && name.includes('arm64')) ??
    findAsset((name) => name.endsWith('.zip') && name.includes('mac') && name.includes('arm64'))
  if (macArm64) platforms['mac-arm64'] = macArm64

  const macX64 =
    findAsset((name) => name.endsWith('.dmg') && name.includes('x64')) ??
    findAsset((name) => name.endsWith('.zip') && name.includes('mac') && name.includes('x64'))
  if (macX64) platforms['mac-x64'] = macX64

  const winX64 =
    findAsset((name) => name.endsWith('.exe')) ??
    findAsset((name) => name.endsWith('.zip') && name.includes('win'))
  if (winX64) platforms['win-x64'] = winX64

  const checksums = findAsset((name) => name === 'sha512sums.txt')

  return {
    version,
    publishedAt,
    source: Object.keys(platforms).length > 0 ? 'github' : 'fallback',
    releaseUrl,
    checksumsUrl: checksums?.url,
    platforms,
  }
}

export function normalizeManifest(raw: unknown): LatestReleaseManifest | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const source =
    record.source === 'r2' || record.source === 'github' || record.source === 'fallback'
      ? record.source
      : null
  if (!source) return null

  const platforms: Partial<Record<DownloadPlatformId, ReleaseAssetEntry>> = {}
  if (record.platforms && typeof record.platforms === 'object') {
    for (const [key, value] of Object.entries(record.platforms as Record<string, unknown>)) {
      if (!isDownloadPlatformId(key) || !value || typeof value !== 'object') continue
      const entry = value as Record<string, unknown>
      const filename = typeof entry.filename === 'string' ? entry.filename : ''
      const url = typeof entry.url === 'string' ? entry.url : ''
      if (!filename || !url) continue
      platforms[key] = {
        filename,
        url,
        size: typeof entry.size === 'number' && Number.isFinite(entry.size) ? entry.size : undefined,
        sha512: typeof entry.sha512 === 'string' ? entry.sha512 : undefined,
      }
    }
  }

  return {
    version: typeof record.version === 'string' ? record.version : null,
    publishedAt: typeof record.publishedAt === 'string' ? record.publishedAt : null,
    source,
    releaseUrl:
      typeof record.releaseUrl === 'string' && record.releaseUrl.startsWith('https://')
        ? record.releaseUrl
        : GITHUB_RELEASES_URL,
    checksumsUrl: typeof record.checksumsUrl === 'string' ? record.checksumsUrl : undefined,
    platforms,
  }
}
