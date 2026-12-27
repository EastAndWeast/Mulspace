import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: vi.fn(),
  },
}))

import {
  PLATFORM_SELECTORS,
  containsChineseText,
  createTripleSpaceTracker,
  detectImPlatform,
  parseCssColorLuminance,
  shouldAutoTranslateOutgoingDraft,
  shouldTranslateIncomingText,
  trimTrailingTripleSpace,
} from '../im-translator.js'

describe('im-translator preload helpers', () => {
  it('detects Slack, Telegram Web, and WhatsApp Web accurately', () => {
    expect(detectImPlatform('https://app.slack.com/client/T01/C02')).toBe('slack')
    expect(detectImPlatform('https://web.telegram.org/k/')).toBe('telegram')
    expect(detectImPlatform('https://web.whatsapp.com/')).toBe('whatsapp')
    expect(detectImPlatform('https://meet.google.com/abc-def')).toBeNull()
    expect(PLATFORM_SELECTORS.slack.messageSelector).toContain('[data-qa="message-text"]')
    expect(PLATFORM_SELECTORS.slack.messageSelector).toContain('.p-rich_text_block')
    expect(PLATFORM_SELECTORS.slack.sendButtonSelector).toContain('texty_send_button')
  })

  it('detects Chinese text accurately for Enter auto-translation gating', () => {
    expect(containsChineseText('明天把合同发过去')).toBe(true)
    expect(containsChineseText('明天发 contract 给客户')).toBe(true)
    expect(containsChineseText('Hello world')).toBe(false)
    expect(containsChineseText('OK @Bruce 123')).toBe(false)
  })

  it('prevents Japanese/Korean Kanji re-translation loops in auto-enter mode', () => {
    expect(shouldAutoTranslateOutgoingDraft('明天把合同发过去', 'en')).toBe(true)
    expect(shouldAutoTranslateOutgoingDraft('明天把合同发过去', 'ja')).toBe(true)
    expect(shouldAutoTranslateOutgoingDraft('明天把合同发过去', 'ko')).toBe(true)
    expect(shouldAutoTranslateOutgoingDraft('明日の会議時間を確認してください', 'ja')).toBe(false)
    expect(shouldAutoTranslateOutgoingDraft('契約書를 보냈습니다', 'ko')).toBe(false)
    expect(shouldAutoTranslateOutgoingDraft('Hello team', 'en')).toBe(false)
  })

  it('filters Chinese-only messages, URLs, and timestamps from incoming batch translation', () => {
    expect(shouldTranslateIncomingText('We will send funds via domestic wire transfer.')).toBe(true)
    expect(shouldTranslateIncomingText('Morning typically 2-3 hours through local Wire max @Bruce')).toBe(
      true,
    )
    expect(shouldTranslateIncomingText('已经收到款项，谢谢！')).toBe(false)
    expect(shouldTranslateIncomingText('https://example.com/path')).toBe(false)
    expect(shouldTranslateIncomingText('12:30 PM')).toBe(false)
    expect(shouldTranslateIncomingText('@Bruce')).toBe(false)
    expect(shouldTranslateIncomingText('👍👍🎉')).toBe(false)
    expect(shouldTranslateIncomingText('明天用 Telegram 沟通')).toBe(false)
    expect(shouldTranslateIncomingText('明日の会議時間を確認してください')).toBe(true)
    expect(shouldTranslateIncomingText('了解しました')).toBe(true)
  })

  it('triggers on 3 rapid spaces only outside IME composition and strips trailing spaces', () => {
    const tracker = createTripleSpaceTracker(850)
    expect(tracker.onKey(' ', false, 1000)).toBe(false)
    expect(tracker.onKey(' ', false, 1200)).toBe(false)
    expect(tracker.onKey(' ', false, 1450)).toBe(true)

    // Slow pauses reset counter
    expect(tracker.onKey(' ', false, 3000)).toBe(false)
    expect(tracker.onKey(' ', false, 3100)).toBe(false)
    expect(tracker.onKey(' ', false, 4500)).toBe(false)

    // IME composing ignores space presses
    tracker.reset()
    expect(tracker.onKey(' ', true, 5000)).toBe(false)
    expect(tracker.onKey(' ', true, 5100)).toBe(false)
    expect(tracker.onKey(' ', false, 5200)).toBe(false)

    expect(trimTrailingTripleSpace('明天上午发合同   ')).toBe('明天上午发合同')
  })

  it('parses CSS color luminance and alpha accurately so transparent backgrounds are not treated as dark', () => {
    const transparent = parseCssColorLuminance('rgba(0, 0, 0, 0)')
    expect(transparent).not.toBeNull()
    expect(transparent?.alpha).toBe(0)

    const light = parseCssColorLuminance('rgb(255, 255, 255)')
    expect(light).not.toBeNull()
    expect(light?.alpha).toBe(1)
    expect(light!.luminance).toBeGreaterThan(250)

    const dark = parseCssColorLuminance('rgb(26, 29, 33)')
    expect(dark).not.toBeNull()
    expect(dark?.alpha).toBe(1)
    expect(dark!.luminance).toBeLessThan(40)
  })
})
