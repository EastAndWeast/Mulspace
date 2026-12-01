import type { MultabSiteMetadata } from '@wb/contracts'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

const MAX_HTML_BYTES = 96 * 1024
const FETCH_TIMEOUT_MS = 4500

export type MetadataDnsLookupFn = (hostname: string) => Promise<Array<{ address: string }>>

export function normalizeHttpUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('网址不能为空')
  }
  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new Error('请输入有效的 http/https 网址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Multab 仅支持 http/https 网页链接')
  }
  return parsed.toString()
}

function decodeBasicEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) &&
        code > 0 &&
        code <= 0x10ffff &&
        (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) &&
        code > 0 &&
        code <= 0x10ffff &&
        (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : ''
    })
}

function parseAttr(tag: string, attrName: string): string | undefined {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const match = tag.match(re)
  const raw = match?.[1] ?? match?.[2] ?? match?.[3]
  return raw ? decodeBasicEntities(raw).trim() : undefined
}

function extractTitle(html: string): string | undefined {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch?.[1]) {
    const cleaned = decodeBasicEntities(titleMatch[1]).replace(/\s+/g, ' ').trim()
    if (cleaned) return cleaned
  }
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? []
  for (const tag of metaTags) {
    const prop = parseAttr(tag, 'property')?.toLowerCase() ?? parseAttr(tag, 'name')?.toLowerCase()
    if (prop === 'og:title' || prop === 'twitter:title') {
      const content = parseAttr(tag, 'content')
      if (content) return content.replace(/\s+/g, ' ').trim()
    }
  }
  return undefined
}

function scoreIconRel(rel: string): number {
  const lower = rel.toLowerCase()
  const tokens = lower.split(/\s+/).filter(Boolean)
  if (tokens.includes('apple-touch-icon') || tokens.includes('apple-touch-icon-precomposed')) return 3
  if (tokens.includes('icon')) return 2
  if (lower.includes('shortcut') && tokens.includes('icon')) return 1
  return 0
}

function extractBestIconUrl(html: string, baseUrl: string): string | undefined {
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? []
  let bestScore = 0
  let bestHref: string | undefined

  for (const tag of linkTags) {
    const rel = parseAttr(tag, 'rel')
    if (!rel) continue
    const score = scoreIconRel(rel)
    if (score === 0) continue
    const href = parseAttr(tag, 'href')
    if (!href) continue
    try {
      const resolved = new URL(href, baseUrl)
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:' && resolved.protocol !== 'data:') {
        continue
      }
      if (score > bestScore) {
        bestScore = score
        bestHref = resolved.toString()
      }
    } catch {
      // Ignore malformed icon URLs
    }
  }
  return bestHref
}

async function readHeadHtml(res: Response): Promise<string> {
  if (!res.body) {
    const text = await res.text()
    return text.slice(0, MAX_HTML_BYTES)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: false })
  let received = 0
  let result = ''
  try {
    while (received < MAX_HTML_BYTES) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        received += value.byteLength
        result += decoder.decode(value, { stream: true })
        if (result.includes('</head>')) break
      }
    }
    result += decoder.decode()
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return result
}

function parseIpv4MappedToQuad(host: string): string | null {
  const lower = host.toLowerCase()
  if (!lower.startsWith('::ffff:')) return null
  const rest = lower.slice('::ffff:'.length)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(rest)) {
    return rest
  }
  const hexMatch = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (hexMatch) {
    const hi = Number.parseInt(hexMatch[1]!, 16)
    const lo = Number.parseInt(hexMatch[2]!, 16)
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
  }
  return null
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  const c = Number(m[3])
  const d = Number(m[4])
  if (a > 255 || b > 255 || c > 255 || d > 255) return true
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

export function isPrivateOrReservedHostOrIp(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '::' ||
    host === '::1'
  ) {
    return true
  }
  const mappedQuad = parseIpv4MappedToQuad(host)
  if (mappedQuad) {
    return isPrivateOrReservedIpv4(mappedQuad)
  }
  if (isIP(host) === 4) {
    return isPrivateOrReservedIpv4(host)
  }
  if (isIP(host) === 6) {
    // Reject loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), multicast (ff00::/8), 6to4/nat64 embedded
    if (host === '::' || host === '::1') return true
    if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
      return true
    }
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('ff')) {
      return true
    }
    if (/^::0*:(?:1|0)$/.test(host) || /^0*:0*:0*:0*:0*:0*:0*:[01]$/.test(host)) {
      return true
    }
  }
  return false
}

export async function assertSafePublicMetadataUrl(
  rawUrl: string,
  options?: { lookupFn?: MetadataDnsLookupFn; allowUnresolvedWhenProxied?: boolean },
): Promise<URL> {
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不允许访问非 HTTP(S) 协议: ${parsed.protocol}`)
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (isPrivateOrReservedHostOrIp(host)) {
    throw new Error(`出于安全限制，禁止抓取内网或回环地址的元数据: ${host}`)
  }

  if (isIP(host) === 0) {
    const lookupFn =
      options?.lookupFn ?? ((h: string) => dnsLookup(h, { all: true, verbatim: true }))
    try {
      const addresses = await lookupFn(host)
      if (addresses.length === 0 && !options?.allowUnresolvedWhenProxied) {
        throw new Error(`域名未返回公网 IP 地址: ${host}`)
      }
      for (const entry of addresses) {
        if (isPrivateOrReservedHostOrIp(entry.address)) {
          throw new Error(`域名解析指向内网或回环地址，已阻断: ${host} -> ${entry.address}`)
        }
      }
    } catch (err) {
      if (
        options?.allowUnresolvedWhenProxied &&
        err instanceof Error &&
        /(ENOTFOUND|EAI_AGAIN|ENODATA)/i.test(err.message)
      ) {
        return parsed
      }
      throw err
    }
  }

  return parsed
}

/**
 * Fetches page title and best favicon URL for a Multab bookmark candidate.
 * Blocks all SSRF targets (loopback, private networks, link-local metadata, IPv4-mapped IPv6, and private DNS resolutions).
 */
export async function fetchSiteMetadata(
  rawUrl: string,
  fetchFn: typeof fetch = fetch,
  lookupFn?: MetadataDnsLookupFn,
): Promise<MultabSiteMetadata> {
  const normalizedUrl = normalizeHttpUrl(rawUrl)
  const parsedInitial = new URL(normalizedUrl)
  const isCustomOrProxiedFetch = fetchFn !== fetch && !lookupFn

  try {
    await assertSafePublicMetadataUrl(normalizedUrl, {
      lookupFn,
      allowUnresolvedWhenProxied: isCustomOrProxiedFetch,
    })
  } catch {
    return { url: normalizedUrl }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

  try {
    let currentUrl = normalizedUrl
    let res: Response | null = null
    for (let hop = 0; hop <= 5; hop += 1) {
      res = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
      })

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location || hop === 5) {
          return { url: normalizedUrl }
        }
        const nextParsed = new URL(location, currentUrl)
        try {
          await assertSafePublicMetadataUrl(nextParsed.toString(), {
            lookupFn,
            allowUnresolvedWhenProxied: isCustomOrProxiedFetch,
          })
        } catch {
          return { url: normalizedUrl }
        }
        currentUrl = nextParsed.toString()
        continue
      }
      break
    }

    if (!res) {
      return { url: normalizedUrl }
    }

    const finalUrl = res.url || currentUrl
    let finalOrigin = parsedInitial.origin
    try {
      const checkedFinal = await assertSafePublicMetadataUrl(finalUrl, {
        lookupFn,
        allowUnresolvedWhenProxied: isCustomOrProxiedFetch,
      })
      finalOrigin = checkedFinal.origin
    } catch {
      return { url: normalizedUrl }
    }

    const contentType = res.headers.get('content-type')?.toLowerCase() ?? ''
    if (!res.ok || (contentType && !contentType.includes('html') && !contentType.includes('xml'))) {
      return { url: normalizedUrl, iconUrl: `${finalOrigin}/favicon.ico` }
    }

    const html = await readHeadHtml(res)
    const title = extractTitle(html)
    const iconUrl = extractBestIconUrl(html, finalUrl) ?? `${finalOrigin}/favicon.ico`
    return {
      url: normalizedUrl,
      title,
      iconUrl,
    }
  } catch {
    return {
      url: normalizedUrl,
    }
  } finally {
    clearTimeout(timer)
  }
}
