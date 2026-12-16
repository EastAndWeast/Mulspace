import { useEffect, useState } from 'react'
import {
  Bot,
  Captions,
  CheckCircle2,
  Copy,
  FileText,
  Headphones,
  Mic,
  Power,
  Sparkles,
  Trash2,
} from 'lucide-react'
import type {
  LLMProviderConfig,
  MeetingCopilotConfig,
  MeetingCopilotState,
  MeetingTone,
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
  providers: LLMProviderConfig[]
  onClose: () => void
  onOpenAiHub: () => void
  onToast: (message: string) => void
}

export function MeetingCopilotDialog({
  open,
  state,
  activeWorkspace,
  activeTab,
  providers,
  onClose,
  onOpenAiHub,
  onToast,
}: MeetingCopilotDialogProps) {
  const [tab, setTab] = useState<'control' | 'transcript'>('control')
  const [busy, setBusy] = useState(false)
  const [summaryBusy, setSummaryBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setBusy(false)
    setSummaryBusy(false)
  }, [open])

  const configuredProviders = providers.filter(
    (p) => p.enabled && (Boolean(p.apiKey?.trim()) || p.kind === 'ollama'),
  )
  const hasGeminiAudioProvider = configuredProviders.some(
    (p) => p.kind === 'gemini' && Boolean(p.apiKey?.trim()),
  )
  const isMeetTab = Boolean(activeTab && /^https:\/\/meet\.google\.com\b/i.test(activeTab.url))

  const updateConfig = async (patch: Partial<MeetingCopilotConfig>): Promise<void> => {
    try {
      await window.browserApi.updateMeetingCopilotConfig(patch)
    } catch (err) {
      onToast(formatIpcError(err))
    }
  }

  const handleToggleCopilot = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      if (state.active && state.overlayVisible) {
        await window.browserApi.stopMeetingCopilot()
        onToast('已关闭会议同传助手')
      } else {
        await window.browserApi.startMeetingCopilot(activeWorkspace.id, activeTab?.id)
        onToast('已开启置顶双语字幕窗')
        onClose()
      }
    } catch (err) {
      onToast(formatIpcError(err))
    } finally {
      setBusy(false)
    }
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

  return (
    <Dialog
      open={open}
      title="Google Meet 实时同传助手 (Beta)"
      onClose={onClose}
      backdropClassName="wb-meeting-dialog-backdrop"
      footer={
        <div className="wb-market-footer">
          <Button
            variant="outlined"
            onClick={() => {
              onClose()
              onOpenAiHub()
            }}
          >
            <Bot size={14} />
            配置 AI Key（Gemini / 火山 / DeepSeek / 智谱）
          </Button>
          <Button variant="filled" onClick={onClose}>
            关闭
          </Button>
        </div>
      }
    >
      <div className="wb-meeting-dialog">
        <div className="wb-segmented wb-segmented--two">
          <button
            type="button"
            className={`wb-segmented__item${tab === 'control' ? ' wb-segmented__item--active' : ''}`}
            onClick={() => setTab('control')}
          >
            <Headphones size={14} />
            <span>同传控制台</span>
          </button>
          <button
            type="button"
            className={`wb-segmented__item${tab === 'transcript' ? ' wb-segmented__item--active' : ''}`}
            onClick={() => setTab('transcript')}
          >
            <FileText size={14} />
            <span>双语记录与纪要 ({state.transcript.length})</span>
          </button>
        </div>

        {tab === 'control' ? (
          <div className="wb-meeting-dialog__body">
            <div className="wb-meeting-hero">
              <div className="wb-meeting-hero__info">
                <div className="wb-meeting-hero__title">
                  {state.active ? '同传助手运行中' : '准备就绪：对方说英文 · 你讲/打中文'}
                </div>
                <div className="wb-meeting-hero__checks">
                  <span className={`wb-meeting-check${isMeetTab || state.meetStatus.isMeetPage ? ' is-ok' : ''}`}>
                    <CheckCircle2 size={13} />
                    {isMeetTab || state.meetStatus.isMeetPage
                      ? '已识别 Google Meet 页面'
                      : '打开 meet.google.com 后自动绑定'}
                  </span>
                  <span className={`wb-meeting-check${state.meetStatus.micStreamReady ? ' is-ok' : ''}`}>
                    <Mic size={13} />
                    {state.meetStatus.micStreamReady
                      ? '页内免驱动虚拟麦已接管'
                      : '加入通话授权麦克风后生效'}
                  </span>
                  <span className={`wb-meeting-check${state.meetStatus.captionsDetected ? ' is-ok' : ''}`}>
                    <Captions size={13} />
                    {state.meetStatus.captionsDetected
                      ? 'Meet 英文字幕捕捉中'
                      : '开启 Meet 字幕 (CC) 即免费英译中'}
                  </span>
                </div>
              </div>

              <div className="wb-meeting-hero__actions">
                <Button
                  variant={state.active && state.overlayVisible ? 'danger' : 'filled'}
                  disabled={busy}
                  onClick={() => void handleToggleCopilot()}
                >
                  <Power size={14} />
                  {state.active && state.overlayVisible ? '停止同传' : '开启置顶双语字幕窗'}
                </Button>
                {state.active && !state.overlayVisible ? (
                  <Button
                    variant="tonal"
                    onClick={() => {
                      void window.browserApi.setMeetingOverlayVisible(true)
                      onClose()
                    }}
                  >
                    显示浮窗
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="wb-setting-list">
              <div className="wb-setting-row">
                <div className="wb-setting-row__main">
                  <span className="wb-setting-row__title">翻译引擎模式</span>
                  <span className="wb-setting-row__sub">
                    免费模式零配置可用；AI 模式会结合会议上下文润色语气并输出多种地道英文表达。
                  </span>
                </div>
                <div className="wb-segmented wb-segmented--two">
                  <button
                    type="button"
                    className={`wb-segmented__item${
                      state.config.translateEngine === 'free' ? ' wb-segmented__item--active' : ''
                    }`}
                    onClick={() => void updateConfig({ translateEngine: 'free' })}
                  >
                    免费零 Key 模式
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
                    <Sparkles size={13} />
                    AI 上下文润色
                  </button>
                </div>
              </div>

              {state.config.translateEngine === 'ai-provider' ? (
                <div className="wb-setting-row">
                  <div className="wb-setting-row__main">
                    <span className="wb-setting-row__title">指定 AI 模型（翻译 & 语音识别）</span>
                    <span className="wb-setting-row__sub">
                      {configuredProviders.length > 0
                        ? hasGeminiAudioProvider
                          ? '已检测到 Gemini：按住讲中文可一步语音识别并润色翻译。'
                          : '已配置文本大模型：若需“按住讲中文”语音识别，建议同时在 AI 中心配置 Gemini 或语音 Key。'
                        : '暂无已配置 Key 的模型，将自动兜底为免费翻译；点击左下角可随时添加。'}
                    </span>
                  </div>
                  <select
                    className="wb-market-select"
                    value={state.config.providerId ?? ''}
                    onChange={(e) =>
                      void updateConfig({
                        providerId: e.target.value || undefined,
                      })
                    }
                  >
                    <option value="">自动（使用 AI 中心当前默认）</option>
                    {configuredProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.model})
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div className="wb-setting-row">
                <div className="wb-setting-row__main">
                  <span className="wb-setting-row__title">英文表达语气</span>
                  <span className="wb-setting-row__sub">影响中译英时的用词专业度与礼貌度</span>
                </div>
                <select
                  className="wb-market-select"
                  value={state.config.tone}
                  onChange={(e) =>
                    void updateConfig({ tone: e.target.value as MeetingTone })
                  }
                >
                  <option value="business">商务专业</option>
                  <option value="technical">技术讨论</option>
                  <option value="casual">日常口语</option>
                </select>
              </div>

              <div className="wb-setting-row">
                <div className="wb-setting-row__main">
                  <span className="wb-setting-row__title">英文语音口音与语速</span>
                  <span className="wb-setting-row__sub">免费英文语音开箱可用，无需额外费用</span>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <select
                    className="wb-market-select"
                    value={state.config.ttsVoice}
                    onChange={(e) => void updateConfig({ ttsVoice: e.target.value })}
                  >
                    <option value="en-US">美式英语 (US)</option>
                    <option value="en-GB">英式英语 (UK)</option>
                  </select>
                  <select
                    className="wb-market-select"
                    value={String(state.config.ttsRate)}
                    onChange={(e) => void updateConfig({ ttsRate: Number(e.target.value) })}
                  >
                    <option value="0.9">0.9x 稍慢清晰</option>
                    <option value="1">1.0x 标准语速</option>
                    <option value="1.15">1.15x 稍快</option>
                  </select>
                </div>
              </div>

              <div className="wb-setting-row">
                <div className="wb-setting-row__main">
                  <span className="wb-setting-row__title">AI 播报英文时自动静音我的真麦克风</span>
                  <span className="wb-setting-row__sub">
                    防止你的环境杂音、中文原声与回声同时传给对方（强烈建议保持开启）
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={state.config.autoMuteMicDuringTts}
                  className={`wb-switch-btn${
                    state.config.autoMuteMicDuringTts ? ' wb-switch-btn--on' : ''
                  }`}
                  onClick={() =>
                    void updateConfig({ autoMuteMicDuringTts: !state.config.autoMuteMicDuringTts })
                  }
                />
              </div>

              <div className="wb-setting-row">
                <div className="wb-setting-row__main">
                  <span className="wb-setting-row__title">「按住说中文」松手后自动 AI 语音播报进 Meet</span>
                  <span className="wb-setting-row__sub">
                    关闭后松手仅生成英文提词，确认无误再手动点“AI 说进 Meet”
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={state.config.autoSpeakAfterTranslate}
                  className={`wb-switch-btn${
                    state.config.autoSpeakAfterTranslate ? ' wb-switch-btn--on' : ''
                  }`}
                  onClick={() =>
                    void updateConfig({
                      autoSpeakAfterTranslate: !state.config.autoSpeakAfterTranslate,
                    })
                  }
                />
              </div>
            </div>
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
                当前尚无会议双语记录；开启同传并加入 Google Meet 后会自动记录双方发言与翻译。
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
