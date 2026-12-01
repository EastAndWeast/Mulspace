import type { WorkspaceId } from '@wb/contracts'

export const MAX_FAVICON_DATA_URL_BYTES = 96 * 1024
export const MAX_FAVICON_DATA_URL_CHARS = 131_072
export const MAX_WALLPAPER_DATA_URL_BYTES = 3 * 1024 * 1024
const DEFAULT_ICON_TIMEOUT_MS = 8000
const ICON_CACHE_TTL_MS = 30 * 60 * 1000
const MAX_ICON_CACHE_ENTRIES = 256

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/i

export function isSafeImageDataUrl(raw: string, maxChars = MAX_FAVICON_DATA_URL_CHARS): boolean {
  const trimmed = raw.trim()
  return trimmed.length <= maxChars && SAFE_IMAGE_DATA_URL_RE.test(trimmed)
}

export function sniffImageMime(bytes: Uint8Array, contentTypeHeader?: string | null): string | null {
  if (bytes.length < 4) return null

  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif'
  }
  // WEBP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  // ICO / CUR: 00 00 01 00 or 00 00 02 00
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) {
    return 'image/x-icon'
  }

  // SVG: text starting with <svg or <?xml ... <svg
  const headText = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 512)))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase()
  const ct = (contentTypeHeader ?? '').toLowerCase()
  if (
    (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) &&
    (!ct || ct.includes('svg') || ct.includes('xml') || ct.includes('text/plain'))
  ) {
    return 'image/svg+xml'
  }

  return null
}

async function readBoundedBytes(res: Response, maxBytes: number): Promise<Buffer | null> {
  const headerLen = Number(res.headers.get('content-length') || '0')
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    await res.body?.cancel().catch(() => undefined)
    return null
  }

  if (!res.body) {
    const ab = await res.arrayBuffer()
    if (ab.byteLength === 0 || ab.byteLength > maxBytes) return null
    return Buffer.from(ab)
  }

  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(Buffer.from(value))
    }
  } catch {
    return null
  }
  if (total === 0) return null
  return Buffer.concat(chunks, total)
}

export async function fetchImageAsDataUrl(
  rawUrl: string,
  fetchFn: typeof fetch,
  options: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<string | null> {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  const maxBytes = options.maxBytes ?? MAX_FAVICON_DATA_URL_BYTES
  const maxDataUrlChars =
    maxBytes === MAX_FAVICON_DATA_URL_BYTES
      ? MAX_FAVICON_DATA_URL_CHARS
      : Math.ceil((maxBytes * 4) / 3) + 128
  if (isSafeImageDataUrl(trimmed, maxDataUrlChars)) {
    return trimmed
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_ICON_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(parsed.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5',
      },
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      return null
    }
    const buf = await readBoundedBytes(res, maxBytes)
    if (!buf) return null
    const mime = sniffImageMime(buf, res.headers.get('content-type'))
    if (!mime) return null
    return `data:${mime};base64,${buf.toString('base64')}`
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export class WorkspaceIconCache {
  private readonly cache = new Map<string, { value: string | null; expiresAt: number }>()
  private readonly inflight = new Map<string, Promise<string | null>>()

  async resolve(
    workspaceId: WorkspaceId,
    rawUrl: string,
    fetchFn: typeof fetch,
    maxBytes = MAX_FAVICON_DATA_URL_BYTES,
  ): Promise<string | null> {
    const trimmed = rawUrl.trim()
    if (!trimmed) return null
    const maxDataUrlChars =
      maxBytes === MAX_FAVICON_DATA_URL_BYTES
        ? MAX_FAVICON_DATA_URL_CHARS
        : Math.ceil((maxBytes * 4) / 3) + 128
    if (isSafeImageDataUrl(trimmed, maxDataUrlChars)) {
      return trimmed
    }

    const key = `${workspaceId}|${maxBytes}|${trimmed}`
    const now = Date.now()
    const cached = this.cache.get(key)
    if (cached && cached.expiresAt > now) {
      // Touch for LRU order
      this.cache.delete(key)
      this.cache.set(key, cached)
      return cached.value
    }
    if (cached) {
      this.cache.delete(key)
    }

    const existingFlight = this.inflight.get(key)
    if (existingFlight) {
      return existingFlight
    }

    const promise = fetchImageAsDataUrl(trimmed, fetchFn, { maxBytes })
      .then((dataUrl) => {
        if (this.cache.size >= MAX_ICON_CACHE_ENTRIES) {
          const oldestKey = this.cache.keys().next().value
          if (oldestKey !== undefined) {
            this.cache.delete(oldestKey)
          }
        }
        // Short TTL on failures (20s), longer TTL on hits (30m)
        const ttl = dataUrl ? ICON_CACHE_TTL_MS : 20_000
        this.cache.set(key, { value: dataUrl, expiresAt: Date.now() + ttl })
        return dataUrl
      })
      .finally(() => {
        this.inflight.delete(key)
      })

    this.inflight.set(key, promise)
    return promise
  }

  clearWorkspace(workspaceId: WorkspaceId): void {
    const prefix = `${workspaceId}|`
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key)
      }
    }
  }
}
