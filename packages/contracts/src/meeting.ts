import type { TabId, WorkspaceId } from './workspace.js'

export type MeetingTone = 'business' | 'technical' | 'casual'
export type MeetingTranslateEngine = 'free' | 'ai-provider'
export type MeetingAsrEngine = 'auto' | 'gemini-audio' | 'openai-audio'
export type MeetingTtsEngine = 'free-tts' | 'openai-tts'
export type MeetingCaptionFontSize = 'sm' | 'md' | 'lg'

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
      type: 'set-real-mic-muted'
      muted: boolean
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
