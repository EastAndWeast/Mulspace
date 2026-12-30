import { randomUUID } from 'node:crypto'
import {
  assertSafeAiNavigationUrlAsync,
  type AccessibilityElementRef,
  type ICdpAutomationBridge,
  type PageSnapshotResult,
} from '@wb/ai-runtime'
import type { Tab, TabId, WorkspaceId } from '@wb/contracts'
import type { TabLifecycleManager } from '@wb/tab-lifecycle'
import type { WebContents } from 'electron'
import type { BrowserWindowManager } from './window-manager.js'

export const AI_ISOLATED_WORLD_ID = 905

export function buildSnapshotIsolatedScript(): string {
  return `(() => {
    const selectors = 'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"]';
    const nodes = Array.from(document.querySelectorAll(selectors)).slice(0, 60);
    const refMap = new Map();
    const elements = [];
    nodes.forEach((el, idx) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const ref = 'wb_' + (idx + 1);
      refMap.set(ref, el);
      const role = el.getAttribute('role') || el.tagName.toLowerCase();
      const name = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.getAttribute('name') || '').trim().slice(0, 80);
      const typeAttr = (el.getAttribute('type') || '').toLowerCase();
      const autoAttr = (el.getAttribute('autocomplete') || '').toLowerCase();
      const inputModeAttr = (el.getAttribute('inputmode') || '').toLowerCase();
      const metaText = [
        el.getAttribute('name') || '',
        el.getAttribute('id') || '',
        el.getAttribute('aria-label') || '',
        el.getAttribute('placeholder') || '',
        autoAttr,
      ].join(' ');
      const maxLen = typeof el.maxLength === 'number' ? el.maxLength : -1;
      const isShortCodeInput = el.tagName === 'INPUT' && maxLen > 0 && maxLen <= 8;
      const isSensitiveMeta = /(?:password|passcode|otp|one[-_ ]?time|pin|cvv|cvc|csc|credit[-_ ]?card|card[-_ ]?num|api[-_ ]?key|secret|token|验证码|动态码|口令|密码|卡号|密钥)/i.test(metaText);
      const isSecret =
        typeAttr === 'password' ||
        autoAttr.includes('current-password') ||
        autoAttr.includes('new-password') ||
        autoAttr.includes('one-time-code') ||
        autoAttr.includes('cc-') ||
        inputModeAttr === 'numeric' ||
        isShortCodeInput ||
        isSensitiveMeta;
      const safeInputTypes = ['search', 'checkbox', 'radio', 'range', 'color', 'date', 'time', 'month', 'week'];
      const isAllowlistedValue =
        !isSecret &&
        (el.tagName === 'SELECT' || (el.tagName === 'INPUT' && safeInputTypes.includes(typeAttr)));
      elements.push({
        ref,
        role,
        name,
        value: isAllowlistedValue && 'value' in el ? String(el.value || '').slice(0, 60) : undefined,
      });
    });
    globalThis.__mulspaceAiRefMap = refMap;
    const textExcerpt = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 1800);
    const captchaSelectors = [
      'iframe[src*="recaptcha"]',
      '.g-recaptcha',
      'iframe[src*="hcaptcha"]',
      '.h-captcha',
      'iframe[src*="turnstile"]',
      '.cf-turnstile',
      '.geetest_holder',
      '.tcaptcha-transform',
      '#challenge-form',
      '#challenge-running',
    ];
    const captchaSignals = [];
    for (const sel of captchaSelectors) {
      if (document.querySelector(sel)) {
        captchaSignals.push(sel);
      }
    }
    return { elements, textExcerpt, captchaSignals };
  })();`
}

export function buildClickRefIsolatedScript(ref: string): string {
  const escaped = JSON.stringify(ref)
  return `(() => {
    const refMap = globalThis.__mulspaceAiRefMap;
    const el = refMap instanceof Map ? refMap.get(${escaped}) : undefined;
    if (!el || !el.isConnected) return false;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.click();
    return true;
  })();`
}

export function buildTypeRefIsolatedScript(ref: string, text: string, submit: boolean): string {
  const escapedRef = JSON.stringify(ref)
  const escapedText = JSON.stringify(text)
  return `(() => {
    const refMap = globalThis.__mulspaceAiRefMap;
    const el = refMap instanceof Map ? refMap.get(${escapedRef}) : undefined;
    if (!el || !el.isConnected) return 'NOT_FOUND';
    const tag = (el.tagName || '').toUpperCase();
    const typeAttr = (el.getAttribute?.('type') || el.type || '').toLowerCase();
    const autoAttr = (el.getAttribute?.('autocomplete') || '').toLowerCase();
    if (
      tag === 'INPUT' &&
      (typeAttr === 'password' ||
        autoAttr.includes('current-password') ||
        autoAttr.includes('new-password') ||
        autoAttr.includes('one-time-code'))
    ) {
      return 'BLOCKED_PASSWORD';
    }
    el.focus();
    if ('value' in el) {
      el.value = ${escapedText};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      el.textContent = ${escapedText};
    }
    if (${submit === true ? 'true' : 'false'} && el.form) {
      el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
    }
    return 'OK';
  })();`
}

export class ElectronCdpAutomationBridge implements ICdpAutomationBridge {
  constructor(
    private readonly tabLifecycle: TabLifecycleManager,
    private readonly windowManager: BrowserWindowManager,
  ) {}

  listWorkspaceTabs(workspaceId: WorkspaceId): Tab[] {
    return this.tabLifecycle.getTabs(workspaceId)
  }

  getActiveTabId(workspaceId: WorkspaceId): TabId | null {
    return this.tabLifecycle.getActiveTabId(workspaceId)
  }

  getTabWorkspaceId(tabId: TabId): WorkspaceId | undefined {
    return this.windowManager.getWorkspaceIdForTab(tabId)
  }

  async setTabAiBusy(workspaceId: WorkspaceId, tabId: TabId, busy: boolean): Promise<void> {
    this.windowManager.setTabAiBusyState?.(tabId, busy)
    await this.tabLifecycle.updateTabMeta(workspaceId, tabId, { aiBusy: busy })
  }

  async getAccessibilitySnapshot(tabId: TabId): Promise<PageSnapshotResult> {
    const wc = this.requireHttpWebContents(tabId)
    const url = wc.getURL()
    const title = wc.getTitle()

    const domResult = (await wc.executeJavaScriptInIsolatedWorld(AI_ISOLATED_WORLD_ID, [
      { code: buildSnapshotIsolatedScript() },
    ])) as { elements: AccessibilityElementRef[]; textExcerpt: string; captchaSignals?: string[] }

    return {
      tabId,
      url,
      title,
      elements: domResult?.elements ?? [],
      textExcerpt: domResult?.textExcerpt ?? '',
      snapshotToken: randomUUID(),
      captchaSignals: Array.isArray(domResult?.captchaSignals) ? domResult.captchaSignals : [],
    }
  }

  async clickRef(tabId: TabId, ref: string): Promise<string> {
    if (!/^wb_\d+$/.test(ref)) {
      throw new Error('非法的元素引用 ID')
    }
    const wc = this.requireHttpWebContents(tabId)
    this.windowManager.markTabAiNavigation?.(tabId)
    const ok = (await wc.executeJavaScriptInIsolatedWorld(AI_ISOLATED_WORLD_ID, [
      { code: buildClickRefIsolatedScript(ref) },
    ])) as boolean
    return ok ? `已点击元素 ${ref}` : `未找到元素 ${ref}（请先重新获取页面快照）`
  }

  async typeRef(tabId: TabId, ref: string, text: string, submit = false): Promise<string> {
    if (typeof ref !== 'string' || !/^wb_\d+$/.test(ref)) {
      throw new Error('非法的元素引用 ID')
    }
    if (typeof text !== 'string') {
      throw new Error('非法的输入文本参数：text 必须为字符串')
    }
    if (submit !== undefined && typeof submit !== 'boolean') {
      throw new Error('非法的提交参数：submit 必须为布尔值 true 或 false')
    }
    const shouldSubmit = submit === true
    const wc = this.requireHttpWebContents(tabId)
    if (shouldSubmit) {
      this.windowManager.markTabAiNavigation?.(tabId)
    }
    const outcome = (await wc.executeJavaScriptInIsolatedWorld(AI_ISOLATED_WORLD_ID, [
      { code: buildTypeRefIsolatedScript(ref, text, shouldSubmit) },
    ])) as string
    if (outcome === 'BLOCKED_PASSWORD') {
      throw new Error('安全护栏拦截：禁止 AI 向密码框或敏感口令输入框输入文本，请由人工手动输入')
    }
    return outcome === 'OK' ? `已在 ${ref} 输入文本` : `未找到输入框 ${ref}`
  }

  async scroll(tabId: TabId, direction: 'up' | 'down', amount = 500): Promise<string> {
    const wc = this.requireHttpWebContents(tabId)
    const safeAmount = Math.min(Math.max(Number(amount) || 500, 0), 10_000)
    const delta = direction === 'up' ? -Math.abs(safeAmount) : Math.abs(safeAmount)
    await wc.executeJavaScriptInIsolatedWorld(AI_ISOLATED_WORLD_ID, [
      { code: `window.scrollBy({ top: ${delta}, behavior: 'smooth' })` },
    ])
    return `已向${direction === 'up' ? '上' : '下'}滚动 ${Math.abs(safeAmount)}px`
  }

  async navigate(tabId: TabId, url: string): Promise<string> {
    const wsId = this.getTabWorkspaceId(tabId)
    const allowUnresolvedWhenProxied =
      wsId && this.windowManager.isWorkspaceProxied ? this.windowManager.isWorkspaceProxied(wsId) : false
    const safeUrl = await assertSafeAiNavigationUrlAsync(url, { allowUnresolvedWhenProxied })
    this.windowManager.markTabAiNavigation?.(tabId)
    this.windowManager.navigate(tabId, safeUrl)
    return `正在导航至 ${safeUrl}`
  }

  async openTab(
    workspaceId: WorkspaceId,
    url?: string,
    activate = true,
  ): Promise<{ tabId: TabId; url: string }> {
    let safeUrl: string | undefined
    if (typeof url === 'string' && url.trim()) {
      const allowUnresolvedWhenProxied = this.windowManager.isWorkspaceProxied
        ? this.windowManager.isWorkspaceProxied(workspaceId)
        : false
      safeUrl = await assertSafeAiNavigationUrlAsync(url.trim(), { allowUnresolvedWhenProxied })
    }
    const windowId = this.windowManager.getPrimaryWindowId?.()
    const tab = await this.tabLifecycle.createTab(
      {
        workspaceId,
        url: safeUrl,
        activate,
      },
      windowId,
    )
    return { tabId: tab.id, url: tab.url }
  }

  async switchTab(workspaceId: WorkspaceId, tabId: TabId): Promise<string> {
    const ownerWs = this.getTabWorkspaceId(tabId)
    if (!ownerWs || ownerWs !== workspaceId) {
      throw new Error('目标标签页不属于当前工作区，已拒绝切换')
    }
    const windowId = this.windowManager.getPrimaryWindowId?.()
    if (!windowId) {
      throw new Error('当前没有可用的浏览器窗口，无法切换标签页')
    }
    await this.tabLifecycle.activateTab(workspaceId, tabId, windowId)
    return `已切换到标签页 ${tabId}`
  }

  async takeScreenshot(
    tabId: TabId,
  ): Promise<{ dataBase64: string; mimeType: 'image/jpeg' | 'image/png' }> {
    const wc = this.requireHttpWebContents(tabId)
    const img = await wc.capturePage()
    const size = img.getSize()
    const resized = size.width > 1280 ? img.resize({ width: 1280 }) : img
    return {
      dataBase64: resized.toJPEG(80).toString('base64'),
      mimeType: 'image/jpeg',
    }
  }

  private requireWebContents(tabId: TabId): WebContents {
    const wc = this.windowManager.getTabWebContents(tabId)
    if (!wc || wc.isDestroyed()) {
      throw new Error(`标签页 ${tabId} 当前处于冻结/已释放状态或已关闭，请先激活后再执行页面自动化。`)
    }
    return wc
  }

  private requireHttpWebContents(tabId: TabId): WebContents {
    const wc = this.requireWebContents(tabId)
    if (!/^https?:\/\//i.test(wc.getURL())) {
      throw new Error('安全护栏拦截：仅允许 AI / MCP 操作或读取 http/https 网页内容')
    }
    return wc
  }
}
