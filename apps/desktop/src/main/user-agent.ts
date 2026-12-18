import { isAllowedExternalProtocolUrl, isSafeWebNavigationUrl } from './url-security.js'

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildCleanChromeUserAgent(rawUa: string, appName?: string): string {
  let cleaned = rawUa
    .replace(/\s*@wb\/desktop\/[^\s]+/gi, '')
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*Mulspace\/[^\s]+/gi, '')

  const trimmedName = appName?.trim()
  if (trimmedName) {
    cleaned = cleaned.replace(new RegExp(`\\s*${escapeRegex(trimmedName)}\\/[^\\s]+`, 'gi'), '')
  }

  return cleaned
    .replace(/Chrome\/(\d+)\.\d+\.\d+\.\d+/g, 'Chrome/$1.0.0.0')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function detectPlatformFromUa(ua: string): string | null {
  if (/Windows NT/i.test(ua)) return '"Windows"'
  if (/Macintosh|Mac OS X/i.test(ua)) return '"macOS"'
  if (/Linux/i.test(ua)) return '"Linux"'
  return null
}

export interface PrecomputedClientHints {
  isFirefox: boolean
  secChUa?: string
  secChUaFullVersionList?: string
  secChUaPlatform?: string
}

export function precomputeClientHints(effectiveUa: string): PrecomputedClientHints {
  const isFirefox = /Firefox\/\d+/i.test(effectiveUa) && !/Chrome\/|Edg\//i.test(effectiveUa)
  if (isFirefox) {
    return { isFirefox: true }
  }

  const chromeMatch = effectiveUa.match(/Chrome\/(\d+)/i)
  const edgeMatch = effectiveUa.match(/Edg\/(\d+)/i)
  const chromeMajor = chromeMatch?.[1]

  let secChUa: string | undefined
  let secChUaFullVersionList: string | undefined
  if (chromeMajor) {
    const brandName = edgeMatch ? 'Microsoft Edge' : 'Google Chrome'
    const brandMajor = edgeMatch?.[1] ?? chromeMajor
    secChUa = `"Chromium";v="${chromeMajor}", "${brandName}";v="${brandMajor}", "Not:A-Brand";v="24"`
    secChUaFullVersionList = `"Chromium";v="${chromeMajor}.0.0.0", "${brandName}";v="${brandMajor}.0.0.0", "Not:A-Brand";v="24.0.0.0"`
  }

  return {
    isFirefox: false,
    secChUa,
    secChUaFullVersionList,
    secChUaPlatform: detectPlatformFromUa(effectiveUa) ?? undefined,
  }
}

export function applyClientHintHeaders(
  requestHeaders: Record<string, string>,
  effectiveUaOrHints: string | PrecomputedClientHints,
): Record<string, string> {
  const hints =
    typeof effectiveUaOrHints === 'string'
      ? precomputeClientHints(effectiveUaOrHints)
      : effectiveUaOrHints

  let next: Record<string, string> | null = null
  const ensureCopy = (): Record<string, string> => {
    if (!next) next = { ...requestHeaders }
    return next
  }

  for (const key in requestHeaders) {
    if (!Object.prototype.hasOwnProperty.call(requestHeaders, key)) continue
    const lower = key.toLowerCase()
    if (!lower.startsWith('sec-ch-ua')) continue

    if (hints.isFirefox) {
      delete ensureCopy()[key]
      continue
    }

    if (lower === 'sec-ch-ua' && hints.secChUa && requestHeaders[key] !== hints.secChUa) {
      ensureCopy()[key] = hints.secChUa
    } else if (
      lower === 'sec-ch-ua-full-version-list' &&
      hints.secChUaFullVersionList &&
      requestHeaders[key] !== hints.secChUaFullVersionList
    ) {
      ensureCopy()[key] = hints.secChUaFullVersionList
    } else if (
      lower === 'sec-ch-ua-platform' &&
      hints.secChUaPlatform &&
      requestHeaders[key] !== hints.secChUaPlatform
    ) {
      ensureCopy()[key] = hints.secChUaPlatform
    }
  }

  return next ?? requestHeaders
}

const OAUTH_POPUP_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
])

const GOOGLE_SIGNIN_COMPAT_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
  'gds.google.com',
  'consent.google.com',
])

const FIREFOX_UA_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0'
const FIREFOX_UA_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0'
const FIREFOX_UA_LINUX =
  'Mozilla/5.0 (X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0'

export function isGoogleSignInCompatUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' && GOOGLE_SIGNIN_COMPAT_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

export function buildPlatformFirefoxUserAgent(baseUa: string): string {
  if (/Firefox\/\d+/i.test(baseUa) && !/Chrome\/|Edg\//i.test(baseUa)) {
    return baseUa
  }
  if (/Windows NT/i.test(baseUa)) return FIREFOX_UA_WINDOWS
  if (/Macintosh|Mac OS X/i.test(baseUa)) return FIREFOX_UA_MAC
  return FIREFOX_UA_LINUX
}

export function resolveEffectiveUserAgentForUrl(
  workspaceBaseUa: string,
  targetUrl?: string,
): string {
  return isGoogleSignInCompatUrl(targetUrl)
    ? buildPlatformFirefoxUserAgent(workspaceBaseUa)
    : workspaceBaseUa
}

export function applyRequestUserAgentAndClientHints(
  requestHeaders: Record<string, string>,
  workspaceBaseUa: string,
  workspaceHints: PrecomputedClientHints,
  contextUrls: {
    requestUrl?: string
    webContentsUrl?: string
    referrer?: string
    resourceType?: string
  },
): Record<string, string> {
  // For mainFrame navigations (e.g. post-login redirect from accounts.google.com -> meet.google.com),
  // match strictly on requestUrl so we do not serve Firefox HTML to a Chromium destination tab.
  const needsGoogleCompat =
    contextUrls.resourceType === 'mainFrame'
      ? isGoogleSignInCompatUrl(contextUrls.requestUrl)
      : isGoogleSignInCompatUrl(contextUrls.requestUrl) ||
        isGoogleSignInCompatUrl(contextUrls.webContentsUrl) ||
        isGoogleSignInCompatUrl(contextUrls.referrer)

  if (!needsGoogleCompat) {
    const withHints = applyClientHintHeaders(requestHeaders, workspaceHints)
    const next = withHints === requestHeaders ? { ...requestHeaders } : withHints
    const uaKey =
      Object.keys(next).find((k) => k.toLowerCase() === 'user-agent') ?? 'User-Agent'
    next[uaKey] = workspaceBaseUa
    return next
  }

  const stripped = applyClientHintHeaders(requestHeaders, { isFirefox: true })
  const next = stripped === requestHeaders ? { ...requestHeaders } : stripped
  const uaKey =
    Object.keys(next).find((k) => k.toLowerCase() === 'user-agent') ?? 'User-Agent'
  next[uaKey] = buildPlatformFirefoxUserAgent(workspaceBaseUa)
  return next
}

export function isStrictOAuthPopupUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    if (OAUTH_POPUP_HOSTS.has(host)) return true
    if (host === 'github.com' && parsed.pathname.startsWith('/login/oauth')) return true
    return false
  } catch {
    return false
  }
}

function clampDimension(raw: string | undefined, fallback: number, min: number, max: number): number {
  const num = raw ? Number(raw) : NaN
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

export function parseAuthPopupOptions(
  url: string,
  _disposition: string,
  features: string,
): { isPopup: boolean; width: number; height: number } {
  if (!isStrictOAuthPopupUrl(url)) {
    return { isPopup: false, width: 520, height: 680 }
  }

  const widthMatch = features.match(/\bwidth\s*=\s*(\d+)/i)
  const heightMatch = features.match(/\bheight\s*=\s*(\d+)/i)
  return {
    isPopup: true,
    width: clampDimension(widthMatch?.[1], 520, 420, 960),
    height: clampDimension(heightMatch?.[1], 680, 520, 860),
  }
}

export interface WindowOpenRequestLike {
  url: string
  disposition?: string
  features?: string
  frameName?: string
  hasPostBody?: boolean
}

export type WindowOpenDecision =
  | { action: 'deny' }
  | { action: 'external'; url: string }
  | { action: 'tab'; url: string; activate: boolean }
  | { action: 'popup'; url: string; width: number; height: number; isOAuth: boolean }

/**
 * Classifies `window.open` / `target="_blank"` requests into:
 * - `external` for allowed custom OS URL schemes,
 * - `deny` for unsafe schemes (`javascript:`, `file:`, `data:`, non-HTTP `blob:`, dangerous OS schemes),
 * - `popup` (hosted in a managed popup window with an unspoofable origin bar) when `window.opener`,
 *   popup sizing/features, `about:blank` / empty URL, `blob:` previews, POST forms, named frames,
 *   or OAuth flows need a real child WebContents,
 * - `tab` for ordinary new-tab links.
 */
export function resolveWindowOpenDecision(details: WindowOpenRequestLike): WindowOpenDecision {
  const rawUrl = (details.url ?? '').trim()
  const effectiveUrl = rawUrl === '' ? 'about:blank' : rawUrl

  if (!isSafeWebNavigationUrl(effectiveUrl, { allowAboutBlank: true, allowBlob: true })) {
    if (isAllowedExternalProtocolUrl(effectiveUrl)) {
      return { action: 'external', url: effectiveUrl }
    }
    return { action: 'deny' }
  }

  const isOAuth = isStrictOAuthPopupUrl(effectiveUrl)
  const isAboutBlank = effectiveUrl.toLowerCase() === 'about:blank'
  const isBlob = effectiveUrl.toLowerCase().startsWith('blob:')
  const hasPostBody = Boolean(details.hasPostBody)
  const disposition = details.disposition ?? 'foreground-tab'
  const features = details.features ?? ''

  const widthMatch = features.match(/\bwidth\s*=\s*(\d+)/i)
  const heightMatch = features.match(/\bheight\s*=\s*(\d+)/i)
  const explicitPopup = /\bpopup\s*(?:=\s*(?:yes|1|true)\b|(?=,|$))/i.test(features)
  const hasPopupFeatures = Boolean(widthMatch || heightMatch || explicitPopup)

  const trimmedFrame = (details.frameName ?? '').trim()
  const isNamedTarget = Boolean(trimmedFrame) && !/^_(?:blank|self|parent|top)$/i.test(trimmedFrame)

  if (
    isOAuth ||
    disposition === 'new-window' ||
    hasPopupFeatures ||
    isAboutBlank ||
    isBlob ||
    hasPostBody ||
    isNamedTarget
  ) {
    const defaultWidth = isOAuth ? 520 : isBlob || hasPostBody ? 1040 : 960
    const defaultHeight = isOAuth ? 680 : isBlob || hasPostBody ? 760 : 720
    return {
      action: 'popup',
      url: effectiveUrl,
      width: clampDimension(widthMatch?.[1], defaultWidth, 360, 1280),
      height: clampDimension(heightMatch?.[1], defaultHeight, 400, 900),
      isOAuth,
    }
  }

  return {
    action: 'tab',
    url: effectiveUrl,
    activate: disposition !== 'background-tab',
  }
}
