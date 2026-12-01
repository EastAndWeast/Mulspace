import { useEffect, useMemo, useState } from 'react'
import {
  detectVisitorPlatformAsync,
  detectVisitorPlatformSync,
  fetchLatestReleaseManifest,
  PLATFORM_LABELS,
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
  href: string
  filename?: string
  isDirect: boolean
}

export interface ReleaseDownloadState {
  manifest: LatestReleaseManifest
  detectedPlatform: DownloadPlatformId | null
  primaryDownload: PrimaryDownloadState
  platformLinks: PlatformDownloadLink[]
}

const PLATFORM_ORDER: DownloadPlatformId[] = ['mac-arm64', 'mac-x64', 'win-x64']

export function useReleaseDownload(): ReleaseDownloadState {
  const [detectedPlatform, setDetectedPlatform] = useState<DownloadPlatformId | null>(() =>
    detectVisitorPlatformSync(),
  )
  const [manifest, setManifest] = useState<LatestReleaseManifest>(FALLBACK_MANIFEST)

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    void detectVisitorPlatformAsync().then((platform) => {
      if (active) {
        setDetectedPlatform(platform)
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

    const platformLinks: PlatformDownloadLink[] = PLATFORM_ORDER.map((id) => {
      const asset = manifest.platforms[id]
      return {
        id,
        label: PLATFORM_LABELS[id].short,
        href: asset?.url ?? GITHUB_RELEASES_URL,
        filename: asset?.filename,
        isDirect: Boolean(asset?.url),
      }
    })

    return {
      manifest,
      detectedPlatform,
      primaryDownload,
      platformLinks,
    }
  }, [detectedPlatform, manifest])
}
