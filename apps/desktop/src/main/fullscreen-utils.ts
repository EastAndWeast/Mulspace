import type { TabId, ViewportBounds } from '@wb/contracts'

export interface HtmlFullscreenState {
  htmlFullscreenTabId: TabId | null
  wasFullScreenBeforeHtmlFs: boolean
}

export function computeEffectiveTabBounds(
  state: HtmlFullscreenState,
  tabId: TabId,
  viewportBounds: ViewportBounds,
  contentSize: [number, number],
): ViewportBounds {
  if (state.htmlFullscreenTabId === tabId) {
    return {
      x: 0,
      y: 0,
      width: Math.max(100, Math.round(contentSize[0] ?? viewportBounds.width)),
      height: Math.max(100, Math.round(contentSize[1] ?? viewportBounds.height)),
    }
  }
  return viewportBounds
}

export function enterHtmlFullscreenState(
  prev: HtmlFullscreenState,
  tabId: TabId,
  isWindowCurrentlyFullScreen: boolean,
): { next: HtmlFullscreenState; shouldEnterWindowFullScreen: boolean } {
  const wasFullScreen =
    prev.htmlFullscreenTabId !== null
      ? prev.wasFullScreenBeforeHtmlFs
      : isWindowCurrentlyFullScreen
  return {
    next: {
      htmlFullscreenTabId: tabId,
      wasFullScreenBeforeHtmlFs: wasFullScreen,
    },
    shouldEnterWindowFullScreen: !isWindowCurrentlyFullScreen,
  }
}

export function leaveHtmlFullscreenState(
  prev: HtmlFullscreenState,
  tabId: TabId,
  skipWindowRestore = false,
): { changed: boolean; next: HtmlFullscreenState; shouldExitWindowFullScreen: boolean } {
  if (prev.htmlFullscreenTabId !== tabId) {
    return {
      changed: false,
      next: prev,
      shouldExitWindowFullScreen: false,
    }
  }
  return {
    changed: true,
    next: {
      htmlFullscreenTabId: null,
      wasFullScreenBeforeHtmlFs: false,
    },
    shouldExitWindowFullScreen: !skipWindowRestore && !prev.wasFullScreenBeforeHtmlFs,
  }
}
