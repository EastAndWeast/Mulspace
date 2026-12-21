import type { TranslatePageMode } from '@wb/contracts'

export interface FetchResponseLike {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<FetchResponseLike>

const SEGMENT_SEP = '\n[[WB_SEG_9482]]\n'
const PROVIDER_COOLDOWN_MS = 60_000

type TranslateProviderId = 'google' | 'clients5' | 'googleapis' | 'mymemory'

interface TranslateProviderDef {
  id: TranslateProviderId
  timeoutMs: number
  buildUrl: (text: string, targetLang: string) => string
  parse: (data: unknown) => string | null
}

const failedUntilByProvider = new Map<TranslateProviderId, number>()

export function resetTranslateProviderHealth(): void {
  failedUntilByProvider.clear()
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

const FREE_TRANSLATE_PROVIDERS: readonly TranslateProviderDef[] = [
  {
    id: 'google',
    timeoutMs: 6_500,
    buildUrl: (text, targetLang) =>
      `https://translate.google.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`,
    parse: parseGoogleSingleResponse,
  },
  {
    id: 'clients5',
    timeoutMs: 6_000,
    buildUrl: (text, targetLang) =>
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(targetLang)}&q=${encodeURIComponent(text)}`,
    parse: parseClients5Response,
  },
  {
    id: 'googleapis',
    timeoutMs: 5_500,
    buildUrl: (text, targetLang) =>
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`,
    parse: parseGoogleSingleResponse,
  },
  {
    id: 'mymemory',
    timeoutMs: 5_500,
    buildUrl: buildMyMemoryUrl,
    parse: parseMyMemoryResponse,
  },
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

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs: number,
  fetchFn: FetchLike,
): Promise<{ res: FetchResponseLike; data?: unknown }> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) {
      return { res }
    }
    const data = (await res.json()) as unknown
    return { res, data }
  } catch (err) {
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
      __wbTimedOut: timedOut,
    })
  } finally {
    clearTimeout(timer)
  }
}

export async function translateSingleText(
  text: string,
  targetLang: string,
  fetchFn: FetchLike = fetch,
): Promise<string> {
  const trimmed = text.trim()
  if (!trimmed) return text

  const now = Date.now()
  const ordered = orderProviders(now)
  const failures: string[] = []

  for (const provider of ordered) {
    try {
      const { res, data } = await fetchJsonWithTimeout(
        provider.buildUrl(text, targetLang),
        provider.timeoutMs,
        fetchFn,
      )
      if (!res.ok) {
        failedUntilByProvider.set(provider.id, Date.now() + PROVIDER_COOLDOWN_MS)
        failures.push(`${provider.id}: HTTP ${res.status}`)
        continue
      }
      const translated = provider.parse(data)
      if (translated) {
        failedUntilByProvider.delete(provider.id)
        return translated
      }
      failedUntilByProvider.set(provider.id, Date.now() + PROVIDER_COOLDOWN_MS)
      failures.push(`${provider.id}: invalid`)
    } catch (err) {
      const timedOut = Boolean((err as { __wbTimedOut?: boolean } | null)?.__wbTimedOut)
      failedUntilByProvider.set(provider.id, Date.now() + PROVIDER_COOLDOWN_MS)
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
