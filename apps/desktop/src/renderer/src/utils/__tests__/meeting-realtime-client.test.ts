import { describe, expect, it } from 'vitest'
import {
  buildGeminiLiveSetupMessage,
  buildOpenAiRealtimeSessionUpdate,
  buildRealtimeSocketUrl,
  downsampleFloat32ToInt16Pcm,
  int16ToBase64,
  parseGeminiLiveServerMessage,
  parseOpenAiRealtimeServerMessage,
} from '../meeting-realtime-client.js'

describe('meeting-realtime-client helpers', () => {
  it('downsamples 48kHz Float32 audio into 16kHz Int16 PCM base64 cleanly', () => {
    const samples = new Float32Array(480)
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = i % 6 < 3 ? 0.5 : -0.5
    }
    const pcm = downsampleFloat32ToInt16Pcm(samples, 48000, 16000)
    expect(pcm.length).toBe(160)
    const b64 = int16ToBase64(pcm)
    expect(Buffer.from(b64, 'base64').byteLength).toBe(320)

    // Upsamples 16kHz headset input cleanly to 24kHz for OpenAI Realtime
    const up = downsampleFloat32ToInt16Pcm(new Float32Array(160).fill(0.25), 16000, 24000)
    expect(up.length).toBe(240)
  })

  it('builds Gemini Live setup payload, URL with key, and parses audio/transcription server messages', () => {
    const cfg = {
      provider: 'gemini-live' as const,
      endpoint:
        'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
      model: 'gemini-2.5-flash-native-audio-preview-12-2025',
      voice: 'Puck',
    }
    expect(buildRealtimeSocketUrl(cfg, 'gem-fallback')).toContain('key=gem-fallback')

    const setup = buildGeminiLiveSetupMessage(cfg, 'business') as {
      setup: {
        model: string
        generationConfig: { responseModalities: string[] }
        inputAudioTranscription: Record<string, unknown>
      }
    }
    expect(setup.setup.model).toBe('models/gemini-2.5-flash-native-audio-preview-12-2025')
    expect(setup.setup.generationConfig.responseModalities).toEqual(['AUDIO'])
    expect(setup.setup.inputAudioTranscription).toEqual({})

    expect(parseGeminiLiveServerMessage({ setupComplete: {} })).toEqual({ setupComplete: true })

    const parsedAudio = parseGeminiLiveServerMessage({
      serverContent: {
        inputTranscription: { text: '开始演示' },
        outputTranscription: { text: "Let's begin the demo" },
        modelTurn: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/pcm;rate=24000',
                data: 'AAAA',
              },
            },
            {
              inlineData: {
                mimeType: 'audio/pcm;rate=24000',
                data: 'BBBB',
              },
            },
          ],
        },
        turnComplete: true,
      },
    })
    expect(parsedAudio).toEqual({
      inputText: '开始演示',
      outputText: "Let's begin the demo",
      audioPcmBase64: 'BBBB',
      sampleRate: 24000,
      audioChunks: [
        { pcmBase64: 'AAAA', sampleRate: 24000 },
        { pcmBase64: 'BBBB', sampleRate: 24000 },
      ],
      turnComplete: true,
    })

    expect(parseGeminiLiveServerMessage({ serverContent: { interrupted: true } })).toEqual({
      interrupted: true,
    })
  })

  it('builds OpenAI/Zhipu session.update and parses preview + GA realtime events', () => {
    const zhipuCfg = {
      provider: 'zhipu-realtime' as const,
      endpoint: 'wss://open.bigmodel.cn/api/paas/v4/realtime',
      model: 'glm-realtime',
      voice: 'tongtong',
    }
    const zhipuSession = buildOpenAiRealtimeSessionUpdate(zhipuCfg, 'technical') as {
      type: string
      session: {
        model?: string
        voice: string
        input_audio_format: string
        output_audio_format: string
        beta_fields?: Record<string, string>
      }
    }
    expect(zhipuSession.type).toBe('session.update')
    expect(zhipuSession.session.model).toBeUndefined()
    expect(zhipuSession.session.voice).toBe('tongtong')
    expect(zhipuSession.session.input_audio_format).toBe('pcm16')
    expect(zhipuSession.session.output_audio_format).toBe('pcm')
    expect(zhipuSession.session.beta_fields).toEqual({ chat_mode: 'audio', tts_source: 'e2e' })

    const openAiSession = buildOpenAiRealtimeSessionUpdate(
      {
        provider: 'openai-realtime',
        endpoint: 'wss://api.openai.com/v1/realtime',
        model: 'gpt-realtime-mini',
        voice: 'alloy',
      },
      'business',
    ) as {
      session: {
        model?: string
        output_audio_format: string
        input_audio_transcription?: { model: string }
      }
    }
    expect(openAiSession.session.model).toBeUndefined()
    expect(openAiSession.session.output_audio_format).toBe('pcm16')
    expect(openAiSession.session.input_audio_transcription).toEqual({
      model: 'gpt-4o-mini-transcribe',
    })

    expect(
      buildRealtimeSocketUrl({
        provider: 'openai-realtime',
        endpoint: 'wss://api.openai.com/v1/realtime',
        model: 'gpt-realtime-mini',
        voice: 'alloy',
      }),
    ).toBe('wss://api.openai.com/v1/realtime?model=gpt-realtime-mini')

    expect(parseOpenAiRealtimeServerMessage({ type: 'session.created' })).toEqual({
      sessionCreated: true,
    })
    expect(parseOpenAiRealtimeServerMessage({ type: 'session.updated' })).toEqual({
      sessionReady: true,
    })
    expect(parseOpenAiRealtimeServerMessage({ type: 'input_audio_buffer.speech_started' })).toEqual({
      speechStarted: true,
    })
    expect(
      parseOpenAiRealtimeServerMessage({
        type: 'response.output_audio.delta',
        delta: 'AQID',
      }),
    ).toEqual({
      audioPcmBase64: 'AQID',
      sampleRate: 24000,
    })
    expect(
      parseOpenAiRealtimeServerMessage({
        type: 'response.audio_transcript.delta',
        delta: 'Hello world',
      }),
    ).toEqual({
      outputTextDelta: 'Hello world',
    })
  })
})
