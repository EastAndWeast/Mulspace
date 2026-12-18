export type FeedbackCategory = 'bug' | 'site-compat' | 'feature' | 'other'

export interface SendEmailBindingLike {
  send(message: unknown): Promise<unknown>
}

export interface FeedbackWorkerEnv {
  GITHUB_FEEDBACK_TOKEN?: string
  GITHUB_REPO?: string
  FEEDBACK_TO_EMAIL?: string
  FEEDBACK_FROM_EMAIL?: string
  FEEDBACK_EMAIL?: SendEmailBindingLike
}

export interface NormalizedFeedbackPayload {
  category: FeedbackCategory
  title: string
  description: string
  contact?: string
  pageUrl?: string
  appVersion: string
  platform: string
  electronVersion?: string
  chromeVersion?: string
  crashLogExcerpt?: string
}

const VALID_CATEGORIES = new Set<FeedbackCategory>(['bug', 'site-compat', 'feature', 'other'])
const CATEGORY_META: Record<FeedbackCategory, { titleTag: string; ghLabel: string; zhLabel: string }> = {
  bug: { titleTag: 'Bug', ghLabel: 'bug', zhLabel: 'Bug 反馈' },
  'site-compat': { titleTag: 'SiteCompat', ghLabel: 'site-compat', zhLabel: '网站兼容问题' },
  feature: { titleTag: 'Feature', ghLabel: 'enhancement', zhLabel: '功能建议' },
  other: { titleTag: 'Feedback', ghLabel: 'feedback', zhLabel: '其他反馈' },
}

const RATE_WINDOW_MS = 10 * 60 * 1000
const RATE_LIMIT_MAX = 6
const ipRequests = new Map<string, number[]>()

export function resetRateLimiterForTest(): void {
  ipRequests.clear()
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Mulspace-Client',
      'Cache-Control': 'no-store',
    },
  })
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

function wrapBase64Lines(b64: string, width = 76): string {
  const out: string[] = []
  for (let i = 0; i < b64.length; i += width) {
    out.push(b64.slice(i, i + width))
  }
  return out.join('\r\n')
}

function buildRawRfc5322Message(
  from: string,
  to: string,
  subject: string,
  plainBody: string,
): string {
  const encodedSubject = `=?UTF-8?B?${encodeUtf8Base64(subject)}?=`
  const bodyB64 = wrapBase64Lines(encodeUtf8Base64(plainBody))
  const msgId = `<feedback-${Date.now()}-${Math.random().toString(36).slice(2, 10)}@tianao1128.top>`
  const encodedFromName = `=?UTF-8?B?${encodeUtf8Base64('Mulspace 反馈')}?=`
  return [
    `From: ${encodedFromName} <${from}>`,
    `To: <${to}>`,
    `Subject: ${encodedSubject}`,
    `Message-ID: ${msgId}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    bodyB64,
    '',
  ].join('\r\n')
}

function checkRateLimit(ip: string, now = Date.now()): boolean {
  const timestamps = ipRequests.get(ip) ?? []
  const recent = timestamps.filter((t) => now - t < RATE_WINDOW_MS)
  if (recent.length >= RATE_LIMIT_MAX) {
    ipRequests.set(ip, recent)
    return false
  }
  recent.push(now)
  ipRequests.set(ip, recent)
  if (ipRequests.size > 1000) {
    for (const [k, list] of ipRequests.entries()) {
      if (list.every((t) => now - t >= RATE_WINDOW_MS)) {
        ipRequests.delete(k)
      }
    }
  }
  return true
}

function normalizeOptionalString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, maxLen)
}

function validateAndParsePayload(
  raw: unknown,
): { honeypot: boolean } | { error: string } | { data: NormalizedFeedbackPayload } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: '请求格式无效' }
  }
  const obj = raw as Record<string, unknown>

  // Silent honeypot drop for bots
  if (typeof obj.website === 'string' && obj.website.trim().length > 0) {
    return { honeypot: true }
  }

  const category = obj.category
  if (typeof category !== 'string' || !VALID_CATEGORIES.has(category as FeedbackCategory)) {
    return { error: '反馈分类无效' }
  }

  const title = typeof obj.title === 'string' ? obj.title.trim() : ''
  if (title.length < 2 || title.length > 120) {
    return { error: '标题长度须在 2 到 120 个字符之间' }
  }

  const description = typeof obj.description === 'string' ? obj.description.trim() : ''
  if (description.length < 4 || description.length > 4000) {
    return { error: '问题描述长度须在 4 到 4000 个字符之间' }
  }

  const appVersion = typeof obj.appVersion === 'string' ? obj.appVersion.trim().slice(0, 64) : ''
  const platform = typeof obj.platform === 'string' ? obj.platform.trim().slice(0, 64) : ''
  if (!appVersion || !platform) {
    return { error: '缺少客户端版本或平台信息' }
  }

  let pageUrl: string | undefined
  if (typeof obj.pageUrl === 'string' && obj.pageUrl.trim()) {
    const candidate = obj.pageUrl.trim().slice(0, 1024)
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        pageUrl = parsed.toString()
      }
    } catch {
      return { error: '附带的页面 URL 格式无效' }
    }
  }

  return {
    data: {
      category: category as FeedbackCategory,
      title,
      description,
      contact: normalizeOptionalString(obj.contact, 120),
      pageUrl,
      appVersion,
      platform,
      electronVersion: normalizeOptionalString(obj.electronVersion, 64),
      chromeVersion: normalizeOptionalString(obj.chromeVersion, 64),
      crashLogExcerpt: normalizeOptionalString(obj.crashLogExcerpt, 4096),
    },
  }
}

function buildMarkdownBody(data: NormalizedFeedbackPayload, sourceNote?: string): string {
  const meta = CATEGORY_META[data.category]
  const lines = [
    `### 反馈分类`,
    `${meta.zhLabel} (\`${data.category}\`)`,
    '',
    `### 问题描述`,
    data.description,
    '',
    `### 运行环境与上下文`,
    `- **Mulspace 版本**：\`${data.appVersion}\``,
    `- **系统平台**：\`${data.platform}\``,
  ]
  if (data.electronVersion) {
    lines.push(`- **Electron**：\`${data.electronVersion}\``)
  }
  if (data.chromeVersion) {
    lines.push(`- **Chromium**：\`${data.chromeVersion}\``)
  }
  if (data.pageUrl) {
    lines.push(`- **相关页面**：${data.pageUrl}`)
  }
  if (data.contact) {
    lines.push(`- **客户联系方式**：${data.contact}`)
  }
  if (sourceNote) {
    lines.push(`- **投递说明**：${sourceNote}`)
  }
  if (data.crashLogExcerpt) {
    lines.push('', '<details>', '<summary>最近运行/崩溃日志摘要（已脱敏）</summary>', '', '```text', data.crashLogExcerpt, '```', '</details>')
  }
  return lines.join('\n')
}

function buildEmailBodies(
  data: NormalizedFeedbackPayload,
  referenceId: string,
  fallbackReason?: string,
): { subject: string; text: string; html: string } {
  const meta = CATEGORY_META[data.category]
  const subject = `[Mulspace ${meta.titleTag}] ${data.title} (${referenceId})`
  const note = fallbackReason
    ? `GitHub 自动创建未成功（${fallbackReason}），已自动转为邮件直投`
    : '已通过无感邮件通道投递'
  const text = buildMarkdownBody(data, note)
  const html = [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.6;color:#18181b;max-width:680px;">`,
    `<h2 style="margin:0 0 12px;">[${escapeHtml(meta.zhLabel)}] ${escapeHtml(data.title)}</h2>`,
    `<p style="color:#52525b;font-size:13px;margin:0 0 16px;">追踪编号：<strong>${escapeHtml(referenceId)}</strong> · ${escapeHtml(note)}</p>`,
    `<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;white-space:pre-wrap;margin-bottom:16px;">${escapeHtml(data.description)}</div>`,
    `<ul style="padding-left:18px;font-size:13px;color:#334155;">`,
    `<li><strong>Mulspace 版本</strong>：${escapeHtml(data.appVersion)}</li>`,
    `<li><strong>系统平台</strong>：${escapeHtml(data.platform)}</li>`,
    data.electronVersion ? `<li><strong>Electron</strong>：${escapeHtml(data.electronVersion)}</li>` : '',
    data.chromeVersion ? `<li><strong>Chromium</strong>：${escapeHtml(data.chromeVersion)}</li>` : '',
    data.pageUrl ? `<li><strong>相关页面</strong>：${escapeHtml(data.pageUrl)}</li>` : '',
    data.contact ? `<li><strong>客户联系方式</strong>：${escapeHtml(data.contact)}</li>` : '',
    `</ul>`,
    data.crashLogExcerpt
      ? `<h4 style="margin:16px 0 6px;">最近日志摘要（已脱敏）</h4><pre style="background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow:auto;font-size:12px;">${escapeHtml(data.crashLogExcerpt)}</pre>`
      : '',
    `</div>`,
  ]
    .filter(Boolean)
    .join('')
  return { subject, text, html }
}

async function createGitHubIssue(
  env: FeedbackWorkerEnv,
  data: NormalizedFeedbackPayload,
): Promise<{ issueNumber: number; issueUrl: string }> {
  const token = env.GITHUB_FEEDBACK_TOKEN?.trim()
  if (!token) {
    throw new Error('GitHub token not configured')
  }
  const repo = env.GITHUB_REPO?.trim() || 'EastAndWeast/Mulspace'
  const meta = CATEGORY_META[data.category]
  const issueTitle = `[${meta.titleTag}] ${data.title}`
  const body = buildMarkdownBody(data)
  const endpoint = `https://api.github.com/repos/${repo}/issues`

  const postIssue = async (labels?: string[]): Promise<Response> =>
    fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'Mulspace-Feedback-Worker/1.0',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify(labels ? { title: issueTitle, body, labels } : { title: issueTitle, body }),
    })

  let res = await postIssue(['user-feedback', meta.ghLabel])
  if (res.status === 422) {
    res = await postIssue(undefined)
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`GitHub API ${res.status}: ${errText.slice(0, 200)}`)
  }
  const created = (await res.json()) as { number?: number; html_url?: string }
  if (typeof created.number !== 'number' || typeof created.html_url !== 'string') {
    throw new Error('GitHub API returned incomplete issue payload')
  }
  return { issueNumber: created.number, issueUrl: created.html_url }
}

async function sendViaEmailBinding(
  env: FeedbackWorkerEnv,
  data: NormalizedFeedbackPayload,
  referenceId: string,
  fallbackReason?: string,
): Promise<void> {
  if (!env.FEEDBACK_EMAIL) {
    throw new Error('FEEDBACK_EMAIL binding is not configured')
  }
  const toEmail = env.FEEDBACK_TO_EMAIL?.trim() || 'tianao1128@outlook.com'
  const fromEmail = env.FEEDBACK_FROM_EMAIL?.trim() || 'feedback@tianao1128.top'
  const { subject, text, html } = buildEmailBodies(data, referenceId, fallbackReason)

  try {
    await env.FEEDBACK_EMAIL.send({
      from: fromEmail,
      to: toEmail,
      subject,
      text,
      html,
    })
  } catch (err) {
    // Older Email Routing send_email bindings require an EmailMessage instance with raw RFC 5322 MIME
    if (!(err instanceof TypeError)) {
      throw err
    }
    const cfEmailModule = 'cloudflare:email'
    const cfEmail = (await import(/* @vite-ignore */ cfEmailModule)) as {
      EmailMessage?: new (from: string, to: string, raw: string) => unknown
    }
    if (!cfEmail?.EmailMessage) {
      throw err
    }
    const raw = buildRawRfc5322Message(fromEmail, toEmail, subject, text)
    await env.FEEDBACK_EMAIL.send(new cfEmail.EmailMessage(fromEmail, toEmail, raw))
  }
}

export default {
  async fetch(request: Request, env: FeedbackWorkerEnv): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Mulspace-Client',
        },
      })
    }

    const url = new URL(request.url)
    if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
      return jsonResponse({
        ok: true,
        service: 'mulspace-feedback',
        githubConfigured: Boolean(env.GITHUB_FEEDBACK_TOKEN?.trim()),
        emailConfigured: Boolean(env.FEEDBACK_EMAIL),
      })
    }

    if (request.method !== 'POST' || url.pathname !== '/api/feedback') {
      return jsonResponse({ ok: false, error: 'Not Found' }, 404)
    }

    const ip =
      request.headers.get('CF-Connecting-IP')?.trim() ||
      request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
      'unknown'
    if (!checkRateLimit(ip)) {
      return jsonResponse({ ok: false, error: '提交过于频繁，请 10 分钟后再试' }, 429)
    }

    const contentLength = Number(request.headers.get('Content-Length') || '0')
    if (Number.isFinite(contentLength) && contentLength > 32 * 1024) {
      return jsonResponse({ ok: false, error: '反馈内容过大，请精简后再试' }, 413)
    }

    let parsedJson: unknown
    try {
      parsedJson = await request.json()
    } catch {
      return jsonResponse({ ok: false, error: '无法解析 JSON 请求体' }, 400)
    }

    const validated = validateAndParsePayload(parsedJson)
    if ('honeypot' in validated) {
      return jsonResponse({ ok: true, channel: 'email', referenceId: 'FB-ACCEPTED' }, 202)
    }
    if ('error' in validated) {
      return jsonResponse({ ok: false, error: validated.error }, 400)
    }

    const data = validated.data
    let githubFailureReason: string | undefined

    if (env.GITHUB_FEEDBACK_TOKEN?.trim()) {
      try {
        const created = await createGitHubIssue(env, data)
        return jsonResponse(
          {
            ok: true,
            channel: 'github',
            issueNumber: created.issueNumber,
            issueUrl: created.issueUrl,
            referenceId: `#${created.issueNumber}`,
          },
          201,
        )
      } catch (err) {
        githubFailureReason = err instanceof Error ? err.message : String(err)
        console.error(
          JSON.stringify({
            level: 'warn',
            event: 'github_issue_create_failed',
            message: githubFailureReason,
          }),
        )
      }
    }

    const fallbackRef = `FB-${Date.now().toString(36).toUpperCase()}`
    try {
      await sendViaEmailBinding(env, data, fallbackRef, githubFailureReason)
      return jsonResponse(
        {
          ok: true,
          channel: 'email',
          referenceId: fallbackRef,
        },
        201,
      )
    } catch (emailErr) {
      const emailErrMsg = emailErr instanceof Error ? emailErr.message : String(emailErr)
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'feedback_delivery_failed',
          githubFailureReason,
          emailErrMsg,
        }),
      )
      return jsonResponse(
        {
          ok: false,
          error: '反馈服务暂时不可用，请稍后重试或联系技术支持',
        },
        503,
      )
    }
  },
}
