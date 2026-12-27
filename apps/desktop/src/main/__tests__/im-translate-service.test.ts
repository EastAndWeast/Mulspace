import { describe, expect, it, vi } from 'vitest'
import type { LLMProviderConfig } from '@wb/contracts'
import {
  ImTranslateService,
  isSupportedImUrl,
  resolveImRuntimeConfig,
  sanitizeImConfigPatch,
} from '../im-translate-service.js'

describe('ImTranslateService', () => {
  it('validates IM platform whitelist URLs and config patches strictly', () => {
    expect(isSupportedImUrl('https://app.slack.com/client/T1/C1')).toBe(true)
    expect(isSupportedImUrl('https://web.telegram.org/k/')).toBe(true)
    expect(isSupportedImUrl('https://web.whatsapp.com/')).toBe(true)
    expect(isSupportedImUrl('https://evil.slack.com.attacker.test/')).toBe(false)
    expect(isSupportedImUrl('http://app.slack.com/client/T1/C1')).toBe(false)

    expect(resolveImRuntimeConfig(undefined).outgoingMode).toBe('enter-replace')

    expect(
      sanitizeImConfigPatch({
        tone: 'friendly',
        outgoingMode: 'enter-send',
        directReplace: true,
        targetOutgoingLang: 'en',
        ignoredField: 'nope',
      }),
    ).toEqual({
      tone: 'friendly',
      outgoingMode: 'enter-send',
      directReplace: true,
      targetOutgoingLang: 'en',
    })

    expect(sanitizeImConfigPatch({ outgoingMode: 'invalid-mode' })).toEqual({})
  })

  it('deduplicates and caches incoming batch translations cleanly', async () => {
    const service = new ImTranslateService()
    const fetchMock = vi.fn(async (url: string) => {
      const parsed = new URL(url)
      const q = parsed.searchParams.get('q') ?? ''
      const translated = q.replace('Hello team', '大家好').replace('Please confirm', '请确认')
      return new Response(JSON.stringify([[[translated]]]), { status: 200 })
    })

    const first = await service.translateIncomingBatch(
      ['Hello team', 'Please confirm', 'Hello team'],
      'zh-CN',
      fetchMock,
    )
    expect(first).toEqual(['大家好', '请确认', '大家好'])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Subsequent identical request hits cache with zero extra HTTP calls
    const second = await service.translateIncomingBatch(['Please confirm', 'Hello team'], 'zh-CN', fetchMock)
    expect(second).toEqual(['请确认', '大家好'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('uses zero-thinking Gemini or OpenAI-compatible AI polish with recent context, and falls back to free engine', async () => {
    const service = new ImTranslateService()
    const geminiProvider: LLMProviderConfig = {
      id: 'im_gem',
      name: 'Gemini',
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'test-key',
      model: 'gemini-2.5-flash',
      enabled: true,
    }

    let capturedBody: Record<string, unknown> = {}
    let capturedUrl = ''
    let capturedHeaders: Record<string, string> = {}
    const geminiRes = await service.translateOutgoing(
      {
        text: '我们本地电汇通常 2 到 3 小时到账，今天收款没有额外手续费。',
        targetLang: 'en',
        tone: 'business',
        engine: 'auto',
        recentContext: ['Bruce: Are there any fees for this type of payment collection?'],
      },
      {
        llmProvider: geminiProvider,
        fetchFn: async (url, init) => {
          capturedUrl = url
          capturedHeaders = (init?.headers ?? {}) as Record<string, string>
          capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          main: 'Local wire transfers usually clear within 2–3 hours, and there are no additional fees for this collection today.',
                          alternatives: [
                            'Local wires normally arrive in 2–3 hours with zero extra fees.',
                          ],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          )
        },
      },
    )

    expect(geminiRes.usedEngine).toBe('ai')
    expect(capturedUrl).not.toContain('key=')
    expect(capturedHeaders['x-goog-api-key']).toBe('test-key')
    expect(geminiRes.translated).toContain('2–3 hours')
    expect(geminiRes.alternatives).toEqual([
      'Local wires normally arrive in 2–3 hours with zero extra fees.',
    ])
    expect(
      (capturedBody.generationConfig as { thinkingConfig?: { thinkingBudget?: number } })
        ?.thinkingConfig?.thinkingBudget,
    ).toBe(0)

    // 'auto' mode falls back gracefully to free translate when AI endpoint fails
    const fallbackRes = await service.translateOutgoing(
      {
        text: '好的，我们马上核对',
        targetLang: 'en',
        tone: 'concise',
        engine: 'auto',
      },
      {
        llmProvider: geminiProvider,
        fetchFn: async (url) => {
          if (url.includes('generativelanguage.googleapis.com')) {
            return new Response('rate limited', { status: 429 })
          }
          return new Response(JSON.stringify([[["Got it, we'll check right away."]]]), {
            status: 200,
          })
        },
      },
    )
    expect(fallbackRes.usedEngine).toBe('free')
    expect(fallbackRes.translated).toBe("Got it, we'll check right away.")

    // 'ai' mode rejects failures and truncated JSON strictly without leaking raw JSON or silent fallback
    await expect(
      service.translateOutgoing(
        {
          text: '好的，我们马上核对',
          targetLang: 'en',
          tone: 'business',
          engine: 'ai',
        },
        {
          llmProvider: geminiProvider,
          fetchFn: async () =>
            new Response(
              JSON.stringify({
                candidates: [{ content: { parts: [{ text: '```json\n{"main":"Got it' }] } }],
              }),
              { status: 200 },
            ),
        },
      ),
    ).rejects.toThrow('AI 译文 JSON 解析失败')

    await expect(
      service.translateOutgoing(
        {
          text: '好的',
          targetLang: 'en',
          tone: 'business',
          engine: 'ai',
        },
        {
          llmProvider: null,
        },
      ),
    ).rejects.toThrow('强制 AI 模式')
  })

  it('falls back to configured LLM provider for incoming batch when free endpoints return HTTP 429', async () => {
    const { resetTranslateProviderHealth } = await import('../translate-service.js')
    resetTranslateProviderHealth()
    const service = new ImTranslateService()
    const openaiProvider: LLMProviderConfig = {
      id: 'im_oai',
      name: 'OpenAI',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      enabled: true,
    }

    const out = await service.translateIncomingBatch(
      ['Are there any fees?', 'Accept US dollars'],
      'zh-CN',
      async (url) => {
        if (url.includes('/chat/completions')) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({ items: ['有手续费吗？', '接受美元'] }),
                  },
                },
              ],
            }),
            { status: 200 },
          )
        }
        return new Response('rate limited', { status: 429 })
      },
      { llmProvider: openaiProvider },
    )
    expect(out).toEqual(['有手续费吗？', '接受美元'])
  })

  it('respects engine=free and engine=ai strictly on incoming batch translation', async () => {
    const { resetTranslateProviderHealth } = await import('../translate-service.js')
    resetTranslateProviderHealth()
    const service = new ImTranslateService()
    const openaiProvider: LLMProviderConfig = {
      id: 'im_oai',
      name: 'OpenAI',
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      enabled: true,
    }

    let llmCalled = false
    await expect(
      service.translateIncomingBatch(
        ['Hello team'],
        'zh-CN',
        async (url) => {
          if (url.includes('/chat/completions')) {
            llmCalled = true
          }
          return new Response('rate limited', { status: 429 })
        },
        { engine: 'free', llmProvider: openaiProvider, scopeKey: 'ws_free' },
      ),
    ).rejects.toThrow('翻译服务连接失败')
    expect(llmCalled).toBe(false)

    await expect(
      service.translateIncomingBatch(
        ['Hello team'],
        'zh-CN',
        async () => new Response('', { status: 500 }),
        { engine: 'ai', llmProvider: null, scopeKey: 'ws_ai' },
      ),
    ).rejects.toThrow('强制 AI 模式')

    let freeCalled = false
    const aiOut = await service.translateIncomingBatch(
      ['Please confirm'],
      'zh-CN',
      async (url) => {
        if (url.includes('/chat/completions')) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify({ items: ['请确认'] }) } }],
            }),
            { status: 200 },
          )
        }
        freeCalled = true
        return new Response('', { status: 500 })
      },
      { engine: 'ai', llmProvider: openaiProvider, scopeKey: 'ws_ai' },
    )
    expect(aiOut).toEqual(['请确认'])
    expect(freeCalled).toBe(false)
  })
})
