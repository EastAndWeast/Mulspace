import { LLMClient, type LLMChatMessage } from '@wb/ai-runtime'
import type { FeatureModuleConfigValue, LLMProviderConfig } from '@wb/contracts'
import { extractJsonObjectFromText, type MeetingFetchLike } from './meeting-tts.js'
import { translateSingleText, translateTexts } from './translate-service.js'

export type ImOutgoingTone = 'business' | 'concise' | 'friendly'
export type ImTranslateEngine = 'auto' | 'free' | 'ai'
export type ImOutgoingMode = 'manual' | 'enter-replace' | 'enter-send'

export interface ImTranslatorRuntimeConfig {
  autoTranslateIncoming: boolean
  targetOutgoingLang: string
  tone: ImOutgoingTone
  engine: ImTranslateEngine
  outgoingMode: ImOutgoingMode
  directReplace: boolean
  enableTripleSpace: boolean
  enableShortcut: boolean
  showFloatingButton: boolean
}

export interface ImOutgoingTranslateRequest {
  text: string
  targetLang: string
  tone: ImOutgoingTone
  engine: ImTranslateEngine
  recentContext?: string[]
}

export interface ImOutgoingTranslateResult {
  translated: string
  alternatives: string[]
  usedEngine: 'ai' | 'free'
  latencyMs: number
}

const SUPPORTED_IM_HOSTS = new Set(['app.slack.com', 'web.telegram.org', 'web.whatsapp.com'])
const MAX_INCOMING_CACHE_SIZE = 600
const MAX_GEMINI_ERROR_READ = 240

const TONE_INSTRUCTIONS: Record<ImOutgoingTone, string> = {
  business: 'clear, polite, professional cross-border business communication',
  concise: 'direct, brief, crisp chat phrasing suitable for fast team/client messaging',
  friendly: 'warm, approachable, natural conversational phrasing while remaining respectful',
}

export function isSupportedImUrl(rawUrl: string): boolean {
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' && SUPPORTED_IM_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

export function resolveImRuntimeConfig(
  raw: Record<string, FeatureModuleConfigValue> | undefined,
): ImTranslatorRuntimeConfig {
  const tone: ImOutgoingTone =
    raw?.tone === 'business' || raw?.tone === 'concise' || raw?.tone === 'friendly'
      ? raw.tone
      : 'business'
  const engine: ImTranslateEngine =
    raw?.engine === 'auto' || raw?.engine === 'free' || raw?.engine === 'ai'
      ? raw.engine
      : 'auto'
  const outgoingMode: ImOutgoingMode =
    raw?.outgoingMode === 'manual' ||
    raw?.outgoingMode === 'enter-replace' ||
    raw?.outgoingMode === 'enter-send'
      ? raw.outgoingMode
      : 'enter-replace'
  const targetOutgoingLang =
    typeof raw?.targetOutgoingLang === 'string' && raw.targetOutgoingLang.trim()
      ? raw.targetOutgoingLang.trim().slice(0, 16)
      : 'en'

  return {
    autoTranslateIncoming: raw?.autoTranslateIncoming !== false,
    targetOutgoingLang,
    tone,
    engine,
    outgoingMode,
    directReplace: raw?.directReplace === true,
    enableTripleSpace: raw?.enableTripleSpace !== false,
    enableShortcut: raw?.enableShortcut !== false,
    showFloatingButton: raw?.showFloatingButton !== false,
  }
}

export function sanitizeImConfigPatch(
  raw: unknown,
): Record<string, FeatureModuleConfigValue> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('IM 翻译配置补丁必须是对象')
  }
  const obj = raw as Record<string, unknown>
  const out: Record<string, FeatureModuleConfigValue> = {}
  if (typeof obj.autoTranslateIncoming === 'boolean') {
    out.autoTranslateIncoming = obj.autoTranslateIncoming
  }
  if (
    typeof obj.targetOutgoingLang === 'string' &&
    ['en', 'ja', 'ko'].includes(obj.targetOutgoingLang)
  ) {
    out.targetOutgoingLang = obj.targetOutgoingLang
  }
  if (obj.tone === 'business' || obj.tone === 'concise' || obj.tone === 'friendly') {
    out.tone = obj.tone
  }
  if (obj.engine === 'auto' || obj.engine === 'free' || obj.engine === 'ai') {
    out.engine = obj.engine
  }
  if (
    obj.outgoingMode === 'manual' ||
    obj.outgoingMode === 'enter-replace' ||
    obj.outgoingMode === 'enter-send'
  ) {
    out.outgoingMode = obj.outgoingMode
  }
  if (typeof obj.directReplace === 'boolean') {
    out.directReplace = obj.directReplace
  }
  if (typeof obj.enableTripleSpace === 'boolean') {
    out.enableTripleSpace = obj.enableTripleSpace
  }
  if (typeof obj.enableShortcut === 'boolean') {
    out.enableShortcut = obj.enableShortcut
  }
  if (typeof obj.showFloatingButton === 'boolean') {
    out.showFloatingButton = obj.showFloatingButton
  }
  return out
}

function createAbortSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined
}

async function callImOutgoingLlm(
  provider: LLMProviderConfig,
  req: ImOutgoingTranslateRequest,
  fetchFn: MeetingFetchLike,
): Promise<{ translated: string; alternatives: string[] }> {
  const targetDesc =
    req.targetLang === 'ja' ? 'Japanese' : req.targetLang === 'ko' ? 'Korean' : 'English'
  const contextLines = (req.recentContext ?? [])
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-4)
  const contextBlock = contextLines.length > 0 ? contextLines.join('\n') : '(no prior context)'

  const systemPrompt =
    `You translate the user's draft IM reply into natural ${targetDesc} with ${TONE_INSTRUCTIONS[req.tone]}.\n` +
    `Preserve @mentions, backticked identifiers, numbers, URLs, and product/domain terms faithfully.\n` +
    `Return ONLY strict JSON: {"main":"primary reply","alternatives":["alt1","alt2"]}`

  const userPrompt = `Recent chat messages:\n${contextBlock}\n\nDraft to translate:\n${req.text}`

  let raw = ''
  if (provider.kind === 'gemini') {
    const base = (
      provider.baseUrl || 'https://generativelanguage.googleapis.com/v1beta'
    ).replace(/\/+$/, '')
    const model = provider.model || 'gemini-2.5-flash'
    const url = `${base}/models/${encodeURIComponent(model)}:generateContent`
    const send = (withZeroThink: boolean) =>
      fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': provider.apiKey ?? '',
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 768,
            ...(withZeroThink ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          },
        }),
        signal: createAbortSignal(12_000),
      })

    let res = await send(true)
    if (res.status === 400) {
      const errSnippet = await res.clone().text().catch(() => '')
      if (/thinking/i.test(errSnippet)) {
        res = await send(false)
      }
    }
    if (!res.ok) {
      const snippet = await res.text().catch(() => '')
      throw new Error(`Gemini IM 翻译错误 (${res.status}): ${snippet.slice(0, MAX_GEMINI_ERROR_READ)}`)
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    raw = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? '')
      .join('')
      .trim()
  } else if (provider.kind === 'openai-compatible') {
    const base = (provider.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
    const res = await fetchFn(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.2,
        max_tokens: 768,
      }),
      signal: createAbortSignal(12_000),
    })
    if (!res.ok) {
      const snippet = await res.text().catch(() => '')
      throw new Error(`AI IM 翻译错误 (${res.status}): ${snippet.slice(0, MAX_GEMINI_ERROR_READ)}`)
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    raw = data.choices?.[0]?.message?.content?.trim() ?? ''
  } else {
    const client = new LLMClient()
    const wrappedFetch: typeof fetch = (input, init) =>
      fetchFn(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
        init,
      )
    const messages: LLMChatMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ]
    const res = await client.chat(provider, messages, [], wrappedFetch)
    raw = res.content.trim()
  }

  if (!raw) {
    throw new Error('AI 返回翻译内容为空')
  }

  const parsed = extractJsonObjectFromText<{
    main?: unknown
    en?: unknown
    alternatives?: unknown
  }>(raw)
  const mainCandidate =
    typeof parsed?.main === 'string'
      ? parsed.main.trim()
      : typeof parsed?.en === 'string'
        ? parsed.en.trim()
        : ''
  if (mainCandidate) {
    const alts = Array.isArray(parsed?.alternatives)
      ? parsed.alternatives
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
          .filter((item) => item !== mainCandidate)
          .slice(0, 2)
      : []
    return { translated: mainCandidate, alternatives: alts }
  }

  if (/^\s*(?:```|\{)/.test(raw) || /"main"\s*:/.test(raw)) {
    throw new Error('AI 译文 JSON 解析失败，请重试')
  }

  return {
    translated: raw.replace(/^["']|["']$/g, '').trim(),
    alternatives: [],
  }
}

async function callImIncomingBatchLlm(
  provider: LLMProviderConfig,
  texts: string[],
  targetLang: string,
  fetchFn: MeetingFetchLike,
): Promise<string[]> {
  const targetDesc = /^zh/i.test(targetLang)
    ? 'Simplified Chinese'
    : targetLang === 'ja'
      ? 'Japanese'
      : targetLang === 'ko'
        ? 'Korean'
        : targetLang
  const systemPrompt =
    `Translate each IM chat message in the JSON array into natural ${targetDesc}.\n` +
    `Preserve @mentions, code identifiers, numbers, and URLs.\n` +
    `Return ONLY strict JSON matching {"items":["..."]} with the exact same array length (${texts.length}).`
  const userPrompt = JSON.stringify(texts)

  let raw = ''
  if (provider.kind === 'gemini') {
    const base = (
      provider.baseUrl || 'https://generativelanguage.googleapis.com/v1beta'
    ).replace(/\/+$/, '')
    const model = provider.model || 'gemini-2.5-flash'
    const url = `${base}/models/${encodeURIComponent(model)}:generateContent`
    const send = (withZeroThink: boolean) =>
      fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': provider.apiKey ?? '',
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 2048,
            ...(withZeroThink ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          },
        }),
        signal: createAbortSignal(15_000),
      })
    let res = await send(true)
    if (res.status === 400) {
      const errSnippet = await res.clone().text().catch(() => '')
      if (/thinking/i.test(errSnippet)) {
        res = await send(false)
      }
    }
    if (!res.ok) {
      throw new Error(`Gemini batch translate HTTP ${res.status}`)
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    raw = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? '')
      .join('')
      .trim()
  } else if (provider.kind === 'openai-compatible') {
    const base = (provider.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
    const res = await fetchFn(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.1,
        max_tokens: 2048,
      }),
      signal: createAbortSignal(15_000),
    })
    if (!res.ok) {
      throw new Error(`AI batch translate HTTP ${res.status}`)
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    raw = data.choices?.[0]?.message?.content?.trim() ?? ''
  } else {
    const client = new LLMClient()
    const wrappedFetch: typeof fetch = (input, init) =>
      fetchFn(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
        init,
      )
    const res = await client.chat(
      provider,
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      [],
      wrappedFetch,
    )
    raw = res.content.trim()
  }

  const parsed = extractJsonObjectFromText<{ items?: unknown }>(raw)
  if (
    !Array.isArray(parsed?.items) ||
    parsed.items.length !== texts.length ||
    !parsed.items.every((item) => typeof item === 'string')
  ) {
    throw new Error('AI 批量译文格式不匹配')
  }
  return parsed.items.map((item, idx) => item.trim() || texts[idx]!)
}

export class ImTranslateService {
  private readonly incomingCache = new Map<string, string>()

  async translateIncomingBatch(
    texts: string[],
    targetLang = 'zh-CN',
    fetchFn: MeetingFetchLike = fetch,
    options?: {
      llmProvider?: LLMProviderConfig | null
      engine?: ImTranslateEngine
      scopeKey?: string
    },
  ): Promise<string[]> {
    if (texts.length === 0) return []
    const cleanLang = targetLang.trim() || 'zh-CN'
    const engine = options?.engine ?? 'auto'

    const misses: string[] = []
    const missSet = new Set<string>()
    for (const raw of texts) {
      const normalized = raw.trim()
      if (!normalized) continue
      const key = `${cleanLang}:${normalized}`
      if (!this.incomingCache.has(key) && !missSet.has(normalized)) {
        missSet.add(normalized)
        misses.push(normalized)
      }
    }

    if (misses.length > 0) {
      let translatedMisses: string[]
      if (engine === 'ai') {
        if (!options?.llmProvider) {
          throw new Error('已设为强制 AI 模式，请先配置可用的大模型 API Key')
        }
        translatedMisses = await callImIncomingBatchLlm(
          options.llmProvider,
          misses,
          cleanLang,
          fetchFn,
        )
      } else if (engine === 'free') {
        translatedMisses = await translateTexts(misses, cleanLang, fetchFn, options?.scopeKey)
      } else {
        try {
          translatedMisses = await translateTexts(misses, cleanLang, fetchFn, options?.scopeKey)
        } catch (freeErr) {
          if (!options?.llmProvider) {
            throw freeErr
          }
          try {
            translatedMisses = await callImIncomingBatchLlm(
              options.llmProvider,
              misses,
              cleanLang,
              fetchFn,
            )
          } catch {
            throw freeErr
          }
        }
      }
      for (let i = 0; i < misses.length; i += 1) {
        const src = misses[i]!
        const dst = translatedMisses[i]?.trim()
        if (dst) {
          this.setCache(`${cleanLang}:${src}`, dst)
        }
      }
    }

    return texts.map((raw) => {
      const normalized = raw.trim()
      if (!normalized) return raw
      return this.incomingCache.get(`${cleanLang}:${normalized}`) ?? raw
    })
  }

  async translateOutgoing(
    req: ImOutgoingTranslateRequest,
    deps: { fetchFn?: MeetingFetchLike; llmProvider?: LLMProviderConfig | null; scopeKey?: string },
  ): Promise<ImOutgoingTranslateResult> {
    const clean = req.text.trim()
    if (!clean) {
      throw new Error('请输入需要翻译的内容')
    }
    const fetchFn = deps.fetchFn ?? fetch
    const startedAt = Date.now()
    const forceAi = req.engine === 'ai'
    const shouldTryAi = req.engine !== 'free' && Boolean(deps.llmProvider)

    if (forceAi && !deps.llmProvider) {
      throw new Error('已设为强制 AI 模式，请先配置可用的大模型 API Key')
    }

    if (shouldTryAi && deps.llmProvider) {
      try {
        const aiRes = await callImOutgoingLlm(deps.llmProvider, req, fetchFn)
        return {
          translated: aiRes.translated,
          alternatives: aiRes.alternatives,
          usedEngine: 'ai',
          latencyMs: Math.max(1, Date.now() - startedAt),
        }
      } catch (err) {
        if (forceAi) {
          throw err instanceof Error ? err : new Error(String(err))
        }
        // Fall back smoothly to free translation when AI call fails in 'auto' mode
      }
    }

    const translated = await translateSingleText(clean, req.targetLang || 'en', fetchFn, deps.scopeKey)
    return {
      translated: translated.trim(),
      alternatives: [],
      usedEngine: 'free',
      latencyMs: Math.max(1, Date.now() - startedAt),
    }
  }

  private setCache(key: string, value: string): void {
    if (this.incomingCache.size >= MAX_INCOMING_CACHE_SIZE) {
      const oldest = this.incomingCache.keys().next().value
      if (oldest !== undefined) {
        this.incomingCache.delete(oldest)
      }
    }
    this.incomingCache.set(key, value)
  }
}
