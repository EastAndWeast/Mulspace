import type {
  FeedbackDiagnosticsInfo,
  SubmitFeedbackInput,
  SubmitFeedbackResult,
} from '@wb/contracts'
import { readFile } from 'node:fs/promises'

export const DEFAULT_FEEDBACK_ENDPOINT = 'https://feedback.tianao1128.top/api/feedback'

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'key',
  'api_key',
  'apikey',
  'secret',
  'password',
  'passwd',
  'pwd',
  'auth',
  'code',
  'session',
  'sessionid',
  'sid',
  'ticket',
])

export interface FeedbackMeta {
  appVersion: string
  platform: string
  electronVersion: string
  chromeVersion: string
}

export interface SubmitFeedbackDeps {
  crashLogPath: string
  meta: FeedbackMeta
  fetchFn?: typeof fetch
  endpoint?: string
}

export function resolveFeedbackEndpoint(env = process.env): string {
  const override = env.MULSPACE_FEEDBACK_URL?.trim()
  if (override && /^https?:\/\//i.test(override)) {
    return override
  }
  return DEFAULT_FEEDBACK_ENDPOINT
}

export function sanitizeFeedbackPageUrl(rawUrl?: string): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined
  const trimmed = rawUrl.trim()
  if (!trimmed) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined
    }
    parsed.username = ''
    parsed.password = ''
    for (const [k] of [...parsed.searchParams.entries()]) {
      if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) {
        parsed.searchParams.set(k, '***')
      }
    }
    if (parsed.hash) {
      parsed.hash = parsed.hash.replace(
        /([?#&])([A-Za-z0-9_]+)=([^&#]*)/g,
        (full, sep: string, k: string) =>
          SENSITIVE_QUERY_KEYS.has(k.toLowerCase()) ? `${sep}${k}=***` : full,
      )
    }
    return parsed.toString().slice(0, 1024)
  } catch {
    return undefined
  }
}

export function redactCrashLogExcerpt(raw: string, maxChars = 3500): string {
  if (!raw) return ''
  const tail = raw.length > maxChars ? raw.slice(-maxChars) : raw
  return tail
    .replace(/\/Users\/[^/\s]+/g, '/Users/***')
    .replace(/\/home\/[^/\s]+/g, '/home/***')
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, 'C:\\Users\\***')
    .replace(/(Bearer\s+|gh[pousr]_|sk-)[A-Za-z0-9._-]+/gi, '$1***')
    .trim()
}

export async function getFeedbackDiagnostics(
  crashLogPath: string,
  meta: FeedbackMeta,
): Promise<FeedbackDiagnosticsInfo> {
  let crashLogExcerpt: string | undefined
  try {
    const raw = await readFile(crashLogPath, 'utf8')
    const cleaned = redactCrashLogExcerpt(raw)
    if (cleaned) {
      crashLogExcerpt = cleaned
    }
  } catch {
    // No crash log present yet
  }
  return {
    appVersion: meta.appVersion,
    platform: meta.platform,
    electronVersion: meta.electronVersion,
    chromeVersion: meta.chromeVersion,
    hasCrashLog: Boolean(crashLogExcerpt),
    ...(crashLogExcerpt ? { crashLogExcerpt } : {}),
  }
}

export async function submitFeedback(
  input: SubmitFeedbackInput,
  deps: SubmitFeedbackDeps,
): Promise<SubmitFeedbackResult> {
  const endpoint = deps.endpoint ?? resolveFeedbackEndpoint()
  const fetchImpl = deps.fetchFn ?? fetch

  const pageUrl = sanitizeFeedbackPageUrl(input.pageUrl)
  let crashLogExcerpt: string | undefined
  if (input.includeCrashLog) {
    const diag = await getFeedbackDiagnostics(deps.crashLogPath, deps.meta)
    crashLogExcerpt = diag.crashLogExcerpt
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)

  let response: Response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Mulspace-Client': `desktop/${deps.meta.appVersion}`,
      },
      body: JSON.stringify({
        category: input.category,
        title: input.title,
        description: input.description,
        ...(input.contact ? { contact: input.contact } : {}),
        ...(pageUrl ? { pageUrl } : {}),
        appVersion: deps.meta.appVersion,
        platform: deps.meta.platform,
        electronVersion: deps.meta.electronVersion,
        chromeVersion: deps.meta.chromeVersion,
        ...(crashLogExcerpt ? { crashLogExcerpt } : {}),
      }),
      signal: controller.signal,
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('提交超时，请检查网络连接后重试')
    }
    throw new Error(`提交反馈失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    clearTimeout(timer)
  }

  const payload = (await response.json().catch(() => null)) as {
    ok?: boolean
    channel?: 'github' | 'email'
    referenceId?: string
    issueNumber?: number
    issueUrl?: string
    error?: string
  } | null

  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error || `反馈提交失败（HTTP ${response.status}）`)
  }

  return {
    ok: true,
    channel: payload.channel === 'github' ? 'github' : 'email',
    referenceId: payload.referenceId || '已受理',
    ...(typeof payload.issueNumber === 'number' ? { issueNumber: payload.issueNumber } : {}),
    ...(typeof payload.issueUrl === 'string' ? { issueUrl: payload.issueUrl } : {}),
  }
}
