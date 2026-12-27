import type {
  MeetingRealtimeApiConfig,
  MeetingRealtimeTranscriptCommit,
  MeetingTone,
} from '@wb/contracts'

const TONE_HINT: Record<MeetingTone, string> = {
  business: 'concise, natural professional business English',
  technical: 'clear, accurate engineering and product English',
  casual: 'friendly, natural conversational English',
}

export function buildInterpreterSystemPrompt(tone: MeetingTone): string {
  return (
    `You are a live simultaneous interpreter in a global video meeting. ` +
    `Listen strictly to what the user says in Chinese and immediately translate it into ${TONE_HINT[tone]}. ` +
    `Speak ONLY the English translation aloud. Never answer questions, add explanations, or converse with the user.`
  )
}

export function downsampleFloat32ToInt16Pcm(
  samples: Float32Array,
  inputSampleRate: number,
  targetSampleRate: number,
): Int16Array {
  if (samples.length === 0) return new Int16Array(0)
  const inRate = inputSampleRate > 0 ? inputSampleRate : targetSampleRate
  const outRate = targetSampleRate > 0 ? targetSampleRate : inRate

  if (inRate === outRate) {
    const out = new Int16Array(samples.length)
    for (let i = 0; i < samples.length; i += 1) {
      const s = Math.max(-1, Math.min(1, samples[i] ?? 0))
      out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767)
    }
    return out
  }

  if (inRate < outRate) {
    const ratio = inRate / outRate
    const outLen = Math.max(1, Math.round(samples.length / ratio))
    const out = new Int16Array(outLen)
    for (let i = 0; i < outLen; i += 1) {
      const pos = i * ratio
      const idx = Math.floor(pos)
      const frac = pos - idx
      const s0 = samples[idx] ?? 0
      const s1 = samples[Math.min(samples.length - 1, idx + 1)] ?? s0
      const val = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac))
      out[i] = val < 0 ? Math.round(val * 32768) : Math.round(val * 32767)
    }
    return out
  }

  const ratio = inRate / outRate
  const outLen = Math.max(1, Math.floor(samples.length / ratio))
  const out = new Int16Array(outLen)
  for (let i = 0; i < outLen; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.min(samples.length, Math.floor((i + 1) * ratio))
    let sum = 0
    let count = 0
    for (let j = start; j < end; j += 1) {
      sum += samples[j] ?? 0
      count += 1
    }
    const avg = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0))
    out[i] = avg < 0 ? Math.round(avg * 32768) : Math.round(avg * 32767)
  }
  return out
}

export function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export function buildRealtimeSocketUrl(
  cfg: MeetingRealtimeApiConfig,
  fallbackGeminiKey?: string,
): string {
  const parsed = new URL(cfg.endpoint)
  if (cfg.provider === 'gemini-live') {
    const key = cfg.apiKey?.trim() || fallbackGeminiKey?.trim() || ''
    if (key && !parsed.searchParams.has('key')) {
      parsed.searchParams.set('key', key)
    }
  } else if (cfg.provider === 'openai-realtime') {
    if (cfg.model.trim() && !parsed.searchParams.has('model')) {
      parsed.searchParams.set('model', cfg.model.trim())
    }
  }
  return parsed.toString()
}

export function buildGeminiLiveSetupMessage(
  cfg: MeetingRealtimeApiConfig,
  tone: MeetingTone,
): Record<string, unknown> {
  const rawModel = cfg.model.trim() || 'models/gemini-2.5-flash-native-audio-preview-12-2025'
  const model = rawModel.startsWith('models/') ? rawModel : `models/${rawModel}`
  return {
    setup: {
      model,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: cfg.voice.trim() || 'Puck',
            },
          },
        },
      },
      systemInstruction: {
        parts: [{ text: buildInterpreterSystemPrompt(tone) }],
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  }
}

export interface ParsedGeminiServerEvent {
  setupComplete?: boolean
  inputText?: string
  outputText?: string
  audioPcmBase64?: string
  sampleRate?: number
  audioChunks?: Array<{ pcmBase64: string; sampleRate: number }>
  interrupted?: boolean
  turnComplete?: boolean
  error?: string
}

export function parseGeminiLiveServerMessage(raw: unknown): ParsedGeminiServerEvent {
  const obj = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : (raw as Record<string, unknown>)
  if (!obj || typeof obj !== 'object') return {}

  const errObj = obj.error as { message?: string } | undefined
  if (errObj?.message) {
    return { error: errObj.message }
  }
  if (obj.setupComplete !== undefined) {
    return { setupComplete: true }
  }

  const sc = obj.serverContent as
    | {
        inputTranscription?: { text?: string }
        outputTranscription?: { text?: string }
        interrupted?: boolean
        turnComplete?: boolean
        modelTurn?: {
          parts?: Array<{
            text?: string
            thought?: boolean
            inlineData?: { mimeType?: string; data?: string }
          }>
        }
      }
    | undefined
  if (!sc) return {}

  const out: ParsedGeminiServerEvent = {}
  if (typeof sc.inputTranscription?.text === 'string' && sc.inputTranscription.text) {
    out.inputText = sc.inputTranscription.text
  }
  if (typeof sc.outputTranscription?.text === 'string' && sc.outputTranscription.text) {
    out.outputText = sc.outputTranscription.text
  }

  const parts = sc.modelTurn?.parts ?? []
  const chunks: Array<{ pcmBase64: string; sampleRate: number }> = []
  for (const part of parts) {
    if (part.inlineData?.data && part.inlineData.mimeType?.toLowerCase().startsWith('audio/pcm')) {
      const rateMatch = /rate=(\d+)/i.exec(part.inlineData.mimeType)
      const sr = rateMatch?.[1] ? Number(rateMatch[1]) : 24000
      out.sampleRate = sr
      out.audioPcmBase64 = part.inlineData.data
      chunks.push({ pcmBase64: part.inlineData.data, sampleRate: sr })
    } else if (!out.outputText && typeof part.text === 'string' && !part.thought && part.text.trim()) {
      out.outputText = part.text
    }
  }
  if (chunks.length > 0) {
    out.audioChunks = chunks
  }
  if (sc.interrupted) {
    out.interrupted = true
  }
  if (sc.turnComplete) {
    out.turnComplete = true
  }
  return out
}

export function buildOpenAiRealtimeSessionUpdate(
  cfg: MeetingRealtimeApiConfig,
  tone: MeetingTone,
): Record<string, unknown> {
  const isZhipu = cfg.provider === 'zhipu-realtime'
  const defaultVoice = isZhipu ? 'tongtong' : 'alloy'
  return {
    type: 'session.update',
    session: {
      modalities: ['text', 'audio'],
      instructions: buildInterpreterSystemPrompt(tone),
      voice: cfg.voice.trim() || defaultVoice,
      input_audio_format: 'pcm16',
      output_audio_format: isZhipu ? 'pcm' : 'pcm16',
      ...(isZhipu
        ? {
            beta_fields: {
              chat_mode: 'audio',
              tts_source: 'e2e',
            },
          }
        : {
            input_audio_transcription: {
              model: 'gpt-4o-mini-transcribe',
            },
          }),
      turn_detection: {
        type: 'server_vad',
        threshold: 0.5,
        prefix_padding_ms: 250,
        silence_duration_ms: 420,
      },
    },
  }
}

export interface ParsedOpenAiServerEvent {
  sessionCreated?: boolean
  sessionReady?: boolean
  speechStarted?: boolean
  speechStopped?: boolean
  inputText?: string
  outputTextDelta?: string
  audioPcmBase64?: string
  sampleRate?: number
  turnComplete?: boolean
  error?: string
}

export function parseOpenAiRealtimeServerMessage(raw: unknown): ParsedOpenAiServerEvent {
  const obj = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : (raw as Record<string, unknown>)
  if (!obj || typeof obj !== 'object') return {}

  const type = typeof obj.type === 'string' ? obj.type : ''
  if (type === 'error') {
    const err = obj.error as { message?: string } | undefined
    return { error: err?.message || 'Realtime WebSocket 返回错误' }
  }
  if (type === 'session.created') {
    return { sessionCreated: true }
  }
  if (type === 'session.updated') {
    return { sessionReady: true }
  }
  if (type === 'input_audio_buffer.speech_started') {
    return { speechStarted: true }
  }
  if (type === 'input_audio_buffer.speech_stopped') {
    return { speechStopped: true }
  }
  if (type === 'conversation.item.input_audio_transcription.completed') {
    return {
      inputText: typeof obj.transcript === 'string' ? obj.transcript : undefined,
    }
  }
  if (
    type === 'response.audio_transcript.delta' ||
    type === 'response.output_audio_transcript.delta' ||
    type === 'response.text.delta'
  ) {
    return {
      outputTextDelta: typeof obj.delta === 'string' ? obj.delta : undefined,
    }
  }
  if (type === 'response.audio.delta' || type === 'response.output_audio.delta') {
    return {
      audioPcmBase64: typeof obj.delta === 'string' ? obj.delta : undefined,
      sampleRate: 24000,
    }
  }
  if (type === 'response.done' || type === 'response.audio.done' || type === 'response.output_audio.done') {
    return type === 'response.done' ? { turnComplete: true } : {}
  }
  return {}
}

export type RealtimeSessionPhase = 'connecting' | 'connected' | 'speaking' | 'closed' | 'error'

export interface MeetingRealtimeSessionCallbacks {
  onStateChange: (phase: RealtimeSessionPhase) => void
  onPcmAudio: (pcmBase64: string, sampleRate: number, ttfaMs?: number) => void
  onTranscriptDelta: (zh: string, en: string) => void
  onTurnComplete: (commit: MeetingRealtimeTranscriptCommit) => void
  onError: (message: string) => void
}

export class MeetingRealtimeSession {
  private ws: WebSocket | null = null
  private stream: MediaStream | null = null
  private audioCtx: AudioContext | null = null
  private processor: ScriptProcessorNode | null = null
  private silentGain: GainNode | null = null
  private closed = false
  private setupReady = false

  private currentZh = ''
  private currentEn = ''
  private turnSpeechStartAt = 0
  private emittedFirstAudio = false
  private turnFirstAudioMs: number | undefined = undefined
  private localSpeaking = false
  private localSilenceTimer: number | null = null

  constructor(
    private readonly config: MeetingRealtimeApiConfig,
    private readonly tone: MeetingTone,
    private readonly fallbackGeminiKey: string | undefined,
    private readonly callbacks: MeetingRealtimeSessionCallbacks,
  ) {}

  async start(): Promise<void> {
    if (this.config.provider === 'off') {
      throw new Error('请先在「专属模型」启用极速 WebSocket 流式同传')
    }
    const isLocalWs = /^wss?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(this.config.endpoint)
    const effectiveKey =
      this.config.apiKey?.trim() ||
      (this.config.provider === 'gemini-live' ? this.fallbackGeminiKey?.trim() : '') ||
      ''
    if (!isLocalWs && !effectiveKey) {
      throw new Error('请先在「会议同传 → 专属模型」填写实时同传所需的 API Key')
    }
    this.callbacks.onStateChange('connecting')

    const socketUrl = buildRealtimeSocketUrl(this.config, this.fallbackGeminiKey)
    const ws = new WebSocket(socketUrl)
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    const textDecoder = new TextDecoder()

    const readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false
      let sessionUpdateSent = false
      let openFallbackTimer: number | null = null
      let sessionAckFallbackTimer: number | null = null
      const clearHandshakeTimers = () => {
        if (openFallbackTimer) {
          window.clearTimeout(openFallbackTimer)
          openFallbackTimer = null
        }
        if (sessionAckFallbackTimer) {
          window.clearTimeout(sessionAckFallbackTimer)
          sessionAckFallbackTimer = null
        }
      }
      const sendOpenAiSessionUpdate = () => {
        if (sessionUpdateSent || this.closed || ws.readyState !== WebSocket.OPEN) return
        sessionUpdateSent = true
        if (openFallbackTimer) {
          window.clearTimeout(openFallbackTimer)
          openFallbackTimer = null
        }
        ws.send(JSON.stringify(buildOpenAiRealtimeSessionUpdate(this.config, this.tone)))
        sessionAckFallbackTimer = window.setTimeout(() => {
          if (!settled && !this.closed && !this.setupReady) {
            this.setupReady = true
            settled = true
            window.clearTimeout(timeout)
            resolve()
          }
        }, 600)
      }
      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true
          clearHandshakeTimers()
          reject(new Error('实时语音 WebSocket 连接超时，请检查网络与 API Key'))
        }
      }, 10_000)

      ws.onopen = () => {
        if (this.closed) {
          ws.close()
          return
        }
        if (this.config.provider === 'gemini-live') {
          ws.send(JSON.stringify(buildGeminiLiveSetupMessage(this.config, this.tone)))
        } else {
          // OpenAI & Zhipu GLM-Realtime expect session.update after session.created; fallback in 350ms if omitted
          openFallbackTimer = window.setTimeout(sendOpenAiSessionUpdate, 350)
        }
      }

      ws.onerror = () => {
        clearHandshakeTimers()
        if (this.closed) {
          if (!settled) {
            settled = true
            window.clearTimeout(timeout)
            resolve()
          }
          return
        }
        if (!settled) {
          settled = true
          window.clearTimeout(timeout)
          reject(new Error('实时语音 WebSocket 握手失败，请核对接入地址与 API Key'))
        } else {
          this.callbacks.onError('实时语音连接异常中断')
          this.stop()
        }
      }

      ws.onclose = (ev) => {
        clearHandshakeTimers()
        if (!settled) {
          settled = true
          window.clearTimeout(timeout)
          if (this.closed) {
            resolve()
            return
          }
          reject(new Error(`实时语音连接关闭 (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`))
        } else if (!this.closed) {
          this.closed = true
          this.cleanupMedia()
          this.callbacks.onStateChange('closed')
        }
      }

      ws.onmessage = (ev) => {
        let textData = ''
        if (typeof ev.data === 'string') {
          textData = ev.data
        } else if (ev.data instanceof ArrayBuffer) {
          textData = textDecoder.decode(ev.data)
        } else {
          return
        }

        let parsedJson: unknown
        try {
          parsedJson = JSON.parse(textData)
        } catch {
          return
        }

        if (this.config.provider === 'gemini-live') {
          const msg = parseGeminiLiveServerMessage(parsedJson)
          if (msg.error) {
            if (!settled) {
              settled = true
              window.clearTimeout(timeout)
              reject(new Error(msg.error))
            } else {
              this.callbacks.onError(msg.error)
            }
            return
          }
          if (msg.setupComplete && !this.setupReady) {
            this.setupReady = true
            if (!settled) {
              settled = true
              window.clearTimeout(timeout)
              resolve()
            }
          }
          if (msg.inputText) {
            this.currentZh += msg.inputText
            this.callbacks.onTranscriptDelta(this.currentZh, this.currentEn)
          }
          if (msg.outputText) {
            this.currentEn += msg.outputText
            this.callbacks.onTranscriptDelta(this.currentZh, this.currentEn)
          }
          const chunks =
            msg.audioChunks && msg.audioChunks.length > 0
              ? msg.audioChunks
              : msg.audioPcmBase64
                ? [{ pcmBase64: msg.audioPcmBase64, sampleRate: msg.sampleRate ?? 24000 }]
                : []
          for (const chunk of chunks) {
            let ttfaMs: number | undefined
            if (!this.emittedFirstAudio && this.turnSpeechStartAt > 0) {
              this.emittedFirstAudio = true
              ttfaMs = Math.max(1, Date.now() - this.turnSpeechStartAt)
              this.turnFirstAudioMs = ttfaMs
            }
            this.callbacks.onPcmAudio(chunk.pcmBase64, chunk.sampleRate, ttfaMs)
          }
          if (msg.interrupted || msg.turnComplete) {
            this.flushTurn()
          }
          return
        }

        const msg = parseOpenAiRealtimeServerMessage(parsedJson)
        if (msg.sessionCreated) {
          sendOpenAiSessionUpdate()
        }
        if (msg.error) {
          clearHandshakeTimers()
          if (!settled) {
            settled = true
            window.clearTimeout(timeout)
            reject(new Error(msg.error))
          } else {
            this.callbacks.onError(msg.error)
          }
          return
        }
        if (msg.sessionReady && !this.setupReady) {
          clearHandshakeTimers()
          this.setupReady = true
          if (!settled) {
            settled = true
            window.clearTimeout(timeout)
            resolve()
          }
        }
        if (msg.speechStarted) {
          this.turnSpeechStartAt = Date.now()
          this.emittedFirstAudio = false
          this.turnFirstAudioMs = undefined
          this.callbacks.onStateChange('speaking')
        }
        if (msg.speechStopped) {
          this.turnSpeechStartAt = Date.now()
          this.emittedFirstAudio = false
          this.turnFirstAudioMs = undefined
          this.callbacks.onStateChange('connected')
        }
        if (msg.inputText) {
          this.currentZh = msg.inputText
          this.callbacks.onTranscriptDelta(this.currentZh, this.currentEn)
        }
        if (msg.outputTextDelta) {
          this.currentEn += msg.outputTextDelta
          this.callbacks.onTranscriptDelta(this.currentZh, this.currentEn)
        }
        if (msg.audioPcmBase64) {
          let ttfaMs: number | undefined
          if (!this.emittedFirstAudio && this.turnSpeechStartAt > 0) {
            this.emittedFirstAudio = true
            ttfaMs = Math.max(1, Date.now() - this.turnSpeechStartAt)
            this.turnFirstAudioMs = ttfaMs
          }
          this.callbacks.onPcmAudio(msg.audioPcmBase64, msg.sampleRate ?? 24000, ttfaMs)
        }
        if (msg.turnComplete) {
          this.flushTurn()
        }
      }
    })

    await readyPromise
    if (this.closed) return

    await this.startMicCapture()
    if (this.closed) return
    this.callbacks.onStateChange('connected')
  }

  private flushTurn(): void {
    const src = this.currentZh.trim()
    const dst = this.currentEn.trim()
    const ttfaMs = this.turnFirstAudioMs
    this.currentZh = ''
    this.currentEn = ''
    this.turnSpeechStartAt = 0
    this.emittedFirstAudio = false
    this.turnFirstAudioMs = undefined
    this.localSpeaking = false
    if (this.localSilenceTimer) {
      window.clearTimeout(this.localSilenceTimer)
      this.localSilenceTimer = null
    }
    this.callbacks.onStateChange('connected')
    if (src || dst) {
      this.callbacks.onTurnComplete({
        sourceText: src,
        translatedText: dst,
        ...(ttfaMs !== undefined ? { ttfaMs } : {}),
      })
    }
  }

  private async startMicCapture(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    if (this.closed) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    this.stream = stream

    const ctx = new window.AudioContext()
    this.audioCtx = ctx
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => undefined)
    }
    if (this.closed) {
      void ctx.close().catch(() => undefined)
      this.audioCtx = null
      stream.getTracks().forEach((t) => t.stop())
      this.stream = null
      return
    }
    const source = ctx.createMediaStreamSource(stream)
    const processor = ctx.createScriptProcessor(2048, 1, 1)
    this.processor = processor
    const silentGain = ctx.createGain()
    silentGain.gain.value = 0
    this.silentGain = silentGain

    const targetRate = this.config.provider === 'openai-realtime' ? 24000 : 16000

    processor.onaudioprocess = (ev) => {
      if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
      const input = ev.inputBuffer.getChannelData(0)
      let sumSq = 0
      for (let i = 0; i < input.length; i += 4) {
        const s = input[i] ?? 0
        sumSq += s * s
      }
      const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(input.length / 4)))
      if (rms > 0.018 && this.config.provider === 'gemini-live') {
        if (!this.localSpeaking) {
          this.localSpeaking = true
          if (!this.emittedFirstAudio) {
            this.turnSpeechStartAt = Date.now()
            this.turnFirstAudioMs = undefined
          }
          this.callbacks.onStateChange('speaking')
        }
        if (this.localSilenceTimer) {
          window.clearTimeout(this.localSilenceTimer)
        }
        this.localSilenceTimer = window.setTimeout(() => {
          this.localSilenceTimer = null
          if (!this.closed && this.localSpeaking) {
            this.localSpeaking = false
            this.callbacks.onStateChange('connected')
          }
        }, 1500)
      }

      const pcm = downsampleFloat32ToInt16Pcm(input, ctx.sampleRate, targetRate)
      if (pcm.length === 0) return
      const b64 = int16ToBase64(pcm)

      if (this.config.provider === 'gemini-live') {
        this.ws.send(
          JSON.stringify({
            realtimeInput: {
              mediaChunks: [
                {
                  mimeType: `audio/pcm;rate=${targetRate}`,
                  data: b64,
                },
              ],
            },
          }),
        )
      } else {
        this.ws.send(
          JSON.stringify({
            type: 'input_audio_buffer.append',
            audio: b64,
          }),
        )
      }
    }

    source.connect(processor)
    processor.connect(silentGain)
    silentGain.connect(ctx.destination)
  }

  private cleanupMedia(): void {
    this.localSpeaking = false
    if (this.localSilenceTimer) {
      window.clearTimeout(this.localSilenceTimer)
      this.localSilenceTimer = null
    }
    if (this.processor) {
      this.processor.onaudioprocess = null
      try {
        this.processor.disconnect()
      } catch {
        // ignore
      }
      this.processor = null
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect()
      } catch {
        // ignore
      }
      this.silentGain = null
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => {
        try {
          t.stop()
        } catch {
          // ignore
        }
      })
      this.stream = null
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined)
      this.audioCtx = null
    }
  }

  stop(): void {
    if (this.closed) return
    this.closed = true
    this.cleanupMedia()
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
    this.callbacks.onStateChange('closed')
  }
}
