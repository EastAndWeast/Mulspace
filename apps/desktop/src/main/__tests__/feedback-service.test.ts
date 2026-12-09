import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getFeedbackDiagnostics,
  redactCrashLogExcerpt,
  sanitizeFeedbackPageUrl,
  submitFeedback,
} from '../feedback-service.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!
    await rm(d, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('feedback-service', () => {
  it('sanitizes page URLs by masking sensitive query parameters and stripping credentials', () => {
    expect(
      sanitizeFeedbackPageUrl(
        'https://user:secret@example.com/app?token=abc123&tab=live&password=xyz',
      ),
    ).toBe('https://example.com/app?token=***&tab=live&password=***')
    expect(sanitizeFeedbackPageUrl('file:///etc/passwd')).toBeUndefined()
    expect(sanitizeFeedbackPageUrl('mulspace://newtab')).toBeUndefined()
  })

  it('redacts user home paths and tokens in crash logs', () => {
    const raw = [
      'Error at /Users/wangwei/Desktop/app/index.js',
      'Win path C:\\Users\\Administrator\\AppData\\Local\\Temp',
      'Authorization: Bearer my_secret_token_999',
    ].join('\n')
    const out = redactCrashLogExcerpt(raw)
    expect(out).not.toContain('wangwei')
    expect(out).not.toContain('Administrator')
    expect(out).not.toContain('my_secret_token_999')
    expect(out).toContain('/Users/***')
    expect(out).toContain('C:\\Users\\***')
  })

  it('collects diagnostics and submits sanitized feedback payload', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-fb-test-'))
    tempDirs.push(dir)
    const logPath = join(dir, 'crash.log')
    await writeFile(logPath, '[2026-12-09] path=/Users/alice/crash\n', 'utf8')

    const meta = {
      appVersion: '1.0.27',
      platform: 'darwin/arm64',
      electronVersion: '45.5.0',
      chromeVersion: '146.0.0.0',
    }
    const diag = await getFeedbackDiagnostics(logPath, meta)
    expect(diag.hasCrashLog).toBe(true)
    expect(diag.crashLogExcerpt).toContain('/Users/***')

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          channel: 'github',
          issueNumber: 12,
          issueUrl: 'https://github.com/EastAndWeast/Mulspace/issues/12',
          referenceId: '#12',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const result = await submitFeedback(
      {
        category: 'site-compat',
        title: '直播黑屏',
        description: '打开平台视频黑屏',
        pageUrl: 'http://139.9.230.147:20080/#/main?token=secret123',
        includeCrashLog: true,
      },
      { crashLogPath: logPath, meta, fetchFn: fetchMock, endpoint: 'https://feedback.tianao1128.top/api/feedback' },
    )

    expect(result.referenceId).toBe('#12')
    expect(result.channel).toBe('github')
    const sent = JSON.parse(fetchMock.mock.calls[0]![1].body as string) as Record<string, string>
    expect(sent.pageUrl).toBe('http://139.9.230.147:20080/#/main?token=***')
    expect(sent.pageUrl).not.toContain('secret123')
    expect(sent.crashLogExcerpt).not.toContain('alice')
  })
})
