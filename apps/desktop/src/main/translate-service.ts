import type { TranslatePageMode } from '@wb/contracts'

export interface FetchResponseLike {
  ok: boolean
  status: number
  url?: string
  json: () => Promise<unknown>
  text?: () => Promise<string>
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<FetchResponseLike>

const SEGMENT_SEP = '\n[[WB_SEG_9482]]\n'
const PROVIDER_COOLDOWN_MS = 60_000
const RATE_LIMIT_COOLDOWN_MS = 5 * 60_000
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

type TranslateProviderId = 'google' | 'bing' | 'youdao' | 'clients5' | 'googleapis' | 'mymemory'

const GOOGLE_PROVIDER_IDS: readonly TranslateProviderId[] = ['google', 'clients5', 'googleapis']
const BING_ALLOWED_HOSTS = new Set(['cn.bing.com', 'www.bing.com', 'bing.com'])

interface BingSession {
  host: string
  ig: string
  iid: string
  key: string
  token: string
  count: number
  expiresAt: number
}

interface TranslateAttemptOutcome {
  translated?: string
  skipped?: boolean
  status?: number
  reason?: string
}

interface TranslateProviderDef {
  id: TranslateProviderId
  timeoutMs: number
  run: (text: string, targetLang: string, fetchFn: FetchLike, timeoutMs: number) => Promise<TranslateAttemptOutcome>
}

const failedUntilByProvider = new Map<TranslateProviderId, number>()
let cachedBingSession: BingSession | null = null

export function resetTranslateProviderHealth(): void {
  failedUntilByProvider.clear()
  cachedBingSession = null
}

function recordProviderFailure(id: TranslateProviderId, status?: number): void {
  const isRateLimit = status === 429
  const until = Date.now() + (isRateLimit ? RATE_LIMIT_COOLDOWN_MS : PROVIDER_COOLDOWN_MS)
  failedUntilByProvider.set(id, until)
  if (isRateLimit && GOOGLE_PROVIDER_IDS.includes(id)) {
    for (const gId of GOOGLE_PROVIDER_IDS) {
      failedUntilByProvider.set(gId, until)
    }
  }
}

function parseGoogleSingleResponse(data: unknown): string | null {
  if (Array.isArray(data) && Array.isArray(data[0])) {
    const translated = (data[0] as unknown[])
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
      .join('')
    return translated || null
  }
  return null
}

function parseClients5Response(data: unknown): string | null {
  if (!Array.isArray(data) || data.length === 0) return null
  if (Array.isArray(data[0]) && typeof data[0][0] === 'string') {
    return data[0][0] || null
  }
  if (typeof data[0] === 'string') {
    return data[0] || null
  }
  return null
}

function buildMyMemoryUrl(text: string, targetLang: string): string {
  const hasCjk = /[\u4e00-\u9fff]/.test(text)
  const hasKana = /[\u3040-\u30ff]/.test(text)
  const srcLang = hasKana ? 'ja' : hasCjk && !/^zh/i.test(targetLang) ? 'zh-CN' : 'en'
  return `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 480))}&langpair=${encodeURIComponent(`${srcLang}|${targetLang}`)}`
}

function parseMyMemoryResponse(data: unknown): string | null {
  const obj = data as {
    responseStatus?: number | string
    responseData?: { translatedText?: string }
  } | null
  const statusNum = Number(obj?.responseStatus ?? 200)
  const translated = obj?.responseData?.translatedText?.trim()
  if (
    statusNum === 200 &&
    translated &&
    !/MYMEMORY WARNING|INVALID SOURCE LANGUAGE|PLEASE SELECT TWO DISTINCT/i.test(translated)
  ) {
    return translated
  }
  return null
}

function summarizeFetchError(err: unknown, timedOut: boolean): string {
  if (timedOut) return 'timeout'
  const raw = err instanceof Error ? err.message : String(err)
  const netMatch = raw.match(/\b(ERR_[A-Z0-9_]+|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN)\b/)
  if (netMatch?.[1]) return netMatch[1]
  if (/timeout|aborted/i.test(raw)) return 'timeout'
  if (/network|fetch failed/i.test(raw)) return 'network'
  if (/代理未就绪|阻断/.test(raw)) return 'proxy_blocked'
  return 'error'
}

async function fetchWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchFn: FetchLike,
  readBody: (res: FetchResponseLike) => Promise<T>,
): Promise<{ res: FetchResponseLike; body?: T }> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const res = await fetchFn(url, {
      ...init,
      signal: controller.signal,
    })
    if (!res.ok) {
      return { res }
    }
    const body = await readBody(res)
    return { res, body }
  } catch (err) {
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
      __wbTimedOut: timedOut,
    })
  } finally {
    clearTimeout(timer)
  }
}

function makeJsonProvider(
  id: TranslateProviderId,
  timeoutMs: number,
  buildUrl: (text: string, targetLang: string) => string,
  parse: (data: unknown) => string | null,
): TranslateProviderDef {
  return {
    id,
    timeoutMs,
    async run(text, targetLang, fetchFn, timeout) {
      const { res, body } = await fetchWithTimeout(
        buildUrl(text, targetLang),
        { headers: { Accept: 'application/json' } },
        timeout,
        fetchFn,
        (r) => r.json(),
      )
      if (!res.ok) {
        return { status: res.status, reason: `HTTP ${res.status}` }
      }
      const translated = parse(body)
      return translated ? { translated } : { reason: 'invalid' }
    },
  }
}

function mapToBingTargetLang(targetLang: string): string {
  const norm = targetLang.trim().toLowerCase()
  if (norm === 'zh' || norm === 'zh-cn' || norm === 'zh-hans') return 'zh-Hans'
  if (norm === 'zh-tw' || norm === 'zh-hk' || norm === 'zh-hant') return 'zh-Hant'
  if (norm.startsWith('en')) return 'en'
  return targetLang.trim() || 'zh-Hans'
}

function resolveBingHost(responseUrl: string | undefined, fallbackHost: string): string {
  if (!responseUrl) return fallbackHost
  try {
    const parsedHost = new URL(responseUrl).hostname.toLowerCase()
    if (BING_ALLOWED_HOSTS.has(parsedHost)) {
      return parsedHost
    }
  } catch {
    // ignore malformed URL
  }
  return fallbackHost
}

async function fetchBingSession(fetchFn: FetchLike, timeoutMs: number): Promise<BingSession | { reason: string; status?: number }> {
  const candidateHosts = ['cn.bing.com', 'www.bing.com']
  let lastReason = 'invalid'
  let lastStatus: number | undefined

  for (const host of candidateHosts) {
    try {
      const { res, body: html } = await fetchWithTimeout(
        `https://${host}/translator`,
        {
          headers: {
            Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
            'User-Agent': DESKTOP_CHROME_UA,
          },
        },
        timeoutMs,
        fetchFn,
        async (r) => (typeof r.text === 'function' ? r.text() : undefined),
      )
      if (!res.ok) {
        lastStatus = res.status
        lastReason = `HTTP ${res.status}`
        continue
      }
      if (typeof html !== 'string') {
        return { reason: 'unsupported' }
      }
      const igMatch = /IG:"([A-Za-z0-9]+)"/.exec(html)
      const iidMatch = /data-iid="([^"]+)"/.exec(html)
      const paramsMatch = /params_AbusePreventionHelper\s*=\s*\[(\d+)\s*,\s*"([^"]+)"(?:\s*,\s*(\d+))?/.exec(html)
      if (!igMatch?.[1] || !paramsMatch?.[1] || !paramsMatch?.[2]) {
        lastReason = 'invalid'
        continue
      }
      const ttlRaw = Number(paramsMatch[3] ?? 3_600_000)
      const ttlMs = Number.isFinite(ttlRaw) && ttlRaw > 0
        ? Math.min(Math.max(60_000, ttlRaw - 60_000), 15 * 60_000)
        : 10 * 60_000
      return {
        host: resolveBingHost(res.url, host),
        ig: igMatch[1],
        iid: iidMatch?.[1] || 'translator.5028',
        key: paramsMatch[1],
        token: paramsMatch[2],
        count: 0,
        expiresAt: Date.now() + ttlMs,
      }
    } catch (err) {
      const timedOut = Boolean((err as { __wbTimedOut?: boolean } | null)?.__wbTimedOut)
      lastReason = summarizeFetchError(err, timedOut)
    }
  }

  return { reason: lastReason, status: lastStatus }
}

async function translateViaBing(
  text: string,
  targetLang: string,
  fetchFn: FetchLike,
  timeoutMs: number,
): Promise<TranslateAttemptOutcome> {
  const toLang = mapToBingTargetLang(targetLang)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let session = cachedBingSession
    if (!session || session.expiresAt <= Date.now()) {
      const fetched = await fetchBingSession(fetchFn, Math.min(timeoutMs, 6_000))
      if (!('token' in fetched)) {
        return { status: fetched.status, reason: fetched.reason }
      }
      cachedBingSession = fetched
      session = fetched
    }

    session.count += 1
    const url =
      `https://${session.host}/ttranslatev3?isVertical=1&&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(session.iid)}.${session.count}`
    const form = new URLSearchParams({
      fromLang: 'auto-detect',
      text,
      to: toLang,
      token: session.token,
      key: session.key,
    })

    const { res, body } = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': DESKTOP_CHROME_UA,
          Referer: `https://${session.host}/translator`,
        },
        body: form.toString(),
      },
      timeoutMs,
      fetchFn,
      (r) => r.json(),
    )

    if ((res.status === 401 || res.status === 403) && attempt === 0) {
      cachedBingSession = null
      continue
    }
    if (!res.ok) {
      return { status: res.status, reason: `HTTP ${res.status}` }
    }

    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const obj = body as { statusCode?: number; ShowCaptcha?: boolean }
      if ((obj.statusCode === 205 || obj.ShowCaptcha) && attempt === 0) {
        cachedBingSession = null
        continue
      }
    }

    if (Array.isArray(body)) {
      const first = body[0] as { translations?: Array<{ text?: unknown }> } | undefined
      const translated = first?.translations?.[0]?.text
      if (typeof translated === 'string' && translated) {
        return { translated }
      }
    }
    return { reason: 'invalid' }
  }

  return { reason: 'auth' }
}

function mapToYoudaoType(text: string, targetLang: string): string | null {
  const norm = targetLang.trim().toLowerCase()
  if (norm === 'zh' || norm === 'zh-cn' || norm === 'zh-hans') {
    return 'AUTO'
  }
  const hasCjk = /[\u4e00-\u9fff]/.test(text)
  if (!hasCjk) return null
  if (norm.startsWith('en')) return 'ZH_CN2EN'
  if (norm.startsWith('ja')) return 'ZH_CN2JA'
  if (norm.startsWith('ko')) return 'ZH_CN2KR'
  return null
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

async function translateViaYoudao(
  text: string,
  targetLang: string,
  fetchFn: FetchLike,
  timeoutMs: number,
): Promise<TranslateAttemptOutcome> {
  const youdaoType = mapToYoudaoType(text, targetLang)
  if (!youdaoType) {
    return { skipped: true }
  }
  const form = new URLSearchParams({
    inputtext: text,
    type: youdaoType,
  })
  const { res, body: html } = await fetchWithTimeout(
    'https://m.youdao.com/translate',
    {
      method: 'POST',
      headers: {
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': DESKTOP_CHROME_UA,
      },
      body: form.toString(),
    },
    timeoutMs,
    fetchFn,
    async (r) => (typeof r.text === 'function' ? r.text() : undefined),
  )
  if (!res.ok) {
    return { status: res.status, reason: `HTTP ${res.status}` }
  }
  if (typeof html !== 'string') {
    return { reason: 'unsupported' }
  }
  const listMatch = /<ul\s+id=["']translateResult["'][^>]*>([\s\S]*?)<\/ul>/i.exec(html)
  if (!listMatch?.[1]) {
    return { reason: 'invalid' }
  }
  const lines: string[] = []
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi
  let liMatch: RegExpExecArray | null
  while ((liMatch = liRe.exec(listMatch[1])) !== null) {
    const cleaned = decodeHtmlEntities(liMatch[1]!.replace(/<[^>]+>/g, ''))
    if (cleaned.trim()) {
      lines.push(cleaned.trim())
    }
  }
  const translated = lines.join('\n').trim()
  return translated ? { translated } : { reason: 'invalid' }
}

const FREE_TRANSLATE_PROVIDERS: readonly TranslateProviderDef[] = [
  makeJsonProvider(
    'google',
    6_500,
    (text, targetLang) =>
      `https://translate.google.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`,
    parseGoogleSingleResponse,
  ),
  {
    id: 'bing',
    timeoutMs: 7_500,
    run: translateViaBing,
  },
  {
    id: 'youdao',
    timeoutMs: 6_000,
    run: translateViaYoudao,
  },
  makeJsonProvider(
    'clients5',
    5_500,
    (text, targetLang) =>
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(targetLang)}&q=${encodeURIComponent(text)}`,
    parseClients5Response,
  ),
  makeJsonProvider(
    'googleapis',
    5_500,
    (text, targetLang) =>
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`,
    parseGoogleSingleResponse,
  ),
  makeJsonProvider('mymemory', 5_500, buildMyMemoryUrl, parseMyMemoryResponse),
]

function orderProviders(now: number): TranslateProviderDef[] {
  const healthy: TranslateProviderDef[] = []
  const cooledDown: TranslateProviderDef[] = []
  for (const provider of FREE_TRANSLATE_PROVIDERS) {
    const failedUntil = failedUntilByProvider.get(provider.id) ?? 0
    if (failedUntil <= now) {
      healthy.push(provider)
    } else {
      cooledDown.push(provider)
    }
  }
  return [...healthy, ...cooledDown]
}

export async function translateSingleText(
  text: string,
  targetLang: string,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  const trimmed = text.trim()
  if (!trimmed) return text

  const ordered = orderProviders(Date.now())
  const failures: string[] = []

  for (const provider of ordered) {
    try {
      const outcome = await provider.run(text, targetLang, fetchFn, provider.timeoutMs)
      if (outcome.skipped) continue
      if (outcome.translated) {
        failedUntilByProvider.delete(provider.id)
        return outcome.translated
      }
      recordProviderFailure(provider.id, outcome.status)
      failures.push(`${provider.id}: ${outcome.reason ?? 'invalid'}`)
    } catch (err) {
      const timedOut = Boolean((err as { __wbTimedOut?: boolean } | null)?.__wbTimedOut)
      recordProviderFailure(provider.id)
      failures.push(`${provider.id}: ${summarizeFetchError(err, timedOut)}`)
    }
  }

  throw new Error(
    failures.length > 0
      ? `翻译服务连接失败，请检查网络或当前工作区代理配置（${failures.join('；')}）`
      : '翻译服务连接失败，请检查网络或当前工作区代理配置',
  )
}

export async function translateTexts(
  texts: string[],
  targetLang: string,
  fetchFn: FetchLike = fetch,
): Promise<string[]> {
  if (texts.length === 0) return []

  const uniqueTexts: string[] = []
  const indexByText = new Map<string, number>()
  const mapping: number[] = []

  for (const raw of texts) {
    const key = raw.trim()
    if (!key) {
      mapping.push(-1)
      continue
    }
    let idx = indexByText.get(key)
    if (idx === undefined) {
      idx = uniqueTexts.length
      indexByText.set(key, idx)
      uniqueTexts.push(key)
    }
    mapping.push(idx)
  }

  const translatedUnique = new Array<string>(uniqueTexts.length)
  const chunks: number[][] = []
  let currentChunk: number[] = []
  let currentLen = 0

  for (let i = 0; i < uniqueTexts.length; i++) {
    const t = uniqueTexts[i]!
    const addLen = t.length + SEGMENT_SEP.length
    if (currentChunk.length > 0 && (currentLen + addLen > 1200 || currentChunk.length >= 25)) {
      chunks.push(currentChunk)
      currentChunk = [i]
      currentLen = t.length
    } else {
      currentChunk.push(i)
      currentLen += addLen
    }
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk)
  }

  for (const chunk of chunks) {
    if (chunk.length === 1) {
      const idx = chunk[0]!
      translatedUnique[idx] = await translateSingleText(uniqueTexts[idx]!, targetLang, fetchFn)
      continue
    }

    const joined = chunk.map((idx) => uniqueTexts[idx]!).join(SEGMENT_SEP)
    const batchOut = await translateSingleText(joined, targetLang, fetchFn)
    const parts = batchOut.split(/\s*[\[【]{2}\s*WB_SEG_9482\s*[\]】]{2}\s*/g)
    if (parts.length === chunk.length) {
      chunk.forEach((idx, pos) => {
        translatedUnique[idx] = parts[pos]!.trim() || uniqueTexts[idx]!
      })
    } else {
      for (const idx of chunk) {
        translatedUnique[idx] = await translateSingleText(uniqueTexts[idx]!, targetLang, fetchFn)
      }
    }
  }

  return texts.map((orig, i) => {
    const uIdx = mapping[i]!
    return uIdx >= 0 ? (translatedUnique[uIdx] ?? orig) : orig
  })
}

export const EXTRACT_PAGE_TEXTS_SCRIPT = `(() => {
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'TEXTAREA', 'INPUT', 'SVG', 'SELECT']);
  if (!window.__mulspaceTranslateNodes) window.__mulspaceTranslateNodes = [];
  if (!window.__mulspaceTranslateOrig) window.__mulspaceTranslateOrig = [];

  if (window.__mulspaceTranslateNodes.length > 0 && window.__mulspaceTranslateOrig.length === window.__mulspaceTranslateNodes.length) {
    const existing = [];
    for (let i = 0; i < window.__mulspaceTranslateNodes.length; i++) {
      const n = window.__mulspaceTranslateNodes[i];
      const orig = window.__mulspaceTranslateOrig[i];
      if (n && n.isConnected && typeof orig === 'string') {
        existing.push({ id: i, text: orig });
      }
    }
    if (existing.length > 0) return existing;
  }

  const nodes = [];
  const orig = [];
  const results = [];
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let cur;
  while ((cur = walker.nextNode())) {
    if (results.length >= 220) break;
    const parent = cur.parentElement;
    if (!parent) continue;
    if (parent.closest('[data-mulspace-tr="1"]')) continue;
    if (SKIP_TAGS.has(parent.tagName)) continue;
    if (parent.isContentEditable) continue;
    const style = window.getComputedStyle(parent);
    if (!style || style.display === 'none' || style.visibility === 'hidden') continue;
    const raw = cur.nodeValue || '';
    const trimmed = raw.trim();
    if (trimmed.length < 2) continue;
    if (/^[\\d\\s.,:%+\\-–—/|\\\\()\\[\\]{}!@#$^&*_=~<>?]+$/.test(trimmed)) continue;
    const id = nodes.length;
    nodes.push(cur);
    orig.push(raw);
    results.push({ id, text: trimmed });
  }
  window.__mulspaceTranslateNodes = nodes;
  window.__mulspaceTranslateOrig = orig;
  return results;
})()`

export function buildApplyTranslationsScript(
  entries: Array<{ id: number; translated: string }>,
  mode: TranslatePageMode,
): string {
  const serialized = JSON.stringify(entries)
  return `(() => {
    const entries = ${serialized};
    const mode = ${JSON.stringify(mode)};
    const nodes = window.__mulspaceTranslateNodes || [];
    const orig = window.__mulspaceTranslateOrig || [];
    document.querySelectorAll('[data-mulspace-tr="1"]').forEach((el) => el.remove());
    let applied = 0;
    for (const item of entries) {
      const node = nodes[item.id];
      const originalRaw = orig[item.id];
      if (!node || !node.isConnected || typeof originalRaw !== 'string') continue;
      if (mode === 'replace') {
        const leading = originalRaw.match(/^\\s*/)?.[0] || '';
        const trailing = originalRaw.match(/\\s*$/)?.[0] || '';
        node.nodeValue = leading + item.translated + trailing;
        applied++;
      } else {
        node.nodeValue = originalRaw;
        if (item.translated && item.translated.trim() !== originalRaw.trim()) {
          const span = document.createElement('span');
          span.setAttribute('data-mulspace-tr', '1');
          span.style.cssText = 'display:block;font-size:0.92em;opacity:0.82;margin-top:2px;line-height:1.45;';
          span.textContent = item.translated;
          node.parentNode?.insertBefore(span, node.nextSibling);
          applied++;
        }
      }
    }
    return applied;
  })()`
}

export const RESTORE_PAGE_TRANSLATIONS_SCRIPT = `(() => {
  document.querySelectorAll('[data-mulspace-tr="1"]').forEach((el) => el.remove());
  const nodes = window.__mulspaceTranslateNodes || [];
  const orig = window.__mulspaceTranslateOrig || [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const o = orig[i];
    if (n && n.isConnected && typeof o === 'string') {
      n.nodeValue = o;
    }
  }
})()`
