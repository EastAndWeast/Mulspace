import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LLMProviderConfig, TabMeetingCommand } from '@wb/contracts'
import { MeetingCopilotService } from '../meeting-copilot-service.js'
import { splitTextForTts, synthesizeEnglishFreeTts, transcribeAndTranslateWithGemini } from '../meeting-tts.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('MeetingCopilotService & meeting-tts', () => {
  it('splits long English utterances into bounded sentence chunks for TTS', () => {
    const longText =
      'Thank you everyone for joining today. Let us review the release checklist carefully, verify all payment endpoints, and confirm the rollout timeline before tomorrow morning! Does anyone have questions?'
    const chunks = splitTextForTts(longText, 90)
    expect(chunks.length).toBeGreaterThanOrEqual(2)
    expect(chunks.every((c) => c.length <= 90)).toBe(true)
    expect(chunks.join(' ')).toContain('release checklist')
  })

  it('synthesizes multi-chunk English MP3 audio via free TTS endpoint with host fallback', async () => {
    const calledUrls: string[] = []
    const fetchMock = vi.fn(async (url: string) => {
      calledUrls.push(url)
      if (url.includes('translate.google.com')) {
        throw new Error('primary host blocked')
      }
      return new Response(new Uint8Array(256).fill(7), { status: 200 })
    })
    const res = await synthesizeEnglishFreeTts('Hello world. Ready to start now.', {
      voice: 'en-GB',
      fetchFn: fetchMock,
    })
    expect(res.mimeType).toBe('audio/mpeg')
    expect(Buffer.from(res.audioBase64, 'base64').byteLength).toBe(256)
    expect(calledUrls[0]).toContain('translate.google.com')
    expect(calledUrls.some((u) => u.includes('translate.googleapis.com'))).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('tl=en-GB'),
      expect.any(Object),
    )
  })

  it('deduplicates and incrementally merges incoming Google Meet English captions and injects CN->EN TTS', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-meeting-'))
    tempDirs.push(dir)

    const commands: TabMeetingCommand[] = []
    const service = new MeetingCopilotService({
      configFilePath: join(dir, 'meeting-config.json'),
      getProviders: () => [],
      getActiveProviderId: () => undefined,
      getWorkspaceFetch: () =>
        vi.fn(async (input: string) => {
          if (input.includes('translate_tts')) {
            return new Response(new Uint8Array(200).fill(3), { status: 200 })
          }
          if (input.includes('tl=zh-CN')) {
            return new Response(JSON.stringify([[['你好，我们开始吧']]]), { status: 200 })
          }
          return new Response(
            JSON.stringify([[['Sounds good, let us begin shortly.']]]),
            { status: 200 },
          )
        }),
      sendTabCommand: (_tabId, cmd) => {
        commands.push(cmd)
        return true
      },
      getTabInfo: () => ({
        workspaceId: 'ws_1',
        url: 'https://meet.google.com/abc-defg-hij',
      }),
    })
    await service.init()
    await service.start('ws_1', 'tab_1')

    await service.flushIncomingCaptionNow({
      speaker: 'Alice',
      text: 'Hello',
      url: 'https://meet.google.com/abc-defg-hij',
      tabId: 'tab_1',
    })
    await service.flushIncomingCaptionNow({
      speaker: 'Alice',
      text: 'Hello everyone',
      url: 'https://meet.google.com/abc-defg-hij',
      tabId: 'tab_1',
    })

    // Incremental update from same speaker merges into a single transcript entry
    expect(service.getState().transcript).toHaveLength(1)
    expect(service.getState().transcript[0]?.sourceText).toBe('Hello everyone')
    expect(service.getState().transcript[0]?.translatedText).toBe('你好，我们开始吧')

    const speakRes = await service.translateOutgoing('好的，我们很快开始', {
      speakToMeet: true,
      sendToChat: true,
    })
    expect(speakRes.entry.translatedText).toBe('Sounds good, let us begin shortly.')
    expect(commands.some((c) => c.type === 'inject-audio')).toBe(true)
    expect(commands.some((c) => c.type === 'send-chat')).toBe(true)
  })

  it('parses Gemini multimodal audio JSON response cleanly', async () => {
    const geminiProvider: LLMProviderConfig = {
      id: 'p_gem',
      name: 'Gemini',
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'test-key',
      model: 'gemini-2.5-flash',
      enabled: true,
    }
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n{"zh":"明天下午三点同步进度","en":"Let us sync up tomorrow at 3 PM.","alternatives":["Shall we catch up tomorrow at 3 PM?"]}\n```',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      )
    })

    const out = await transcribeAndTranslateWithGemini(geminiProvider, {
      audioBase64: Buffer.from('fake-webm').toString('base64'),
      mimeType: 'audio/webm;codecs=opus',
      tone: 'business',
      recentHistory: [],
      fetchFn: fetchMock,
    })

    expect(out.zh).toBe('明天下午三点同步进度')
    expect(out.en).toBe('Let us sync up tomorrow at 3 PM.')
    expect(out.alternatives).toEqual(['Shall we catch up tomorrow at 3 PM?'])
  })

  it('uses dedicated translateApi/asrApi/ttsApi isolated from AI Hub, encrypts keys on disk, and supports testConnection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-meeting-dedicated-'))
    tempDirs.push(dir)
    const configPath = join(dir, 'meeting-config.json')

    const seenUrls: string[] = []
    const seenAsrModels: string[] = []
    const seenTtsModels: string[] = []

    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      seenUrls.push(input)
      if (input.includes('/audio/transcriptions')) {
        const body = init?.body as FormData
        seenAsrModels.push(String(body.get('model') ?? ''))
        return new Response(JSON.stringify({ text: '明天上午九点开产品评审会' }), { status: 200 })
      }
      if (input.includes('/chat/completions')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    en: "Let's hold the product review meeting at 9 AM tomorrow.",
                    alternatives: ['Product review starts tomorrow at 9 AM.'],
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (input.includes('/audio/speech')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { model?: string }
        seenTtsModels.push(parsed.model ?? '')
        return new Response(new Uint8Array(300).fill(5), { status: 200 })
      }
      return new Response('unexpected url', { status: 404 })
    })

    const xorCipher = {
      encrypt: (plain: string) => Buffer.from(plain, 'utf8').toString('base64'),
      decrypt: (cipherText: string) => Buffer.from(cipherText, 'base64').toString('utf8'),
    }

    const service = new MeetingCopilotService({
      configFilePath: configPath,
      cipher: xorCipher,
      getWorkspaceFetch: () => fetchMock,
      sendTabCommand: () => true,
      getTabInfo: () => ({ workspaceId: 'ws_1', url: 'https://meet.google.com/abc-defg-hij' }),
    })
    await service.init()

    await service.updateConfig({
      presetId: 'groq-volcengine',
      translateEngine: 'ai-provider',
      translateApi: {
        protocol: 'openai-compatible',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        model: 'doubao-1-5-lite-32k',
        apiKey: 'secret-translate-key',
      },
      asrApi: {
        mode: 'openai-whisper',
        baseUrl: 'https://api.groq.com/openai/v1',
        model: 'whisper-large-v3-turbo',
        apiKey: 'secret-groq-key',
      },
      ttsApi: {
        mode: 'openai-tts',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini-tts',
        voice: 'nova',
        apiKey: 'secret-tts-key',
      },
    })

    // Disk file must store encrypted keys rather than plaintext
    const diskText = await readFile(configPath, 'utf8')
    expect(diskText).toContain('enc:')
    expect(diskText).not.toContain('secret-translate-key')
    expect(diskText).not.toContain('secret-groq-key')
    expect(diskText).not.toContain('secret-tts-key')

    // Re-init decrypts keys cleanly
    const reloaded = new MeetingCopilotService({
      configFilePath: configPath,
      cipher: xorCipher,
      getWorkspaceFetch: () => fetchMock,
      sendTabCommand: () => true,
      getTabInfo: () => ({ workspaceId: 'ws_1', url: 'https://meet.google.com/abc-defg-hij' }),
    })
    await reloaded.init()
    expect(reloaded.getState().config.translateApi?.apiKey).toBe('secret-translate-key')
    expect(reloaded.getState().config.asrApi?.apiKey).toBe('secret-groq-key')
    expect(reloaded.getState().config.ttsApi?.apiKey).toBe('secret-tts-key')

    await reloaded.start('ws_1', 'tab_1')
    const speakRes = await reloaded.transcribeAndTranslateAudio(
      Buffer.from('fake-webm').toString('base64'),
      'audio/webm',
      { synthesize: true },
    )
    expect(speakRes.entry.sourceText).toBe('明天上午九点开产品评审会')
    expect(speakRes.entry.translatedText).toBe("Let's hold the product review meeting at 9 AM tomorrow.")
    expect(seenAsrModels).toEqual(['whisper-large-v3-turbo'])
    expect(seenTtsModels).toEqual(['gpt-4o-mini-tts'])
    expect(seenUrls.some((u) => u.includes('ark.cn-beijing.volces.com'))).toBe(true)

    // testConnection verifies dedicated translate endpoint
    const connRes = await reloaded.testConnection('translate')
    expect(connRes.ok).toBe(true)
    expect(connRes.stage).toBe('translate')
    expect(connRes.latencyMs).toBeGreaterThanOrEqual(1)
    expect(connRes.sampleOutput).toBeTruthy()
  })

  it('dispatches bidirectional set-audio-mix commands and emits deduplicated Chinese incoming TTS when enabled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-meeting-audiomix-'))
    tempDirs.push(dir)

    const commands: TabMeetingCommand[] = []
    const incomingAudioEvents: Array<{ id: string; text: string }> = []
    const protectionChanges: boolean[] = []

    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes('translate_tts') && input.includes('tl=zh-CN')) {
        return new Response(new Uint8Array(256).fill(9), { status: 200 })
      }
      if (input.includes('tl=zh-CN')) {
        return new Response(JSON.stringify([[['我们现在来看一下后台界面。']]]), { status: 200 })
      }
      return new Response(JSON.stringify([[['ok']]]), { status: 200 })
    })

    const service = new MeetingCopilotService({
      configFilePath: join(dir, 'meeting-mix.json'),
      incomingSpeakSettleMs: 0,
      getWorkspaceFetch: () => fetchMock,
      sendTabCommand: (_tabId, cmd) => {
        commands.push(cmd)
        return true
      },
      getTabInfo: () => ({ workspaceId: 'ws_1', url: 'https://meet.google.com/xyz-1234-abc' }),
      onIncomingAudio: (ev) => incomingAudioEvents.push({ id: ev.id, text: ev.text }),
      onOverlayProtectionChange: (hide) => protectionChanges.push(hide),
    })

    await service.init()
    expect(protectionChanges.at(-1)).toBe(true)

    await service.start('ws_1', 'tab_1')
    const mixCmds = (): Array<Extract<TabMeetingCommand, { type: 'set-audio-mix' }>> =>
      commands.filter(
        (c): c is Extract<TabMeetingCommand, { type: 'set-audio-mix' }> =>
          c.type === 'set-audio-mix',
      )

    // Default ai-only locks real mic at 0 and keeps remote at 1.0
    expect(mixCmds().at(-1)).toEqual({
      type: 'set-audio-mix',
      outgoingMicMode: 'ai-only',
      outgoingRealMicVolume: 0,
      outgoingAiVolume: 1,
      incomingRemoteVolume: 1,
    })

    // Switch outgoing mix ratio + incoming ducked-zh
    await service.updateConfig({
      outgoingMicMode: 'mix',
      outgoingRealMicVolume: 0.25,
      outgoingAiVolume: 0.9,
      incomingAudioMode: 'ducked-zh',
      incomingOriginalVolume: 0.2,
      hideOverlayFromScreenShare: false,
    })
    expect(mixCmds().at(-1)).toEqual({
      type: 'set-audio-mix',
      outgoingMicMode: 'mix',
      outgoingRealMicVolume: 0.25,
      outgoingAiVolume: 0.9,
      incomingRemoteVolume: 0.2,
    })
    expect(protectionChanges.at(-1)).toBe(false)

    // Incoming caption triggers settled Chinese TTS emission once per unique sentence
    await service.flushIncomingCaptionNow({
      speaker: 'Bob',
      text: 'Let us review the admin dashboard now.',
      url: 'https://meet.google.com/xyz-1234-abc',
      tabId: 'tab_1',
    })
    await service.flushIncomingSpeechNow()
    await service.flushIncomingSpeechNow()
    expect(incomingAudioEvents).toHaveLength(1)
    expect(incomingAudioEvents[0]?.text).toBe('我们现在来看一下后台界面。')

    // Pure Chinese incoming mutes remote English audio
    await service.updateConfig({ incomingAudioMode: 'zh-only' })
    expect(mixCmds().at(-1)?.incomingRemoteVolume).toBe(0)

    // Stopping copilot restores normal remote audio & ptt-mute
    await service.stop()
    expect(mixCmds().at(-1)?.incomingRemoteVolume).toBe(1)
    expect(mixCmds().at(-1)?.outgoingRealMicVolume).toBe(1)
  })

  it('sends zero-thinking config and slim prompt when Gemini fastSingle mode is enabled', async () => {
    const geminiProvider: LLMProviderConfig = {
      id: 'p_gem_fast',
      name: 'Gemini',
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'test-key',
      model: 'gemini-2.5-flash',
      enabled: true,
    }
    let capturedBody: {
      generationConfig?: { thinkingConfig?: { thinkingBudget?: number }; maxOutputTokens?: number }
      contents?: Array<{ parts?: Array<{ text?: string }> }>
    } = {}

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as typeof capturedBody
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      zh: '我们直接看下一页演示。',
                      en: "Let's move straight to the next slide.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      )
    })

    const out = await transcribeAndTranslateWithGemini(geminiProvider, {
      audioBase64: Buffer.from('fake-webm').toString('base64'),
      mimeType: 'audio/webm',
      tone: 'business',
      recentHistory: [],
      fastSingle: true,
      fetchFn: fetchMock,
    })

    expect(out.zh).toBe('我们直接看下一页演示。')
    expect(out.en).toBe("Let's move straight to the next slide.")
    expect(capturedBody?.generationConfig?.thinkingConfig?.thinkingBudget).toBe(0)
    expect(capturedBody?.generationConfig?.maxOutputTokens).toBe(140)
    expect(capturedBody?.contents?.[0]?.parts?.[0]?.text).not.toContain('alternatives')
  })

  it('pipelines multi-clause outgoing TTS commands and triggers immediate Chinese TTS on terminal punctuation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-meeting-latency-'))
    tempDirs.push(dir)

    const injectedQueries: string[] = []
    const incomingAudioEvents: Array<{ id: string; text: string }> = []

    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes('translate_tts')) {
        const parsed = new URL(input)
        injectedQueries.push(`${parsed.searchParams.get('tl')}:${parsed.searchParams.get('q')}`)
        return new Response(new Uint8Array(220).fill(4), { status: 200 })
      }
      if (input.includes('tl=zh-CN')) {
        return new Response(JSON.stringify([[['你好，我们现在就开始演示。']]]), { status: 200 })
      }
      const longEn =
        'First, let us review the live dashboard architecture and API performance numbers. ' +
        'Second, we will walk through deployment steps and customer SLA guarantees in detail.'
      return new Response(JSON.stringify([[[longEn]]]), { status: 200 })
    })

    const commands: TabMeetingCommand[] = []
    const service = new MeetingCopilotService({
      configFilePath: join(dir, 'meeting-latency.json'),
      incomingSpeakSettleMs: 5000, // Large fallback delay proves terminal punctuation flushes at 0ms
      getWorkspaceFetch: () => fetchMock,
      sendTabCommand: (_tabId, cmd) => {
        commands.push(cmd)
        return true
      },
      getTabInfo: () => ({ workspaceId: 'ws_1', url: 'https://meet.google.com/fast-meet' }),
      onIncomingAudio: (ev) => incomingAudioEvents.push({ id: ev.id, text: ev.text }),
    })

    await service.init()
    await service.updateConfig({ incomingAudioMode: 'ducked-zh' })
    await service.start('ws_1', 'tab_1')

    const speakRes = await service.translateOutgoing('测试多句流水线播报', { speakToMeet: true })
    const injectCount = commands.filter((c) => c.type === 'inject-audio').length
    expect(injectCount).toBeGreaterThanOrEqual(2)
    expect(speakRes.metrics?.translateMs).toBeGreaterThanOrEqual(1)
    expect(speakRes.metrics?.ttsMs).toBeGreaterThanOrEqual(1)
    expect(speakRes.metrics?.totalMs).toBeGreaterThanOrEqual(1)

    await service.flushIncomingCaptionNow({
      speaker: 'Alice',
      text: 'Hello, let us start the demo now.',
      url: 'https://meet.google.com/fast-meet',
      tabId: 'tab_1',
    })
    await new Promise((r) => setTimeout(r, 40))

    expect(service.getState().liveCaption?.latencyMs).toBeGreaterThanOrEqual(1)
    expect(incomingAudioEvents).toHaveLength(1)
    expect(incomingAudioEvents[0]?.text).toBe('你好，我们现在就开始演示。')
  })

  it('encrypts realtimeApi key on disk, updates WS auth headers, and routes PCM chunks + commits turns', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-meeting-rt-'))
    tempDirs.push(dir)
    const configPath = join(dir, 'meeting-rt.json')

    const commands: TabMeetingCommand[] = []
    const authUpdates: Array<{ host: string; headers: Record<string, string> } | null> = []

    const xorCipher = {
      encrypt: (plain: string) => Buffer.from(plain, 'utf8').toString('base64'),
      decrypt: (cipherText: string) => Buffer.from(cipherText, 'base64').toString('utf8'),
    }

    const service = new MeetingCopilotService({
      configFilePath: configPath,
      cipher: xorCipher,
      getWorkspaceFetch: () => vi.fn(async () => new Response('ok', { status: 200 })),
      sendTabCommand: (_tabId, cmd) => {
        commands.push(cmd)
        return true
      },
      getTabInfo: () => ({ workspaceId: 'ws_1', url: 'https://meet.google.com/rt-room' }),
      onRealtimeAuthChange: (auth) => authUpdates.push(auth),
    })

    await service.init()
    expect(authUpdates.at(-1)).toBeNull()

    await service.updateConfig({
      interactionMode: 'ai-speak',
      realtimeApi: {
        provider: 'zhipu-realtime',
        endpoint: 'wss://open.bigmodel.cn/api/paas/v4/realtime',
        model: 'glm-realtime',
        voice: 'tongtong',
        apiKey: 'secret-zhipu-rt-key',
      },
    })

    const diskJson = await readFile(configPath, 'utf8')
    expect(diskJson).not.toContain('secret-zhipu-rt-key')
    expect(authUpdates.at(-1)).toEqual({
      host: 'open.bigmodel.cn',
      headers: { Authorization: 'Bearer secret-zhipu-rt-key' },
    })

    await service.start('ws_1', 'tab_1')
    const sent = service.injectPcmChunk('AAAA', 24000)
    expect(sent).toBe(true)
    expect(commands.at(-1)).toEqual({
      type: 'inject-pcm',
      pcmBase64: 'AAAA',
      sampleRate: 24000,
      muteRealMic: true,
    })

    const nextState = service.commitRealtimeTurn({
      sourceText: '打开产品报表页',
      translatedText: 'Let us open the product report page.',
      ttfaMs: 420,
    })
    expect(nextState.transcript.at(-1)?.translatedText).toBe(
      'Let us open the product report page.',
    )
    expect(nextState.transcript.at(-1)?.spokenToMeet).toBe(true)

    await service.stop()
    expect(commands.some((c) => c.type === 'stop-audio')).toBe(true)
  })

  it('passes en-AU voice through in free TTS and ignores stale shorter async captions', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array(256).fill(5), { status: 200 }))
    await synthesizeEnglishFreeTts('Gday mate.', {
      voice: 'en-AU',
      fetchFn: fetchMock,
    })
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('tl=en-AU'), expect.any(Object))

    const dir = await mkdtemp(join(tmpdir(), 'wb-meeting-stale-'))
    tempDirs.push(dir)
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const service = new MeetingCopilotService({
      configFilePath: join(dir, 'meeting-config.json'),
      getWorkspaceFetch: () =>
        vi.fn(async (input: string) => {
          const q = new URL(input).searchParams.get('q') ?? ''
          if (q === 'Hello team') {
            await firstGate
            return new Response(JSON.stringify([[['旧片段']]]), { status: 200 })
          }
          return new Response(JSON.stringify([[['大家好，我们开始检查进度']]]), { status: 200 })
        }),
      sendTabCommand: () => true,
      getTabInfo: () => ({ workspaceId: 'ws_1', url: 'https://meet.google.com/stale-room' }),
    })
    await service.init()
    await service.start('ws_1', 'tab_1')

    const pOld = service.flushIncomingCaptionNow({
      speaker: 'Alice',
      text: 'Hello team',
      url: 'https://meet.google.com/stale-room',
      tabId: 'tab_1',
    })
    const pNew = service.flushIncomingCaptionNow({
      speaker: 'Alice',
      text: 'Hello team, let us review the timeline',
      url: 'https://meet.google.com/stale-room',
      tabId: 'tab_1',
    })
    await pNew
    releaseFirst()
    await pOld

    const last = service.getState().transcript.at(-1)
    expect(last?.sourceText).toBe('Hello team, let us review the timeline')
    expect(last?.translatedText).toBe('大家好，我们开始检查进度')
  })
})
