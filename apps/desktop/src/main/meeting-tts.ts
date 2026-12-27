import { LLMClient, type LLMChatMessage } from '@wb/ai-runtime'
import type {
  LLMProviderConfig,
  MeetingTone,
  MeetingTranscriptEntry,
  MeetingTtsPreviewResult,
} from '@wb/contracts'

export type MeetingFetchLike = (input: string, init?: RequestInit) => Promise<Response>

const TONE_LABELS: Record<MeetingTone, string> = {
  business: '专业、礼貌的商务会议英文（concise and professional business English）',
  technical: '清晰、准确的技术/工程讨论英文（clear technical and engineering English）',
  casual: '自然、友好的日常团队口语英文（natural, friendly conversational English）',
}

/** Split text into bounded chunks suitable for TTS HTTP endpoints. */
export function splitTextForTts(text: string, maxLen = 175): string[] {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  if (clean.length <= maxLen) return [clean]

  const chunks: string[] = []
  let remaining = clean
  while (remaining.length > maxLen) {
    const windowSlice = remaining.slice(0, maxLen)
    let splitIdx = -1
    for (let i = windowSlice.length - 1; i >= Math.floor(maxLen * 0.4); i -= 1) {
      if (/[.!?;,。！？；，]/.test(windowSlice[i]!)) {
        splitIdx = i + 1
        break
      }
    }
    if (splitIdx === -1) {
      const spaceIdx = windowSlice.lastIndexOf(' ')
      if (spaceIdx >= Math.floor(maxLen * 0.4)) {
        splitIdx = spaceIdx + 1
      }
    }
    if (splitIdx === -1) {
      splitIdx = maxLen
    }
    const piece = remaining.slice(0, splitIdx).trim()
    if (piece) chunks.push(piece)
    remaining = remaining.slice(splitIdx).trim()
  }
  if (remaining) chunks.push(remaining)
  return chunks
}

function createAbortSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined
}

export function extractJsonObjectFromText<T>(rawText: string): T | null {
  const trimmed = rawText.trim()
  if (!trimmed) return null
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = fencedMatch?.[1]?.trim() || trimmed
  const firstBrace = candidate.indexOf('{')
  const lastBrace = candidate.lastIndexOf('}')
  if (firstBrace === -1 || lastBrace <= firstBrace) return null
  try {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T
  } catch {
    return null
  }
}

async function fetchFreeTtsChunk(
  chunk: string,
  lang: string,
  fetchFn: MeetingFetchLike,
): Promise<Buffer | null> {
  const hosts = ['translate.google.com', 'translate.googleapis.com']
  const clients = ['gtx', 'tw-ob']
  for (const host of hosts) {
    for (const client of clients) {
      try {
        const url = `https://${host}/translate_tts?ie=UTF-8&client=${client}&tl=${encodeURIComponent(
          lang,
        )}&q=${encodeURIComponent(chunk)}`
        const res = await fetchFn(url, {
          headers: {
            Accept: 'audio/mpeg, audio/*;q=0.9',
            'User-Agent':
              'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
          signal: createAbortSignal(4_000),
        })
        if (!res.ok) continue
        const bytes = Buffer.from(await res.arrayBuffer())
        if (bytes.byteLength > 128) {
          return bytes
        }
      } catch {
        // Try next client/host fallback
      }
    }
  }
  return null
}

export async function synthesizeEnglishFreeTts(
  text: string,
  options?: { voice?: string; fetchFn?: MeetingFetchLike },
): Promise<MeetingTtsPreviewResult> {
  const fetchFn = options?.fetchFn ?? fetch
  const chunks = splitTextForTts(text, 175)
  if (chunks.length === 0) {
    throw new Error('没有可合成为语音的英文内容')
  }
  const lang =
    options?.voice === 'en-GB'
      ? 'en-GB'
      : options?.voice === 'en-AU'
        ? 'en-AU'
        : 'en'
  const results = await Promise.all(chunks.map((chunk) => fetchFreeTtsChunk(chunk, lang, fetchFn)))
  if (results.some((buf) => !buf)) {
    throw new Error('免费英文语音合成服务暂时不可用，请检查网络或代理设置')
  }

  return {
    audioBase64: Buffer.concat(results as Buffer[]).toString('base64'),
    mimeType: 'audio/mpeg',
  }
}

export async function synthesizeChineseFreeTts(
  text: string,
  options?: { fetchFn?: MeetingFetchLike },
): Promise<MeetingTtsPreviewResult> {
  const fetchFn = options?.fetchFn ?? fetch
  const chunks = splitTextForTts(text, 140)
  if (chunks.length === 0) {
    throw new Error('没有可合成为语音的中文内容')
  }
  const results = await Promise.all(chunks.map((chunk) => fetchFreeTtsChunk(chunk, 'zh-CN', fetchFn)))
  if (results.some((buf) => !buf)) {
    throw new Error('免费中文语音合成服务暂时不可用')
  }

  return {
    audioBase64: Buffer.concat(results as Buffer[]).toString('base64'),
    mimeType: 'audio/mpeg',
  }
}

export async function synthesizeOpenAiTts(
  text: string,
  provider: LLMProviderConfig,
  voice: string,
  fetchFn: MeetingFetchLike = fetch,
  model = 'tts-1',
): Promise<MeetingTtsPreviewResult> {
  const base = (provider.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
  const openAiVoice = voice.trim() || 'alloy'
  const res = await fetchFn(`${base}/audio/speech`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: model.trim() || 'tts-1',
      input: text.slice(0, 2000),
      voice: openAiVoice,
      response_format: 'mp3',
    }),
    signal: createAbortSignal(15_000),
  })
  if (!res.ok) {
    const snippet = await res.text().catch(() => '')
    throw new Error(`TTS 请求失败 (${res.status}): ${snippet.slice(0, 200)}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.byteLength <= 128) {
    throw new Error('TTS 返回音频为空或格式异常')
  }
  return {
    audioBase64: buf.toString('base64'),
    mimeType: 'audio/mpeg',
  }
}

function buildContextLines(history: MeetingTranscriptEntry[]): string {
  const recent = history.slice(-3)
  if (recent.length === 0) return '（无）'
  return recent
    .map((e) => `${e.speaker}: ${e.sourceText} -> ${e.translatedText}`)
    .join('\n')
}

async function fetchGeminiFastGenerate(
  provider: LLMProviderConfig,
  bodyWithoutThinking: Record<string, unknown>,
  generationConfigBase: Record<string, unknown>,
  fetchFn: MeetingFetchLike,
  timeoutMs: number,
): Promise<Response> {
  const base = (
    provider.baseUrl || 'https://generativelanguage.googleapis.com/v1beta'
  ).replace(/\/+$/, '')
  const model = provider.model || 'gemini-2.5-flash'
  const url = `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(
    provider.apiKey ?? '',
  )}`

  const send = (genCfg: Record<string, unknown>) =>
    fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...bodyWithoutThinking,
        generationConfig: genCfg,
      }),
      signal: createAbortSignal(timeoutMs),
    })

  const firstRes = await send({
    ...generationConfigBase,
    thinkingConfig: { thinkingBudget: 0 },
  })
  if (firstRes.status === 400) {
    const errText = await firstRes.clone().text().catch(() => '')
    if (/thinking/i.test(errText)) {
      return send(generationConfigBase)
    }
  }
  return firstRes
}

export async function translateWithLlm(
  provider: LLMProviderConfig,
  params: {
    text: string
    direction: 'en-to-zh' | 'zh-to-en'
    tone: MeetingTone
    recentHistory: MeetingTranscriptEntry[]
    fastSingle?: boolean
    fetchFn?: MeetingFetchLike
  },
): Promise<{ translated: string; alternatives: string[] }> {
  const fetchFn = params.fetchFn ?? fetch
  const contextText = buildContextLines(params.recentHistory)
  const fastSingle = Boolean(params.fastSingle)

  const systemPrompt =
    params.direction === 'en-to-zh'
      ? '你是实时同声传译员。将英文口语精准译成自然简体中文，保留专有名词。只输出中文译文，不要引号或解释。'
      : fastSingle
        ? `你是实时口译员。将中文精准转成${TONE_LABELS[params.tone]}。只输出 1 句地道英文口语，不要 JSON、引号或解释。`
        : `你是实时口译员。将中文转成${TONE_LABELS[params.tone]}。严格输出 JSON：{"en":"主推荐英文","alternatives":["可选1","可选2"]}`

  const userPrompt =
    params.direction === 'en-to-zh'
      ? `上下文：\n${contextText}\n英文：\n${params.text}`
      : `上下文：\n${contextText}\n中文：\n${params.text}`

  let raw = ''
  if (provider.kind === 'gemini') {
    const res = await fetchGeminiFastGenerate(
      provider,
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      },
      { temperature: 0.15, maxOutputTokens: fastSingle ? 120 : 220 },
      fetchFn,
      12_000,
    )
    if (!res.ok) {
      const snippet = await res.text().catch(() => '')
      throw new Error(`Gemini 翻译失败 (${res.status}): ${snippet.slice(0, 160)}`)
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    raw = (json.candidates?.[0]?.content?.parts ?? [])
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
        temperature: 0.15,
        max_tokens: fastSingle ? 120 : 220,
      }),
      signal: createAbortSignal(12_000),
    })
    if (!res.ok) {
      const snippet = await res.text().catch(() => '')
      throw new Error(`翻译接口错误 (${res.status}): ${snippet.slice(0, 160)}`)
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
    throw new Error('AI 翻译返回为空')
  }

  if (params.direction === 'en-to-zh' || fastSingle) {
    return { translated: raw.replace(/^["']|["']$/g, '').trim(), alternatives: [] }
  }

  const parsed = extractJsonObjectFromText<{ en?: unknown; alternatives?: unknown }>(raw)
  if (parsed && typeof parsed.en === 'string' && parsed.en.trim()) {
    const alts = Array.isArray(parsed.alternatives)
      ? parsed.alternatives
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .slice(0, 3)
      : []
    return { translated: parsed.en.trim(), alternatives: alts }
  }

  return { translated: raw.replace(/^["']|["']$/g, '').trim(), alternatives: [] }
}

export async function transcribeAndTranslateWithGemini(
  provider: LLMProviderConfig,
  params: {
    audioBase64: string
    mimeType: string
    tone: MeetingTone
    recentHistory: MeetingTranscriptEntry[]
    fastSingle?: boolean
    fetchFn?: MeetingFetchLike
  },
): Promise<{ zh: string; en: string; alternatives: string[] }> {
  const fetchFn = params.fetchFn ?? fetch
  const cleanMime = params.mimeType.split(';')[0]?.trim() || 'audio/webm'
  const contextText = buildContextLines(params.recentHistory)
  const fastSingle = Boolean(params.fastSingle)
  const prompt = fastSingle
    ? `听取这段会议语音：
1. 准确转写中文原话（字段 zh）。
2. 直接译为1句适合视频会议直说的${TONE_LABELS[params.tone]}（字段 en）。
上下文：${contextText}
只输出 JSON：{"zh":"...","en":"..."}`
    : `听取这段会议语音：
1. 准确转写原话为中文（字段 zh）。
2. 译为${TONE_LABELS[params.tone]}（字段 en），并提供1~2个可选说法（字段 alternatives）。
上下文：${contextText}
只输出 JSON：{"zh":"...","en":"...","alternatives":["..."]}`

  const res = await fetchGeminiFastGenerate(
    provider,
    {
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType: cleanMime, data: params.audioBase64 } },
          ],
        },
      ],
    },
    {
      temperature: 0.15,
      maxOutputTokens: fastSingle ? 140 : 240,
      responseMimeType: 'application/json',
    },
    fetchFn,
    18_000,
  )

  if (!res.ok) {
    const snippet = await res.text().catch(() => '')
    throw new Error(`Gemini 语音识别失败 (${res.status}): ${snippet.slice(0, 200)}`)
  }

  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }
  const textOut = (json.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('')
    .trim()

  const parsed = extractJsonObjectFromText<{
    zh?: unknown
    en?: unknown
    alternatives?: unknown
  }>(textOut)

  if (!parsed || typeof parsed.zh !== 'string' || typeof parsed.en !== 'string') {
    throw new Error('Gemini 语音识别未返回有效双语结果，请重试或改用中文输入')
  }

  const zh = parsed.zh.trim()
  const en = parsed.en.trim()
  if (!zh || !en) {
    throw new Error('未检测到清晰中文语音，请靠近麦克风再试一次')
  }

  const alternatives = Array.isArray(parsed.alternatives)
    ? parsed.alternatives
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .slice(0, 3)
    : []

  return { zh, en, alternatives }
}

export async function transcribeWithOpenAiCompatible(
  provider: LLMProviderConfig,
  params: {
    audioBase64: string
    mimeType: string
    model?: string
    fetchFn?: MeetingFetchLike
  },
): Promise<string> {
  const fetchFn = params.fetchFn ?? fetch
  const base = (provider.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
  const cleanMime = params.mimeType.split(';')[0]?.trim() || 'audio/webm'
  const ext = cleanMime.includes('wav')
    ? 'wav'
    : cleanMime.includes('mp4') || cleanMime.includes('m4a')
      ? 'm4a'
      : cleanMime.includes('mpeg') || cleanMime.includes('mp3')
        ? 'mp3'
        : 'webm'

  const buf = Buffer.from(params.audioBase64, 'base64')
  const form = new FormData()
  form.append('file', new Blob([buf], { type: cleanMime }), `speech.${ext}`)
  const modelName =
    params.model?.trim() || (/bigmodel\.cn/i.test(base) ? 'glm-asr' : 'whisper-1')
  form.append('model', modelName)
  form.append('language', 'zh')

  const res = await fetchFn(`${base}/audio/transcriptions`, {
    method: 'POST',
    headers: {
      ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
    },
    body: form,
    signal: createAbortSignal(20_000),
  })

  if (!res.ok) {
    const snippet = await res.text().catch(() => '')
    throw new Error(`语音识别接口返回错误 (${res.status}): ${snippet.slice(0, 180)}`)
  }

  const data = (await res.json()) as { text?: string }
  const text = data?.text?.trim()
  if (!text) {
    throw new Error('未识别到清晰语音，请再试一次')
  }
  return text
}
