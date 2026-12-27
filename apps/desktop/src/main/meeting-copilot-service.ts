import { LLMClient } from '@wb/ai-runtime'
import type {
  IEventBus,
  KernelEventMap,
  LLMProviderConfig,
  MeetingApiProtocol,
  MeetingAsrApiConfig,
  MeetingAsrMode,
  MeetingCopilotConfig,
  MeetingCopilotState,
  MeetingIncomingAudioEvent,
  MeetingIncomingAudioMode,
  MeetingOutgoingMicMode,
  MeetingRealtimeApiConfig,
  MeetingRealtimeProvider,
  MeetingRealtimeTranscriptCommit,
  MeetingSpeakOptions,
  MeetingSpeakResult,
  MeetingTestConnectionResult,
  MeetingTone,
  MeetingTranscriptEntry,
  MeetingTranslateApiConfig,
  MeetingTtsApiConfig,
  MeetingTtsMode,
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
  splitTextForTts,
  synthesizeChineseFreeTts,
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
const ENCRYPTED_KEY_PREFIX = 'enc:'

export const DEFAULT_MEETING_COPILOT_CONFIG: MeetingCopilotConfig = {
  translateEngine: 'free',
  asrEngine: 'auto',
  ttsEngine: 'free-tts',
  ttsVoice: 'en-US',
  ttsRate: 1.0,
  tone: 'business',
  autoMuteMicDuringTts: true,
  autoSpeakAfterTranslate: false,
  autoEnableMeetCaptions: true,
  overlayOpacity: 0.92,
  captionFontSize: 'md',
  interactionMode: 'prompt',
  presetId: 'free',
  translateApi: {
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
  },
  asrApi: {
    mode: 'disabled',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
  },
  ttsApi: {
    mode: 'free-tts',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-tts',
    voice: 'nova',
  },
  outgoingMicMode: 'ai-only',
  outgoingRealMicVolume: 0.15,
  outgoingAiVolume: 1.0,
  incomingAudioMode: 'original',
  incomingOriginalVolume: 0.2,
  hideOverlayFromScreenShare: true,
  realtimeApi: {
    provider: 'off',
    endpoint:
      'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
    model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
    voice: 'Puck',
  },
}

export interface MeetingSecretCipher {
  encrypt(plaintext: string): string
  decrypt(ciphertext: string): string
}

export interface MeetingCopilotDeps {
  configFilePath: string
  events?: IEventBus<KernelEventMap>
  /** Deprecated: kept optional for backward-compatible test construction only. */
  getProviders?: () => LLMProviderConfig[]
  /** Deprecated: kept optional for backward-compatible test construction only. */
  getActiveProviderId?: () => string | undefined
  cipher?: MeetingSecretCipher
  getWorkspaceFetch: (workspaceId?: WorkspaceId) => MeetingFetchLike
  sendTabCommand: (tabId: TabId, command: TabMeetingCommand) => boolean
  getTabInfo: (tabId: TabId) => { workspaceId: WorkspaceId; url: string } | null
  onOverlayVisibilityRequest?: (visible: boolean) => void
  onIncomingAudio?: (payload: MeetingIncomingAudioEvent) => void
  onOverlayProtectionChange?: (hideFromShare: boolean) => void
  onRealtimeAuthChange?: (auth: { host: string; headers: Record<string, string> } | null) => void
  incomingSpeakSettleMs?: number
}

function isLocalEndpoint(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    return (
      parsed.protocol === 'http:' &&
      (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]')
    )
  } catch {
    return false
  }
}

function sanitizeEndpointUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return fallback
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed.slice(0, 512)
    }
  } catch {
    // ignore invalid URL
  }
  return fallback
}

function sanitizeTranslateApi(raw: unknown): MeetingTranslateApiConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Partial<MeetingTranslateApiConfig>
  const def = DEFAULT_MEETING_COPILOT_CONFIG.translateApi!
  const protocol: MeetingApiProtocol =
    obj.protocol === 'gemini' || obj.protocol === 'openai-compatible' ? obj.protocol : def.protocol
  return {
    protocol,
    baseUrl: sanitizeEndpointUrl(obj.baseUrl, def.baseUrl),
    model:
      typeof obj.model === 'string' && obj.model.trim()
        ? obj.model.trim().slice(0, 128)
        : def.model,
    ...(typeof obj.apiKey === 'string' && obj.apiKey.trim()
      ? { apiKey: obj.apiKey.trim().slice(0, 512) }
      : {}),
  }
}

function sanitizeAsrApi(raw: unknown): MeetingAsrApiConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Partial<MeetingAsrApiConfig>
  const def = DEFAULT_MEETING_COPILOT_CONFIG.asrApi!
  const mode: MeetingAsrMode =
    obj.mode === 'disabled' || obj.mode === 'gemini-multimodal' || obj.mode === 'openai-whisper'
      ? obj.mode
      : def.mode
  return {
    mode,
    baseUrl: sanitizeEndpointUrl(obj.baseUrl, def.baseUrl),
    model:
      typeof obj.model === 'string' && obj.model.trim()
        ? obj.model.trim().slice(0, 128)
        : def.model,
    ...(typeof obj.apiKey === 'string' && obj.apiKey.trim()
      ? { apiKey: obj.apiKey.trim().slice(0, 512) }
      : {}),
  }
}

function sanitizeTtsApi(raw: unknown): MeetingTtsApiConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Partial<MeetingTtsApiConfig>
  const def = DEFAULT_MEETING_COPILOT_CONFIG.ttsApi!
  const mode: MeetingTtsMode =
    obj.mode === 'free-tts' || obj.mode === 'openai-tts' ? obj.mode : def.mode
  return {
    mode,
    baseUrl: sanitizeEndpointUrl(obj.baseUrl, def.baseUrl),
    model:
      typeof obj.model === 'string' && obj.model.trim()
        ? obj.model.trim().slice(0, 128)
        : def.model,
    voice:
      typeof obj.voice === 'string' && obj.voice.trim()
        ? obj.voice.trim().slice(0, 48)
        : def.voice,
    ...(typeof obj.apiKey === 'string' && obj.apiKey.trim()
      ? { apiKey: obj.apiKey.trim().slice(0, 512) }
      : {}),
  }
}

function sanitizeWsEndpointUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return fallback
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
      return trimmed.slice(0, 512)
    }
  } catch {
    // ignore invalid URL
  }
  return fallback
}

function sanitizeRealtimeApi(raw: unknown): MeetingRealtimeApiConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Partial<MeetingRealtimeApiConfig>
  const def = DEFAULT_MEETING_COPILOT_CONFIG.realtimeApi!
  const provider: MeetingRealtimeProvider =
    obj.provider === 'off' ||
    obj.provider === 'gemini-live' ||
    obj.provider === 'openai-realtime' ||
    obj.provider === 'zhipu-realtime'
      ? obj.provider
      : def.provider
  return {
    provider,
    endpoint: sanitizeWsEndpointUrl(obj.endpoint, def.endpoint),
    model:
      typeof obj.model === 'string' && obj.model.trim()
        ? obj.model.trim().slice(0, 160)
        : def.model,
    voice:
      typeof obj.voice === 'string' && obj.voice.trim()
        ? obj.voice.trim().slice(0, 48)
        : def.voice,
    ...(typeof obj.apiKey === 'string' && obj.apiKey.trim()
      ? { apiKey: obj.apiKey.trim().slice(0, 512) }
      : {}),
  }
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
  if (
    raw.interactionMode === 'listen' ||
    raw.interactionMode === 'prompt' ||
    raw.interactionMode === 'ai-speak'
  ) {
    out.interactionMode = raw.interactionMode
    if (out.autoSpeakAfterTranslate === undefined) {
      out.autoSpeakAfterTranslate = raw.interactionMode === 'ai-speak'
    }
  }
  if (typeof raw.presetId === 'string' && raw.presetId.trim()) {
    out.presetId = raw.presetId.trim().slice(0, 48)
  }
  const translateApi = sanitizeTranslateApi(raw.translateApi)
  if (translateApi) {
    out.translateApi = translateApi
  }
  const asrApi = sanitizeAsrApi(raw.asrApi)
  if (asrApi) {
    out.asrApi = asrApi
    out.asrEngine =
      asrApi.mode === 'gemini-multimodal'
        ? 'gemini-audio'
        : asrApi.mode === 'openai-whisper'
          ? 'openai-audio'
          : 'auto'
  }
  const ttsApi = sanitizeTtsApi(raw.ttsApi)
  if (ttsApi) {
    out.ttsApi = ttsApi
    out.ttsEngine = ttsApi.mode === 'openai-tts' ? 'openai-tts' : 'free-tts'
  }
  if (
    raw.outgoingMicMode === 'ai-only' ||
    raw.outgoingMicMode === 'ptt-mute' ||
    raw.outgoingMicMode === 'mix'
  ) {
    out.outgoingMicMode = raw.outgoingMicMode
  }
  if (typeof raw.outgoingRealMicVolume === 'number' && Number.isFinite(raw.outgoingRealMicVolume)) {
    out.outgoingRealMicVolume = Math.max(0, Math.min(1, raw.outgoingRealMicVolume))
  }
  if (typeof raw.outgoingAiVolume === 'number' && Number.isFinite(raw.outgoingAiVolume)) {
    out.outgoingAiVolume = Math.max(0, Math.min(1, raw.outgoingAiVolume))
  }
  if (
    raw.incomingAudioMode === 'original' ||
    raw.incomingAudioMode === 'ducked-zh' ||
    raw.incomingAudioMode === 'zh-only'
  ) {
    out.incomingAudioMode = raw.incomingAudioMode
  }
  if (
    typeof raw.incomingOriginalVolume === 'number' &&
    Number.isFinite(raw.incomingOriginalVolume)
  ) {
    out.incomingOriginalVolume = Math.max(0, Math.min(1, raw.incomingOriginalVolume))
  }
  if (typeof raw.hideOverlayFromScreenShare === 'boolean') {
    out.hideOverlayFromScreenShare = raw.hideOverlayFromScreenShare
  }
  const realtimeApi = sanitizeRealtimeApi(raw.realtimeApi)
  if (realtimeApi) {
    out.realtimeApi = realtimeApi
  }
  return out
}

function cloneMeetingConfig(cfg: MeetingCopilotConfig): MeetingCopilotConfig {
  return {
    ...cfg,
    ...(cfg.translateApi ? { translateApi: { ...cfg.translateApi } } : {}),
    ...(cfg.asrApi ? { asrApi: { ...cfg.asrApi } } : {}),
    ...(cfg.ttsApi ? { ttsApi: { ...cfg.ttsApi } } : {}),
    ...(cfg.realtimeApi ? { realtimeApi: { ...cfg.realtimeApi } } : {}),
  }
}

export class MeetingCopilotService {
  private active = false
  private overlayVisible = false
  private workspaceId: WorkspaceId | null = null
  private tabId: TabId | null = null
  private config: MeetingCopilotConfig = cloneMeetingConfig(DEFAULT_MEETING_COPILOT_CONFIG)
  private meetStatus: MeetingVirtualMicStatus = createEmptyMeetStatus()
  private transcript: MeetingTranscriptEntry[] = []
  private liveCaption: MeetingCopilotState['liveCaption'] = null
  private lastSummary: string | null = null
  private lastError: string | undefined

  private persistChain: Promise<void> = Promise.resolve()
  private captionSeq = 0
  private captionDebounceTimer: NodeJS.Timeout | null = null
  private captionFirstPendingAt = 0
  private pendingCaption: { speaker: string; text: string; url: string; tabId: TabId } | null = null
  private readonly translationCache = new Map<string, string>()
  private incomingSpeakTimer: NodeJS.Timeout | null = null
  private incomingSpeakGen = 0
  private incomingSpeakChain: Promise<void> = Promise.resolve()
  private pendingIncomingSpeak: { entryId: string; speaker: string; translatedText: string } | null =
    null
  private readonly spokenIncomingByEntryId = new Map<string, string>()

  constructor(private readonly deps: MeetingCopilotDeps) {}

  async init(): Promise<void> {
    try {
      const raw = await readFile(this.deps.configFilePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<MeetingCopilotConfig>
      const decrypted = this.decryptParsedConfigKeys(parsed)
      this.config = {
        ...cloneMeetingConfig(DEFAULT_MEETING_COPILOT_CONFIG),
        ...sanitizeConfig(decrypted),
      }
    } catch {
      this.config = cloneMeetingConfig(DEFAULT_MEETING_COPILOT_CONFIG)
    }
    this.deps.events?.on('tab:closed', ({ tabId }) => {
      this.onTabClosed(tabId as TabId)
    })
    this.deps.onOverlayProtectionChange?.(this.config.hideOverlayFromScreenShare !== false)
    this.syncRealtimeAuth()
  }

  onTabClosed(tabId: TabId): void {
    if (this.tabId !== tabId) return
    this.tabId = null
    this.meetStatus = createEmptyMeetStatus()
    this.emitState()
  }

  getState(): MeetingCopilotState {
    return {
      active: this.active,
      overlayVisible: this.overlayVisible,
      workspaceId: this.workspaceId,
      tabId: this.tabId,
      config: cloneMeetingConfig(this.config),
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

  async start(
    workspaceId?: WorkspaceId,
    tabId?: TabId,
    showOverlay = true,
  ): Promise<MeetingCopilotState> {
    this.active = true
    this.overlayVisible = showOverlay
    this.lastError = undefined
    if (tabId) {
      this.attachToTab(tabId, workspaceId)
    } else if (workspaceId) {
      this.workspaceId = workspaceId
    }
    if (this.tabId && this.config.autoEnableMeetCaptions && this.meetStatus.isMeetPage) {
      this.deps.sendTabCommand(this.tabId, { type: 'enable-captions' })
    }
    this.syncTabAudioMix(false)
    this.deps.onOverlayProtectionChange?.(this.config.hideOverlayFromScreenShare !== false)
    this.syncRealtimeAuth()
    this.deps.onOverlayVisibilityRequest?.(showOverlay)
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
    this.captionFirstPendingAt = 0
    this.pendingCaption = null
    this.clearIncomingSpeechState()
    if (this.tabId) {
      this.deps.sendTabCommand(this.tabId, { type: 'stop-audio' })
    }
    this.syncTabAudioMix(true)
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
      if (this.tabId && this.meetStatus.isMeetPage) {
        this.syncTabAudioMix(false)
        if (this.config.autoEnableMeetCaptions) {
          this.deps.sendTabCommand(this.tabId, { type: 'enable-captions' })
        }
      }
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
    this.lastError = undefined
    await this.persistConfig()
    if (this.config.incomingAudioMode === 'original') {
      this.clearIncomingSpeechState()
    }
    this.syncTabAudioMix(!this.active)
    this.deps.onOverlayProtectionChange?.(this.config.hideOverlayFromScreenShare !== false)
    this.syncRealtimeAuth()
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
        this.syncTabAudioMix(false)
        if (this.config.autoEnableMeetCaptions) {
          this.deps.sendTabCommand(tabId, { type: 'enable-captions' })
        }
      }
      this.emitState()
    }
  }

  onTabNavigatedOrActivated(tabId: TabId, workspaceId: WorkspaceId, url: string): void {
    if (!this.active && !this.overlayVisible) return
    const isMeet = isGoogleMeetUrl(url)
    if (isMeet || this.tabId === tabId) {
      const wasMeet = this.meetStatus.isMeetPage
      this.workspaceId = workspaceId
      this.tabId = tabId
      if (!isMeet) {
        this.meetStatus = createEmptyMeetStatus(tabId, url)
      } else {
        this.meetStatus = {
          ...(wasMeet && this.meetStatus.attachedTabId === tabId
            ? this.meetStatus
            : createEmptyMeetStatus(tabId, url)),
          attachedTabId: tabId,
          attachedUrl: url,
          isMeetPage: true,
        }
        this.deps.sendTabCommand(tabId, { type: 'probe-status' })
        if (this.active) {
          this.syncTabAudioMix(false)
          if (this.config.autoEnableMeetCaptions && !wasMeet) {
            this.deps.sendTabCommand(tabId, { type: 'enable-captions' })
          }
        }
      }
      this.emitState()
    }
  }

  handleTabStatus(tabId: TabId, workspaceId: WorkspaceId, payload: TabMeetingStatusPayload): void {
    if (!this.active && !isGoogleMeetUrl(payload.url)) return
    this.workspaceId = workspaceId
    this.tabId = tabId
    const wasReady = this.meetStatus.micStreamReady
    const wasHooked = this.meetStatus.hookInstalled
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
    if (
      this.active &&
      this.meetStatus.isMeetPage &&
      ((!wasReady && this.meetStatus.micStreamReady) || (!wasHooked && this.meetStatus.hookInstalled))
    ) {
      this.syncTabAudioMix(false)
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
    const sameLiveStream =
      Boolean(this.liveCaption) &&
      this.liveCaption!.speaker === speaker &&
      text.toLowerCase().startsWith(this.liveCaption!.sourceText.toLowerCase())
    this.liveCaption = {
      speaker,
      sourceText: text,
      translatedText: cached ?? (sameLiveStream ? this.liveCaption!.translatedText : '正在翻译…'),
      updatedAt: Date.now(),
    }
    this.emitState()

    if (cached) {
      const entry = this.upsertIncomingTranscript(speaker, text, cached)
      this.scheduleIncomingChineseSpeak(entry.id, entry.speaker, entry.translatedText)
      return
    }

    const now = Date.now()
    if (!this.pendingCaption) {
      this.captionFirstPendingAt = now
    }
    this.pendingCaption = { speaker, text, url: payload.url, tabId }
    if (this.captionDebounceTimer) {
      clearTimeout(this.captionDebounceTimer)
    }
    const maxWaitElapsed = now - this.captionFirstPendingAt >= 350
    const debounceMs = /[.?!。？！]$/.test(text) || maxWaitElapsed ? 0 : 80
    this.captionDebounceTimer = setTimeout(() => {
      const target = this.pendingCaption
      this.pendingCaption = null
      this.captionDebounceTimer = null
      this.captionFirstPendingAt = 0
      if (target) {
        void this.flushIncomingCaptionTranslation(target)
      }
    }, debounceMs)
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
    const startedAt = Date.now()
    try {
      const translated = await this.translateIncomingEnglish(target.text)
      const latencyMs = Math.max(1, Date.now() - startedAt)
      if (seq !== this.captionSeq && this.liveCaption?.sourceText !== target.text) {
        const last = this.transcript[this.transcript.length - 1]
        const isStalePrefix =
          Boolean(last) &&
          last!.direction === 'incoming' &&
          last!.speaker === target.speaker &&
          last!.sourceText.length > target.text.length &&
          last!.sourceText.toLowerCase().startsWith(target.text.toLowerCase())
        if (!isStalePrefix) {
          this.upsertIncomingTranscript(target.speaker, target.text, translated)
        }
        return
      }
      this.lastError = undefined
      if (!this.liveCaption || this.liveCaption.sourceText === target.text || seq === this.captionSeq) {
        this.liveCaption = {
          speaker: target.speaker,
          sourceText: target.text,
          translatedText: translated,
          updatedAt: Date.now(),
          latencyMs,
        }
      }
      const entry = this.upsertIncomingTranscript(target.speaker, target.text, translated)
      this.scheduleIncomingChineseSpeak(entry.id, entry.speaker, entry.translatedText)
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
  ): MeetingTranscriptEntry {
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
      if (sourceText.length >= last.sourceText.length) {
        last.sourceText = sourceText
        last.translatedText = translatedText
      }
      last.timestamp = now
      return last
    }

    const created: MeetingTranscriptEntry = {
      id: `tr_${randomUUID().slice(0, 8)}`,
      direction: 'incoming',
      speaker,
      sourceText,
      translatedText,
      sourceLang: 'en',
      targetLang: 'zh',
      timestamp: now,
    }
    this.transcript.push(created)
    if (this.transcript.length > MAX_TRANSCRIPT_ENTRIES) {
      this.transcript = this.transcript.slice(-MAX_TRANSCRIPT_ENTRIES)
    }
    return created
  }

  async translateOutgoing(
    zhText: string,
    options: MeetingSpeakOptions = {},
  ): Promise<MeetingSpeakResult> {
    const clean = zhText.trim()
    if (!clean) {
      throw new Error('请输入要表达的中文内容')
    }

    const totalStart = Date.now()
    const translateStart = Date.now()
    const { translated, alternatives } = await this.translateChineseToEnglish(
      clean,
      Boolean(options.speakToMeet),
    )
    const translateMs = Math.max(1, Date.now() - translateStart)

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
    let ttsMs: number | undefined
    if (options.speakToMeet && this.tabId) {
      try {
        const pipe = await this.speakClausesToMeet(translated)
        ttsResult = pipe.firstAudio
        ttsMs = pipe.ttsMs
        if (!pipe.allInjected) {
          entry.spokenToMeet = false
        }
      } catch (err) {
        entry.spokenToMeet = false
        this.emitState()
        throw err
      }
    } else if (options.speakToMeet || options.synthesize) {
      const ttsStart = Date.now()
      ttsResult = await this.generateEnglishSpeech(translated)
      ttsMs = Math.max(1, Date.now() - ttsStart)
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
      metrics: {
        translateMs,
        ...(ttsMs !== undefined ? { ttsMs } : {}),
        totalMs: Math.max(1, Date.now() - totalStart),
      },
    }
  }

  async transcribeAndTranslateAudio(
    audioBase64: string,
    mimeType: string,
    options: MeetingSpeakOptions = {},
  ): Promise<MeetingSpeakResult> {
    const cleanAudio = audioBase64.trim()
    if (!cleanAudio) {
      throw new Error('未采集到语音数据，请点击说话按钮重试')
    }

    try {
      const totalStart = Date.now()
      const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
      const asrApi = this.config.asrApi ?? DEFAULT_MEETING_COPILOT_CONFIG.asrApi!
      if (asrApi.mode === 'disabled') {
        throw new Error(
          '语音识别尚未开启，请在「会议同传 → 专属模型」中启用 Gemini 音频一体或 Whisper 兼容接口。',
        )
      }

      let zh = ''
      let en = ''
      let alternatives: string[] = []
      let asrMs: number | undefined
      let translateMs = 0

      if (asrApi.mode === 'gemini-multimodal') {
        const geminiProvider = this.buildDedicatedGeminiAsrProvider(asrApi)
        const gemStart = Date.now()
        const res = await transcribeAndTranslateWithGemini(geminiProvider, {
          audioBase64: cleanAudio,
          mimeType,
          tone: this.config.tone,
          recentHistory: this.transcript,
          fastSingle: Boolean(options.speakToMeet),
          fetchFn,
        })
        translateMs = Math.max(1, Date.now() - gemStart)
        zh = res.zh
        en = res.en
        alternatives = res.alternatives
      } else {
        const whisperProvider = this.buildDedicatedWhisperAsrProvider(asrApi)
        const asrStart = Date.now()
        zh = await transcribeWithOpenAiCompatible(whisperProvider, {
          audioBase64: cleanAudio,
          mimeType,
          model: asrApi.model,
          fetchFn,
        })
        asrMs = Math.max(1, Date.now() - asrStart)
        const trStart = Date.now()
        const translated = await this.translateChineseToEnglish(zh, Boolean(options.speakToMeet))
        translateMs = Math.max(1, Date.now() - trStart)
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
      let ttsMs: number | undefined
      if (options.speakToMeet && this.tabId) {
        try {
          const pipe = await this.speakClausesToMeet(en)
          ttsResult = pipe.firstAudio
          ttsMs = pipe.ttsMs
          if (!pipe.allInjected) {
            entry.spokenToMeet = false
          }
        } catch (err) {
          entry.spokenToMeet = false
          this.emitState()
          throw err
        }
      } else if (options.speakToMeet || options.synthesize) {
        const ttsStart = Date.now()
        ttsResult = await this.generateEnglishSpeech(en)
        ttsMs = Math.max(1, Date.now() - ttsStart)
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
        metrics: {
          ...(asrMs !== undefined ? { asrMs } : {}),
          translateMs,
          ...(ttsMs !== undefined ? { ttsMs } : {}),
          totalMs: Math.max(1, Date.now() - totalStart),
        },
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
    const pipe = await this.speakClausesToMeet(clean)
    if (!pipe.allInjected) {
      throw new Error('未能向 Google Meet 标签页发送语音指令，请刷新通话页面后重试')
    }
    this.lastError = undefined
    this.emitState()
    return true
  }

  async previewTts(enText: string): Promise<MeetingTtsPreviewResult> {
    const clean = enText.trim()
    if (!clean) throw new Error('请输入要试听的英文内容')
    return this.generateEnglishSpeech(clean)
  }

  sendTextToChat(text: string): boolean {
    const clean = text.trim()
    if (!clean || !this.tabId || !this.meetStatus.isMeetPage) return false
    return this.deps.sendTabCommand(this.tabId, { type: 'send-chat', text: clean })
  }

  setRealMicMuted(muted: boolean): boolean {
    this.meetStatus.realMicMutedByCopilot = muted
    this.emitState()
    if (!this.tabId) return false
    return this.deps.sendTabCommand(this.tabId, { type: 'set-real-mic-muted', muted })
  }

  injectPcmChunk(pcmBase64: string, sampleRate: number): boolean {
    if (!this.tabId || !this.meetStatus.isMeetPage) return false
    return this.deps.sendTabCommand(this.tabId, {
      type: 'inject-pcm',
      pcmBase64,
      sampleRate,
      muteRealMic: this.config.outgoingMicMode === 'mix' ? false : this.config.autoMuteMicDuringTts,
    })
  }

  commitRealtimeTurn(payload: MeetingRealtimeTranscriptCommit): MeetingCopilotState {
    const src = payload.sourceText.trim()
    const dst = payload.translatedText.trim()
    if (src || dst) {
      const entry: MeetingTranscriptEntry = {
        id: `tr_${randomUUID().slice(0, 8)}`,
        direction: 'outgoing',
        speaker: '我',
        sourceText: src || '（实时语音流）',
        translatedText: dst || '（语音直出）',
        sourceLang: 'zh',
        targetLang: 'en',
        timestamp: Date.now(),
        spokenToMeet: this.config.interactionMode === 'ai-speak' && this.meetStatus.isMeetPage,
      }
      this.transcript.push(entry)
      if (this.transcript.length > MAX_TRANSCRIPT_ENTRIES) {
        this.transcript = this.transcript.slice(-MAX_TRANSCRIPT_ENTRIES)
      }
      this.emitState()
    }
    return this.getState()
  }

  triggerMeetCaptions(): boolean {
    if (!this.tabId) return false
    return this.deps.sendTabCommand(this.tabId, { type: 'enable-captions' })
  }

  clearTranscript(): MeetingCopilotState {
    this.transcript = []
    this.liveCaption = null
    this.lastSummary = null
    this.lastError = undefined
    this.clearIncomingSpeechState()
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

    const provider = this.config.translateEngine === 'ai-provider' ? this.pickDedicatedTranslateProvider() : null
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
    const provider =
      this.config.translateEngine === 'ai-provider' ? this.pickDedicatedTranslateProvider() : null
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
    fastSingle = false,
  ): Promise<{ translated: string; alternatives: string[] }> {
    const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
    const provider =
      this.config.translateEngine === 'ai-provider' ? this.pickDedicatedTranslateProvider() : null
    if (provider) {
      try {
        return await translateWithLlm(provider, {
          text: zhText,
          direction: 'zh-to-en',
          tone: this.config.tone,
          recentHistory: this.transcript,
          fastSingle,
          fetchFn,
        })
      } catch {
        // Fallback smoothly to free translation
      }
    }
    const translated = await translateSingleText(zhText, 'en', fetchFn)
    return { translated, alternatives: [] }
  }

  private async speakClausesToMeet(enText: string): Promise<{
    firstAudio?: MeetingTtsPreviewResult
    ttsMs: number
    allInjected: boolean
  }> {
    const ttsStart = Date.now()
    const clauses = splitTextForTts(enText, 120)
    if (clauses.length === 0 || !this.tabId) {
      return { ttsMs: 0, allInjected: false }
    }
    const pendingAudio = clauses.map((clause) =>
      this.generateEnglishSpeech(clause).then(
        (audio) => ({ ok: true as const, audio }),
        (error) => ({ ok: false as const, error }),
      ),
    )
    let firstAudio: MeetingTtsPreviewResult | undefined
    let firstTtsMs = 0
    let allInjected = true
    const muteRealMic =
      this.config.outgoingMicMode === 'mix' ? false : this.config.autoMuteMicDuringTts

    for (let i = 0; i < pendingAudio.length; i += 1) {
      const res = await pendingAudio[i]!
      if (!res.ok) {
        throw res.error
      }
      const audio = res.audio
      if (i === 0) {
        firstAudio = audio
        firstTtsMs = Math.max(1, Date.now() - ttsStart)
      }
      const sent = this.deps.sendTabCommand(this.tabId, {
        type: 'inject-audio',
        audioBase64: audio.audioBase64,
        mimeType: audio.mimeType,
        rate: this.config.ttsRate,
        muteRealMic,
      })
      if (!sent) {
        allInjected = false
      }
    }
    return { firstAudio, ttsMs: firstTtsMs, allInjected }
  }

  async testConnection(stage: 'translate' | 'tts'): Promise<MeetingTestConnectionResult> {
    const startedAt = Date.now()
    const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
    try {
      if (stage === 'tts') {
        const ttsRes = await this.generateEnglishSpeech('Hello, ready for the meeting.')
        return {
          ok: ttsRes.audioBase64.length > 0,
          stage: 'tts',
          latencyMs: Math.max(1, Date.now() - startedAt),
          message:
            this.config.ttsApi?.mode === 'openai-tts'
              ? '专属英文 TTS 语音合成成功'
              : '免费英文 TTS 语音合成成功',
        }
      }

      const sampleInput = "Hello everyone, let's get started."
      if (this.config.translateEngine === 'ai-provider') {
        const provider = this.pickDedicatedTranslateProvider()
        if (!provider) {
          return {
            ok: false,
            stage: 'translate',
            latencyMs: Math.max(1, Date.now() - startedAt),
            message: '请先填写实时翻译的 API Key（本地端点除外）和模型名称',
          }
        }
        const res = await translateWithLlm(provider, {
          text: sampleInput,
          direction: 'en-to-zh',
          tone: this.config.tone,
          recentHistory: [],
          fetchFn,
        })
        return {
          ok: true,
          stage: 'translate',
          latencyMs: Math.max(1, Date.now() - startedAt),
          message: `专属模型 (${provider.model}) 连接成功`,
          sampleOutput: res.translated,
        }
      }

      const sampleOutput = await translateSingleText(sampleInput, 'zh-CN', fetchFn)
      return {
        ok: true,
        stage: 'translate',
        latencyMs: Math.max(1, Date.now() - startedAt),
        message: '免费翻译引擎连接成功',
        sampleOutput,
      }
    } catch (err) {
      return {
        ok: false,
        stage,
        latencyMs: Math.max(1, Date.now() - startedAt),
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }

  async flushIncomingSpeechNow(): Promise<void> {
    if (this.incomingSpeakTimer) {
      clearTimeout(this.incomingSpeakTimer)
      this.incomingSpeakTimer = null
    }
    const pending = this.pendingIncomingSpeak
    this.pendingIncomingSpeak = null
    if (!pending || !this.active) return
    const mode: MeetingIncomingAudioMode = this.config.incomingAudioMode ?? 'original'
    if (mode === 'original') return

    const fullText = pending.translatedText.trim()
    if (!fullText) return
    const prevSpoken = this.spokenIncomingByEntryId.get(pending.entryId) ?? ''
    if (prevSpoken === fullText) return
    let delta: string
    if (prevSpoken && fullText.startsWith(prevSpoken)) {
      delta = fullText.slice(prevSpoken.length).trim()
    } else if (prevSpoken && fullText.length <= prevSpoken.length + 3) {
      return
    } else {
      delta = fullText
    }
    if (delta.length < 2) return

    this.spokenIncomingByEntryId.set(pending.entryId, fullText)
    if (this.spokenIncomingByEntryId.size > 80) {
      const oldest = this.spokenIncomingByEntryId.keys().next().value
      if (oldest !== undefined) {
        this.spokenIncomingByEntryId.delete(oldest)
      }
    }

    const gen = this.incomingSpeakGen
    this.incomingSpeakChain = this.incomingSpeakChain
      .catch(() => undefined)
      .then(async () => {
        if (
          gen !== this.incomingSpeakGen ||
          !this.active ||
          (this.config.incomingAudioMode ?? 'original') === 'original'
        ) {
          return
        }
        try {
          const tts = await this.generateChineseSpeech(delta)
          if (
            gen !== this.incomingSpeakGen ||
            !this.active ||
            (this.config.incomingAudioMode ?? 'original') === 'original'
          ) {
            return
          }
          this.deps.onIncomingAudio?.({
            id: pending.entryId,
            speaker: pending.speaker,
            text: delta,
            audioBase64: tts.audioBase64,
            mimeType: tts.mimeType,
            rate: 1.12,
          })
        } catch {
          // Non-fatal: keep live subtitles working even if TTS endpoint temporarily fails
        }
      })
    await this.incomingSpeakChain
  }

  private scheduleIncomingChineseSpeak(
    entryId: string,
    speaker: string,
    translatedText: string,
  ): void {
    if (!this.active) return
    const mode: MeetingIncomingAudioMode = this.config.incomingAudioMode ?? 'original'
    if (mode === 'original') return
    const clean = translatedText.trim()
    if (clean.length < 2 || clean === '正在翻译…') return

    this.pendingIncomingSpeak = { entryId, speaker, translatedText: clean }
    if (this.incomingSpeakTimer) {
      clearTimeout(this.incomingSpeakTimer)
    }
    const prevSpoken = this.spokenIncomingByEntryId.get(entryId) ?? ''
    const delta =
      prevSpoken && clean.startsWith(prevSpoken) ? clean.slice(prevSpoken.length).trim() : clean
    const isTerminal = /[。！？!?]$/.test(clean)
    const isClauseEnd = delta.length >= 12 && /[，,；;：:]$/.test(delta)
    const delay = isTerminal || isClauseEnd ? 0 : (this.deps.incomingSpeakSettleMs ?? 420)
    this.incomingSpeakTimer = setTimeout(() => {
      void this.flushIncomingSpeechNow()
    }, delay)
  }

  private clearIncomingSpeechState(): void {
    this.incomingSpeakGen += 1
    if (this.incomingSpeakTimer) {
      clearTimeout(this.incomingSpeakTimer)
      this.incomingSpeakTimer = null
    }
    this.pendingIncomingSpeak = null
    this.spokenIncomingByEntryId.clear()
  }

  private syncTabAudioMix(restoreNormal: boolean): void {
    if (!this.tabId) return
    const outgoingMicMode: MeetingOutgoingMicMode = this.config.outgoingMicMode ?? 'ai-only'
    const outgoingRealMicVolume =
      outgoingMicMode === 'ai-only' ? 0 : (this.config.outgoingRealMicVolume ?? 0.15)
    const outgoingAiVolume = this.config.outgoingAiVolume ?? 1.0
    const incomingMode: MeetingIncomingAudioMode = this.config.incomingAudioMode ?? 'original'
    const incomingRemoteVolume =
      restoreNormal || !this.active || incomingMode === 'original'
        ? 1.0
        : incomingMode === 'zh-only'
          ? 0.0
          : (this.config.incomingOriginalVolume ?? 0.2)

    this.deps.sendTabCommand(this.tabId, {
      type: 'set-audio-mix',
      outgoingMicMode: restoreNormal ? 'ptt-mute' : outgoingMicMode,
      outgoingRealMicVolume: restoreNormal ? 1.0 : outgoingRealMicVolume,
      outgoingAiVolume,
      incomingRemoteVolume,
    })
  }

  private async generateChineseSpeech(zhText: string): Promise<MeetingTtsPreviewResult> {
    const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
    const ttsApi = this.config.ttsApi ?? DEFAULT_MEETING_COPILOT_CONFIG.ttsApi!
    if (ttsApi.mode === 'openai-tts' && (Boolean(ttsApi.apiKey?.trim()) || isLocalEndpoint(ttsApi.baseUrl))) {
      const ttsProvider: LLMProviderConfig = {
        id: 'meeting-zh-tts',
        name: 'Meeting Dedicated Chinese TTS',
        kind: 'openai-compatible',
        baseUrl: ttsApi.baseUrl,
        apiKey: ttsApi.apiKey?.trim() || undefined,
        model: ttsApi.model || 'gpt-4o-mini-tts',
        enabled: true,
      }
      try {
        return await synthesizeOpenAiTts(
          zhText,
          ttsProvider,
          ttsApi.voice || 'nova',
          fetchFn,
          ttsApi.model || 'gpt-4o-mini-tts',
        )
      } catch {
        // Fallback smoothly to free Chinese TTS
      }
    }
    return synthesizeChineseFreeTts(zhText, { fetchFn })
  }

  private async generateEnglishSpeech(enText: string): Promise<MeetingTtsPreviewResult> {
    const fetchFn = this.deps.getWorkspaceFetch(this.workspaceId ?? undefined)
    const ttsApi = this.config.ttsApi ?? DEFAULT_MEETING_COPILOT_CONFIG.ttsApi!
    const useDedicatedTts = ttsApi.mode === 'openai-tts' || this.config.ttsEngine === 'openai-tts'
    if (useDedicatedTts && (Boolean(ttsApi.apiKey?.trim()) || isLocalEndpoint(ttsApi.baseUrl))) {
      const ttsProvider: LLMProviderConfig = {
        id: 'meeting-tts',
        name: 'Meeting Dedicated TTS',
        kind: 'openai-compatible',
        baseUrl: ttsApi.baseUrl,
        apiKey: ttsApi.apiKey?.trim() || undefined,
        model: ttsApi.model || 'tts-1',
        enabled: true,
      }
      return synthesizeOpenAiTts(
        enText,
        ttsProvider,
        ttsApi.voice || this.config.ttsVoice || 'nova',
        fetchFn,
        ttsApi.model || 'tts-1',
      )
    }
    return synthesizeEnglishFreeTts(enText, {
      voice: this.config.ttsVoice,
      fetchFn,
    })
  }

  getDedicatedTranslateProvider(): LLMProviderConfig | null {
    return this.pickDedicatedTranslateProvider()
  }

  private pickDedicatedTranslateProvider(): LLMProviderConfig | null {
    const api = this.config.translateApi
    if (!api) return null
    const baseUrl = api.baseUrl.trim()
    const model = api.model.trim()
    const apiKey = api.apiKey?.trim() ?? ''
    if (!baseUrl || !model) return null
    if (!apiKey && !isLocalEndpoint(baseUrl)) return null
    return {
      id: 'meeting-translate',
      name: 'Meeting Dedicated Translate',
      kind: api.protocol === 'gemini' ? 'gemini' : 'openai-compatible',
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      model,
      enabled: true,
    }
  }

  private buildDedicatedGeminiAsrProvider(asrApi: MeetingAsrApiConfig): LLMProviderConfig {
    const translateFallback =
      this.config.translateApi?.protocol === 'gemini' ? this.config.translateApi : undefined
    const baseUrl = asrApi.baseUrl.trim() || translateFallback?.baseUrl || 'https://generativelanguage.googleapis.com/v1beta'
    const model =
      asrApi.model.trim() ||
      (/whisper/i.test(asrApi.model) ? '' : translateFallback?.model) ||
      'gemini-2.5-flash'
    const effectiveModel = /whisper/i.test(model) ? 'gemini-2.5-flash' : model
    const apiKey = asrApi.apiKey?.trim() || translateFallback?.apiKey?.trim() || ''
    if (!apiKey && !isLocalEndpoint(baseUrl)) {
      throw new Error(
        'Gemini 音频识别未配置专属 API Key，请在「会议同传 → 专属模型」中填写 Gemini Key。',
      )
    }
    return {
      id: 'meeting-asr-gemini',
      name: 'Meeting Dedicated Gemini ASR',
      kind: 'gemini',
      baseUrl: /api\.groq\.com/i.test(baseUrl)
        ? 'https://generativelanguage.googleapis.com/v1beta'
        : baseUrl,
      ...(apiKey ? { apiKey } : {}),
      model: effectiveModel,
      enabled: true,
    }
  }

  private buildDedicatedWhisperAsrProvider(asrApi: MeetingAsrApiConfig): LLMProviderConfig {
    const baseUrl = asrApi.baseUrl.trim()
    const model = asrApi.model.trim() || 'whisper-large-v3-turbo'
    const apiKey = asrApi.apiKey?.trim() ?? ''
    if (!baseUrl || (!apiKey && !isLocalEndpoint(baseUrl))) {
      throw new Error(
        'Whisper 语音识别未配置专属 API Key 或本地端点，请在「会议同传 → 专属模型」中完善配置。',
      )
    }
    return {
      id: 'meeting-asr-whisper',
      name: 'Meeting Dedicated Whisper ASR',
      kind: 'openai-compatible',
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      model,
      enabled: true,
    }
  }

  private syncRealtimeAuth(): void {
    const rt = this.config.realtimeApi
    if (!rt || rt.provider === 'off') {
      this.deps.onRealtimeAuthChange?.(null)
      return
    }
    let host = ''
    try {
      host = new URL(rt.endpoint).hostname
    } catch {
      this.deps.onRealtimeAuthChange?.(null)
      return
    }
    const key =
      rt.apiKey?.trim() ||
      (rt.provider === 'gemini-live' && this.config.translateApi?.protocol === 'gemini'
        ? this.config.translateApi.apiKey?.trim()
        : '') ||
      ''
    if (!key) {
      this.deps.onRealtimeAuthChange?.(null)
      return
    }
    if (rt.provider === 'gemini-live') {
      this.deps.onRealtimeAuthChange?.({
        host,
        headers: { 'x-goog-api-key': key },
      })
      return
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
    }
    if (host.toLowerCase() === 'api.openai.com') {
      headers['OpenAI-Beta'] = 'realtime=v1'
    }
    this.deps.onRealtimeAuthChange?.({ host, headers })
  }

  private decryptParsedConfigKeys(parsed: Partial<MeetingCopilotConfig>): Partial<MeetingCopilotConfig> {
    const out = { ...parsed }
    if (out.translateApi) {
      out.translateApi = {
        ...out.translateApi,
        apiKey: this.decryptApiKey(out.translateApi.apiKey),
      }
    }
    if (out.asrApi) {
      out.asrApi = {
        ...out.asrApi,
        apiKey: this.decryptApiKey(out.asrApi.apiKey),
      }
    }
    if (out.ttsApi) {
      out.ttsApi = {
        ...out.ttsApi,
        apiKey: this.decryptApiKey(out.ttsApi.apiKey),
      }
    }
    if (out.realtimeApi) {
      out.realtimeApi = {
        ...out.realtimeApi,
        apiKey: this.decryptApiKey(out.realtimeApi.apiKey),
      }
    }
    return out
  }

  private encryptApiKey(value?: string): string | undefined {
    const clean = value?.trim()
    if (!clean) return undefined
    if (!this.deps.cipher || clean.startsWith(ENCRYPTED_KEY_PREFIX)) return clean
    return `${ENCRYPTED_KEY_PREFIX}${this.deps.cipher.encrypt(clean)}`
  }

  private decryptApiKey(value?: string): string | undefined {
    const clean = value?.trim()
    if (!clean) return undefined
    if (!clean.startsWith(ENCRYPTED_KEY_PREFIX)) return clean
    if (!this.deps.cipher) return undefined
    try {
      return this.deps.cipher.decrypt(clean.slice(ENCRYPTED_KEY_PREFIX.length))
    } catch {
      return undefined
    }
  }

  private makeCacheKey(direction: string, text: string): string {
    const apiSig = this.config.translateApi
      ? `${this.config.translateApi.protocol}:${this.config.translateApi.model}`
      : 'default'
    return `${direction}:${this.config.translateEngine}:${apiSig}:${text}`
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
    const toPersist = cloneMeetingConfig(this.config)
    if (toPersist.translateApi) {
      toPersist.translateApi.apiKey = this.encryptApiKey(toPersist.translateApi.apiKey)
    }
    if (toPersist.asrApi) {
      toPersist.asrApi.apiKey = this.encryptApiKey(toPersist.asrApi.apiKey)
    }
    if (toPersist.ttsApi) {
      toPersist.ttsApi.apiKey = this.encryptApiKey(toPersist.ttsApi.apiKey)
    }
    if (toPersist.realtimeApi) {
      toPersist.realtimeApi.apiKey = this.encryptApiKey(toPersist.realtimeApi.apiKey)
    }
    const serialized = JSON.stringify(toPersist, null, 2) + '\n'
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
