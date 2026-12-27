import { useEffect, useRef, useState } from 'react'
import {
  Captions,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FileText,
  FlaskConical,
  Mic,
  Power,
  Sliders,
  Sparkles,
  Trash2,
  Volume2,
  Zap,
} from 'lucide-react'
import type {
  MeetingApiProtocol,
  MeetingAsrApiConfig,
  MeetingAsrMode,
  MeetingCopilotConfig,
  MeetingCopilotState,
  MeetingIncomingAudioMode,
  MeetingInteractionMode,
  MeetingOutgoingMicMode,
  MeetingRealtimeApiConfig,
  MeetingRealtimeProvider,
  MeetingTestConnectionResult,
  MeetingTone,
  MeetingTranslateApiConfig,
  MeetingTtsApiConfig,
  MeetingTtsMode,
  Tab,
  Workspace,
} from '@wb/contracts'
import { Button, Dialog } from '@wb/ui-kit'
import { formatIpcError } from '../utils/format-error.js'

export interface MeetingCopilotDialogProps {
  open: boolean
  state: MeetingCopilotState
  activeWorkspace: Workspace
  activeTab: Tab | null
  onClose: () => void
  onToast: (message: string) => void
}

const INTERACTION_MODES: Array<{
  id: MeetingInteractionMode
  title: string
  desc: string
  Icon: typeof Captions
}> = [
  { id: 'listen', title: '仅看字幕', desc: '只看对方英译中', Icon: Captions },
  { id: 'prompt', title: '提词模式', desc: '中文转英文提词', Icon: Sparkles },
  { id: 'ai-speak', title: 'AI 替我说', desc: '英文语音发进 Meet', Icon: Volume2 },
]

interface MeetingModelPreset {
  id: string
  label: string
  hint: string
  isRealtime?: boolean
  translateEngine: 'free' | 'ai-provider'
  translateApi: Omit<MeetingTranslateApiConfig, 'apiKey'>
  asrApi: Omit<MeetingAsrApiConfig, 'apiKey'>
  ttsApi: Omit<MeetingTtsApiConfig, 'apiKey'>
  realtimeApi?: Omit<MeetingRealtimeApiConfig, 'apiKey'>
}

const DEFAULT_REALTIME_API: MeetingRealtimeApiConfig = {
  provider: 'off',
  endpoint:
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
  model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
  voice: 'Puck',
}

const DEFAULT_TRANSLATE_API: MeetingTranslateApiConfig = {
  protocol: 'gemini',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  model: 'gemini-2.5-flash',
}

const DEFAULT_ASR_API: MeetingAsrApiConfig = {
  mode: 'disabled',
  baseUrl: 'https://api.groq.com/openai/v1',
  model: 'whisper-large-v3-turbo',
}

const DEFAULT_TTS_API: MeetingTtsApiConfig = {
  mode: 'free-tts',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini-tts',
  voice: 'nova',
}

const MEETING_MODEL_PRESETS: MeetingModelPreset[] = [
  {
    id: 'realtime-gemini',
    label: '⚡ Gemini Live（<1s 推荐）',
    hint: 'WebSocket 双向原生音频流，边说边出英文语音与字幕，适合全球会议低延迟直出',
    isRealtime: true,
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
    },
    asrApi: {
      mode: 'gemini-multimodal',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
    },
    ttsApi: { ...DEFAULT_TTS_API, mode: 'free-tts' },
    realtimeApi: {
      provider: 'gemini-live',
      endpoint:
        'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
      model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
      voice: 'Puck',
    },
  },
  {
    id: 'realtime-zhipu',
    label: '⚡ 智谱 GLM-Realtime（国内<1s）',
    hint: '国内直连无需代理：GLM-Realtime 端到端语音流同传 + GLM-4-Flash 对方字幕翻译',
    isRealtime: true,
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'openai-compatible',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-4-flash',
    },
    asrApi: {
      mode: 'openai-whisper',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-asr',
    },
    ttsApi: { ...DEFAULT_TTS_API, mode: 'free-tts' },
    realtimeApi: {
      provider: 'zhipu-realtime',
      endpoint: 'wss://open.bigmodel.cn/api/paas/v4/realtime',
      model: 'glm-realtime',
      voice: 'tongtong',
    },
  },
  {
    id: 'realtime-openai',
    label: '⚡ OpenAI Realtime（<1s）',
    hint: 'GPT Realtime 端到端语音流直译直说（兼容阿里云 Qwen-Omni-Realtime 等协议端点）',
    isRealtime: true,
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    },
    asrApi: {
      mode: 'openai-whisper',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini-transcribe',
    },
    ttsApi: {
      mode: 'openai-tts',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini-tts',
      voice: 'nova',
    },
    realtimeApi: {
      provider: 'openai-realtime',
      endpoint: 'wss://api.openai.com/v1/realtime',
      model: 'gpt-realtime-mini',
      voice: 'alloy',
    },
  },
  {
    id: 'free',
    label: '免费零 Key',
    hint: '开箱即用 · 打字中译英 + 免费英文语音',
    translateEngine: 'free',
    translateApi: { ...DEFAULT_TRANSLATE_API },
    asrApi: { ...DEFAULT_ASR_API, mode: 'disabled' },
    ttsApi: { ...DEFAULT_TTS_API, mode: 'free-tts' },
    realtimeApi: { ...DEFAULT_REALTIME_API, provider: 'off' },
  },
  {
    id: 'gemini-all',
    label: 'Gemini 一体（推荐）',
    hint: '1 个 Gemini Key 搞定上下文翻译 + 按住说中文多模态识别',
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
    },
    asrApi: {
      mode: 'gemini-multimodal',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
    },
    ttsApi: { ...DEFAULT_TTS_API, mode: 'free-tts' },
  },
  {
    id: 'groq-volcengine',
    label: 'Groq Whisper + 火山豆包',
    hint: '超低延迟开源 Whisper ASR + 火山引擎豆包极速翻译（请填你的推理接入点 Endpoint ID）',
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'openai-compatible',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-1-5-lite-32k',
    },
    asrApi: {
      mode: 'openai-whisper',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
    },
    ttsApi: { ...DEFAULT_TTS_API, mode: 'free-tts' },
  },
  {
    id: 'deepseek-groq',
    label: 'DeepSeek + Groq 语音',
    hint: 'DeepSeek 翻译润色 + Groq Whisper 免费额度语音识别',
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
    },
    asrApi: {
      mode: 'openai-whisper',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
    },
    ttsApi: { ...DEFAULT_TTS_API, mode: 'free-tts' },
  },
  {
    id: 'zhipu-all',
    label: '智谱全套',
    hint: '智谱 GLM-4-Flash 翻译 + GLM-ASR 中文语音识别',
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'openai-compatible',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-4-flash',
    },
    asrApi: {
      mode: 'openai-whisper',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-asr',
    },
    ttsApi: { ...DEFAULT_TTS_API, mode: 'free-tts' },
  },
  {
    id: 'openai-full',
    label: 'OpenAI 全栈',
    hint: 'GPT-4o-mini + GPT-4o-mini-transcribe + GPT-4o-mini-tts',
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    },
    asrApi: {
      mode: 'openai-whisper',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini-transcribe',
    },
    ttsApi: {
      mode: 'openai-tts',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini-tts',
      voice: 'nova',
    },
  },
  {
    id: 'local-oss',
    label: '本地开源（零费用）',
    hint: 'Ollama (11434) + Faster-Whisper Server (8000) + Kokoro FastAPI TTS (8880)',
    translateEngine: 'ai-provider',
    translateApi: {
      protocol: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b',
    },
    asrApi: {
      mode: 'openai-whisper',
      baseUrl: 'http://127.0.0.1:8000/v1',
      model: 'Systran/faster-whisper-small',
    },
    ttsApi: {
      mode: 'openai-tts',
      baseUrl: 'http://127.0.0.1:8880/v1',
      model: 'kokoro',
      voice: 'af_heart',
    },
  },
]

export function MeetingCopilotDialog({
  open,
  state,
  activeWorkspace,
  activeTab,
  onClose,
  onToast,
}: MeetingCopilotDialogProps) {
  const [tab, setTab] = useState<'control' | 'models' | 'transcript'>('control')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [busyStep, setBusyStep] = useState<'mode' | 'captions' | null>(null)
  const [summaryBusy, setSummaryBusy] = useState(false)

  // Dedicated model configuration draft state (isolated from browser AI Hub)
  const [presetId, setPresetId] = useState<string>(state.config.presetId ?? 'free')
  const [translateEngine, setTranslateEngine] = useState<'free' | 'ai-provider'>(
    state.config.translateEngine,
  )
  const [translateDraft, setTranslateDraft] = useState<MeetingTranslateApiConfig>({
    ...DEFAULT_TRANSLATE_API,
    ...state.config.translateApi,
  })
  const [asrDraft, setAsrDraft] = useState<MeetingAsrApiConfig>({
    ...DEFAULT_ASR_API,
    ...state.config.asrApi,
  })
  const [ttsDraft, setTtsDraft] = useState<MeetingTtsApiConfig>({
    ...DEFAULT_TTS_API,
    ...state.config.ttsApi,
  })
  const [realtimeDraft, setRealtimeDraft] = useState<MeetingRealtimeApiConfig>({
    ...DEFAULT_REALTIME_API,
    ...state.config.realtimeApi,
  })
  const [showKeys, setShowKeys] = useState<{
    translate: boolean
    asr: boolean
    tts: boolean
    realtime: boolean
  }>({
    translate: false,
    asr: false,
    tts: false,
    realtime: false,
  })
  const [savingModels, setSavingModels] = useState(false)
  const [testingConn, setTestingConn] = useState(false)
  const [testResult, setTestResult] = useState<MeetingTestConnectionResult | null>(null)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setBusyStep(null)
    setSummaryBusy(false)
    setTestResult(null)
    setPresetId(state.config.presetId ?? 'free')
    setTranslateEngine(state.config.translateEngine)
    setTranslateDraft({ ...DEFAULT_TRANSLATE_API, ...state.config.translateApi })
    setAsrDraft({ ...DEFAULT_ASR_API, ...state.config.asrApi })
    setTtsDraft({ ...DEFAULT_TTS_API, ...state.config.ttsApi })
    setRealtimeDraft({ ...DEFAULT_REALTIME_API, ...state.config.realtimeApi })
  }, [open, state.config])

  useEffect(() => {
    if (open && tab === 'models') {
      setTranslateEngine(state.config.translateEngine)
    }
  }, [open, tab, state.config.translateEngine])

  const isMeetTab = Boolean(activeTab && /^https:\/\/meet\.google\.com\b/i.test(activeTab.url))
  const isMeetReady = isMeetTab || state.meetStatus.isMeetPage
  const currentMode: MeetingInteractionMode =
    state.config.interactionMode ?? (state.config.autoSpeakAfterTranslate ? 'ai-speak' : 'prompt')
  const outgoingMicMode: MeetingOutgoingMicMode = state.config.outgoingMicMode ?? 'ai-only'
  const incomingAudioMode: MeetingIncomingAudioMode = state.config.incomingAudioMode ?? 'original'

  const activeDedicatedLabel =
    state.config.translateEngine === 'free'
      ? '免费引擎（零 Key）'
      : `专属 API · ${state.config.translateApi?.model || '未设置模型'}`

  const updateConfig = async (patch: Partial<MeetingCopilotConfig>): Promise<void> => {
    try {
      await window.browserApi.updateMeetingCopilotConfig(patch)
    } catch (err) {
      onToast(formatIpcError(err))
    }
  }

  const buildModelConfigPatch = (): Partial<MeetingCopilotConfig> => ({
    presetId,
    translateEngine,
    translateApi: {
      ...translateDraft,
      baseUrl: translateDraft.baseUrl.trim(),
      model: translateDraft.model.trim(),
      apiKey: translateDraft.apiKey?.trim() || undefined,
    },
    asrApi: {
      ...asrDraft,
      baseUrl: asrDraft.baseUrl.trim(),
      model: asrDraft.model.trim(),
      apiKey: asrDraft.apiKey?.trim() || undefined,
    },
    ttsApi: {
      ...ttsDraft,
      baseUrl: ttsDraft.baseUrl.trim(),
      model: ttsDraft.model.trim(),
      voice: ttsDraft.voice.trim() || 'nova',
      apiKey: ttsDraft.apiKey?.trim() || undefined,
    },
    realtimeApi: {
      ...realtimeDraft,
      endpoint: realtimeDraft.endpoint.trim(),
      model: realtimeDraft.model.trim(),
      voice: realtimeDraft.voice.trim() || 'Puck',
      apiKey: realtimeDraft.apiKey?.trim() || undefined,
    },
  })

  const handleSaveModels = async (): Promise<boolean> => {
    if (savingModels) return false
    setSavingModels(true)
    try {
      await window.browserApi.updateMeetingCopilotConfig(buildModelConfigPatch())
      onToast('同传专属模型配置已加密保存')
      return true
    } catch (err) {
      onToast(formatIpcError(err))
      return false
    } finally {
      setSavingModels(false)
    }
  }

  const handleTestTranslate = async (): Promise<void> => {
    if (testingConn) return
    setTestingConn(true)
    setTestResult(null)
    try {
      const saved = await handleSaveModels()
      if (!saved) return
      const res = await window.browserApi.testMeetingConnection('translate')
      setTestResult(res)
    } catch (err) {
      setTestResult({
        ok: false,
        stage: 'translate',
        latencyMs: 0,
        message: formatIpcError(err),
      })
    } finally {
      setTestingConn(false)
    }
  }

  const applyPreset = (preset: MeetingModelPreset): void => {
    setPresetId(preset.id)
    setTranslateEngine(preset.translateEngine)
    setTranslateDraft((prev) => ({
      ...preset.translateApi,
      apiKey: prev.protocol === preset.translateApi.protocol ? prev.apiKey : undefined,
    }))
    setAsrDraft((prev) => ({
      ...preset.asrApi,
      apiKey: prev.mode === preset.asrApi.mode ? prev.apiKey : undefined,
    }))
    setTtsDraft((prev) => ({
      ...preset.ttsApi,
      apiKey: prev.mode === preset.ttsApi.mode ? prev.apiKey : undefined,
    }))
    setRealtimeDraft((prev) => {
      const nextRt = preset.realtimeApi ?? { ...DEFAULT_REALTIME_API, provider: 'off' as const }
      return {
        ...nextRt,
        apiKey: prev.provider === nextRt.provider ? prev.apiKey : undefined,
      }
    })
    setTestResult(null)
  }

  const handleToggleMeetingMode = async (): Promise<void> => {
    if (busyStep) return
    setBusyStep('mode')
    try {
      if (state.active) {
        await window.browserApi.stopMeetingCopilot()
        onToast('已结束会议模式')
      } else {
        await window.browserApi.startMeetingCopilot(
          activeWorkspace.id,
          isMeetTab ? activeTab?.id : undefined,
          false,
        )
        onToast('已开启会议模式')
      }
    } catch (err) {
      onToast(formatIpcError(err))
    } finally {
      setBusyStep(null)
    }
  }

  const handleToggleCaptions = async (): Promise<void> => {
    if (busyStep) return
    setBusyStep('captions')
    try {
      if (state.overlayVisible) {
        await window.browserApi.setMeetingOverlayVisible(false)
        onToast('已隐藏双语字幕窗')
      } else {
        if (!state.active) {
          await window.browserApi.startMeetingCopilot(
            activeWorkspace.id,
            isMeetTab ? activeTab?.id : undefined,
            true,
          )
        } else {
          await window.browserApi.setMeetingOverlayVisible(true)
        }
        if (isMeetReady) {
          void window.browserApi.triggerMeetCaptions().catch(() => {})
        }
        onToast('已开启置顶双语字幕')
      }
    } catch (err) {
      onToast(formatIpcError(err))
    } finally {
      setBusyStep(null)
    }
  }

  const handleSelectMode = async (mode: MeetingInteractionMode): Promise<void> => {
    await updateConfig({
      interactionMode: mode,
      autoSpeakAfterTranslate: mode === 'ai-speak',
    })
  }

  const handleGenerateSummary = async (): Promise<void> => {
    if (summaryBusy) return
    setSummaryBusy(true)
    try {
      await window.browserApi.generateMeetingSummary()
      onToast('会议中文纪要已生成')
    } catch (err) {
      onToast(formatIpcError(err))
    } finally {
      setSummaryBusy(false)
    }
  }

  const selectedPreset = MEETING_MODEL_PRESETS.find((p) => p.id === presetId)

  const renderFooter = () => {
    if (tab === 'models') {
      return (
        <div className="wb-meeting-dialog__footer">
          <Button
            variant="outlined"
            disabled={testingConn || savingModels}
            onClick={() => void handleTestTranslate()}
          >
            <FlaskConical size={14} />
            {testingConn ? '测试连接中…' : '测试翻译连接'}
          </Button>
          <div className="wb-meeting-dialog__footer-right">
            <Button
              variant="tonal"
              disabled={savingModels}
              onClick={() => void handleSaveModels()}
            >
              {savingModels ? '保存中…' : '保存配置'}
            </Button>
            <Button
              variant="filled"
              disabled={savingModels}
              onClick={async () => {
                const ok = await handleSaveModels()
                if (ok) onClose()
              }}
            >
              保存并完成
            </Button>
          </div>
        </div>
      )
    }

    return (
      <div className="wb-meeting-dialog__footer">
        <Button variant="outlined" onClick={() => setTab('models')}>
          <Sliders size={14} />
          专属模型配置
        </Button>
        <Button variant="filled" onClick={onClose}>
          完成
        </Button>
      </div>
    )
  }

  return (
    <Dialog
      open={open}
      title="会议同传 (Beta)"
      onClose={onClose}
      backdropClassName="wb-meeting-dialog-backdrop"
      footer={renderFooter()}
    >
      <div className="wb-meeting-dialog">
        <div className="wb-segmented wb-segmented--three" role="tablist" aria-label="会议同传视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'control'}
            className={`wb-segmented__item${tab === 'control' ? ' wb-segmented__item--active' : ''}`}
            onClick={() => setTab('control')}
          >
            <Power size={14} />
            会议流程
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'models'}
            className={`wb-segmented__item${tab === 'models' ? ' wb-segmented__item--active' : ''}`}
            onClick={() => setTab('models')}
          >
            <Sliders size={14} />
            专属模型
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'transcript'}
            className={`wb-segmented__item${
              tab === 'transcript' ? ' wb-segmented__item--active' : ''
            }`}
            onClick={() => setTab('transcript')}
          >
            <FileText size={14} />
            记录 ({state.transcript.length})
          </button>
        </div>

        {tab === 'control' ? (
          <div className="wb-meeting-dialog__body">
            {/* Step 1: Meeting Mode */}
            <div className={`wb-meeting-step-card${state.active ? ' is-done' : ''}`}>
              <div className="wb-meeting-step-card__main">
                <span className={`wb-meeting-step-badge${state.active ? ' is-done' : ''}`}>
                  {state.active ? <Check size={13} /> : '1'}
                </span>
                <div className="wb-meeting-step-card__text">
                  <div className="wb-meeting-step-card__title">会议模式</div>
                  <div className="wb-meeting-step-card__desc">
                    {state.active
                      ? isMeetReady
                        ? '已连接 Google Meet'
                        : '已开启 · 请打开 Google Meet 标签'
                      : isMeetReady
                        ? '已检测到 Google Meet 页面'
                        : '未检测到 Google Meet 页面'}
                  </div>
                </div>
              </div>
              <Button
                variant={state.active ? 'tonal' : 'filled'}
                disabled={busyStep !== null}
                onClick={() => void handleToggleMeetingMode()}
              >
                {busyStep === 'mode' ? '处理中…' : state.active ? '结束会议' : '开启会议模式'}
              </Button>
            </div>

            {/* Step 2: Bilingual Captions */}
            <div className={`wb-meeting-step-card${state.overlayVisible ? ' is-done' : ''}`}>
              <div className="wb-meeting-step-card__main">
                <span
                  className={`wb-meeting-step-badge${state.overlayVisible ? ' is-done' : ''}`}
                >
                  {state.overlayVisible ? <Check size={13} /> : '2'}
                </span>
                <div className="wb-meeting-step-card__text">
                  <div className="wb-meeting-step-card__title">开启字幕</div>
                  <div className="wb-meeting-step-card__desc">
                    {state.overlayVisible
                      ? '置顶双语字幕窗显示中'
                      : '对方英文实时译成中文置顶显示'}
                  </div>
                </div>
              </div>
              <Button
                variant={state.overlayVisible ? 'tonal' : 'filled'}
                disabled={busyStep !== null}
                onClick={() => void handleToggleCaptions()}
              >
                <Captions size={14} />
                {busyStep === 'captions'
                  ? '处理中…'
                  : state.overlayVisible
                    ? '关闭字幕'
                    : '开启字幕'}
              </Button>
            </div>

            {/* Step 3: Interaction Mode */}
            <div className="wb-meeting-step-card wb-meeting-step-card--stack">
              <div className="wb-meeting-step-card__main">
                <span className="wb-meeting-step-badge">3</span>
                <div className="wb-meeting-step-card__text">
                  <div className="wb-meeting-step-card__title">选择处理方式</div>
                  <div className="wb-meeting-step-card__desc">按需切换听会、提词或 AI 代说</div>
                </div>
              </div>

              <div className="wb-meeting-mode-grid" role="radiogroup" aria-label="选择处理方式">
                {INTERACTION_MODES.map(({ id, title, desc, Icon }) => {
                  const selected = currentMode === id
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`wb-meeting-mode-card${selected ? ' is-selected' : ''}`}
                      onClick={() => void handleSelectMode(id)}
                    >
                      <div className="wb-meeting-mode-card__head">
                        <Icon size={15} />
                        <span>{title}</span>
                      </div>
                      <div className="wb-meeting-mode-card__desc">{desc}</div>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Collapsed Runtime Preferences Drawer */}
            <div className="wb-meeting-advanced">
              <button
                type="button"
                className="wb-meeting-advanced__trigger"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((prev) => !prev)}
              >
                <span>更多设置</span>
                <span className="wb-meeting-advanced__summary">
                  {outgoingMicMode === 'ai-only'
                    ? '纯AI麦'
                    : outgoingMicMode === 'mix'
                      ? '原声混音'
                      : '播报静音'}{' '}
                  ·{' '}
                  {incomingAudioMode === 'original'
                    ? '听原声'
                    : incomingAudioMode === 'ducked-zh'
                      ? '听中文·压原声'
                      : '纯听中文'}
                  {advancedOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </span>
              </button>

              {advancedOpen ? (
                <div className="wb-meeting-advanced__panel">
                  <div className="wb-meeting-advanced__group">
                    <div className="wb-meeting-advanced__row">
                      <span className="wb-meeting-advanced__label">我方发给对方</span>
                      <div className="wb-segmented wb-segmented--three wb-meeting-advanced__seg">
                        <button
                          type="button"
                          className={`wb-segmented__item${
                            outgoingMicMode === 'ai-only' ? ' wb-segmented__item--active' : ''
                          }`}
                          onClick={() =>
                            void updateConfig({ outgoingMicMode: 'ai-only', autoMuteMicDuringTts: true })
                          }
                        >
                          纯 AI 英文
                        </button>
                        <button
                          type="button"
                          className={`wb-segmented__item${
                            outgoingMicMode === 'ptt-mute' ? ' wb-segmented__item--active' : ''
                          }`}
                          onClick={() =>
                            void updateConfig({ outgoingMicMode: 'ptt-mute', autoMuteMicDuringTts: true })
                          }
                        >
                          播报静音
                        </button>
                        <button
                          type="button"
                          className={`wb-segmented__item${
                            outgoingMicMode === 'mix' ? ' wb-segmented__item--active' : ''
                          }`}
                          onClick={() =>
                            void updateConfig({ outgoingMicMode: 'mix', autoMuteMicDuringTts: false })
                          }
                        >
                          原声混音
                        </button>
                      </div>
                    </div>
                    <div className="wb-meeting-advanced__hint">
                      纯 AI 英文全程屏蔽真麦，零中文与杂音泄露；原声混音可按比例保留个人真声。
                    </div>
                    {outgoingMicMode === 'mix' ? (
                      <label className="wb-meeting-range-row">
                        <span>我方原声比例</span>
                        <input
                          type="range"
                          className="wb-meeting-range"
                          min={0}
                          max={100}
                          step={5}
                          value={Math.round((state.config.outgoingRealMicVolume ?? 0.15) * 100)}
                          onChange={(e) =>
                            void updateConfig({ outgoingRealMicVolume: Number(e.target.value) / 100 })
                          }
                        />
                        <span>{Math.round((state.config.outgoingRealMicVolume ?? 0.15) * 100)}%</span>
                      </label>
                    ) : null}
                    <label className="wb-meeting-range-row">
                      <span>AI 英文音量</span>
                      <input
                        type="range"
                        className="wb-meeting-range"
                        min={50}
                        max={100}
                        step={5}
                        value={Math.round((state.config.outgoingAiVolume ?? 1) * 100)}
                        onChange={(e) =>
                          void updateConfig({ outgoingAiVolume: Number(e.target.value) / 100 })
                        }
                      />
                      <span>{Math.round((state.config.outgoingAiVolume ?? 1) * 100)}%</span>
                    </label>
                  </div>

                  <div className="wb-meeting-advanced__group">
                    <div className="wb-meeting-advanced__row">
                      <span className="wb-meeting-advanced__label">听对方英文</span>
                      <div className="wb-segmented wb-segmented--three wb-meeting-advanced__seg">
                        <button
                          type="button"
                          className={`wb-segmented__item${
                            incomingAudioMode === 'original' ? ' wb-segmented__item--active' : ''
                          }`}
                          onClick={() => void updateConfig({ incomingAudioMode: 'original' })}
                        >
                          听原声
                        </button>
                        <button
                          type="button"
                          className={`wb-segmented__item${
                            incomingAudioMode === 'ducked-zh' ? ' wb-segmented__item--active' : ''
                          }`}
                          onClick={() => void updateConfig({ incomingAudioMode: 'ducked-zh' })}
                        >
                          听中文+压原声
                        </button>
                        <button
                          type="button"
                          className={`wb-segmented__item${
                            incomingAudioMode === 'zh-only' ? ' wb-segmented__item--active' : ''
                          }`}
                          onClick={() => void updateConfig({ incomingAudioMode: 'zh-only' })}
                        >
                          纯听中文
                        </button>
                      </div>
                    </div>
                    {incomingAudioMode === 'ducked-zh' ? (
                      <label className="wb-meeting-range-row">
                        <span>对方英文原声音量</span>
                        <input
                          type="range"
                          className="wb-meeting-range"
                          min={0}
                          max={100}
                          step={5}
                          value={Math.round((state.config.incomingOriginalVolume ?? 0.2) * 100)}
                          onChange={(e) =>
                            void updateConfig({
                              incomingOriginalVolume: Number(e.target.value) / 100,
                            })
                          }
                        />
                        <span>{Math.round((state.config.incomingOriginalVolume ?? 0.2) * 100)}%</span>
                      </label>
                    ) : null}
                  </div>

                  <div className="wb-meeting-advanced__row">
                    <span className="wb-meeting-advanced__label">共享屏幕时隐藏置顶字幕窗</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={state.config.hideOverlayFromScreenShare !== false}
                      className={`wb-switch-btn${
                        state.config.hideOverlayFromScreenShare !== false ? ' wb-switch-btn--on' : ''
                      }`}
                      onClick={() =>
                        void updateConfig({
                          hideOverlayFromScreenShare:
                            state.config.hideOverlayFromScreenShare === false,
                        })
                      }
                    />
                  </div>

                  <div className="wb-meeting-advanced__row">
                    <span className="wb-meeting-advanced__label">当前翻译引擎</span>
                    <div className="wb-segmented wb-segmented--two wb-meeting-advanced__seg">
                      <button
                        type="button"
                        className={`wb-segmented__item${
                          state.config.translateEngine === 'free'
                            ? ' wb-segmented__item--active'
                            : ''
                        }`}
                        onClick={() => void updateConfig({ translateEngine: 'free' })}
                      >
                        免费模式
                      </button>
                      <button
                        type="button"
                        className={`wb-segmented__item${
                          state.config.translateEngine === 'ai-provider'
                            ? ' wb-segmented__item--active'
                            : ''
                        }`}
                        onClick={() => void updateConfig({ translateEngine: 'ai-provider' })}
                      >
                        专属 API
                      </button>
                    </div>
                  </div>

                  <div className="wb-meeting-advanced__row">
                    <span className="wb-meeting-advanced__label">专属同传模型</span>
                    <div className="wb-meeting-advanced__controls">
                      <span className="wb-meeting-flow-status" title={activeDedicatedLabel}>
                        {activeDedicatedLabel}
                      </span>
                      <Button variant="tonal" onClick={() => setTab('models')}>
                        去配置
                      </Button>
                    </div>
                  </div>

                  <div className="wb-meeting-advanced__row">
                    <span className="wb-meeting-advanced__label">表达语气</span>
                    <select
                      className="wb-market-select"
                      value={state.config.tone}
                      onChange={(e) => void updateConfig({ tone: e.target.value as MeetingTone })}
                    >
                      <option value="business">商务专业</option>
                      <option value="technical">技术沟通</option>
                      <option value="casual">轻松口语</option>
                    </select>
                  </div>

                  <div className="wb-meeting-advanced__row">
                    <span className="wb-meeting-advanced__label">免费口音与语速</span>
                    <div className="wb-meeting-advanced__controls">
                      <select
                        className="wb-market-select"
                        value={state.config.ttsVoice}
                        onChange={(e) => void updateConfig({ ttsVoice: e.target.value })}
                      >
                        <option value="en-US">美式英语</option>
                        <option value="en-GB">英式英语</option>
                        <option value="en-AU">澳式英语</option>
                      </select>
                      <select
                        className="wb-market-select"
                        value={String(state.config.ttsRate)}
                        onChange={(e) => void updateConfig({ ttsRate: Number(e.target.value) })}
                      >
                        <option value="0.85">0.85x</option>
                        <option value="1">1.0x</option>
                        <option value="1.15">1.15x</option>
                      </select>
                    </div>
                  </div>

                  <div className="wb-meeting-advanced__row">
                    <span className="wb-meeting-advanced__label">AI 播报时静音原麦</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={state.config.autoMuteMicDuringTts}
                      className={`wb-switch-btn${
                        state.config.autoMuteMicDuringTts ? ' wb-switch-btn--on' : ''
                      }`}
                      onClick={() =>
                        void updateConfig({
                          autoMuteMicDuringTts: !state.config.autoMuteMicDuringTts,
                        })
                      }
                    />
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        ) : tab === 'models' ? (
          <div className="wb-meeting-models">
            <div className="wb-meeting-models__intro">
              同传链路独立于浏览器「AI 中心」配置，密钥仅加密保存在本地同传配置中。
            </div>

            <div className="wb-meeting-presets">
              <div className="wb-meeting-presets__title">推荐方案一键预设</div>
              <div className="wb-meeting-presets__list">
                {MEETING_MODEL_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`wb-meeting-preset-chip${
                      preset.isRealtime ? ' wb-meeting-preset-chip--realtime' : ''
                    }${presetId === preset.id ? ' is-active' : ''}`}
                    onClick={() => applyPreset(preset)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {selectedPreset ? (
                <div className="wb-meeting-presets__hint">{selectedPreset.hint}</div>
              ) : null}
            </div>

            {/* Stage 0: Ultra-Low Latency Bidirectional WebSocket Streaming */}
            <section className="wb-meeting-model-card wb-meeting-model-card--realtime">
              <div className="wb-meeting-model-card__head">
                <div className="wb-meeting-model-card__title">
                  <Zap size={14} />
                  <span>0. 极速 WebSocket 双向流式同传（&lt;1 秒直出）</span>
                </div>
                <select
                  className="wb-market-select"
                  aria-label="极速流式同传协议"
                  value={realtimeDraft.provider}
                  onChange={(e) => {
                    const provider = e.target.value as MeetingRealtimeProvider
                    if (provider === 'gemini-live') {
                      setRealtimeDraft((prev) => ({
                        ...prev,
                        provider,
                        endpoint:
                          'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
                        model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
                        voice: 'Puck',
                      }))
                    } else if (provider === 'zhipu-realtime') {
                      setRealtimeDraft((prev) => ({
                        ...prev,
                        provider,
                        endpoint: 'wss://open.bigmodel.cn/api/paas/v4/realtime',
                        model: 'glm-realtime',
                        voice: 'tongtong',
                      }))
                    } else if (provider === 'openai-realtime') {
                      setRealtimeDraft((prev) => ({
                        ...prev,
                        provider,
                        endpoint: 'wss://api.openai.com/v1/realtime',
                        model: 'gpt-realtime-mini',
                        voice: 'alloy',
                      }))
                    } else {
                      setRealtimeDraft((prev) => ({ ...prev, provider: 'off' }))
                    }
                  }}
                >
                  <option value="off">关闭（使用常规分段 HTTP 模式）</option>
                  <option value="gemini-live">Gemini Live 双向音频流（推荐）</option>
                  <option value="zhipu-realtime">智谱 GLM-Realtime（国内直连）</option>
                  <option value="openai-realtime">OpenAI Realtime（兼容千问 Omni）</option>
                </select>
              </div>

              {realtimeDraft.provider === 'off' ? (
                <div className="wb-meeting-model-card__hint">
                  开启后在悬浮窗点击「极速同传」即可走原生 WebSocket 音频直通，跳过切片/排队延迟。
                </div>
              ) : (
                <div className="wb-meeting-field-grid">
                  <label className="wb-meeting-field wb-meeting-field--full">
                    <span>WebSocket 接入地址（wss://）</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={realtimeDraft.endpoint}
                      placeholder="wss://..."
                      onChange={(e) =>
                        setRealtimeDraft((prev) => ({ ...prev, endpoint: e.target.value }))
                      }
                    />
                  </label>
                  <label className="wb-meeting-field">
                    <span>实时语音模型</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={realtimeDraft.model}
                      placeholder="models/gemini-2.5-flash-native-audio-preview-12-2025"
                      onChange={(e) =>
                        setRealtimeDraft((prev) => ({ ...prev, model: e.target.value }))
                      }
                    />
                  </label>
                  <label className="wb-meeting-field">
                    <span>输出音色</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={realtimeDraft.voice}
                      placeholder={
                        realtimeDraft.provider === 'gemini-live'
                          ? 'Puck / Kore / Aoede'
                          : realtimeDraft.provider === 'zhipu-realtime'
                            ? 'tongtong'
                            : 'alloy / nova'
                      }
                      onChange={(e) =>
                        setRealtimeDraft((prev) => ({ ...prev, voice: e.target.value }))
                      }
                    />
                  </label>
                  <label className="wb-meeting-field wb-meeting-field--full">
                    <span>
                      {realtimeDraft.provider === 'gemini-live'
                        ? 'Realtime API Key（若下方已填 Gemini 翻译 Key 可留空复用）'
                        : 'Realtime API Key'}
                    </span>
                    <div className="wb-meeting-key-input">
                      <input
                        type={showKeys.realtime ? 'text' : 'password'}
                        className="wb-input"
                        value={realtimeDraft.apiKey ?? ''}
                        placeholder="输入流式语音同传专属 API Key（加密存储）"
                        onChange={(e) =>
                          setRealtimeDraft((prev) => ({ ...prev, apiKey: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="wb-meeting-key-input__eye"
                        aria-label={showKeys.realtime ? '隐藏 Key' : '显示 Key'}
                        onClick={() =>
                          setShowKeys((prev) => ({ ...prev, realtime: !prev.realtime }))
                        }
                      >
                        {showKeys.realtime ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>
                </div>
              )}
            </section>

            {/* Stage 1: Real-time Translation */}
            <section className="wb-meeting-model-card">
              <div className="wb-meeting-model-card__head">
                <div className="wb-meeting-model-card__title">
                  <Sparkles size={14} />
                  <span>1. 实时翻译（英↔中）</span>
                </div>
                <div className="wb-segmented wb-segmented--two wb-meeting-model-card__seg">
                  <button
                    type="button"
                    className={`wb-segmented__item${
                      translateEngine === 'free' ? ' wb-segmented__item--active' : ''
                    }`}
                    onClick={() => setTranslateEngine('free')}
                  >
                    免费引擎
                  </button>
                  <button
                    type="button"
                    className={`wb-segmented__item${
                      translateEngine === 'ai-provider' ? ' wb-segmented__item--active' : ''
                    }`}
                    onClick={() => setTranslateEngine('ai-provider')}
                  >
                    专属 API
                  </button>
                </div>
              </div>

              {translateEngine === 'ai-provider' ? (
                <div className="wb-meeting-field-grid">
                  <label className="wb-meeting-field">
                    <span>协议类型</span>
                    <select
                      className="wb-market-select"
                      value={translateDraft.protocol}
                      onChange={(e) => {
                        const proto = e.target.value as MeetingApiProtocol
                        setTranslateDraft((prev) => ({
                          ...prev,
                          protocol: proto,
                          baseUrl:
                            proto === 'gemini'
                              ? 'https://generativelanguage.googleapis.com/v1beta'
                              : prev.baseUrl.includes('googleapis.com')
                                ? 'https://api.openai.com/v1'
                                : prev.baseUrl,
                          model:
                            proto === 'gemini'
                              ? 'gemini-2.5-flash'
                              : prev.model.includes('gemini')
                                ? 'gpt-4o-mini'
                                : prev.model,
                        }))
                      }}
                    >
                      <option value="gemini">Gemini 原生接口</option>
                      <option value="openai-compatible">OpenAI 兼容接口（豆包/DeepSeek/智谱/Ollama）</option>
                    </select>
                  </label>

                  <label className="wb-meeting-field">
                    <span>低延迟模型名</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={translateDraft.model}
                      placeholder="例如 gemini-2.5-flash / deepseek-chat"
                      onChange={(e) =>
                        setTranslateDraft((prev) => ({ ...prev, model: e.target.value }))
                      }
                    />
                  </label>

                  <label className="wb-meeting-field wb-meeting-field--full">
                    <span>Base URL</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={translateDraft.baseUrl}
                      placeholder="https://api.openai.com/v1"
                      onChange={(e) =>
                        setTranslateDraft((prev) => ({ ...prev, baseUrl: e.target.value }))
                      }
                    />
                  </label>

                  <label className="wb-meeting-field wb-meeting-field--full">
                    <span>API Key（本地 Ollama 可留空）</span>
                    <div className="wb-meeting-key-input">
                      <input
                        type={showKeys.translate ? 'text' : 'password'}
                        className="wb-input"
                        value={translateDraft.apiKey ?? ''}
                        placeholder="输入仅用于会议同传翻译的 API Key"
                        onChange={(e) =>
                          setTranslateDraft((prev) => ({ ...prev, apiKey: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="wb-meeting-key-input__eye"
                        aria-label={showKeys.translate ? '隐藏 Key' : '显示 Key'}
                        onClick={() =>
                          setShowKeys((prev) => ({ ...prev, translate: !prev.translate }))
                        }
                      >
                        {showKeys.translate ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>
                </div>
              ) : (
                <div className="wb-meeting-model-card__hint">
                  当前使用免费翻译通道，无需 Key；切换至「专属 API」可启用上下文润色与多候选表达。
                </div>
              )}
            </section>

            {/* Stage 2: Speech Recognition (ASR) */}
            <section className="wb-meeting-model-card">
              <div className="wb-meeting-model-card__head">
                <div className="wb-meeting-model-card__title">
                  <Mic size={14} />
                  <span>2. 语音识别 ASR（按住说中文）</span>
                </div>
                <select
                  className="wb-market-select"
                  aria-label="语音识别方式"
                  value={asrDraft.mode}
                  onChange={(e) => {
                    const mode = e.target.value as MeetingAsrMode
                    setAsrDraft((prev) => ({
                      ...prev,
                      mode,
                      baseUrl:
                        mode === 'gemini-multimodal'
                          ? 'https://generativelanguage.googleapis.com/v1beta'
                          : prev.baseUrl.includes('googleapis.com')
                            ? 'https://api.groq.com/openai/v1'
                            : prev.baseUrl,
                      model:
                        mode === 'gemini-multimodal'
                          ? 'gemini-2.5-flash'
                          : prev.model.includes('gemini')
                            ? 'whisper-large-v3-turbo'
                            : prev.model,
                    }))
                  }}
                >
                  <option value="disabled">关闭（仅打字输入）</option>
                  <option value="gemini-multimodal">Gemini 音频一体（推荐）</option>
                  <option value="openai-whisper">Whisper 兼容接口（Groq/OpenAI/智谱/本地）</option>
                </select>
              </div>

              {asrDraft.mode === 'disabled' ? (
                <div className="wb-meeting-model-card__hint">
                  未启用语音识别；你仍可直接在置顶字幕窗底部输入中文并译成英文播报。
                </div>
              ) : asrDraft.mode === 'gemini-multimodal' ? (
                <div className="wb-meeting-field-grid">
                  <label className="wb-meeting-field">
                    <span>Gemini 模型</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={asrDraft.model}
                      placeholder="gemini-2.5-flash"
                      onChange={(e) =>
                        setAsrDraft((prev) => ({ ...prev, model: e.target.value }))
                      }
                    />
                  </label>
                  <label className="wb-meeting-field">
                    <span>ASR 专属 Key（若上方已填 Gemini 可留空复用）</span>
                    <div className="wb-meeting-key-input">
                      <input
                        type={showKeys.asr ? 'text' : 'password'}
                        className="wb-input"
                        value={asrDraft.apiKey ?? ''}
                        placeholder="留空则自动复用上方 Gemini 翻译 Key"
                        onChange={(e) =>
                          setAsrDraft((prev) => ({ ...prev, apiKey: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="wb-meeting-key-input__eye"
                        aria-label={showKeys.asr ? '隐藏 Key' : '显示 Key'}
                        onClick={() => setShowKeys((prev) => ({ ...prev, asr: !prev.asr }))}
                      >
                        {showKeys.asr ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>
                </div>
              ) : (
                <div className="wb-meeting-field-grid">
                  <label className="wb-meeting-field">
                    <span>Whisper 接口 Base URL</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={asrDraft.baseUrl}
                      placeholder="https://api.groq.com/openai/v1"
                      onChange={(e) =>
                        setAsrDraft((prev) => ({ ...prev, baseUrl: e.target.value }))
                      }
                    />
                  </label>
                  <label className="wb-meeting-field">
                    <span>ASR 模型名</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={asrDraft.model}
                      placeholder="whisper-large-v3-turbo / glm-asr"
                      onChange={(e) =>
                        setAsrDraft((prev) => ({ ...prev, model: e.target.value }))
                      }
                    />
                  </label>
                  <label className="wb-meeting-field wb-meeting-field--full">
                    <span>ASR API Key（本地 faster-whisper 可留空）</span>
                    <div className="wb-meeting-key-input">
                      <input
                        type={showKeys.asr ? 'text' : 'password'}
                        className="wb-input"
                        value={asrDraft.apiKey ?? ''}
                        placeholder="例如 Groq / OpenAI / 智谱 API Key"
                        onChange={(e) =>
                          setAsrDraft((prev) => ({ ...prev, apiKey: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="wb-meeting-key-input__eye"
                        aria-label={showKeys.asr ? '隐藏 Key' : '显示 Key'}
                        onClick={() => setShowKeys((prev) => ({ ...prev, asr: !prev.asr }))}
                      >
                        {showKeys.asr ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>
                </div>
              )}
            </section>

            {/* Stage 3: English Speech Synthesis (TTS) */}
            <section className="wb-meeting-model-card">
              <div className="wb-meeting-model-card__head">
                <div className="wb-meeting-model-card__title">
                  <Volume2 size={14} />
                  <span>3. 英文语音合成 TTS（AI 代说）</span>
                </div>
                <select
                  className="wb-market-select"
                  aria-label="语音合成方式"
                  value={ttsDraft.mode}
                  onChange={(e) => {
                    const mode = e.target.value as MeetingTtsMode
                    setTtsDraft((prev) => ({ ...prev, mode }))
                  }}
                >
                  <option value="free-tts">免费英文语音（免 Key）</option>
                  <option value="openai-tts">OpenAI 兼容 TTS（更自然音色）</option>
                </select>
              </div>

              {ttsDraft.mode === 'free-tts' ? (
                <div className="wb-meeting-model-card__hint">
                  使用内置免费英文合成语音；切到「OpenAI 兼容 TTS」可接入 OpenAI 或本地 Kokoro TTS。
                </div>
              ) : (
                <div className="wb-meeting-field-grid">
                  <label className="wb-meeting-field">
                    <span>TTS Base URL</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={ttsDraft.baseUrl}
                      placeholder="https://api.openai.com/v1"
                      onChange={(e) =>
                        setTtsDraft((prev) => ({ ...prev, baseUrl: e.target.value }))
                      }
                    />
                  </label>
                  <label className="wb-meeting-field">
                    <span>TTS 模型与音色</span>
                    <div className="wb-meeting-advanced__controls">
                      <input
                        type="text"
                        className="wb-input"
                        value={ttsDraft.model}
                        placeholder="gpt-4o-mini-tts"
                        onChange={(e) =>
                          setTtsDraft((prev) => ({ ...prev, model: e.target.value }))
                        }
                      />
                      <select
                        className="wb-market-select"
                        value={ttsDraft.voice}
                        onChange={(e) =>
                          setTtsDraft((prev) => ({ ...prev, voice: e.target.value }))
                        }
                      >
                        <option value="nova">nova（清晰女声）</option>
                        <option value="alloy">alloy（中性平衡）</option>
                        <option value="onyx">onyx（沉稳男声）</option>
                        <option value="echo">echo（温和男声）</option>
                        <option value="shimmer">shimmer（明快女声）</option>
                        <option value="fable">fable（英伦叙述）</option>
                        <option value="af_heart">af_heart（Kokoro 本地女声）</option>
                        {ttsDraft.voice &&
                        !['nova', 'alloy', 'onyx', 'echo', 'shimmer', 'fable', 'af_heart'].includes(
                          ttsDraft.voice,
                        ) ? (
                          <option value={ttsDraft.voice}>{ttsDraft.voice}</option>
                        ) : null}
                      </select>
                    </div>
                  </label>
                  <label className="wb-meeting-field wb-meeting-field--full">
                    <span>TTS API Key（本地 Kokoro 可留空）</span>
                    <div className="wb-meeting-key-input">
                      <input
                        type={showKeys.tts ? 'text' : 'password'}
                        className="wb-input"
                        value={ttsDraft.apiKey ?? ''}
                        placeholder="输入 TTS 服务 API Key"
                        onChange={(e) =>
                          setTtsDraft((prev) => ({ ...prev, apiKey: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="wb-meeting-key-input__eye"
                        aria-label={showKeys.tts ? '隐藏 Key' : '显示 Key'}
                        onClick={() => setShowKeys((prev) => ({ ...prev, tts: !prev.tts }))}
                      >
                        {showKeys.tts ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>
                </div>
              )}
            </section>

            {testResult ? (
              <div className={`wb-meeting-test-banner ${testResult.ok ? 'is-ok' : 'is-err'}`}>
                <div className="wb-meeting-test-banner__head">
                  <strong>{testResult.message}</strong>
                  <span>{testResult.latencyMs} ms</span>
                </div>
                {testResult.sampleOutput ? (
                  <div className="wb-meeting-test-banner__sample">
                    示例译文：{testResult.sampleOutput}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="wb-meeting-dialog__transcript-pane">
            <div className="wb-meeting-dialog__transcript-bar">
              <Button
                variant="tonal"
                disabled={summaryBusy || state.transcript.length === 0}
                onClick={() => void handleGenerateSummary()}
              >
                <Sparkles size={14} />
                {summaryBusy ? '正在整理纪要…' : '生成中文会议纪要'}
              </Button>
              <Button
                variant="text"
                disabled={state.transcript.length === 0}
                onClick={() => void window.browserApi.clearMeetingTranscript()}
              >
                <Trash2 size={14} />
                清空记录
              </Button>
            </div>

            {state.lastSummary ? (
              <div className="wb-meeting-summary-box">
                <div className="wb-meeting-summary-box__head">
                  <strong>中文会议纪要</strong>
                  <Button
                    variant="text"
                    onClick={() => {
                      void navigator.clipboard.writeText(state.lastSummary ?? '')
                      onToast('已复制会议纪要')
                    }}
                  >
                    <Copy size={13} />
                    复制纪要
                  </Button>
                </div>
                <pre className="wb-meeting-summary-box__body">{state.lastSummary}</pre>
              </div>
            ) : null}

            {state.transcript.length === 0 ? (
              <div className="wb-market-empty">
                当前尚无会议双语记录；开启字幕并加入 Google Meet 后会自动记录。
              </div>
            ) : (
              <div className="wb-meeting-transcript-list">
                {state.transcript.map((item) => (
                  <div
                    key={item.id}
                    className={`wb-meeting-transcript-item is-${item.direction}`}
                  >
                    <div className="wb-meeting-transcript-item__meta">
                      <strong>{item.speaker}</strong>
                      <span>
                        {new Date(item.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}
                      </span>
                    </div>
                    <div className="wb-meeting-transcript-item__src">{item.sourceText}</div>
                    <div className="wb-meeting-transcript-item__dst">{item.translatedText}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}
