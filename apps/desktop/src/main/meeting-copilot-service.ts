import { LLMClient } from '@wb/ai-runtime'
import type {
  IEventBus,
  KernelEventMap,
  LLMProviderConfig,
  MeetingCopilotConfig,
  MeetingCopilotState,
  MeetingSpeakOptions,
  MeetingSpeakResult,
  MeetingTone,
  MeetingTranscriptEntry,
  MeetingTtsPreviewResult,
  MeetingVirtualMicStatus,
  TabId,
  TabMeetingCaptionPayload,
  TabMeetingCommand,
  TabMeetingStatusPayload,
  WorkspaceId,
} from '@wb/contracts'
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  synthesizeEnglishFreeTts,
  synthesizeOpenAiTts,
  transcribeAndTranslateWithGemini,
  transcribeWithOpenAiCompatible,
  translateWithLlm,
  type MeetingFetchLike,
} from './meeting-tts.js'
import { translateSingleText } from './translate-service.js'

const MAX_TRANSCRIPT_ENTRIES = 300
const MAX_TRANSLATION_CACHE = 120

export const DEFAULT_MEETING_COPILOT_CONFIG: MeetingCopilotConfig = {
  translateEngine: 'free',
  asrEngine: 'auto',
  ttsEngine: 'free-tts',
  ttsVoice: 'en-US',
  ttsRate: 1.0,
  tone: 'business',
  autoMuteMicDuringTts: true,
  autoSpeakAfterTranslate: true,
  autoEnableMeetCaptions: true,
  overlayOpacity: 0.92,
  captionFontSize: 'md',
}

export interface MeetingCopilotDeps {
  configFilePath: string
  events?: IEventBus<KernelEventMap>
  getProviders: () => LLMProviderConfig[]
  getActiveProviderId: () => string | undefined
  getWorkspaceFetch: (workspaceId?: WorkspaceId) => MeetingFetchLike
  sendTabCommand: (tabId: TabId, command: TabMeetingCommand) => boolean
  getTabInfo: (tabId: TabId) => { workspaceId: WorkspaceId; url: string } | null
  onOverlayVisibilityRequest?: (visible: boolean) => void
}

function isGoogleMeetUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'meet.google.com'
  } catch {
    return false
  }
}

function createEmptyMeetStatus(
  tabId: TabId | null = null,
  url: string | null = null,
): MeetingVirtualMicStatus {
  return {
    attachedTabId: tabId,
    attachedUrl: url,
    isMeetPage: isGoogleMeetUrl(url),
    hookInstalled: false,
    micStreamReady: false,
    captionsDetected: false,
    aiSpeaking: false,
    realMicMutedByCopilot: false,
  }
}

function sanitizeConfig(raw: Partial<MeetingCopilotConfig>): Partial<MeetingCopilotConfig> {
  const out: Partial<MeetingCopilotConfig> = {}
  if (raw.translateEngine === 'free' || raw.translateEngine === 'ai-provider') {
    out.translateEngine = raw.translateEngine
  }
  if (raw.providerId !== undefined) {
    out.providerId = typeof raw.providerId === 'string' && raw.providerId.trim() ? raw.providerId.trim() : undefined
  }
  if (raw.asrEngine === 'auto' || raw.asrEngine === 'gemini-audio' || raw.asrEngine === 'openai-audio') {
    out.asrEngine = raw.asrEngine
  }
  if (raw.ttsEngine === 'free-tts' || raw.ttsEngine === 'openai-tts') {
    out.ttsEngine = raw.ttsEngine
  }
  if (typeof raw.ttsVoice === 'string' && raw.ttsVoice.trim()) {
    out.ttsVoice = raw.ttsVoice.trim().slice(0, 32)
  }
  if (typeof raw.ttsRate === 'number' && Number.isFinite(raw.ttsRate)) {
    out.ttsRate = Math.max(0.75, Math.min(1.4, raw.ttsRate))
  }
  if (raw.tone === 'business' || raw.tone === 'technical' || raw.tone === 'casual') {
    out.tone = raw.tone
  }
  if (typeof raw.autoMuteMicDuringTts === 'boolean') {
    out.autoMuteMicDuringTts = raw.autoMuteMicDuringTts
  }
  if (typeof raw.autoSpeakAfterTranslate === 'boolean') {
    out.autoSpeakAfterTranslate = raw.autoSpeakAfterTranslate
  }
  if (typeof raw.autoEnableMeetCaptions === 'boolean') {
    out.autoEnableMeetCaptions = raw.autoEnableMeetCaptions
  }
  if (typeof raw.overlayOpacity === 'number' && Number.isFinite(raw.overlayOpacity)) {
    out.overlayOpacity = Math.max(0.55, Math.min(1, raw.overlayOpacity))
  }
  if (raw.captionFontSize === 'sm' || raw.captionFontSize === 'md' || raw.captionFontSize === 'lg') {
    out.captionFontSize = raw.captionFontSize
  }
  return out
}

export class MeetingCopilotService {
  private active = false
  private overlayVisible = false
  private workspaceId: WorkspaceId | null = null
  private tabId: TabId | null = null
  private config: MeetingCopilotConfig = { ...DEFAULT_MEETING_COPILOT_CONFIG }
  private meetStatus: MeetingVirtualMicStatus = createEmptyMeetStatus()
  private transcript: MeetingTranscriptEntry[] = []
  private liveCaption: MeetingCopilotState['liveCaption'] = null
  private lastSummary: string | null = null
  private lastError: string | undefined

  private persistChain: Promise<void> = Promise.resolve()
  private captionSeq = 0
  private captionDebounceTimer: NodeJS.Timeout | null = null
  private pendingCaption: { speaker: string; text: string; url: string; tabId: TabId } | null = null
  private readonly translationCache = new Map<string, string>()

  constructor(private readonly deps: MeetingCopilotDeps) {}

  async init(): Promise<void> {
    try {
      const raw = await readFile(this.deps.configFilePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<MeetingCopilotConfig>
      this.config = { ...DEFAULT_MEETING_COPILOT_CONFIG, ...sanitizeConfig(parsed) }
    } catch {
      this.config = { ...DEFAULT_MEETING_COPILOT_CONFIG }
    }
  }

  getState(): MeetingCopilotState {
    return {
      active: this.active,
      overlayVisible: this.overlayVisible,
      workspaceId: this.workspaceId,
      tabId: this.tabId,
      config: { ...this.config },
      meetStatus: { ...this.meetStatus },
      transcript: this.transcript.map((item) => ({ ...item })),
      liveCaption: this.liveCaption ? { ...this.liveCaption } : null,
      lastSummary: this.lastSummary,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    }
  }

  syncToneFromModuleConfig(tone: MeetingTone, autoEnableMeetCaptions: boolean): void {
    const nextConfig: Partial<MeetingCopilotConfig> = {}
    if (this.config.tone !== tone) nextConfig.tone = tone
    if (this.config.autoEnableMeetCaptions !== autoEnableMeetCaptions) {
      nextConfig.autoEnableMeetCaptions = autoEnableMeetCaptions
    }
    if (Object.keys(nextConfig).length > 0) {
      this.config = { ...this.config, ...nextConfig }
      this.emitState()
    }
  }

  async start(workspaceId?: WorkspaceId, tabId?: TabId): Promise<MeetingCopilotState> {
    this.active = true
    this.overlayVisible = true
    this.lastError = undefined
    if (tabId) {
      this.attachToTab(tabId, workspaceId)
    } else if (workspaceId) {
      this.workspaceId = workspaceId
    }
    if (this.tabId && this.config.autoEnableMeetCaptions && this.meetStatus.isMeetPage) {
      this.deps.sendTabCommand(this.tabId, { type: 'enable-captions' })
    }
    this.deps.onOverlayVisibilityRequest?.(true)
    this.emitState()
    return this.getState()
  }

  async stop(): Promise<MeetingCopilotState> {
    this.active = false
    this.overlayVisible = false
    if (this.captionDebounceTimer) {
      clearTimeout(this.captionDebounceTimer)
      this.captionDebounceTimer = null
    }
    this.pendingCaption = null
    if (this.tabId && this.meetStatus.realMicMutedByCopilot) {
      this.deps.sendTabCommand(this.tabId, { type: 'set-real-mic-muted', muted: false })
    }
    this.meetStatus.aiSpeaking = false
    this.meetStatus.realMicMutedByCopilot = false
    this.deps.onOverlayVisibilityRequest?.(false)
    this.emitState()
    return this.getState()
  }

  async setOverlayVisible(visible: boolean): Promise<MeetingCopilotState> {
    this.overlayVisible = visible
    if (visible && !this.active) {
      this.active = true
    }
    this.deps.onOverlayVisibilityRequest?.(visible)
    this.emitState()
    return this.getState()
  }

  onOverlayWindowClosed(): void {
    if (!this.overlayVisible) return
    this.overlayVisible = false
    this.emitState()
  }

  async updateConfig(patch: Partial<MeetingCopilotConfig>): Promise<MeetingCopilotState> {
    this.config = { ...this.config, ...sanitizeConfig(patch) }
    await this.persistConfig()
    this.emitState()
    return this.getState()
  }

  attachToTab(tabId: TabId | null, workspaceId?: WorkspaceId): void {
    if (!tabId) {
      this.tabId = null
      this.meetStatus = createEmptyMeetStatus()
      this.emitState()
      return
    }
    const info = this.deps.getTabInfo(tabId)
    const wsId = info?.workspaceId ?? workspaceId ?? this.workspaceId
    const url = info?.url ?? null
    const isMeet = isGoogleMeetUrl(url)
    const changed = this.tabId !== tabId || this.meetStatus.attachedUrl !== url
    this.workspaceId = wsId ?? null
    this.tabId = tabId
    if (changed) {
      this.meetStatus = createEmptyMeetStatus(tabId, url)
      this.meetStatus.isMeetPage = isMeet
      if (isMeet && this.active) {
        this.deps.sendTabCommand(tabId, { type: 'probe-status' })
        if (this.config.autoEnableMeetCaptions) {
          this.deps.sendTabCommand(tabId, { type: 'enable-captions' })
        }
      }
      this.emitState()
    }
  }

  onTabNavigatedOrActivated(tabId: TabId, workspaceId: WorkspaceId, url: string): void {
    if (!this.active && !this.overlayVisible) return
    if (isGoogleMeetUrl(url) || this.tabId === tabId) {
      this.workspaceId = workspaceId
      this.tabId = tabId
      this.meetStatus = {
        ...this.meetStatus,
        attachedTabId: tabId,
        attachedUrl: url,
        isMeetPage: isGoogleMeetUrl(url),
      }
      if (isGoogleMeetUrl(url)) {
        this.deps.sendTabCommand(tabId, { type: 'probe-status' })
      }
      this.emitState()
    }
  }

  handleTabStatus(tabId: TabId, workspaceId: WorkspaceId, payload: TabMeetingStatusPayload): void {
    if (!this.active && !isGoogleMeetUrl(payload.url)) return
    this.workspaceId = workspaceId
    this.tabId = tabId
    this.meetStatus = {
      attachedTabId: tabId,
      attachedUrl: payload.url,
      isMeetPage: isGoogleMeetUrl(payload.url),
      hookInstalled: Boolean(payload.hookInstalled),
      micStreamReady: Boolean(payload.micStreamReady),
      captionsDetected: Boolean(payload.captionsDetected),
      aiSpeaking: Boolean(payload.aiSpeaking),
      realMicMutedByCopilot: Boolean(payload.realMicMutedByCopilot),
    }
    this.emitState()
  }

  handleTabCaption(tabId: TabId, workspaceId: WorkspaceId, payload: TabMeetingCaptionPayload): void {
    if (!this.active) return
    const text = payload.text.replace(/\s+/g, ' ').trim()
    if (!text) return
    const speaker = payload.speaker.trim() || '对方'

    if (
      this.liveCaption &&
      this.liveCaption.speaker === speaker &&
      this.liveCaption.sourceText === text
    ) {
      return
    }

    this.workspaceId = workspaceId
    this.tabId = tabId
    this.meetStatus = {
      ...this.meetStatus,
      attachedTabId: tabId,
      attachedUrl: payload.url,
      isMeetPage: isGoogleMeetUrl(payload.url),
      captionsDetected: true,
    }

    const cached = this.translationCache.get(this.makeCacheKey('en-to-zh', text))
    this.liveCaption = {
      speaker,
      sourceText: text,
      translatedText: cached ?? this.liveCaption?.translatedText ?? '正在翻译…',
      updatedAt: Date.now(),
    }
    this.emitState()

    if (cached) {
      this.upsertIncomingTranscript(speaker, text, cached)
      return
    }

    this.pendingCaption = { speaker, text, url: payload.url, tabId }
    if (this.captionDebounceTimer) {
      clearTimeout(this.captionDebounceTimer)
    }
    this.captionDebounceTimer = setTimeout(() => {
      const target = this.pendingCaption
      this.pendingCaption = null
      this.captionDebounceTimer = null
      if (target) {
        void this.flushIncomingCaptionTranslation(target)
      }
    }, 240)
  }

  async flushIncomingCaptionNow(payload: {
    speaker: string
    text: string
    url: string
    tabId: TabId
  }): Promise<void> {
    await this.flushIncomingCaptionTranslation(payload)
  }

  private async flushIncomingCaptionTranslation(target: {
    speaker: string
    text: string
    url: string
    tabId: TabId
  }): Promise<void> {
    const seq = ++this.captionSeq
    try {
      const translated = await this.translateIncomingEnglish(target.text)
      if (seq !== this.captionSeq && this.liveCaption?.sourceText !== target.text) {
        // Still commit to transcript log even if newer live caption arrived
        this.upsertIncomingTranscript(target.speaker, target.text, translated)
        return
      }
      this.lastError = undefined
      if (this.liveCaption && this.liveCaption.sourceText === target.text) {
        this.liveCaption = {
          speaker: target.speaker,
          sourceText: target.text,
          translatedText: translated,
          updatedAt: Date.now(),
        }
      }
      this.upsertIncomingTranscript(target.speaker, target.text, translated)
      this.emitState()
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
      this.emitState()
    }
  }

  private upsertIncomingTranscript(
    speaker: string,
    sourceText: string,
    translatedText: string,
  ): void {
    const now = Date.now()
    const last = this.transcript[this.transcript.length - 1]
    const shouldMerge =
      last &&
      last.direction === 'incoming' &&
      last.speaker === speaker &&
      now - last.timestamp <= 6000 &&
      (sourceText.toLowerCase().startsWith(last.sourceText.toLowerCase()) ||
        last.sourceText.toLowerCase().startsWith(sourceText.toLowerCase()))

    if (shouldMerge && last) {
      last.sourceText = sourceText
      last.translatedText = translatedText
      last.timestamp = now
    } else {
      this.transcript.push({
        id: `tr_${randomUUID().slice(0, 8)}`,
        direction: 'incoming',
        speaker,
        sourceText,
        translatedText,
        sourceLang: 'en',
        targetLang: 'zh',
        timestamp: now,
      })
      if (this.transcript.length > MAX_TRANSCRIPT_ENTRIES) {
        this.transcript = this.transcript.slice(-MAX_TRANSCRIPT_ENTRIES)
      }
    }
  }

  async translateOutgoing(
    zhText: string,
    options: MeetingSpeakOptions = {},
  ): Promise<MeetingSpeakResult> {
    const clean = zhText.trim()
    if (!clean) {
      throw new Error('请输入要表达的中文内容')
    }

    const { translated, alternatives } = await this.translateChineseToEnglish(clean)
    const entry: MeetingTranscriptEntry = {
      id: `tr_${randomUUID().slice(0, 8)}`,
      direction: 'outgoing',
      speaker: '我',
      sourceText: clean,
      translatedText: translated,
      sourceLang: 'zh',
      targetLang: 'en',
      timestamp: Date.now(),
      ...(options.speakToMeet ? { spokenToMeet: true } : {}),
      ...(options.sendToChat ? { sentToChat: true } : {}),
    }
    this.transcript.push(entry)
    if (this.transcript.length > MAX_TRANSCRIPT_ENTRIES) {
      this.transcript = this.transcript.slice(-MAX_TRANSCRIPT_ENTRIES)
    }

    let ttsResult: MeetingTtsPreviewResult | undefined
    if (options.speakToMeet || options.synthesize) {
      ttsResult = await this.generateEnglishSpeech(translated)
    }

    if (options.speakToMeet && ttsResult && this.tabId) {
      const ok = this.deps.sendTabCommand(this.tabId, {
        type: 'inject-audio',
        audioBase64: ttsResult.audioBase64,
        mimeType: ttsResult.mimeType,
        rate: this.config.ttsRate,
        muteRealMic: this.config.autoMuteMicDuringTts,
      })
      if (!ok) {
        entry.spokenToMeet = false
      }
    }

    if (options.sendToChat && this.tabId) {
      const ok = this.deps.sendTabCommand(this.tabId, {
        type: 'send-chat',
        text: translated,
      })
      if (!ok) {
        entry.sentToChat = false
      }
    }

    this.lastError = undefined
    this.emitState()

    return {
      entry: { ...entry },
      alternatives,
      ...(ttsResult ? { audioBase64: ttsResult.audioBase64, audioMimeType: ttsResult.mimeType } : {}),
    }
  }

  async transcribeAndTranslateAudio(
    audioBase64: string,
    mimeType: string,
    options: MeetingSpeakOptions = {},
  ): Promise<MeetingSpeakResult> {
    const cleanAudio = audioBase64.trim()
    if (!cleanAudio) {
      throw new Error('未采集到语音数据，请按住说话按钮重试')
    }

    try {
      const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
      const audioProvider = this.pickAudioCapableProvider()
      if (!audioProvider) {
        throw new Error(
          '按住说话识别需要 AI 中心配置 Gemini（推荐）或兼容语音接口的 API Key；你也可以直接在下方输入中文免费翻译成英文播报。',
        )
      }

      let zh = ''
      let en = ''
      let alternatives: string[] = []

      if (audioProvider.kind === 'gemini') {
        const res = await transcribeAndTranslateWithGemini(audioProvider, {
          audioBase64: cleanAudio,
          mimeType,
          tone: this.config.tone,
          recentHistory: this.transcript,
          fetchFn,
        })
        zh = res.zh
        en = res.en
        alternatives = res.alternatives
      } else {
        zh = await transcribeWithOpenAiCompatible(audioProvider, {
          audioBase64: cleanAudio,
          mimeType,
          fetchFn,
        })
        const translated = await this.translateChineseToEnglish(zh)
        en = translated.translated
        alternatives = translated.alternatives
      }

      const entry: MeetingTranscriptEntry = {
        id: `tr_${randomUUID().slice(0, 8)}`,
        direction: 'outgoing',
        speaker: '我',
        sourceText: zh,
        translatedText: en,
        sourceLang: 'zh',
        targetLang: 'en',
        timestamp: Date.now(),
        ...(options.speakToMeet ? { spokenToMeet: true } : {}),
        ...(options.sendToChat ? { sentToChat: true } : {}),
      }
      this.transcript.push(entry)
      if (this.transcript.length > MAX_TRANSCRIPT_ENTRIES) {
        this.transcript = this.transcript.slice(-MAX_TRANSCRIPT_ENTRIES)
      }

      let ttsResult: MeetingTtsPreviewResult | undefined
      if (options.speakToMeet || options.synthesize) {
        ttsResult = await this.generateEnglishSpeech(en)
      }
      if (options.speakToMeet && ttsResult && this.tabId) {
        this.deps.sendTabCommand(this.tabId, {
          type: 'inject-audio',
          audioBase64: ttsResult.audioBase64,
          mimeType: ttsResult.mimeType,
          rate: this.config.ttsRate,
          muteRealMic: this.config.autoMuteMicDuringTts,
        })
      }
      if (options.sendToChat && this.tabId) {
        this.deps.sendTabCommand(this.tabId, { type: 'send-chat', text: en })
      }

      this.lastError = undefined
      this.emitState()

      return {
        entry: { ...entry },
        alternatives,
        ...(ttsResult ? { audioBase64: ttsResult.audioBase64, audioMimeType: ttsResult.mimeType } : {}),
      }
    } finally {
      // Always unmute real mic if we were only recording and not injecting AI speech
      if (this.tabId && !options.speakToMeet) {
        this.deps.sendTabCommand(this.tabId, { type: 'set-real-mic-muted', muted: false })
      }
    }
  }

  async speakTextToMeet(enText: string): Promise<boolean> {
    const clean = enText.trim()
    if (!clean) throw new Error('没有可播报的英文内容')
    if (!this.tabId || !this.meetStatus.isMeetPage) {
      throw new Error('请先在当前工作区打开并进入 Google Meet 通话标签页')
    }
    const tts = await this.generateEnglishSpeech(clean)
    const sent = this.deps.sendTabCommand(this.tabId, {
      type: 'inject-audio',
      audioBase64: tts.audioBase64,
      mimeType: tts.mimeType,
      rate: this.config.ttsRate,
      muteRealMic: this.config.autoMuteMicDuringTts,
    })
    if (!sent) {
      throw new Error('未能向 Google Meet 标签页发送语音指令，请刷新通话页面后重试')
    }
    return true
  }

  async previewTts(enText: string): Promise<MeetingTtsPreviewResult> {
    const clean = enText.trim()
    if (!clean) throw new Error('请输入要试听的英文内容')
    return this.generateEnglishSpeech(clean)
  }

  sendTextToChat(text: string): boolean {
    const clean = text.trim()
    if (!clean || !this.tabId) return false
    return this.deps.sendTabCommand(this.tabId, { type: 'send-chat', text: clean })
  }

  setRealMicMuted(muted: boolean): boolean {
    this.meetStatus.realMicMutedByCopilot = muted
    this.emitState()
    if (!this.tabId) return false
    return this.deps.sendTabCommand(this.tabId, { type: 'set-real-mic-muted', muted })
  }

  triggerMeetCaptions(): boolean {
    if (!this.tabId) return false
    return this.deps.sendTabCommand(this.tabId, { type: 'enable-captions' })
  }

  clearTranscript(): MeetingCopilotState {
    this.transcript = []
    this.liveCaption = null
    this.lastSummary = null
    this.emitState()
    return this.getState()
  }

  async generateSummary(): Promise<string> {
    if (this.transcript.length === 0) {
      throw new Error('当前暂无会议双语记录，无法生成纪要')
    }

    const lines = this.transcript
      .slice(-120)
      .map(
        (e) =>
          `- [${new Date(e.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}] ${e.speaker}：${e.sourceText}（${e.translatedText}）`,
      )
      .join('\n')

    const provider = this.pickTextProvider()
    let summary: string
    if (provider) {
      try {
        const client = new LLMClient()
        const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
        const wrappedFetch: typeof fetch = (input, init) =>
          fetchFn(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
            init,
          )
        const res = await client.chat(
          provider,
          [
            {
              role: 'system',
              content:
                '你是专业跨国会议纪要助手。请根据双语会议记录输出简洁清晰的简体中文 Markdown 纪要，包含：1) 核心议题与关键结论；2) 对方主要观点；3) 我方表态与待办事项（Action Items）。',
            },
            {
              role: 'user',
              content: `以下是本场会议的双语记录：\n\n${lines}`,
            },
          ],
          [],
          wrappedFetch,
        )
        summary = res.content.trim() || this.buildLocalDigestMarkdown()
      } catch {
        summary = this.buildLocalDigestMarkdown()
      }
    } else {
      summary = this.buildLocalDigestMarkdown()
    }

    this.lastSummary = summary
    this.emitState()
    return summary
  }

  private buildLocalDigestMarkdown(): string {
    const incoming = this.transcript.filter((t) => t.direction === 'incoming')
    const outgoing = this.transcript.filter((t) => t.direction === 'outgoing')
    const sections: string[] = [
      `### 会议双语纪要（共 ${this.transcript.length} 条记录）`,
      '',
      `#### 对方发言重点（${incoming.length} 条）`,
      ...incoming.slice(-20).map((t) => `- **${t.speaker}**：${t.translatedText}\n  - 原文：${t.sourceText}`),
      '',
      `#### 我方表达（${outgoing.length} 条）`,
      ...outgoing.slice(-20).map((t) => `- ${t.sourceText} → ${t.translatedText}`),
    ]
    return sections.join('\n')
  }

  private async translateIncomingEnglish(enText: string): Promise<string> {
    const cacheKey = this.makeCacheKey('en-to-zh', enText)
    const cached = this.translationCache.get(cacheKey)
    if (cached) return cached

    const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
    const provider = this.config.translateEngine === 'ai-provider' ? this.pickTextProvider() : null
    let result = ''
    if (provider) {
      try {
        const aiRes = await translateWithLlm(provider, {
          text: enText,
          direction: 'en-to-zh',
          tone: this.config.tone,
          recentHistory: this.transcript,
          fetchFn,
        })
        result = aiRes.translated
      } catch {
        // Fallback smoothly to free translation when LLM request fails
      }
    }
    if (!result) {
      result = await translateSingleText(enText, 'zh-CN', fetchFn)
    }

    this.setTranslationCache(cacheKey, result)
    return result
  }

  private async translateChineseToEnglish(
    zhText: string,
  ): Promise<{ translated: string; alternatives: string[] }> {
    const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
    const provider = this.config.translateEngine === 'ai-provider' ? this.pickTextProvider() : null
    if (provider) {
      try {
        return await translateWithLlm(provider, {
          text: zhText,
          direction: 'zh-to-en',
          tone: this.config.tone,
          recentHistory: this.transcript,
          fetchFn,
        })
      } catch {
        // Fallback smoothly to free translation
      }
    }
    const translated = await translateSingleText(zhText, 'en', fetchFn)
    return { translated, alternatives: [] }
  }

  private async generateEnglishSpeech(enText: string): Promise<MeetingTtsPreviewResult> {
    const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
    if (this.config.ttsEngine === 'openai-tts') {
      const openAiProvider = this.pickOpenAiAudioProvider()
      if (openAiProvider) {
        return synthesizeOpenAiTts(enText, openAiProvider, this.config.ttsVoice, fetchFn)
      }
    }
    return synthesizeEnglishFreeTts(enText, {
      voice: this.config.ttsVoice,
      fetchFn,
    })
  }

  private pickTextProvider(): LLMProviderConfig | null {
    const enabled = this.deps.getProviders().filter((p) => p.enabled && (p.apiKey || p.kind === 'ollama'))
    if (enabled.length === 0) return null
    if (this.config.providerId) {
      const chosen = enabled.find((p) => p.id === this.config.providerId)
      if (chosen) return chosen
    }
    const activeId = this.deps.getActiveProviderId()
    if (activeId) {
      const active = enabled.find((p) => p.id === activeId)
      if (active) return active
    }
    return enabled[0] ?? null
  }

  private pickAudioCapableProvider(): LLMProviderConfig | null {
    const enabled = this.deps.getProviders().filter((p) => p.enabled && Boolean(p.apiKey))
    if (enabled.length === 0) return null

    if (this.config.asrEngine === 'gemini-audio') {
      return enabled.find((p) => p.kind === 'gemini') ?? null
    }
    if (this.config.asrEngine === 'openai-audio') {
      return enabled.find((p) => p.kind === 'openai-compatible') ?? null
    }

    // auto: prefer explicitly selected provider if Gemini or OpenAI-compatible, else prefer Gemini multimodal
    if (this.config.providerId) {
      const chosen = enabled.find((p) => p.id === this.config.providerId)
      if (chosen && (chosen.kind === 'gemini' || chosen.kind === 'openai-compatible')) {
        return chosen
      }
    }
    return (
      enabled.find((p) => p.kind === 'gemini') ??
      enabled.find((p) => p.kind === 'openai-compatible') ??
      null
    )
  }

  private pickOpenAiAudioProvider(): LLMProviderConfig | null {
    const enabled = this.deps.getProviders().filter((p) => p.enabled && p.kind === 'openai-compatible' && Boolean(p.apiKey))
    if (this.config.providerId) {
      const chosen = enabled.find((p) => p.id === this.config.providerId)
      if (chosen) return chosen
    }
    return enabled[0] ?? null
  }

  private makeCacheKey(direction: string, text: string): string {
    return `${direction}:${this.config.translateEngine}:${this.config.providerId ?? 'default'}:${text}`
  }

  private setTranslationCache(key: string, value: string): void {
    if (this.translationCache.size >= MAX_TRANSLATION_CACHE) {
      const oldestKey = this.translationCache.keys().next().value
      if (oldestKey !== undefined) {
        this.translationCache.delete(oldestKey)
      }
    }
    this.translationCache.set(key, value)
  }

  private emitState(): void {
    this.deps.events?.emit('meeting:updated', { state: this.getState() })
  }

  private async persistConfig(): Promise<void> {
    const serialized = JSON.stringify(this.config, null, 2) + '\n'
    const run = this.persistChain
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.deps.configFilePath), { recursive: true, mode: 0o700 })
        const tmpPath = `${this.deps.configFilePath}.${process.pid}.${randomUUID()}.tmp`
        const fh = await open(tmpPath, 'w', 0o600)
        try {
          await fh.writeFile(serialized, 'utf8')
          await fh.sync()
        } finally {
          await fh.close().catch(() => undefined)
        }
        await rename(tmpPath, this.deps.configFilePath).catch(async () => {
          const direct = await open(this.deps.configFilePath, 'w', 0o600)
          try {
            await direct.writeFile(serialized, 'utf8')
          } finally {
            await direct.close().catch(() => undefined)
          }
          await rm(tmpPath, { force: true }).catch(() => undefined)
        })
      })
    this.persistChain = run
    await run
  }
}
