import { ArrowUpRight, Download } from 'lucide-react'
import type { PlatformDownloadLink } from '../hooks/useReleaseDownload'
import type { VisitorOs } from '../lib/downloads'

interface DownloadButtonsProps {
  detectedOs: VisitorOs
  macDownloads: {
    arm64: PlatformDownloadLink
    x64: PlatformDownloadLink
  }
  winDownload: PlatformDownloadLink
}

function DownloadLinkButton({
  item,
  primary,
}: {
  item: PlatformDownloadLink
  primary: boolean
}) {
  return (
    <a
      href={item.href}
      download={item.isDirect ? item.filename : undefined}
      target={item.isDirect ? undefined : '_blank'}
      rel={item.isDirect ? undefined : 'noopener noreferrer'}
      className={primary ? 'btn-dark btn-dark--hero' : 'btn-outline btn-outline--hero'}
    >
      <span>{item.buttonLabel}</span>
      {item.isDirect ? (
        <Download size={17} strokeWidth={2.2} aria-hidden="true" />
      ) : (
        <ArrowUpRight size={17} strokeWidth={2.2} aria-hidden="true" />
      )}
    </a>
  )
}

/**
 * Renders primary/secondary download CTAs while always presenting both
 * macOS Apple Silicon (arm64) and Intel (x64) packages explicitly.
 */
export function DownloadButtons({
  detectedOs,
  macDownloads,
  winDownload,
}: DownloadButtonsProps) {
  if (detectedOs === 'windows') {
    return (
      <>
        <DownloadLinkButton item={winDownload} primary />
        <DownloadLinkButton item={macDownloads.arm64} primary={false} />
        <DownloadLinkButton item={macDownloads.x64} primary={false} />
      </>
    )
  }

  return (
    <>
      <DownloadLinkButton item={macDownloads.arm64} primary />
      <DownloadLinkButton item={macDownloads.x64} primary={false} />
    </>
  )
}
