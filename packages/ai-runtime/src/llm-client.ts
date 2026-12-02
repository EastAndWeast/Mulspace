import type { AgentAttachment, LLMProviderConfig } from '@wb/contracts'

export interface LLMToolDeclaration {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface LLMChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  attachments?: AgentAttachment[]
  toolCallId?: string
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
}

const IMAGE_DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/

interface ParsedImageAttachment {
  mimeType: string
  base64: string
  dataUrl: string
}

function parseImageAttachment(att: AgentAttachment): ParsedImageAttachment | null {
  if (att.kind !== 'image' || !att.dataUrl) return null
  const match = IMAGE_DATA_URL_RE.exec(att.dataUrl)
  if (!match || !match[1] || !match[2]) return null
  return {
    mimeType: match[1],
    base64: match[2],
    dataUrl: att.dataUrl,
  }
}

function chooseFence(content: string): string {
  let maxRun = 2
  const matches = content.match(/`+/g)
  if (matches) {
    for (const m of matches) {
      if (m.length > maxRun) maxRun = m.length
    }
  }
  return '`'.repeat(maxRun + 1)
}

function formatTextAttachments(attachments?: AgentAttachment[]): string {
  if (!attachments || attachments.length === 0) return ''
  const textBlocks: string[] = []
  for (const att of attachments) {
    if (att.kind !== 'text') continue
    const body = att.textContent ?? ''
    const fence = chooseFence(body)
    const truncNote = att.truncated ? '，内容已截断' : ''
    textBlocks.push(
      `[附件文件: ${att.name} (${att.mimeType}, ${att.sizeBytes} bytes${truncNote})]\n${fence}text\n${body}\n${fence}`,
    )
  }
  return textBlocks.join('\n\n')
}

function buildUserText(content: string, attachments?: AgentAttachment[], hasImages = false): string {
  const parts: string[] = []
  const trimmed = content.trim()
  if (trimmed) parts.push(trimmed)
  const textAtts = formatTextAttachments(attachments)
  if (textAtts) parts.push(textAtts)
  if (parts.length === 0 && hasImages) {
    return '请分析用户上传的图片附件。'
  }
  return parts.join('\n\n')
}

export interface LLMResponse {
  content: string
  toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>
}

const MAX_LLM_RESPONSE_BYTES = 2 * 1024 * 1024

export class LLMProviderHttpError extends Error {
  readonly publicMessage: string

  constructor(
    readonly providerLabel: string,
    readonly status: number,
  ) {
    const publicMsg = `${providerLabel} API 请求失败 (HTTP ${status})，请检查模型配置、API Key 或当前工作区代理`
    super(publicMsg)
    this.name = 'LLMProviderHttpError'
    this.publicMessage = publicMsg
  }
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

async function readBoundedJson<T = unknown>(res: Response, maxBytes = MAX_LLM_RESPONSE_BYTES): Promise<T> {
  const headerLen = Number(res.headers.get('content-length') || '0')
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error(`模型响应体积超出 ${maxBytes} 字节上限`)
  }

  let rawText: string
  if (!res.body) {
    rawText = await res.text()
    if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
      throw new Error(`模型响应体积超出 ${maxBytes} 字节上限`)
    }
  } else {
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`模型响应体积超出 ${maxBytes} 字节上限`)
      }
      chunks.push(Buffer.from(value))
    }
    rawText = Buffer.concat(chunks, total).toString('utf8')
  }

  return JSON.parse(rawText || '{}') as T
}

export class LLMClient {
  async chat(
    provider: LLMProviderConfig,
    messages: LLMChatMessage[],
    tools: LLMToolDeclaration[],
    fetchFn: typeof fetch = fetch,
  ): Promise<LLMResponse> {
    if (provider.kind === 'openai-compatible' || provider.kind === 'ollama') {
      return this.callOpenAICompatible(provider, messages, tools, fetchFn)
    }
    if (provider.kind === 'anthropic') {
      return this.callAnthropic(provider, messages, tools, fetchFn)
    }
    if (provider.kind === 'gemini') {
      return this.callGemini(provider, messages, tools, fetchFn)
    }
    throw new Error(`Unsupported LLM provider kind: ${String(provider.kind)}`)
  }

  private async callOpenAICompatible(
    provider: LLMProviderConfig,
    messages: LLMChatMessage[],
    tools: LLMToolDeclaration[],
    fetchFn: typeof fetch,
  ): Promise<LLMResponse> {
    const base = normalizeBaseUrl(provider.baseUrl)
    const endpoint =
      provider.kind === 'ollama' && !base.endsWith('/v1')
        ? `${base}/v1/chat/completions`
        : `${base}/chat/completions`

    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (provider.apiKey) {
      headers.Authorization = `Bearer ${provider.apiKey}`
    }

    const body: Record<string, unknown> = {
      model: provider.model,
      messages: messages.map((m) => {
        if (m.role === 'tool') {
          return { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
        }
        if (m.role === 'assistant' && m.toolCalls?.length) {
          return {
            role: 'assistant',
            content: m.content || null,
            tool_calls: m.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
            })),
          }
        }
        if (m.role === 'user') {
          const images = (m.attachments ?? [])
            .map(parseImageAttachment)
            .filter((img): img is ParsedImageAttachment => img !== null)
          const text = buildUserText(m.content, m.attachments, images.length > 0)
          if (images.length === 0) {
            return { role: 'user', content: text }
          }
          return {
            role: 'user',
            content: [
              { type: 'text', text },
              ...images.map((img) => ({
                type: 'image_url',
                image_url: { url: img.dataUrl },
              })),
            ],
          }
        }
        return { role: m.role, content: m.content }
      }),
    }

    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }))
    }

    const res = await fetchFn(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers,
      body: JSON.stringify(body),
    })

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      throw new LLMProviderHttpError('LLM', res.status)
    }

    const json = await readBoundedJson<{
      choices?: Array<{
        message?: {
          content?: string | null
          tool_calls?: Array<{
            id?: string
            function?: { name?: string; arguments?: string }
          }>
        }
      }>
    }>(res)

    const msg = json.choices?.[0]?.message
    const toolCalls = (msg?.tool_calls ?? []).map((tc, idx) => {
      let parsedArgs: Record<string, unknown> = {}
      try {
        parsedArgs = tc.function?.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {}
      } catch {
        parsedArgs = {}
      }
      return {
        id: tc.id ?? `call_${idx}`,
        name: tc.function?.name ?? '',
        arguments: parsedArgs,
      }
    })

    return {
      content: msg?.content ?? '',
      toolCalls,
    }
  }

  private async callAnthropic(
    provider: LLMProviderConfig,
    messages: LLMChatMessage[],
    tools: LLMToolDeclaration[],
    fetchFn: typeof fetch,
  ): Promise<LLMResponse> {
    const base = normalizeBaseUrl(provider.baseUrl || 'https://api.anthropic.com')
    const systemPrompt = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n')

    const nonSystem: Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> = []
    for (const m of messages) {
      if (m.role === 'system') continue
      if (m.role === 'assistant') {
        if (m.toolCalls?.length) {
          const blocks: Array<Record<string, unknown>> = []
          if (m.content) {
            blocks.push({ type: 'text', text: m.content })
          }
          for (const tc of m.toolCalls) {
            blocks.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.name,
              input: tc.arguments,
            })
          }
          nonSystem.push({ role: 'assistant', content: blocks })
        } else {
          nonSystem.push({ role: 'assistant', content: m.content })
        }
        continue
      }
      if (m.role === 'tool') {
        const resultBlock = {
          type: 'tool_result',
          tool_use_id: m.toolCallId ?? '',
          content: m.content,
        }
        const prev = nonSystem[nonSystem.length - 1]
        if (
          prev &&
          prev.role === 'user' &&
          Array.isArray(prev.content) &&
          prev.content[0]?.type === 'tool_result'
        ) {
          prev.content.push(resultBlock)
        } else {
          nonSystem.push({ role: 'user', content: [resultBlock] })
        }
        continue
      }
      const images = (m.attachments ?? [])
        .map(parseImageAttachment)
        .filter((img): img is ParsedImageAttachment => img !== null)
      const text = buildUserText(m.content, m.attachments, images.length > 0)
      if (images.length === 0) {
        nonSystem.push({ role: 'user', content: text })
      } else {
        nonSystem.push({
          role: 'user',
          content: [
            ...images.map((img) => ({
              type: 'image',
              source: {
                type: 'base64',
                media_type: img.mimeType,
                data: img.base64,
              },
            })),
            { type: 'text', text },
          ],
        })
      }
    }

    const res = await fetchFn(`${base}/v1/messages`, {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': provider.apiKey ?? '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: provider.model,
        max_tokens: 2048,
        system: systemPrompt || undefined,
        messages: nonSystem,
        tools:
          tools.length > 0
            ? tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters,
              }))
            : undefined,
      }),
    })

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      throw new LLMProviderHttpError('Anthropic', res.status)
    }

    const json = await readBoundedJson<{
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>
    }>(res)

    const texts: string[] = []
    const toolCalls: LLMResponse['toolCalls'] = []
    for (const block of json.content ?? []) {
      if (block.type === 'text' && block.text) texts.push(block.text)
      if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id ?? `anth_${toolCalls.length}`,
          name: block.name,
          arguments: block.input ?? {},
        })
      }
    }

    return { content: texts.join('\n'), toolCalls }
  }

  private async callGemini(
    provider: LLMProviderConfig,
    messages: LLMChatMessage[],
    tools: LLMToolDeclaration[],
    fetchFn: typeof fetch,
  ): Promise<LLMResponse> {
    const base = normalizeBaseUrl(provider.baseUrl || 'https://generativelanguage.googleapis.com/v1beta')
    const url = `${base}/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(
      provider.apiKey ?? '',
    )}`

    const systemPrompt = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n')

    const callNameById = new Map<string, string>()
    const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = []

    for (const m of messages) {
      if (m.role === 'system') continue
      if (m.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = []
        if (m.content) {
          parts.push({ text: m.content })
        }
        for (const tc of m.toolCalls ?? []) {
          callNameById.set(tc.id, tc.name)
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments,
            },
          })
        }
        contents.push({
          role: 'model',
          parts: parts.length > 0 ? parts : [{ text: '' }],
        })
        continue
      }
      if (m.role === 'tool') {
        const fnName = (m.toolCallId ? callNameById.get(m.toolCallId) : undefined) ?? 'tool'
        const part = {
          functionResponse: {
            name: fnName,
            response: { result: m.content },
          },
        }
        const prev = contents[contents.length - 1]
        if (prev && prev.role === 'user' && 'functionResponse' in (prev.parts[0] ?? {})) {
          prev.parts.push(part)
        } else {
          contents.push({ role: 'user', parts: [part] })
        }
        continue
      }
      const images = (m.attachments ?? [])
        .map(parseImageAttachment)
        .filter((img): img is ParsedImageAttachment => img !== null)
      const text = buildUserText(m.content, m.attachments, images.length > 0)
      const parts: Array<Record<string, unknown>> = [{ text }]
      for (const img of images) {
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.base64,
          },
        })
      }
      contents.push({
        role: 'user',
        parts,
      })
    }

    const requestBody: Record<string, unknown> = { contents }
    if (systemPrompt) {
      requestBody.systemInstruction = { parts: [{ text: systemPrompt }] }
    }
    if (tools.length > 0) {
      requestBody.tools = [
        {
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ]
    }

    const res = await fetchFn(url, {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    })

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      throw new LLMProviderHttpError('Gemini', res.status)
    }

    const json = await readBoundedJson<{
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string
            functionCall?: { name?: string; args?: Record<string, unknown> }
          }>
        }
      }>
    }>(res)

    const texts: string[] = []
    const toolCalls: LLMResponse['toolCalls'] = []
    for (const part of json.candidates?.[0]?.content?.parts ?? []) {
      if (typeof part.text === 'string' && part.text) {
        texts.push(part.text)
      }
      if (part.functionCall?.name) {
        toolCalls.push({
          id: `gem_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
        })
      }
    }

    return { content: texts.join('\n'), toolCalls }
  }
}
