import type { AgentA2UICard, Tab, TabId, WorkspaceId } from '@wb/contracts'

export interface AccessibilityElementRef {
  ref: string
  role: string
  name: string
  value?: string
}

export interface PageSnapshotResult {
  tabId: TabId
  url: string
  title: string
  elements: AccessibilityElementRef[]
  textExcerpt: string
  snapshotToken?: string
  captchaSignals?: string[]
}

export interface ICdpAutomationBridge {
  listWorkspaceTabs(workspaceId: WorkspaceId): Tab[]
  getActiveTabId(workspaceId: WorkspaceId): TabId | null
  getTabWorkspaceId(tabId: TabId): WorkspaceId | undefined
  setTabAiBusy(workspaceId: WorkspaceId, tabId: TabId, busy: boolean): Promise<void> | void
  getAccessibilitySnapshot(tabId: TabId): Promise<PageSnapshotResult>
  clickRef(tabId: TabId, ref: string): Promise<string>
  typeRef(tabId: TabId, ref: string, text: string, submit?: boolean): Promise<string>
  scroll(tabId: TabId, direction: 'up' | 'down', amount?: number): Promise<string>
  navigate(tabId: TabId, url: string): Promise<string>
  openTab?(
    workspaceId: WorkspaceId,
    url?: string,
    activate?: boolean,
  ): Promise<{ tabId: TabId; url: string }>
  switchTab?(workspaceId: WorkspaceId, tabId: TabId): Promise<string>
  takeScreenshot?(tabId: TabId): Promise<{ dataBase64: string; mimeType: 'image/jpeg' | 'image/png' }>
}

const TAKEOVER_PATTERNS = [
  /\brecaptcha\b/i,
  /g-recaptcha/i,
  /h-?captcha/i,
  /cf-turnstile/i,
  /geetest/i,
  /tcaptcha/i,
  /challenge-platform/i,
  /verify you are human/i,
  /attention required!?\s*\|\s*cloudflare/i,
  /拖动滑块完成|点击完成拼图验证|请完成人机(?:验证|校验)|需要人机(?:验证|校验)|图形验证码/,
  /two-factor authentication/i,
  /\b2fa\b.*(?:code|verify|required)/i,
  /两步验证/,
]

export function detectHumanTakeoverNeeded(
  input: string | PageSnapshotResult,
  options?: { resumeNonce?: string },
): AgentA2UICard | null {
  let matchedSource: string | null = null
  if (typeof input !== 'string' && Array.isArray(input.captchaSignals) && input.captchaSignals.length > 0) {
    matchedSource = `DOM:${input.captchaSignals[0]}`
  } else {
    const text =
      typeof input === 'string' ? input : `${input.title}\n${input.url}\n${input.textExcerpt}`
    const matched = TAKEOVER_PATTERNS.find((rx) => rx.test(text))
    if (matched) {
      matchedSource = matched.source
    }
  }
  if (!matchedSource) return null

  const actionId = options?.resumeNonce
    ? `resume-after-takeover:${options.resumeNonce}`
    : 'resume-after-takeover'

  return {
    surfaceId: `takeover_${Date.now()}`,
    title: '需要人工接管（安全护栏暂停）',
    badge: 'Human-in-the-loop',
    nodes: [
      {
        type: 'text',
        id: 'reason',
        tone: 'body',
        text: '检测到当前页面包含验证码组件、人机校验挑战或二次验证（2FA）。遵循安全规则，AI 已自动暂停操作，请您在浏览器主窗口手动完成后点击确认继续。',
      },
      {
        type: 'kv-list',
        id: 'meta',
        items: [{ label: '触发信号', value: matchedSource, badge: '安全暂停' }],
      },
      {
        type: 'action-row',
        id: 'actions',
        actions: [{ id: actionId, label: '我已完成验证，一次性继续操作', variant: 'filled' }],
      },
    ],
  }
}
