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

const AUTH_POPUP_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
  'appleid.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
])

function isKnownAuthUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    const host = parsed.hostname.toLowerCase()
    if (AUTH_POPUP_HOSTS.has(host)) return true
    if (host === 'github.com' && parsed.pathname.startsWith('/login/oauth')) return true
    return /oauth|authorize|signin/i.test(parsed.pathname)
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
  disposition: string,
  features: string,
): { isPopup: boolean; width: number; height: number } {
  const hasPopupFeature = /\b(width|height|popup)\s*=/i.test(features)
  const isAboutBlank = url === '' || url === 'about:blank'
  const isHttp = /^https?:\/\//i.test(url)

  const allow =
    (hasPopupFeature && (isHttp || isAboutBlank)) ||
    (disposition === 'new-window' && isHttp && isKnownAuthUrl(url))

  if (!allow) {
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
