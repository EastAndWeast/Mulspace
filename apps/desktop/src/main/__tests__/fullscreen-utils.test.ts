import { describe, expect, it } from 'vitest'
import {
  computeEffectiveTabBounds,
  enterHtmlFullscreenState,
  leaveHtmlFullscreenState,
  type HtmlFullscreenState,
} from '../fullscreen-utils.js'

const NORMAL_BOUNDS = { x: 64, y: 88, width: 1316, height: 764 }

describe('fullscreen-utils', () => {
  it('enters and exits OS fullscreen while expanding active tab to cover entire window', () => {
    const initial: HtmlFullscreenState = {
      htmlFullscreenTabId: null,
      wasFullScreenBeforeHtmlFs: false,
    }

    const entered = enterHtmlFullscreenState(initial, 'tab_video', false)
    expect(entered.shouldEnterWindowFullScreen).toBe(true)
    expect(entered.next).toEqual({
      htmlFullscreenTabId: 'tab_video',
      wasFullScreenBeforeHtmlFs: false,
    })

    expect(computeEffectiveTabBounds(entered.next, 'tab_video', NORMAL_BOUNDS, [1920, 1080])).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    })
    expect(computeEffectiveTabBounds(entered.next, 'tab_other', NORMAL_BOUNDS, [1920, 1080])).toEqual(
      NORMAL_BOUNDS,
    )

    const leftMismatch = leaveHtmlFullscreenState(entered.next, 'tab_other')
    expect(leftMismatch.changed).toBe(false)
    expect(leftMismatch.shouldExitWindowFullScreen).toBe(false)

    const left = leaveHtmlFullscreenState(entered.next, 'tab_video')
    expect(left.changed).toBe(true)
    expect(left.shouldExitWindowFullScreen).toBe(true)
    expect(left.next).toEqual({
      htmlFullscreenTabId: null,
      wasFullScreenBeforeHtmlFs: false,
    })
    expect(computeEffectiveTabBounds(left.next, 'tab_video', NORMAL_BOUNDS, [1920, 1080])).toEqual(
      NORMAL_BOUNDS,
    )
  })

  it('preserves OS fullscreen state if the window was already fullscreen beforehand', () => {
    const initial: HtmlFullscreenState = {
      htmlFullscreenTabId: null,
      wasFullScreenBeforeHtmlFs: false,
    }

    const entered = enterHtmlFullscreenState(initial, 'tab_video', true)
    expect(entered.shouldEnterWindowFullScreen).toBe(false)
    expect(entered.next.wasFullScreenBeforeHtmlFs).toBe(true)

    const left = leaveHtmlFullscreenState(entered.next, 'tab_video')
    expect(left.changed).toBe(true)
    expect(left.shouldExitWindowFullScreen).toBe(false)

    const skipRestore = leaveHtmlFullscreenState(
      { htmlFullscreenTabId: 'tab_video', wasFullScreenBeforeHtmlFs: false },
      'tab_video',
      true,
    )
    expect(skipRestore.shouldExitWindowFullScreen).toBe(false)
  })
})
