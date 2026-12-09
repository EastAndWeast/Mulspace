export type FeedbackCategory = 'bug' | 'site-compat' | 'feature' | 'other'

export interface FeedbackDiagnosticsInfo {
  appVersion: string
  platform: string
  electronVersion: string
  chromeVersion: string
  hasCrashLog: boolean
  crashLogExcerpt?: string
}

export interface SubmitFeedbackInput {
  category: FeedbackCategory
  title: string
  description: string
  contact?: string
  pageUrl?: string
  includeCrashLog?: boolean
}

export interface SubmitFeedbackResult {
  ok: true
  channel: 'github' | 'email'
  referenceId: string
  issueNumber?: number
  issueUrl?: string
}
