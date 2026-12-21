import { useEffect, useMemo, useState } from 'react'
import {
  detectVisitorOsSync,
  detectVisitorPlatformAsync,
  detectVisitorPlatformSync,
  fetchLatestReleaseManifest,
  PLATFORM_LABELS,
  type VisitorOs,
} from '../lib/downloads'
import {
  FALLBACK_MANIFEST,
  GITHUB_RELEASES_URL,
  type DownloadPlatformId,
  type LatestReleaseManifest,
} from '../lib/release-schema'

export interface PrimaryDownloadState {
  href: string
  filename?: string
  isDirect: boolean
  label: string
  platformLabel: string | null
  version: string | null
}

export interface PlatformDownloadLink {
  id: DownloadPlatformId
  label: string
  buttonLabel: string
  href: string
  filename?: string
  isDirect: boolean
}

export interface ReleaseDownloadState {
  manifest: LatestReleaseManifest
  detectedOs: VisitorOs
  detectedPlatform: DownloadPlatformId | null
  primaryDownload: PrimaryDownloadState
  macDownloads: {
    arm64: PlatformDownloadLink
    x64: PlatformDownloadLink
  }
  winDownload: PlatformDownloadLink
  platformLinks: PlatformDownloadLink[]
}

const PLATFORM_ORDER: DownloadPlatformId[] = ['mac-arm64', 'mac-x64', 'win-x64']

export function useReleaseDownload(): ReleaseDownloadState {
  // Start with null so client hydration always matches SSR prerendered HTML.
  const [detectedPlatform, setDetectedPlatform] = useState<DownloadPlatformId | null>(null)
  const [detectedOs, setDetectedOs] = useState<VisitorOs>(null)
  const [manifest, setManifest] = useState<LatestReleaseManifest>(FALLBACK_MANIFEST)

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    setDetectedOs(detectVisitorOsSync())
    setDetectedPlatform(detectVisitorPlatformSync())

    void detectVisitorPlatformAsync().then((platform) => {
      if (active) {
        setDetectedPlatform(platform)
        if (platform === 'win-x64') {
          setDetectedOs('windows')
        } else if (platform === 'mac-arm64' || platform === 'mac-x64') {
          setDetectedOs('macos')
        }
      }
    })

    void fetchLatestReleaseManifest(controller.signal).then((nextManifest) => {
      if (active && !controller.signal.aborted) {
        setManifest(nextManifest)
      }
    })

    return () => {
      active = false
      controller.abort()
    }
  }, [])

  return useMemo(() => {
    const matchedAsset = detectedPlatform ? manifest.platforms[detectedPlatform] : undefined
    const primaryDownload: PrimaryDownloadState =
      detectedPlatform && matchedAsset
        ? {
            href: matchedAsset.url,
            filename: matchedAsset.filename,
            isDirect: true,
            label: PLATFORM_LABELS[detectedPlatform].button,
            platformLabel: PLATFORM_LABELS[detectedPlatform].short,
            version: manifest.version,
          }
        : {
            href: manifest.releaseUrl || GITHUB_RELEASES_URL,
            filename: undefined,
            isDirect: false,
            label: '下载 Mulspace',
            platformLabel: null,
            version: manifest.version,
          }

    const buildPlatformLink = (id: DownloadPlatformId): PlatformDownloadLink => {
      const asset = manifest.platforms[id]
      return {
        id,
        label: PLATFORM_LABELS[id].short,
        buttonLabel: PLATFORM_LABELS[id].button,
        href: asset?.url ?? GITHUB_RELEASES_URL,
        filename: asset?.filename,
        isDirect: Boolean(asset?.url),
      }
    }

    const macArm64 = buildPlatformLink('mac-arm64')
    const macX64 = buildPlatformLink('mac-x64')
    const winX64 = buildPlatformLink('win-x64')

    const platformLinks: PlatformDownloadLink[] = PLATFORM_ORDER.map((id) => buildPlatformLink(id))

    return {
      manifest,
      detectedOs,
      detectedPlatform,
      primaryDownload,
      macDownloads: { arm64: macArm64, x64: macX64 },
      winDownload: winX64,
      platformLinks,
    }
  }, [detectedOs, detectedPlatform, manifest])
}
