import type { Tab } from '@wb/contracts'
import type { TabLifecycleManager } from '@wb/tab-lifecycle'
import { describe, expect, it, vi } from 'vitest'
import {
  AI_ISOLATED_WORLD_ID,
  buildClickRefIsolatedScript,
  buildSnapshotIsolatedScript,
  buildTypeRefIsolatedScript,
  ElectronCdpAutomationBridge,
} from '../cdp-bridge.js'
import type { BrowserWindowManager } from '../window-manager.js'

describe('cdp-bridge security guardrails', () => {
  it('generates isolated-world scripts that avoid data-wb-ref DOM attributes and block password typing', () => {
    const snapScript = buildSnapshotIsolatedScript()
    expect(snapScript).not.toContain('setAttribute(\'data-wb-ref\'')
    expect(snapScript).toContain('__mulspaceAiRefMap')

    const clickScript = buildClickRefIsolatedScript('wb_1')
    expect(clickScript).toContain('__mulspaceAiRefMap')
    expect(clickScript).not.toContain('data-wb-ref')

    const typeScript = buildTypeRefIsolatedScript('wb_1', 'hello', false)
    expect(typeScript).toContain('BLOCKED_PASSWORD')
    expect(typeScript).toContain('current-password')
  })

  it('executes snapshot, click, type, and scroll only inside AI_ISOLATED_WORLD_ID and throws on password inputs', async () => {
    const execIsolated = vi.fn(async (_worldId: number, _scripts: Array<{ code: string }>) => {
      const code = _scripts[0]?.code ?? ''
      if (code.includes('BLOCKED_PASSWORD')) return 'BLOCKED_PASSWORD'
      if (code.includes('textExcerpt')) {
        return { elements: [{ ref: 'wb_1', role: 'password', name: 'Password' }], textExcerpt: 'Login' }
      }
      return true
    })
    const execMain = vi.fn(() => {
      throw new Error('must not call main-world executeJavaScript')
    })

    const fakeWc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.com/login',
      getTitle: () => 'Login',
      executeJavaScriptInIsolatedWorld: execIsolated,
      executeJavaScript: execMain,
    }

    const fakeTab: Tab = {
      id: 'tab_1',
      workspaceId: 'ws_1',
      url: 'https://example.com/login',
      title: 'Login',
      state: 'active',
      pinned: false,
      muted: false,
      audible: false,
      loading: false,
      canGoBack: false,
      canGoForward: false,
      aiBusy: false,
      lockedFromDiscard: false,
      lastActiveAt: Date.now(),
    }

    const bridge = new ElectronCdpAutomationBridge(
      {
        getTabs: () => [fakeTab],
        getActiveTabId: () => 'tab_1',
        updateTabMeta: async () => undefined,
      } as unknown as TabLifecycleManager,
      {
        getWorkspaceIdForTab: () => 'ws_1',
        getTabWebContents: () => fakeWc,
        navigate: vi.fn(),
      } as unknown as BrowserWindowManager,
    )

    const snap = await bridge.getAccessibilitySnapshot('tab_1')
    expect(snap.elements).toHaveLength(1)
    expect(execIsolated).toHaveBeenCalledWith(AI_ISOLATED_WORLD_ID, expect.any(Array))
    expect(execMain).not.toHaveBeenCalled()

    await expect(bridge.typeRef('tab_1', 'wb_1', 'hunter2', false)).rejects.toThrow(
      /禁止 AI 向密码框/,
    )
    expect(execMain).not.toHaveBeenCalled()

    await bridge.clickRef('tab_1', 'wb_2')
    await bridge.scroll('tab_1', 'down', 300)
    expect(execMain).not.toHaveBeenCalled()
  })
})
