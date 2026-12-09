import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { resetRateLimiterForTest, type FeedbackWorkerEnv } from '../index.js'

function makeRequest(body: unknown, ip = '1.2.3.4', path = '/api/feedback', method = 'POST'): Request {
  return new Request(`https://feedback.tianao1128.top${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
    },
    ...(method === 'GET' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
}

const VALID_BODY = {
  category: 'bug',
  title: '视频播放黑屏',
  description: '打开实验页面后右侧 3D 正常但左侧视频区域黑屏',
  contact: 'wx: wangwei',
  pageUrl: 'http://139.9.230.147:20080/#/main/home',
  appVersion: '1.0.27',
  platform: 'win32/x64',
  electronVersion: '45.5.0',
  chromeVersion: '146.0.0.0',
}

describe('mulspace-feedback worker', () => {
  beforeEach(() => {
    resetRateLimiterForTest()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('responds to /health with channel status flags', async () => {
    const res = await worker.fetch(makeRequest(undefined, '1.1.1.1', '/health', 'GET'), {
      GITHUB_FEEDBACK_TOKEN: 'ghp_test',
      FEEDBACK_EMAIL: { send: vi.fn() },
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      service: 'mulspace-feedback',
      githubConfigured: true,
      emailConfigured: true,
    })
  })

  it('creates a GitHub Issue on primary channel when token succeeds', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ number: 42, html_url: 'https://github.com/EastAndWeast/Mulspace/issues/42' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const emailSend = vi.fn()

    const res = await worker.fetch(makeRequest(VALID_BODY), {
      GITHUB_FEEDBACK_TOKEN: 'ghp_test',
      GITHUB_REPO: 'EastAndWeast/Mulspace',
      FEEDBACK_EMAIL: { send: emailSend },
    })

    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({
      ok: true,
      channel: 'github',
      issueNumber: 42,
      issueUrl: 'https://github.com/EastAndWeast/Mulspace/issues/42',
      referenceId: '#42',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(emailSend).not.toHaveBeenCalled()
  })

  it('falls back to email automatically when GitHub API returns an error', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Bad credentials', { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    const emailSend = vi.fn().mockResolvedValue({ messageId: 'msg_1' })

    const res = await worker.fetch(makeRequest(VALID_BODY), {
      GITHUB_FEEDBACK_TOKEN: 'ghp_expired',
      FEEDBACK_EMAIL: { send: emailSend },
    })

    expect(res.status).toBe(201)
    const json = (await res.json()) as { ok: boolean; channel: string; referenceId: string }
    expect(json.ok).toBe(true)
    expect(json.channel).toBe('email')
    expect(json.referenceId).toMatch(/^FB-/)
    expect(emailSend).toHaveBeenCalledTimes(1)
    const sentArg = emailSend.mock.calls[0]![0] as { to: string; subject: string; text: string }
    expect(sentArg.to).toBe('tianao1128@outlook.com')
    expect(sentArg.subject).toContain('视频播放黑屏')
    expect(sentArg.text).toContain('1.0.27')
  })

  it('sends directly via email when no GitHub token is configured', async () => {
    const emailSend = vi.fn().mockResolvedValue({ messageId: 'msg_2' })
    const res = await worker.fetch(makeRequest(VALID_BODY), {
      FEEDBACK_EMAIL: { send: emailSend },
    })
    expect(res.status).toBe(201)
    const json = (await res.json()) as { ok: boolean; channel: string }
    expect(json).toMatchObject({ ok: true, channel: 'email' })
    expect(emailSend).toHaveBeenCalledTimes(1)
  })

  it('returns 503 when both GitHub and email fail', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))
    const env: FeedbackWorkerEnv = {
      GITHUB_FEEDBACK_TOKEN: 'ghp_test',
      FEEDBACK_EMAIL: {
        send: vi.fn().mockRejectedValue(new Error('email quota exceeded')),
      },
    }
    const res = await worker.fetch(makeRequest(VALID_BODY), env)
    expect(res.status).toBe(503)
  })

  it('drops honeypot submissions with 202 and enforces per-IP rate limits', async () => {
    const emailSend = vi.fn()
    const honeyRes = await worker.fetch(
      makeRequest({ ...VALID_BODY, website: 'http://spam.example' }, '9.9.9.9'),
      { FEEDBACK_EMAIL: { send: emailSend } },
    )
    expect(honeyRes.status).toBe(202)
    expect(emailSend).not.toHaveBeenCalled()

    const env: FeedbackWorkerEnv = { FEEDBACK_EMAIL: { send: vi.fn().mockResolvedValue({}) } }
    for (let i = 0; i < 6; i += 1) {
      const okRes = await worker.fetch(makeRequest(VALID_BODY, '8.8.8.8'), env)
      expect(okRes.status).toBe(201)
    }
    const limitedRes = await worker.fetch(makeRequest(VALID_BODY, '8.8.8.8'), env)
    expect(limitedRes.status).toBe(429)
  })
})
