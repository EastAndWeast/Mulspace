import { access, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'

export const MAX_FULL_PAGE_WIDTH = 4096
export const MAX_FULL_PAGE_HEIGHT = 16_384
export const HIGH_DPI_MAX_HEIGHT = 5000

export interface FullPageCaptureClip {
  x: number
  y: number
  width: number
  height: number
  scale: number
}

export function computeFullPageCaptureClip(
  contentWidth: number,
  contentHeight: number,
  deviceScaleFactor = 1,
): FullPageCaptureClip {
  const safeW = Number.isFinite(contentWidth) && contentWidth > 0 ? Math.ceil(contentWidth) : 1
  const safeH = Number.isFinite(contentHeight) && contentHeight > 0 ? Math.ceil(contentHeight) : 1
  const width = Math.min(MAX_FULL_PAGE_WIDTH, Math.max(1, safeW))
  const height = Math.min(MAX_FULL_PAGE_HEIGHT, Math.max(1, safeH))
  const safeDpr = Number.isFinite(deviceScaleFactor) && deviceScaleFactor > 0 ? deviceScaleFactor : 1
  const scale = height > HIGH_DPI_MAX_HEIGHT ? 1 : Math.min(2, Math.max(1, safeDpr))

  return {
    x: 0,
    y: 0,
    width,
    height,
    scale,
  }
}

export function formatCaptureTimestamp(date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export function buildCaptureFilename(
  prefix: 'long' | 'shot' | 'crop' | 'rec',
  ext: 'png' | 'webm',
  date = new Date(),
): string {
  return `mulspace-${prefix}-${formatCaptureTimestamp(date)}.${ext}`
}

export function sanitizeCaptureFilename(
  suggestedName: string | undefined,
  fallback: string,
  expectedExt: 'png' | 'webm',
): string {
  if (!suggestedName || !suggestedName.trim()) {
    return fallback
  }
  const base = basename(suggestedName.trim().replace(/\\/g, '/'))
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 180)
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback
  }
  const suffix = `.${expectedExt}`
  if (cleaned.toLowerCase().endsWith(suffix)) {
    return cleaned
  }
  return `${cleaned}${suffix}`
}

export function resolveCaptureSaveDir(
  configuredDir: string | undefined,
  fallbackDir: string,
): string {
  const trimmed = configuredDir?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : fallbackDir
}

export async function resolveUniqueCapturePath(dir: string, filename: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const dotIdx = filename.lastIndexOf('.')
  const stem = dotIdx > 0 ? filename.slice(0, dotIdx) : filename
  const ext = dotIdx > 0 ? filename.slice(dotIdx) : ''

  for (let index = 1; index <= 999; index++) {
    const candidateName = index === 1 ? filename : `${stem}-${index}${ext}`
    const candidatePath = join(dir, candidateName)
    try {
      await access(candidatePath)
    } catch {
      return candidatePath
    }
  }
  return join(dir, `${stem}-${Date.now()}${ext}`)
}
