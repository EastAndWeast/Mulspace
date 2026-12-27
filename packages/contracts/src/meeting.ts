import type { TabId, WorkspaceId } from './workspace.js'

export type MeetingTone = 'business' | 'technical' | 'casual'
export type MeetingTranslateEngine = 'free' | 'ai-provider'
export type MeetingAsrEngine = 'auto' | 'gemini-audio' | 'openai-audio'
export type MeetingTtsEngine = 'free-tts' | 'openai-tts'
export type MeetingCaptionFontSize = 'sm' | 'md' | 'lg'
export type MeetingInteractionMode = 'listen' | 'prompt' | 'ai-speak'
export type MeetingApiProtocol = 'gemini' | 'openai-compatible'
export type MeetingAsrMode = 'disabled' | 'gemini-multimodal' | 'openai-whisper'
export type MeetingTtsMode = 'free-tts' | 'openai-tts'
export type MeetingOutgoingMicMode = 'ai-only' | 'ptt-mute' | 'mix'
export type MeetingIncomingAudioMode = 'original' | 'ducked-zh' | 'zh-only'
export type MeetingRealtimeProvider = 'off' | 'gemini-live' | 'openai-realtime' | 'zhipu-realtime'

export interface MeetingRealtimeApiConfig {
  provider: MeetingRealtimeProvider
  endpoint: string
  model: string
  voice: string
  apiKey?: string
}

export interface MeetingRealtimeTranscriptCommit {
  sourceText: string
  translatedText: string
  ttfaMs?: number
}

export interface MeetingIncomingAudioEvent {
  id: string
  speaker: string
  text: string
  audioBase64: string
  mimeType: string
  rate: number
}

export interface MeetingTranslateApiConfig {
  protocol: MeetingApiProtocol
  baseUrl: string
  model: string
  apiKey?: string
}

export interface MeetingAsrApiConfig {
  mode: MeetingAsrMode
  baseUrl: string
  model: string
  apiKey?: string
}

export interface MeetingTtsApiConfig {
  mode: MeetingTtsMode
  baseUrl: string
  model: string
  voice: string
  apiKey?: string
}

export interface MeetingTestConnectionResult {
  ok: boolean
  stage: 'translate' | 'tts'
  latencyMs: number
  message: string
  sampleOutput?: string
}

export interface MeetingTranscriptEntry {
  id: string
  direction: 'incoming' | 'outgoing'
  speaker: string
  sourceText: string
  translatedText: string
  sourceLang: 'en' | 'zh'
  targetLang: 'zh' | 'en'
  timestamp: number
  spokenToMeet?: boolean
  sentToChat?: boolean
}

export interface MeetingCopilotConfig {
  translateEngine: MeetingTranslateEngine
  providerId?: string
  asrEngine: MeetingAsrEngine
  ttsEngine: MeetingTtsEngine
  ttsVoice: string
  ttsRate: number
  tone: MeetingTone
  autoMuteMicDuringTts: boolean
  autoSpeakAfterTranslate: boolean
  autoEnableMeetCaptions: boolean
  overlayOpacity: number
  captionFontSize: MeetingCaptionFontSize
  interactionMode?: MeetingInteractionMode
  presetId?: string
  translateApi?: MeetingTranslateApiConfig
  asrApi?: MeetingAsrApiConfig
  ttsApi?: MeetingTtsApiConfig
  realtimeApi?: MeetingRealtimeApiConfig
  outgoingMicMode?: MeetingOutgoingMicMode
  outgoingRealMicVolume?: number
  outgoingAiVolume?: number
  incomingAudioMode?: MeetingIncomingAudioMode
  incomingOriginalVolume?: number
  hideOverlayFromScreenShare?: boolean
}

export interface MeetingVirtualMicStatus {
  attachedTabId: TabId | null
  attachedUrl: string | null
  isMeetPage: boolean
  hookInstalled: boolean
  micStreamReady: boolean
  captionsDetected: boolean
  aiSpeaking: boolean
  realMicMutedByCopilot: boolean
}

export interface MeetingLiveCaption {
  speaker: string
  sourceText: string
  translatedText: string
  updatedAt: number
  latencyMs?: number
}

export interface MeetingLatencyMetrics {
  asrMs?: number
  translateMs: number
  ttsMs?: number
  totalMs: number
}

export interface MeetingCopilotState {
  active: boolean
  overlayVisible: boolean
  workspaceId: WorkspaceId | null
  tabId: TabId | null
  config: MeetingCopilotConfig
  meetStatus: MeetingVirtualMicStatus
  transcript: MeetingTranscriptEntry[]
  liveCaption: MeetingLiveCaption | null
  lastSummary: string | null
  lastError?: string
}

export interface MeetingSpeakOptions {
  synthesize?: boolean
  speakToMeet?: boolean
  sendToChat?: boolean
}

export interface MeetingSpeakResult {
  entry: MeetingTranscriptEntry
  alternatives: string[]
  audioBase64?: string
  audioMimeType?: string
  metrics?: MeetingLatencyMetrics
}

export interface MeetingTtsPreviewResult {
  audioBase64: string
  mimeType: string
}

export interface TabMeetingCaptionPayload {
  speaker: string
  text: string
  url: string
}

export interface TabMeetingStatusPayload {
  hookInstalled: boolean
  micStreamReady: boolean
  captionsDetected: boolean
  aiSpeaking: boolean
  realMicMutedByCopilot: boolean
  url: string
}

export type TabMeetingCommand =
  | {
      type: 'inject-audio'
      audioBase64: string
      mimeType: string
      rate: number
      muteRealMic: boolean
    }
  | {
      type: 'inject-pcm'
      pcmBase64: string
      sampleRate: number
      muteRealMic: boolean
    }
  | {
      type: 'set-real-mic-muted'
      muted: boolean
    }
  | {
      type: 'stop-audio'
    }
  | {
      type: 'set-audio-mix'
      outgoingMicMode: MeetingOutgoingMicMode
      outgoingRealMicVolume: number
      outgoingAiVolume: number
      incomingRemoteVolume: number
    }
  | {
      type: 'send-chat'
      text: string
    }
  | {
      type: 'enable-captions'
    }
  | {
      type: 'probe-status'
    }
