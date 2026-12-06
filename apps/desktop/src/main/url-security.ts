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

export const MAX_EXTERNAL_PROTOCOL_URL_CHARS = 8_192

export const BLOCKED_EXTERNAL_PROTOCOL_SCHEMES: ReadonlySet<string> = new Set([
  // Web / browser-internal schemes
  'http',
  'https',
  'about',
  'blob',
  'data',
  'javascript',
  'vbscript',
  'file',
  'filesystem',
  'view-source',
  'chrome',
  'chrome-extension',
  'chrome-untrusted',
  'devtools',
  'edge',
  'electron',
  'mulspace',
  'ws',
  'wss',
  'ftp',
  'ftps',
  // Known dangerous OS / script / remote / exploit schemes
  'intent',
  'android-app',
  'smb',
  'cifs',
  'nfs',
  'afp',
  'dav',
  'webdav',
  'ldap',
  'ldaps',
  'rlogin',
  'telnet',
  'ssh',
  'sftp',
  'rdp',
  'vnc',
  'vncs',
  'gopher',
  'dict',
  'jar',
  'jnlp',
  'jnlps',
  'netdoc',
  'mhtml',
  'mk',
  'res',
  'its',
  'ms-its',
  'ms-help',
  'hcp',
  'ms-msdt',
  'search-ms',
  'search',
  'ms-appinstaller',
  'ms-officecmd',
  'ms-cxh',
  'ms-word',
  'ms-excel',
  'ms-powerpoint',
  'ms-access',
  'ms-publisher',
  'ms-visio',
  'ms-project',
  'ms-infopath',
  'shell',
  'cmd',
  'powershell',
  'wscript',
  'cscript',
  'mshta',
  'reg',
  'applescript',
  'osascript',
  'x-apple-help',
  'help',
  'man',
  'x-man-page',
  'disk',
  'disks',
  'terminal',
])

const OPAQUE_OMNIBOX_EXTERNAL_SCHEMES = new Set([
  'mailto',
  'tel',
  'sms',
  'magnet',
  'facetime',
  'facetime-audio',
])

export interface ParsedExternalProtocolUrl {
  url: string
  protocol: string
  scheme: string
}

const VALID_EXTERNAL_SCHEME_RE = /^[a-z][a-z0-9+.-]{1,31}$/
const DISALLOWED_EXTERNAL_CHARS_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/
const OMNIBOX_EXTERNAL_SLASHES_RE = /^[a-z][a-z0-9+.-]{1,31}:\/\//i

/** Parses and validates an external application URL scheme against internal and dangerous scheme blocklists. */
export function parseExternalProtocolUrl(rawUrl: string): ParsedExternalProtocolUrl | null {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > MAX_EXTERNAL_PROTOCOL_URL_CHARS) return null
  if (DISALLOWED_EXTERNAL_CHARS_RE.test(trimmed)) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  const protocol = parsed.protocol.toLowerCase()
  if (!protocol.endsWith(':')) return null
  const scheme = protocol.slice(0, -1)
  if (!VALID_EXTERNAL_SCHEME_RE.test(scheme)) return null
  if (BLOCKED_EXTERNAL_PROTOCOL_SCHEMES.has(scheme)) return null

  return {
    url: trimmed,
    protocol,
    scheme,
  }
}

/** Returns true if `rawUrl` uses an external protocol scheme permitted for OS app handoff. */
export function isAllowedExternalProtocolUrl(rawUrl: string): boolean {
  return parseExternalProtocolUrl(rawUrl) !== null
}

/** Returns true if omnibox input represents a safe external app URL rather than a search operator or blocked scheme. */
export function isAllowedOmniboxExternalProtocolUrl(rawUrl: string): boolean {
  const parsed = parseExternalProtocolUrl(rawUrl)
  if (!parsed) return false
  if (/\s/.test(parsed.url)) return false
  return (
    OMNIBOX_EXTERNAL_SLASHES_RE.test(parsed.url) ||
    OPAQUE_OMNIBOX_EXTERNAL_SCHEMES.has(parsed.scheme)
  )
}

/** Formats an OS-registered handler name for display in external launch confirmation prompts. */
export function formatExternalAppDisplayName(
  rawAppName: string | undefined | null,
  scheme: string,
): string {
  const cleaned = (rawAppName ?? '')
    .trim()
    .replace(/\.(?:app|exe|desktop)$/i, '')
    .trim()
  return cleaned || `${scheme}://`
}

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

/** Normalizes a URL or host (domain, IPv4, or bracketed/unbracketed IPv6) for TLS cert tracking. */
export function normalizeCertHost(rawHostOrUrl: string): string {
  if (typeof rawHostOrUrl !== 'string') return ''
  const trimmed = rawHostOrUrl.trim()
  if (!trimmed) return ''

  let host = trimmed
  if (trimmed.includes('://')) {
    try {
      host = new URL(trimmed).hostname
    } catch {
      return ''
    }
  } else {
    const colonCount = (host.match(/:/g) ?? []).length
    if (host.startsWith('[') && host.includes(']')) {
      host = host.slice(1, host.indexOf(']'))
    } else if (colonCount === 1) {
      host = host.split(':')[0] ?? host
    }
  }

  return host.replace(/^\[|\]$/g, '').trim().toLowerCase()
}
