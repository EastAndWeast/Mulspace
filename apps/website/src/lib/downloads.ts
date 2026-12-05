import {
  buildManifestFromGitHubRelease,
  FALLBACK_MANIFEST,
  GITHUB_LATEST_API_URL,
  normalizeManifest,
  type DownloadPlatformId,
  type LatestReleaseManifest,
} from './release-schema'

export const PLATFORM_LABELS: Record<
  DownloadPlatformId,
  { short: string; button: string; hint: string }
> = {
  'mac-arm64': {
    short: 'macOS Apple 芯片 (arm64)',
    button: 'macOS · Apple 芯片 (arm64)',
    hint: 'Apple Silicon (M1–M4 / arm64)',
  },
  'mac-x64': {
    short: 'macOS Intel 芯片 (x64)',
    button: 'macOS · Intel 芯片 (x64)',
    hint: 'Intel 芯片 (x64)',
  },
  'win-x64': {
    short: 'Windows (x64)',
    button: '下载 Windows (x64)',
    hint: 'Windows x64 安装包',
  },
}

export type VisitorOs = 'macos' | 'windows' | null

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    platform?: string
    getHighEntropyValues?: (hints: string[]) => Promise<{
      platform?: string
      architecture?: string
    }>
  }
}

export function detectVisitorOsSync(): VisitorOs {
  if (typeof navigator === 'undefined') return null
  const nav = navigator as NavigatorWithUAData
  const ua = navigator.userAgent || ''
  const platform = nav.userAgentData?.platform || navigator.platform || ''
  const combined = `${platform} ${ua}`.toLowerCase()

  if (/iphone|ipad|ipod|android/.test(combined)) {
    return null
  }
  if (combined.includes('win')) return 'windows'
  if (combined.includes('mac')) return 'macos'
  return null
}

export function detectVisitorPlatformSync(): DownloadPlatformId | null {
  const os = detectVisitorOsSync()
  if (os === 'windows') return 'win-x64'
  // Freeze strings in macOS UA report "Intel Mac OS X" even on Apple Silicon;
  // default to arm64 while UI always displays both arm64 and x64 side by side.
  if (os === 'macos') return 'mac-arm64'
  return null
}

export async function detectVisitorPlatformAsync(): Promise<DownloadPlatformId | null> {
  const syncGuess = detectVisitorPlatformSync()
  if (typeof navigator === 'undefined') return syncGuess

  const nav = navigator as NavigatorWithUAData
  const uaData = nav.userAgentData
  if (!uaData?.getHighEntropyValues) {
    return syncGuess
  }

  try {
    const hints = await uaData.getHighEntropyValues(['platform', 'architecture'])
    const platform = (hints.platform || '').toLowerCase()
    const arch = (hints.architecture || '').toLowerCase()
    if (platform === 'windows') {
      return 'win-x64'
    }
    if (platform === 'macos') {
      if (arch === 'x86') return 'mac-x64'
      if (arch === 'arm') return 'mac-arm64'
      return 'mac-arm64'
    }
  } catch {
    // Fall back to synchronous UA heuristic when high-entropy hints are unavailable
  }

  return syncGuess
}

export async function fetchLatestReleaseManifest(
  signal?: AbortSignal,
): Promise<LatestReleaseManifest> {
  try {
    const localResp = await fetch('/downloads/latest.json', {
      signal,
      headers: { Accept: 'application/json' },
    })
    if (localResp.ok) {
      const contentType = localResp.headers.get('content-type') || ''
      if (contentType.includes('application/json')) {
        const parsed = normalizeManifest(await localResp.json())
        if (parsed && Object.keys(parsed.platforms).length > 0) {
          return parsed
        }
      }
    }
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') {
      return FALLBACK_MANIFEST
    }
  }

  try {
    const ghResp = await fetch(GITHUB_LATEST_API_URL, {
      signal,
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (ghResp.ok) {
      const parsed = buildManifestFromGitHubRelease(await ghResp.json())
      if (Object.keys(parsed.platforms).length > 0) {
        return parsed
      }
    }
  } catch {
    // Gracefully fall back to Releases page
  }

  return FALLBACK_MANIFEST
}
