import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Captions,
  Copy,
  Headphones,
  Mic,
  Radio,
  Send,
  Settings2,
  Sparkles,
  Volume2,
  X,
  Zap,
} from 'lucide-react'
import {
  MeetingRealtimeSession,
  type RealtimeSessionPhase,
} from '../utils/meeting-realtime-client.js'
import type {
  MeetingCaptionFontSize,
  MeetingCopilotState,
  MeetingIncomingAudioEvent,
  MeetingIncomingAudioMode,
  MeetingInteractionMode,
  MeetingOutgoingMicMode,
  MeetingSpeakResult,
  MeetingTone,
} from '@wb/contracts'

const TONE_OPTIONS: Array<{ id: MeetingTone; label: string }> = [
  { id: 'business', label: '商务' },
  { id: 'technical', label: '技术' },
  { id: 'casual', label: '轻松' },
]

const MODE_OPTIONS: Array<{ id: MeetingInteractionMode; label: string }> = [
  { id: 'listen', label: '仅字幕' },
  { id: 'prompt', label: '提词' },
  { id: 'ai-speak', label: 'AI代说' },
]

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function createLowBitrateRecorder(stream: MediaStream, mimeType: string): MediaRecorder {
  try {
    return new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 24_000 })
  } catch {
    return new MediaRecorder(stream, { mimeType })
  }
}

function getPreferredAudioMime(): string {
  return MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/webm'
}

function playBase64AudioViaBlob(audioBase64: string, mimeType: string, playbackRate = 1.0): void {
  const bin = atob(audioBase64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i)
  }
  const blob = new Blob([bytes], { type: mimeType || 'audio/mpeg' })
  const url = URL.createObjectURL(blob)
  const audio = new Audio(url)
  audio.playbackRate = Math.max(0.75, Math.min(1.4, playbackRate))
  const cleanup = (): void => URL.revokeObjectURL(url)
  audio.addEventListener('ended', cleanup, { once: true })
  audio.addEventListener('error', cleanup, { once: true })
  void audio.play().catch(cleanup)
}

export function MeetingOverlayApp() {
  const [state, setState] = useState<MeetingCopilotState | null>(null)
  const [zhInput, setZhInput] = useState('')
  const [recordingPtt, setRecordingPtt] = useState(false)
  const [busyText, setBusyText] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)
  const [latestOutgoing, setLatestOutgoing] = useState<MeetingSpeakResult | null>(null)
  const [selectedEnText, setSelectedEnText] = useState('')
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null)
  const [vadActive, setVadActive] = useState(false)
  const [vadSpeaking, setVadSpeaking] = useState(false)
  const [, setRealtimePhase] = useState<RealtimeSessionPhase>('closed')

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const pttCancelledRef = useRef(false)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const recordedChunksRef = useRef<Blob[]>([])
  const pttHoldingRef = useRef(false)
  const noticeTimerRef = useRef<number | null>(null)
  const incomingQueueRef = useRef<MeetingIncomingAudioEvent[]>([])
  const incomingPlayingRef = useRef<{ audio: HTMLAudioElement; url: string } | null>(null)
  const vadActiveRef = useRef(false)
  const vadStreamRef = useRef<MediaStream | null>(null)
  const vadAudioCtxRef = useRef<AudioContext | null>(null)
  const vadTimerRef = useRef<number | null>(null)
  const vadRecorderRef = useRef<MediaRecorder | null>(null)
  const vadSendChainRef = useRef<Promise<void>>(Promise.resolve())
  const realtimeSessionRef = useRef<MeetingRealtimeSession | null>(null)
  const latestStateRef = useRef<MeetingCopilotState | null>(null)

  const stopIncomingQueue = useCallback((): void => {
    incomingQueueRef.current = []
    const current = incomingPlayingRef.current
    if (current) {
      incomingPlayingRef.current = null
      try {
        current.audio.pause()
      } catch {
        // ignore
      }
      URL.revokeObjectURL(current.url)
    }
  }, [])

  const playNextIncoming = useCallback((): void => {
    if (incomingPlayingRef.current) return
    const next = incomingQueueRef.current.shift()
    if (!next) return
    try {
      const bin = atob(next.audioBase64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i)
      }
      const blob = new Blob([bytes], { type: next.mimeType || 'audio/mpeg' })
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      audio.playbackRate = next.rate >= 0.8 && next.rate <= 1.4 ? next.rate : 1.12
      incomingPlayingRef.current = { audio, url }
      const finish = (): void => {
        if (incomingPlayingRef.current?.audio === audio) {
          incomingPlayingRef.current = null
        }
        URL.revokeObjectURL(url)
        playNextIncoming()
      }
      audio.addEventListener('ended', finish, { once: true })
      audio.addEventListener('error', finish, { once: true })
      void audio.play().catch(finish)
    } catch {
      incomingPlayingRef.current = null
      playNextIncoming()
    }
  }, [])

  const showNotice = useCallback((msg: string): void => {
    setNoticeMsg(msg)
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNoticeMsg(null), 2600)
  }, [])

  const stopVad = useCallback((): void => {
    vadActiveRef.current = false
    setVadActive(false)
    setVadSpeaking(false)
    setRealtimePhase('closed')
    if (realtimeSessionRef.current) {
      const rt = realtimeSessionRef.current
      realtimeSessionRef.current = null
      rt.stop()
    }
    if (vadTimerRef.current) {
      window.clearInterval(vadTimerRef.current)
      vadTimerRef.current = null
    }
    const rec = vadRecorderRef.current
    vadRecorderRef.current = null
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop()
      } catch {
        // ignore
      }
    }
    vadStreamRef.current?.getTracks().forEach((t) => {
      try {
        t.stop()
      } catch {
        // ignore
      }
    })
    vadStreamRef.current = null
    if (vadAudioCtxRef.current) {
      void vadAudioCtxRef.current.close().catch(() => undefined)
      vadAudioCtxRef.current = null
    }
    if (!latestStateRef.current?.meetStatus.aiSpeaking) {
      void window.browserApi.setMeetingRealMicMuted(false)
    }
  }, [])

  useEffect(() => {
    void window.browserApi.getMeetingCopilotState().then((s) => {
      latestStateRef.current = s
      setState(s)
    }).catch(() => undefined)
    const offState = window.browserApi.onMeetingStateUpdated((next) => {
      latestStateRef.current = next
      setState(next)
      if ((next.config.incomingAudioMode ?? 'original') === 'original') {
        stopIncomingQueue()
      }
      if (!next.active || !next.overlayVisible) {
        stopIncomingQueue()
        stopVad()
        pttHoldingRef.current = false
        pttCancelledRef.current = true
        const pttRec = mediaRecorderRef.current
        if (pttRec && pttRec.state !== 'inactive') {
          try {
            pttRec.stop()
          } catch {
            // ignore
          }
        }
        return
      }
      if (next.config.interactionMode === 'listen') {
        if (vadActiveRef.current) {
          stopVad()
        }
        pttHoldingRef.current = false
        pttCancelledRef.current = true
        const pttRec = mediaRecorderRef.current
        if (pttRec && pttRec.state !== 'inactive') {
          try {
            pttRec.stop()
          } catch {
            // ignore
          }
        }
      }
    })
    const offAudio = window.browserApi.onMeetingIncomingAudio((ev) => {
      const latest = latestStateRef.current
      if (
        !latest?.active ||
        !latest.overlayVisible ||
        (latest.config.incomingAudioMode ?? 'original') === 'original'
      ) {
        return
      }
      const q = incomingQueueRef.current
      if (q.length >= 2) {
        q.shift()
      }
      q.push(ev)
      playNextIncoming()
    })
    return () => {
      offState()
      offAudio()
      stopIncomingQueue()
      stopVad()
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    }
  }, [playNextIncoming, stopIncomingQueue, stopVad])

  const stopStream = (): void => {
    mediaStreamRef.current?.getTracks().forEach((t) => {
      try {
        t.stop()
      } catch {
        // ignore
      }
    })
    mediaStreamRef.current = null
  }

  const handleTranslateInput = async (speakImmediately = false): Promise<void> => {
    const clean = zhInput.trim()
    if (!clean || busyText) return
    setErrorMsg(null)
    setBusyText(speakImmediately ? '正在翻译并播报…' : '正在翻译…')
    try {
      const res = await window.browserApi.translateMeetingOutgoing(clean, {
        speakToMeet: speakImmediately,
      })
      setLatestOutgoing(res)
      setSelectedEnText(res.entry.translatedText)
      if (res.metrics?.totalMs) {
        setLastLatencyMs(res.metrics.totalMs)
      }
      setZhInput('')
      if (speakImmediately) {
        showNotice('已合成英文并发送至 Google Meet 麦克风')
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyText(null)
    }
  }

  const startPttRecording = async (): Promise<void> => {
    if (recordingPtt || busyText || pttHoldingRef.current) return
    pttHoldingRef.current = true
    pttCancelledRef.current = false
    setErrorMsg(null)
    try {
      void window.browserApi.setMeetingRealMicMuted(true)
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
        },
      })
      if (!pttHoldingRef.current) {
        stream.getTracks().forEach((t) => t.stop())
        void window.browserApi.setMeetingRealMicMuted(false)
        return
      }
      mediaStreamRef.current = stream
      recordedChunksRef.current = []
      const mimeType = getPreferredAudioMime()
      const recorder = createLowBitrateRecorder(stream, mimeType)
      mediaRecorderRef.current = recorder
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data)
        }
      }
      recorder.onstop = async () => {
        stopStream()
        setRecordingPtt(false)
        const wasCancelled = pttCancelledRef.current || !latestStateRef.current?.active
        pttCancelledRef.current = false
        const blob = new Blob(recordedChunksRef.current, { type: mimeType })
        recordedChunksRef.current = []
        if (wasCancelled) {
          if (!latestStateRef.current?.meetStatus.aiSpeaking) {
            void window.browserApi.setMeetingRealMicMuted(false)
          }
          return
        }
        if (blob.size < 400) {
          void window.browserApi.setMeetingRealMicMuted(false)
          setErrorMsg('说话时间太短，请按住按钮说一句完整中文')
          return
        }
        setBusyText('正在识别中文并生成英文…')
        try {
          const buf = await blob.arrayBuffer()
          const b64 = arrayBufferToBase64(buf)
          const latest = latestStateRef.current
          const modeNow =
            latest?.config.interactionMode ??
            (latest?.config.autoSpeakAfterTranslate ? 'ai-speak' : 'prompt')
          const autoSpeak = modeNow === 'ai-speak' && Boolean(latest?.meetStatus.isMeetPage)
          const res = await window.browserApi.transcribeAndTranslateMeetingAudio(b64, mimeType, {
            speakToMeet: autoSpeak,
          })
          setLatestOutgoing(res)
          setSelectedEnText(res.entry.translatedText)
          if (res.metrics?.totalMs) {
            setLastLatencyMs(res.metrics.totalMs)
          }
          showNotice(autoSpeak ? '已自动转译并播报进 Google Meet' : '已生成英文表达，可点击播报或发送')
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : String(err))
        } finally {
          setBusyText(null)
          if (!latestStateRef.current?.meetStatus.aiSpeaking) {
            void window.browserApi.setMeetingRealMicMuted(false)
          }
        }
      }
      recorder.start(200)
      setRecordingPtt(true)
    } catch (err) {
      stopStream()
      pttHoldingRef.current = false
      setRecordingPtt(false)
      void window.browserApi.setMeetingRealMicMuted(false)
      setErrorMsg(err instanceof Error ? err.message : '无法打开麦克风，请检查系统麦克风权限')
    }
  }

  const stopPttRecording = (): void => {
    pttHoldingRef.current = false
    const recorder = mediaRecorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop()
    }
  }

  const startVadListening = async (): Promise<void> => {
    if (vadActiveRef.current || recordingPtt) return
    setErrorMsg(null)

    const cur = latestStateRef.current
    const rtCfg = cur?.config.realtimeApi
    if (rtCfg && rtCfg.provider !== 'off') {
      try {
        setBusyText('正在连接极速实时同传…')
        const fallbackGeminiKey =
          cur?.config.translateApi?.protocol === 'gemini'
            ? cur.config.translateApi.apiKey
            : undefined
        const session = new MeetingRealtimeSession(
          rtCfg,
          cur?.config.tone ?? 'business',
          fallbackGeminiKey,
          {
            onStateChange: (phase) => {
              setRealtimePhase(phase)
              setVadSpeaking(phase === 'speaking')
              const curMix = latestStateRef.current?.config.outgoingMicMode ?? 'ai-only'
              if (curMix === 'ptt-mute') {
                if (phase === 'speaking') {
                  void window.browserApi.setMeetingRealMicMuted(true)
                } else if (phase === 'connected' && !latestStateRef.current?.meetStatus.aiSpeaking) {
                  void window.browserApi.setMeetingRealMicMuted(false)
                }
              }
              if (phase === 'closed' || phase === 'error') {
                vadActiveRef.current = false
                setVadActive(false)
                setVadSpeaking(false)
                void window.browserApi.setMeetingRealMicMuted(false)
                if (realtimeSessionRef.current === session) {
                  realtimeSessionRef.current = null
                }
              }
            },
            onPcmAudio: (pcmBase64, sampleRate, ttfaMs) => {
              if (ttfaMs !== undefined) {
                setLastLatencyMs(ttfaMs)
              }
              const s = latestStateRef.current
              const modeNow =
                s?.config.interactionMode ??
                (s?.config.autoSpeakAfterTranslate ? 'ai-speak' : 'prompt')
              if (modeNow === 'ai-speak') {
                window.browserApi.injectMeetingPcmChunk(pcmBase64, sampleRate)
              }
            },
            onTranscriptDelta: (_zh, en) => {
              if (en.trim()) {
                setLatestOutgoing(null)
                setSelectedEnText(en.trim())
              }
            },
            onTurnComplete: (commit) => {
              if (commit.ttfaMs !== undefined) {
                setLastLatencyMs(commit.ttfaMs)
              }
              void window.browserApi.commitMeetingRealtimeTurn(commit).catch(() => undefined)
            },
            onError: (msg) => {
              setErrorMsg(msg)
              stopVad()
            },
          },
        )
        realtimeSessionRef.current = session
        vadActiveRef.current = true
        setVadActive(true)
        await session.start()
        if (!vadActiveRef.current) {
          session.stop()
          return
        }
        showNotice('⚡ 已开启 WebSocket 极速同传：开口说中文，英文语音毫秒级直出')
      } catch (err) {
        stopVad()
        setErrorMsg(err instanceof Error ? err.message : '无法建立实时语音 WebSocket 连接')
      } finally {
        setBusyText(null)
      }
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      if (!latestStateRef.current?.active) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      vadActiveRef.current = true
      setVadActive(true)
      vadStreamRef.current = stream

      const AudioCtx = window.AudioContext
      const ctx = new AudioCtx()
      vadAudioCtxRef.current = ctx
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined)
      }
      if (!vadActiveRef.current || vadAudioCtxRef.current !== ctx) return
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      source.connect(analyser)
      const sampleBuf = new Uint8Array(analyser.fftSize)
      const mimeType = getPreferredAudioMime()

      let segStartAt = 0
      let lastLoudAt = 0

      const beginSegment = (): void => {
        if (!vadActiveRef.current || vadRecorderRef.current) return
        const chunks: Blob[] = []
        const rec = createLowBitrateRecorder(stream, mimeType)
        vadRecorderRef.current = rec
        segStartAt = Date.now()
        lastLoudAt = segStartAt
        setVadSpeaking(true)
        void window.browserApi.setMeetingRealMicMuted(true)

        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data)
        }
        rec.onstop = () => {
          if (vadRecorderRef.current === rec) {
            vadRecorderRef.current = null
          }
          setVadSpeaking(false)
          if (!vadActiveRef.current) return
          const blob = new Blob(chunks, { type: mimeType })
          if (blob.size < 500) {
            if (!latestStateRef.current?.meetStatus.aiSpeaking) {
              void window.browserApi.setMeetingRealMicMuted(false)
            }
            return
          }
          vadSendChainRef.current = vadSendChainRef.current
            .catch(() => undefined)
            .then(async () => {
              if (!vadActiveRef.current) return
              setBusyText('连麦转译中…')
              try {
                const buf = await blob.arrayBuffer()
                const b64 = arrayBufferToBase64(buf)
                const curState = latestStateRef.current
                const modeNow =
                  curState?.config.interactionMode ??
                  (curState?.config.autoSpeakAfterTranslate ? 'ai-speak' : 'prompt')
                const autoSpeak =
                  modeNow === 'ai-speak' && Boolean(curState?.meetStatus.isMeetPage)
                const res = await window.browserApi.transcribeAndTranslateMeetingAudio(
                  b64,
                  mimeType,
                  { speakToMeet: autoSpeak },
                )
                setLatestOutgoing(res)
                setSelectedEnText(res.entry.translatedText)
                if (res.metrics?.totalMs) {
                  setLastLatencyMs(res.metrics.totalMs)
                }
              } catch (err) {
                setErrorMsg(err instanceof Error ? err.message : String(err))
              } finally {
                setBusyText(null)
                if (!vadRecorderRef.current && !latestStateRef.current?.meetStatus.aiSpeaking) {
                  void window.browserApi.setMeetingRealMicMuted(false)
                }
              }
            })
        }
        rec.start(200)
      }

      vadTimerRef.current = window.setInterval(() => {
        if (!vadActiveRef.current) return
        analyser.getByteTimeDomainData(sampleBuf)
        let sumSq = 0
        for (let i = 0; i < sampleBuf.length; i += 1) {
          const norm = (sampleBuf[i]! - 128) / 128
          sumSq += norm * norm
        }
        const rms = Math.sqrt(sumSq / sampleBuf.length)
        const now = Date.now()
        const rec = vadRecorderRef.current
        if (!rec) {
          if (rms > 0.022) {
            beginSegment()
          }
          return
        }
        if (rms > 0.015) {
          lastLoudAt = now
        }
        const elapsed = now - segStartAt
        const silenceMs = now - lastLoudAt
        if ((elapsed >= 420 && silenceMs >= 550) || elapsed >= 5500) {
          if (rec.state !== 'inactive') {
            rec.stop()
          }
        }
      }, 60)
      showNotice('已开启连麦同传：开口说中文，停顿半秒自动译播')
    } catch (err) {
      stopVad()
      setErrorMsg(err instanceof Error ? err.message : '无法开启连麦麦克风监听')
    }
  }

  const handleSpeakSelectedToMeet = async (): Promise<void> => {
    const en = selectedEnText.trim()
    if (!en || busyText) return
    setErrorMsg(null)
    setBusyText('正在注入英文语音到 Meet…')
    try {
      await window.browserApi.speakMeetingTextToMeet(en)
      showNotice('已向 Google Meet 播报英文语音')
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyText(null)
    }
  }

  const handlePreviewSelected = async (): Promise<void> => {
    const en = selectedEnText.trim()
    if (!en || busyText) return
    setErrorMsg(null)
    setBusyText('正在合成试听…')
    try {
      const tts = await window.browserApi.previewMeetingTts(en)
      playBase64AudioViaBlob(tts.audioBase64, tts.mimeType, state?.config.ttsRate ?? 1.0)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyText(null)
    }
  }

  const handleSendToChat = async (): Promise<void> => {
    const en = selectedEnText.trim()
    if (!en) return
    const ok = await window.browserApi.sendMeetingTextToChat(en)
    if (ok) {
      showNotice('已发送到 Google Meet 聊天框')
    } else {
      setErrorMsg('未能定位到 Meet 聊天框，请先点击“复制到剪贴板”')
    }
  }

  const cycleFontSize = (): void => {
    if (!state) return
    const order: MeetingCaptionFontSize[] = ['sm', 'md', 'lg']
    const next = order[(order.indexOf(state.config.captionFontSize) + 1) % order.length]!
    void window.browserApi.updateMeetingCopilotConfig({ captionFontSize: next })
  }

  const meetStatus = state?.meetStatus
  const outgoingMicMode: MeetingOutgoingMicMode = state?.config.outgoingMicMode ?? 'ai-only'
  const incomingAudioMode: MeetingIncomingAudioMode = state?.config.incomingAudioMode ?? 'original'

  const cycleIncomingAudioMode = (): void => {
    const order: MeetingIncomingAudioMode[] = ['original', 'ducked-zh', 'zh-only']
    const next = order[(order.indexOf(incomingAudioMode) + 1) % order.length]!
    if (next === 'original') {
      stopIncomingQueue()
    }
    void window.browserApi.updateMeetingCopilotConfig({ incomingAudioMode: next })
    showNotice(
      next === 'original'
        ? '已切回：听对方英文原声'
        : next === 'ducked-zh'
          ? '已开启：耳边中文同传（原声压低）'
          : '已开启：纯听中文同传（原声静音）',
    )
  }

  const incomingModeLabel =
    incomingAudioMode === 'original'
      ? '听原声'
      : incomingAudioMode === 'ducked-zh'
        ? '听中文·压原声'
        : '纯听中文'

  const statusLabel = meetStatus?.aiSpeaking
    ? 'AI 正在英文发言（原麦静音防串音）'
    : meetStatus?.micStreamReady && outgoingMicMode === 'ai-only'
      ? '纯 AI 锁麦 · 零中文泄露'
      : meetStatus?.realMicMutedByCopilot
        ? '原麦静音中'
        : meetStatus?.micStreamReady
          ? 'Google Meet 虚拟麦就绪'
          : meetStatus?.isMeetPage
            ? '已识别 Meet 页面 · 加入通话后就绪'
            : '未检测到 Google Meet 通话标签'

  const recentIncoming = (state?.transcript ?? [])
    .filter((t) => t.direction === 'incoming')
    .slice(-3)
  const latestLive = state?.liveCaption
  const previousHistory =
    recentIncoming.length > 1
      ? recentIncoming.slice(0, latestLive ? -1 : recentIncoming.length)
      : []

  const opacity = state?.config.overlayOpacity ?? 0.92
  const fontSize = state?.config.captionFontSize ?? 'md'
  const interactionMode: MeetingInteractionMode =
    state?.config.interactionMode ?? (state?.config.autoSpeakAfterTranslate ? 'ai-speak' : 'prompt')
  const latencyBadgeMs = lastLatencyMs ?? latestLive?.latencyMs ?? null

  return (
    <div
      className={`wb-meeting-overlay wb-meeting-overlay--font-${fontSize}`}
      style={{ backgroundColor: `rgba(12, 16, 28, ${opacity})` }}
    >
      <header className="wb-meeting-overlay__header">
        <div className="wb-meeting-overlay__status">
          <span
            className={`wb-meeting-overlay__dot${
              meetStatus?.aiSpeaking
                ? ' is-speaking'
                : meetStatus?.micStreamReady
                  ? ' is-ready'
                  : meetStatus?.isMeetPage
                    ? ' is-warn'
                    : ''
            }`}
          />
          <span className="wb-meeting-overlay__status-text">{statusLabel}</span>
          <span className="wb-meeting-overlay__beta">Beta</span>
          {latencyBadgeMs ? (
            <span className="wb-meeting-overlay__latency" title="最近一次端到端转译耗时">
              ⚡ {latencyBadgeMs}ms
            </span>
          ) : null}
          {meetStatus?.isMeetPage && !meetStatus.captionsDetected ? (
            <button
              type="button"
              className="wb-meeting-overlay__mini-btn"
              title="自动开启 Google Meet 字幕以接收对方语音翻译"
              onClick={() => void window.browserApi.triggerMeetCaptions()}
            >
              <Captions size={12} />
              开字幕
            </button>
          ) : null}
        </div>

        <div className="wb-meeting-overlay__controls">
          <div className="wb-meeting-overlay__modes" role="group" aria-label="处理方式">
            {MODE_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`wb-meeting-overlay__mode${interactionMode === m.id ? ' is-active' : ''}`}
                onClick={() =>
                  void window.browserApi.updateMeetingCopilotConfig({
                    interactionMode: m.id,
                    autoSpeakAfterTranslate: m.id === 'ai-speak',
                  })
                }
              >
                {m.label}
              </button>
            ))}
          </div>

          {interactionMode !== 'listen' ? (
            <div className="wb-meeting-overlay__tones" role="group" aria-label="表达语气">
              {TONE_OPTIONS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`wb-meeting-overlay__tone${state?.config.tone === t.id ? ' is-active' : ''}`}
                  onClick={() => void window.browserApi.updateMeetingCopilotConfig({ tone: t.id })}
                >
                  {t.label}
                </button>
              ))}
            </div>
          ) : null}

          <button
            type="button"
            className={`wb-meeting-overlay__listen-btn${
              incomingAudioMode !== 'original' ? ' is-active' : ''
            }`}
            title="切换对方英文听音方式：听原声 / 听中文+压原声 / 纯听中文"
            onClick={cycleIncomingAudioMode}
          >
            <Headphones size={12} />
            <span>{incomingModeLabel}</span>
          </button>

          <button
            type="button"
            className="wb-meeting-overlay__icon-btn"
            title="切换字幕字号"
            onClick={cycleFontSize}
          >
            A
          </button>

          <button
            type="button"
            className="wb-meeting-overlay__icon-btn"
            title="同传设置与会议纪要"
            onClick={() => void window.browserApi.openMeetingConfigDialog()}
          >
            <Settings2 size={14} />
          </button>

          <button
            type="button"
            className="wb-meeting-overlay__icon-btn"
            title="隐藏置顶字幕窗"
            onClick={() => void window.browserApi.setMeetingOverlayVisible(false)}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <section className="wb-meeting-overlay__captions" aria-live="polite">
        {previousHistory.map((item) => (
          <div key={item.id} className="wb-meeting-overlay__caption-past">
            <span>{item.speaker}：</span>
            <span>{item.translatedText}</span>
          </div>
        ))}

        {latestLive ? (
          <div className="wb-meeting-overlay__caption-live">
            <div className="wb-meeting-overlay__caption-src">
              <strong>{latestLive.speaker}：</strong>
              <span>{latestLive.sourceText}</span>
            </div>
            <div className="wb-meeting-overlay__caption-zh">{latestLive.translatedText}</div>
          </div>
        ) : (
          <div className="wb-meeting-overlay__caption-empty">
            {meetStatus?.isMeetPage
              ? '对方开口说英文且 Meet 字幕 (CC) 开启后，中文实时翻译将置顶显示在这里。'
              : '请在 Mulspace 中打开 Google Meet 会议页；即使不开 AI Key，也能免费看字幕与中文转英文播报。'}
          </div>
        )}
      </section>

      {errorMsg || state?.lastError ? (
        <div className="wb-meeting-overlay__alert is-error" role="alert">
          <span className="wb-meeting-overlay__alert-text">{errorMsg || state?.lastError}</span>
          {errorMsg ? (
            <button
              type="button"
              className="wb-meeting-overlay__alert-close"
              aria-label="关闭提示"
              onClick={() => setErrorMsg(null)}
            >
              ×
            </button>
          ) : null}
        </div>
      ) : null}
      {noticeMsg ? <div className="wb-meeting-overlay__alert is-ok">{noticeMsg}</div> : null}
      {busyText ? <div className="wb-meeting-overlay__alert">{busyText}</div> : null}

      {interactionMode !== 'listen' && selectedEnText ? (
        <div className="wb-meeting-overlay__result">
          <div className="wb-meeting-overlay__result-text">{selectedEnText}</div>
          {latestOutgoing && latestOutgoing.alternatives.length > 0 ? (
            <div className="wb-meeting-overlay__alts">
              {[latestOutgoing.entry.translatedText, ...latestOutgoing.alternatives]
                .filter((v, idx, arr) => arr.indexOf(v) === idx)
                .map((alt) => (
                  <button
                    key={alt}
                    type="button"
                    className={`wb-meeting-overlay__alt-chip${selectedEnText === alt ? ' is-active' : ''}`}
                    onClick={() => setSelectedEnText(alt)}
                  >
                    {alt}
                  </button>
                ))}
            </div>
          ) : null}
          <div className="wb-meeting-overlay__result-actions">
            <button
              type="button"
              className="wb-meeting-overlay__act wb-meeting-overlay__act--primary"
              disabled={Boolean(busyText)}
              onClick={() => void handleSpeakSelectedToMeet()}
            >
              <Volume2 size={13} />
              AI 说进 Meet
            </button>
            <button
              type="button"
              className="wb-meeting-overlay__act"
              disabled={Boolean(busyText)}
              onClick={() => void handleSendToChat()}
            >
              <Send size={13} />
              发到聊天
            </button>
            <button
              type="button"
              className="wb-meeting-overlay__act"
              disabled={Boolean(busyText)}
              onClick={() => void handlePreviewSelected()}
            >
              <Headphones size={13} />
              试听
            </button>
            <button
              type="button"
              className="wb-meeting-overlay__act"
              onClick={() => {
                void navigator.clipboard.writeText(selectedEnText)
                showNotice('已复制英文到剪贴板')
              }}
            >
              <Copy size={13} />
              复制
            </button>
          </div>
        </div>
      ) : null}

      {interactionMode !== 'listen' ? (
        <footer className="wb-meeting-overlay__composer">
          <button
            type="button"
            className={`wb-meeting-overlay__ptt${recordingPtt ? ' is-recording' : ''}`}
            disabled={vadActive}
            title="点击开始说中文，再点一次结束并翻译播报（演示时无需长按；需在专属模型启用 ASR）"
            onClick={() => {
              if (recordingPtt) {
                stopPttRecording()
              } else {
                void startPttRecording()
              }
            }}
          >
            <Mic size={14} />
            <span>{recordingPtt ? '点击结束并发送…' : '点击说中文'}</span>
          </button>

          <button
            type="button"
            className={`wb-meeting-overlay__vad${vadActive ? ' is-active' : ''}${
              vadSpeaking ? ' is-speaking' : ''
            }`}
            disabled={recordingPtt}
            title={
              state?.config.realtimeApi && state.config.realtimeApi.provider !== 'off'
                ? '开启 WebSocket 双向实时语音流同传（<1s 直出英文语音）'
                : '开启后无需点击按钮，开口讲中文、停顿 0.55 秒自动切片转译播报'
            }
            onClick={() => {
              if (vadActive) {
                stopVad()
              } else {
                void startVadListening()
              }
            }}
          >
            {state?.config.realtimeApi && state.config.realtimeApi.provider !== 'off' ? (
              <Zap size={13} />
            ) : (
              <Radio size={13} />
            )}
            <span>
              {vadActive
                ? vadSpeaking
                  ? '直出同传中…'
                  : state?.config.realtimeApi && state.config.realtimeApi.provider !== 'off'
                    ? '⚡ 极速连麦中'
                    : '连麦中'
                : state?.config.realtimeApi && state.config.realtimeApi.provider !== 'off'
                  ? '⚡ 极速同传'
                  : '连麦同传'}
            </span>
          </button>

          <input
            type="text"
            className="wb-meeting-overlay__input"
            value={zhInput}
            onChange={(e) => setZhInput(e.target.value)}
            placeholder={
              interactionMode === 'ai-speak'
                ? '输入中文按 Enter，AI 英文语音直发 Meet…'
                : '输入中文按 Enter，生成英文提词卡…'
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void handleTranslateInput(interactionMode === 'ai-speak')
              }
            }}
          />

          <button
            type="button"
            className="wb-meeting-overlay__send-btn"
            disabled={!zhInput.trim() || Boolean(busyText)}
            title="仅翻译为英文提词（可选试听或发进 Meet）"
            onClick={() => void handleTranslateInput(false)}
          >
            <Sparkles size={13} />
            <span>转英文</span>
          </button>

          <button
            type="button"
            className="wb-meeting-overlay__send-btn wb-meeting-overlay__send-btn--primary"
            disabled={!zhInput.trim() || Boolean(busyText)}
            title="翻译后直接通过 AI 英文语音注入 Google Meet 麦克风"
            onClick={() => void handleTranslateInput(true)}
          >
            <Volume2 size={13} />
            <span>代我说</span>
          </button>
        </footer>
      ) : null}
    </div>
  )
}
