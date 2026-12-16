import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Captions,
  Copy,
  Headphones,
  Mic,
  Send,
  Settings2,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react'
import type {
  MeetingCaptionFontSize,
  MeetingCopilotState,
  MeetingSpeakResult,
  MeetingTone,
} from '@wb/contracts'

const TONE_OPTIONS: Array<{ id: MeetingTone; label: string }> = [
  { id: 'business', label: '商务' },
  { id: 'technical', label: '技术' },
  { id: 'casual', label: '轻松' },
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

function playBase64AudioViaBlob(audioBase64: string, mimeType: string): void {
  const bin = atob(audioBase64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i)
  }
  const blob = new Blob([bytes], { type: mimeType || 'audio/mpeg' })
  const url = URL.createObjectURL(blob)
  const audio = new Audio(url)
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

  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const recordedChunksRef = useRef<Blob[]>([])
  const pttHoldingRef = useRef(false)
  const noticeTimerRef = useRef<number | null>(null)

  const showNotice = useCallback((msg: string): void => {
    setNoticeMsg(msg)
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNoticeMsg(null), 2600)
  }, [])

  useEffect(() => {
    void window.browserApi.getMeetingCopilotState().then(setState).catch(() => undefined)
    const off = window.browserApi.onMeetingStateUpdated((next) => {
      setState(next)
    })
    return () => {
      off()
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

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
    if (recordingPtt || busyText) return
    pttHoldingRef.current = true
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
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm'
      const recorder = new MediaRecorder(stream, { mimeType })
      mediaRecorderRef.current = recorder
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data)
        }
      }
      recorder.onstop = async () => {
        stopStream()
        setRecordingPtt(false)
        const blob = new Blob(recordedChunksRef.current, { type: mimeType })
        recordedChunksRef.current = []
        if (blob.size < 400) {
          void window.browserApi.setMeetingRealMicMuted(false)
          setErrorMsg('说话时间太短，请按住按钮说一句完整中文')
          return
        }
        setBusyText('正在识别中文并生成英文…')
        try {
          const buf = await blob.arrayBuffer()
          const b64 = arrayBufferToBase64(buf)
          const autoSpeak = Boolean(state?.config.autoSpeakAfterTranslate && state?.meetStatus.isMeetPage)
          const res = await window.browserApi.transcribeAndTranslateMeetingAudio(b64, mimeType, {
            speakToMeet: autoSpeak,
          })
          setLatestOutgoing(res)
          setSelectedEnText(res.entry.translatedText)
          showNotice(autoSpeak ? '已自动转译并播报进 Google Meet' : '已生成英文表达，可点击播报或发送')
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : String(err))
        } finally {
          setBusyText(null)
          if (!state?.meetStatus.aiSpeaking) {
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
      playBase64AudioViaBlob(tts.audioBase64, tts.mimeType)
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
  const statusLabel = meetStatus?.aiSpeaking
    ? 'AI 正在英文发言（原麦静音防串音）'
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
          <span>{statusLabel}</span>
          <span className="wb-meeting-overlay__beta">Beta</span>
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

      {errorMsg ? <div className="wb-meeting-overlay__alert is-error">{errorMsg}</div> : null}
      {noticeMsg ? <div className="wb-meeting-overlay__alert is-ok">{noticeMsg}</div> : null}
      {busyText ? <div className="wb-meeting-overlay__alert">{busyText}</div> : null}

      {selectedEnText ? (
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

      <footer className="wb-meeting-overlay__composer">
        <button
          type="button"
          className={`wb-meeting-overlay__ptt${recordingPtt ? ' is-recording' : ''}`}
          title="按住讲中文，松手自动转译（语音识别需在 AI 中心配置 Gemini/语音 API Key）"
          onPointerDown={(e) => {
            e.preventDefault()
            void startPttRecording()
          }}
          onPointerUp={stopPttRecording}
          onPointerCancel={stopPttRecording}
          onPointerLeave={() => {
            if (recordingPtt) stopPttRecording()
          }}
        >
          <Mic size={14} />
          <span>{recordingPtt ? '松开完成说话…' : '按住说中文'}</span>
        </button>

        <input
          type="text"
          className="wb-meeting-overlay__input"
          value={zhInput}
          onChange={(e) => setZhInput(e.target.value)}
          placeholder="输入中文按 Enter（零 Key 免费转英文提词 / AI 代说）..."
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void handleTranslateInput(false)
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
    </div>
  )
}
