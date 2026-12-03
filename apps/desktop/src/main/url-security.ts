import {
  buildSearchQueryUrl,
  DEFAULT_SEARCH_ENGINE_ID,
  NEW_TAB_URL,
  type SearchEngineId,
} from '@wb/contracts'

const ALLOWED_EXTERNAL_RELEASE_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

export function isSafeWebNavigationUrl(
  rawUrl: string,
  options?: { allowAboutBlank?: boolean; allowViewSource?: boolean; allowBlob?: boolean },
): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  if (trimmed === NEW_TAB_URL) return true
  if (options?.allowAboutBlank && trimmed.toLowerCase() === 'about:blank') return true

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }

  const proto = parsed.protocol.toLowerCase()
  if (proto === 'http:' || proto === 'https:') {
    return Boolean(parsed.hostname)
  }

  if (options?.allowViewSource && proto === 'view-source:') {
    const inner = trimmed.slice('view-source:'.length)
    return isSafeWebNavigationUrl(inner, {
      allowAboutBlank: false,
      allowViewSource: false,
      allowBlob: false,
    })
  }

  if (options?.allowBlob && proto === 'blob:') {
    const inner = trimmed.slice('blob:'.length)
    return isSafeWebNavigationUrl(inner, {
      allowAboutBlank: false,
      allowViewSource: false,
      allowBlob: false,
    })
  }

  return false
}

export function isSafeExternalReleaseUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (parsed.protocol.toLowerCase() !== 'https:') return false
  const host = parsed.hostname.toLowerCase()
  return (
    ALLOWED_EXTERNAL_RELEASE_HOSTS.has(host) ||
    host.endsWith('.githubusercontent.com')
  )
}

export function isSafeExtensionRelativePath(relPath: string): boolean {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) return false
  const cleaned = relPath.replace(/^\/+/, '')
  if (!cleaned || cleaned.includes(':')) return false
  const segments = cleaned.split('/')
  return !segments.some((seg) => seg === '..' || seg === '.')
}

export const MAX_TAB_TITLE_CHARS = 512
export const MAX_TAB_FAVICON_DATA_URL_CHARS = 16_384
export const MAX_TAB_FAVICON_HTTP_URL_CHARS = 2_048

const SAFE_FAVICON_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/i

export function sanitizeTabTitle(rawTitle: string | undefined): string {
  if (typeof rawTitle !== 'string') return ''
  const trimmed = rawTitle.trim()
  return trimmed.length > MAX_TAB_TITLE_CHARS ? trimmed.slice(0, MAX_TAB_TITLE_CHARS) : trimmed
}

export function sanitizeFaviconUrl(rawUrl: string | undefined): string | undefined {
  if (typeof rawUrl !== 'string') return undefined
  const trimmed = rawUrl.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('data:')) {
    return trimmed.length <= MAX_TAB_FAVICON_DATA_URL_CHARS && SAFE_FAVICON_DATA_IMAGE_RE.test(trimmed)
      ? trimmed
      : undefined
  }
  if (
    (trimmed.startsWith('https://') || trimmed.startsWith('http://')) &&
    trimmed.length <= MAX_TAB_FAVICON_HTTP_URL_CHARS
  ) {
    return trimmed
  }
  return undefined
}

/** Normalizes omnibox input into a safe URL or default search-engine query URL. */
export function normalizeNavigationInput(
  raw: string,
  searchEngineId: SearchEngineId = DEFAULT_SEARCH_ENGINE_ID,
): string {
  const trimmed = raw.trim()
  if (!trimmed) return NEW_TAB_URL
  if (/^localhost(:\d+)?([/?#].*)?$/i.test(trimmed) || /^(\d{1,3}\.){3}\d{1,3}(:\d+)?([/?#].*)?$/.test(trimmed)) {
    return `http://${trimmed}`
  }
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    if (!isSafeWebNavigationUrl(trimmed, { allowAboutBlank: true, allowViewSource: true })) {
      throw new Error('出于安全限制，禁止直接导航到该协议地址')
    }
    return trimmed
  }
  if (!trimmed.includes(' ') && trimmed.includes('.')) {
    return `https://${trimmed}`
  }
  return buildSearchQueryUrl(trimmed, searchEngineId)
}
