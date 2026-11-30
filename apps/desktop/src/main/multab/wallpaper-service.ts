import type { WallpaperPresetInfo } from '@wb/contracts'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

const BING_ARCHIVE_URL = 'https://cn.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN'
const BING_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const MAX_CUSTOM_WALLPAPER_BYTES = 8 * 1024 * 1024

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
}

interface BingArchiveItem {
  url?: string
  urlbase?: string
  title?: string
  copyright?: string
}

interface BingArchiveResponse {
  images?: BingArchiveItem[]
}

let cachedBingList: WallpaperPresetInfo[] = []
let cachedBingAt = 0

export function sanitizeBingImageUrl(rawUrl?: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = trimmed.startsWith('/') ? new URL(trimmed, 'https://cn.bing.com') : new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol.toLowerCase() !== 'https:') return null
  const host = parsed.hostname.toLowerCase()
  if (host !== 'cn.bing.com' && !host.endsWith('.bing.com')) return null
  return parsed.toString()
}

export async function listBingWallpapers(
  options: { forceRefresh?: boolean; fetchFn?: typeof fetch } = {},
): Promise<WallpaperPresetInfo[]> {
  const fetchFn = options.fetchFn ?? fetch
  const now = Date.now()
  if (
    !options.forceRefresh &&
    !options.fetchFn &&
    cachedBingList.length > 0 &&
    now - cachedBingAt < BING_CACHE_TTL_MS
  ) {
    return cachedBingList
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6_000)

  try {
    const res = await fetchFn(BING_ARCHIVE_URL, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mulspace/1.0',
      },
      signal: controller.signal,
    })
    if (!res.ok) {
      return options.fetchFn ? [] : cachedBingList
    }
    const data = (await res.json()) as BingArchiveResponse
    const items = Array.isArray(data.images) ? data.images : []
    const parsed: WallpaperPresetInfo[] = []

    for (let i = 0; i < items.length; i++) {
      const entry = items[i]
      if (!entry) continue
      const candidateUrl = entry.url ?? (entry.urlbase ? `${entry.urlbase}_1920x1080.jpg` : '')
      const safeUrl = sanitizeBingImageUrl(candidateUrl)
      if (!safeUrl) continue
      const rawTitle = entry.title?.trim() || ''
      const rawCopyright = entry.copyright?.trim() || ''
      const shortName = rawTitle || rawCopyright.split('(')[0]?.trim() || `必应每日壁纸 ${i + 1}`
      parsed.push({
        id: `bing:${i}`,
        name: shortName,
        source: 'bing',
        imageUrl: safeUrl,
        credit: rawCopyright || rawTitle || undefined,
      })
    }

    if (!options.fetchFn && parsed.length > 0) {
      cachedBingList = parsed
      cachedBingAt = Date.now()
    }
    return parsed
  } catch {
    return options.fetchFn ? [] : cachedBingList
  } finally {
    clearTimeout(timer)
  }
}

export async function saveCustomWallpaperFromFile(
  sourcePath: string,
  wallpapersDir: string,
): Promise<{ fileName: string; dataUrl: string }> {
  const ext = extname(sourcePath).toLowerCase()
  const mime = MIME_BY_EXT[ext]
  if (!mime) {
    throw new Error('仅支持 PNG、JPG、JPEG 或 WebP 格式的图片作为壁纸')
  }

  const info = await stat(sourcePath)
  if (!info.isFile() || info.size <= 0) {
    throw new Error('所选壁纸文件无效')
  }
  if (info.size > MAX_CUSTOM_WALLPAPER_BYTES) {
    throw new Error('壁纸图片不能超过 8 MB')
  }

  const bytes = await readFile(sourcePath)
  await mkdir(wallpapersDir, { recursive: true })

  // Remove old custom wallpaper files cleanly before saving the new one
  try {
    const existing = await readdir(wallpapersDir)
    await Promise.allSettled(
      existing
        .filter((f) => f.startsWith('custom.'))
        .map((f) => rm(join(wallpapersDir, f), { force: true })),
    )
  } catch {
    // ignore
  }

  const fileName = `custom${ext}`
  await writeFile(join(wallpapersDir, fileName), bytes)
  return {
    fileName,
    dataUrl: `data:${mime};base64,${bytes.toString('base64')}`,
  }
}

export async function readCustomWallpaperDataUrl(
  wallpapersDir: string,
  fileName?: string | null,
): Promise<string | null> {
  if (!fileName) return null
  const safeName = basename(fileName.trim())
  const ext = extname(safeName).toLowerCase()
  const mime = MIME_BY_EXT[ext]
  if (!mime || !safeName.startsWith('custom.')) return null

  const fullPath = join(wallpapersDir, safeName)
  try {
    const info = await stat(fullPath)
    if (!info.isFile() || info.size <= 0 || info.size > MAX_CUSTOM_WALLPAPER_BYTES) {
      return null
    }
    const bytes = await readFile(fullPath)
    return `data:${mime};base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}
