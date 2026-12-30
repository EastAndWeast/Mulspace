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

  it('masks sensitive input values by default and only allows allowlisted non-sensitive controls', () => {
    const makeEl = (opts: {
      tagName: string
      attrs?: Record<string, string>
      value?: string
      innerText?: string
      maxLength?: number
    }) => ({
      tagName: opts.tagName,
      value: opts.value ?? '',
      innerText: opts.innerText ?? '',
      maxLength: opts.maxLength ?? -1,
      getAttribute: (k: string) => opts.attrs?.[k] ?? null,
      getBoundingClientRect: () => ({ width: 100, height: 24 }),
    })

    const nodes = [
      makeEl({ tagName: 'INPUT', attrs: { type: 'password', 'aria-label': 'Password' }, value: 's3cr3t' }),
      makeEl({ tagName: 'INPUT', attrs: { autocomplete: 'cc-number', 'aria-label': 'Card' }, value: '4111-1111' }),
      makeEl({ tagName: 'INPUT', attrs: { autocomplete: 'one-time-code', 'aria-label': 'OTP' }, value: '123456' }),
      makeEl({
        tagName: 'INPUT',
        attrs: { type: 'tel', inputmode: 'numeric', 'aria-label': '短信动态码' },
        maxLength: 6,
        value: '654321',
      }),
      makeEl({ tagName: 'INPUT', attrs: { type: 'text', 'aria-label': 'API Key' }, value: 'sk-live-secret' }),
      makeEl({ tagName: 'INPUT', attrs: { type: 'text', 'aria-label': 'Username' }, value: 'alice' }),
      makeEl({ tagName: 'TEXTAREA', attrs: { 'aria-label': 'Notes' }, value: 'private notes' }),
      makeEl({ tagName: 'INPUT', attrs: { type: 'search', 'aria-label': 'Search' }, value: 'playwright' }),
      makeEl({ tagName: 'SELECT', attrs: { 'aria-label': 'Country' }, value: 'CN' }),
    ]

    const fn = new Function(
      'document',
      `return ${buildSnapshotIsolatedScript().replace(/^return\s*/, '')}`,
    )
    const res = fn({
      querySelectorAll: () => nodes,
      querySelector: () => null,
      body: { innerText: 'Test form' },
    }) as { elements: Array<{ name: string; value?: string }> }

    const byName = new Map(res.elements.map((e) => [e.name, e.value]))
    expect(byName.get('Password')).toBeUndefined()
    expect(byName.get('Card')).toBeUndefined()
    expect(byName.get('OTP')).toBeUndefined()
    expect(byName.get('短信动态码')).toBeUndefined()
    expect(byName.get('API Key')).toBeUndefined()
    expect(byName.get('Username')).toBeUndefined()
    expect(byName.get('Notes')).toBeUndefined()
    expect(byName.get('Search')).toBe('playwright')
    expect(byName.get('Country')).toBe('CN')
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
    await expect(
      bridge.typeRef('tab_1', 'wb_2', 'hello', 'false' as unknown as boolean),
    ).rejects.toThrow(/submit/)
    await expect(
      bridge.typeRef('tab_1', 123 as unknown as string, 'hello', false),
    ).rejects.toThrow(/非法的元素引用/)
    expect(execMain).not.toHaveBeenCalled()
  })

  it('supports openTab, switchTab with workspace isolation, and resized takeScreenshot', async () => {
    const createTab = vi.fn(async (input: { workspaceId: string; url?: string; activate?: boolean }) => ({
      id: 'tab_new',
      workspaceId: input.workspaceId,
      url: input.url ?? 'about:blank',
    }))
    const activateTab = vi.fn(async () => undefined)
    const resize = vi.fn(() => ({
      toJPEG: () => Buffer.from('resized-jpeg'),
    }))
    const httpWc = {
      isDestroyed: () => false,
      getURL: () => 'https://example.com',
      capturePage: vi.fn(async () => ({
        getSize: () => ({ width: 1920, height: 1080 }),
        resize,
        toJPEG: () => Buffer.from('orig-jpeg'),
      })),
    }
    const nonHttpWc = {
      isDestroyed: () => false,
      getURL: () => 'file:///etc/passwd',
      capturePage: vi.fn(),
    }

    const bridge = new ElectronCdpAutomationBridge(
      {
        getTabs: () => [],
        getActiveTabId: () => 'tab_1',
        createTab,
        activateTab,
        updateTabMeta: async () => undefined,
      } as unknown as TabLifecycleManager,
      {
        getPrimaryWindowId: () => 'win_1',
        getWorkspaceIdForTab: (id: string) => (id === 'tab_ws2' ? 'ws_2' : 'ws_1'),
        getTabWebContents: (id: string) => (id === 'tab_local' ? nonHttpWc : httpWc),
        navigate: vi.fn(),
      } as unknown as BrowserWindowManager,
    )

    const opened = await bridge.openTab('ws_1', 'https://example.org', true)
    expect(opened).toEqual({ tabId: 'tab_new', url: 'https://example.org/' })
    expect(createTab).toHaveBeenCalledWith(
      { workspaceId: 'ws_1', url: 'https://example.org/', activate: true },
      'win_1',
    )

    await expect(bridge.switchTab('ws_1', 'tab_ws2')).rejects.toThrow(/不属于当前工作区/)
    expect(activateTab).not.toHaveBeenCalled()
    await expect(bridge.switchTab('ws_1', 'tab_1')).resolves.toContain('tab_1')
    expect(activateTab).toHaveBeenCalledWith('ws_1', 'tab_1', 'win_1')

    const shot = await bridge.takeScreenshot('tab_1')
    expect(resize).toHaveBeenCalledWith({ width: 1280 })
    expect(shot).toEqual({
      dataBase64: Buffer.from('resized-jpeg').toString('base64'),
      mimeType: 'image/jpeg',
    })
    await expect(bridge.takeScreenshot('tab_local')).rejects.toThrow(/http\/https/)
  })
})
