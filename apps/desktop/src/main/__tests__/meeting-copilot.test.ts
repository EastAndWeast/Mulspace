import { mkdtemp, rm } from 'node:fs/promises'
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

  it('synthesizes multi-chunk English MP3 audio via free TTS endpoint', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(new Uint8Array(256).fill(7), { status: 200 })
    })
    const res = await synthesizeEnglishFreeTts('Hello world. Ready to start now.', {
      voice: 'en-GB',
      fetchFn: fetchMock,
    })
    expect(res.mimeType).toBe('audio/mpeg')
    expect(Buffer.from(res.audioBase64, 'base64').byteLength).toBe(256)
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
})
