import { ipcRenderer } from 'electron'
import type { IPC_CHANNELS } from '@wb/contracts'

export type ImPlatform = 'slack' | 'telegram' | 'whatsapp'
export type ImOutgoingTone = 'business' | 'concise' | 'friendly'
export type ImTranslateEngine = 'auto' | 'free' | 'ai'
export type ImOutgoingMode = 'manual' | 'enter-replace' | 'enter-send'

export interface ImRuntimeConfig {
  autoTranslateIncoming: boolean
  targetOutgoingLang: string
  tone: ImOutgoingTone
  engine: ImTranslateEngine
  outgoingMode: ImOutgoingMode
  directReplace: boolean
  enableTripleSpace: boolean
  enableShortcut: boolean
  showFloatingButton: boolean
}

interface ImOutgoingResult {
  translated: string
  alternatives: string[]
  usedEngine: 'ai' | 'free'
  latencyMs: number
}

const TAB_IM_GET_CONFIG_CHANNEL: typeof IPC_CHANNELS.TAB_IM_GET_CONFIG = 'wb:tab:im-get-config'
const TAB_IM_UPDATE_CONFIG_CHANNEL: typeof IPC_CHANNELS.TAB_IM_UPDATE_CONFIG =
  'wb:tab:im-update-config'
const TAB_IM_TRANSLATE_BATCH_CHANNEL: typeof IPC_CHANNELS.TAB_IM_TRANSLATE_BATCH =
  'wb:tab:im-translate-batch'
const TAB_IM_TRANSLATE_OUTGOING_CHANNEL: typeof IPC_CHANNELS.TAB_IM_TRANSLATE_OUTGOING =
  'wb:tab:im-translate-outgoing'
const TAB_IM_STATE_SYNC_CHANNEL: typeof IPC_CHANNELS.TAB_IM_STATE_SYNC = 'wb:tab:im-state-sync'

const DEFAULT_IM_CONFIG: ImRuntimeConfig = {
  autoTranslateIncoming: true,
  targetOutgoingLang: 'en',
  tone: 'business',
  engine: 'auto',
  outgoingMode: 'enter-replace',
  directReplace: false,
  enableTripleSpace: true,
  enableShortcut: true,
  showFloatingButton: true,
}

export function containsChineseText(raw: string): boolean {
  return /[\u4e00-\u9fff]/.test(raw)
}

export function shouldAutoTranslateOutgoingDraft(draft: string, targetLang: string): boolean {
  if (!containsChineseText(draft)) return false
  if (targetLang === 'ja' && /[\u3040-\u30ff]/.test(draft)) return false
  if (targetLang === 'ko' && /[\uac00-\ud7af]/.test(draft)) return false
  return true
}

export function detectImPlatform(rawUrl: string): ImPlatform | null {
  if (!rawUrl) return null
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:') return null
    const host = parsed.hostname.toLowerCase()
    if (host === 'app.slack.com') return 'slack'
    if (host === 'web.telegram.org') return 'telegram'
    if (host === 'web.whatsapp.com') return 'whatsapp'
    return null
  } catch {
    return null
  }
}

export function shouldTranslateIncomingText(raw: string): boolean {
  const clean = raw.replace(/\s+/g, ' ').trim()
  if (clean.length < 2) return false
  if (/^(https?:\/\/\S+|[@#][^\s]+|[\d\s.,:%$€£¥+\-/*=?!()[\]{}]+)$/i.test(clean)) {
    return false
  }
  // Skip emoji-only or symbol-only messages with no letters/words
  if (!/[\p{L}]/u.test(clean)) {
    return false
  }
  // Japanese Kana always indicates Japanese text that should be translated to Chinese
  if (/[\u3040-\u30ff]/.test(clean)) {
    return true
  }
  const cjkChars = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length
  const latinChars = (clean.match(/[a-zA-Z]/g) ?? []).length
  const totalVisible = clean.replace(/\s+/g, '').length
  if (totalVisible === 0) return false
  // Already primarily Chinese (allow single English brand/product names like "明天用 Telegram 沟通")
  const hasMultiWordEnglish = /[a-zA-Z]{2,}\s+[a-zA-Z]{2,}/.test(clean)
  if (
    cjkChars >= 2 &&
    latinChars < 16 &&
    (cjkChars / totalVisible >= 0.45 || !hasMultiWordEnglish)
  ) {
    return false
  }
  // Skip pure timestamps / tiny markers like "12:30 PM" or "AM"
  if (/^\d{1,2}:\d{2}(?:\s?[AP]M)?$/i.test(clean)) {
    return false
  }
  return true
}

export function createTripleSpaceTracker(windowMs = 850): {
  onKey: (key: string, isComposing: boolean, now: number) => boolean
  reset: () => void
} {
  let count = 0
  let lastSpaceAt = 0
  return {
    onKey(key: string, isComposing: boolean, now: number): boolean {
      if (isComposing) {
        count = 0
        return false
      }
      if (key !== ' ' && key !== 'Spacebar') {
        count = 0
        return false
      }
      if (now - lastSpaceAt > windowMs) {
        count = 1
      } else {
        count += 1
      }
      lastSpaceAt = now
      if (count >= 3) {
        count = 0
        lastSpaceAt = 0
        return true
      }
      return false
    },
    reset(): void {
      count = 0
      lastSpaceAt = 0
    },
  }
}

export function trimTrailingTripleSpace(raw: string): string {
  return raw.replace(/[ \u00a0]{1,4}$/, '').trim()
}

interface PlatformSelectors {
  messageSelector: string
  composerSelector: string
  sendButtonSelector: string
  ignoreInsideMessageSelector: string
}

export const PLATFORM_SELECTORS: Record<ImPlatform, PlatformSelectors> = {
  slack: {
    messageSelector:
      '[data-qa="message-text"], .c-message_kit__text, .p-rich_text_block, [data-qa="bk-section_block-text"]',
    composerSelector:
      'div[data-qa="message_input"] [contenteditable="true"], .ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]',
    sendButtonSelector: 'button[data-qa="texty_send_button"]:not([disabled])',
    ignoreInsideMessageSelector: '[data-wb-im-injected="1"], .c-message__edited_label',
  },
  telegram: {
    messageSelector: '.translatable-message, .Message .text-content, .bubble .translatable-message',
    composerSelector:
      '#editable-message-text, .input-message-input[contenteditable="true"], [role="textbox"][contenteditable="true"]',
    sendButtonSelector:
      'button.btn-send:not([disabled]), button[title="Send Message"]:not([disabled]), button.send:not([disabled])',
    ignoreInsideMessageSelector:
      '[data-wb-im-injected="1"], .time, .MessageMeta, .reactions, .Reactions, .reply-markup',
  },
  whatsapp: {
    messageSelector:
      '.message-in .selectable-text, .message-out .selectable-text, [data-testid="msg-container"] .selectable-text',
    composerSelector:
      'footer [contenteditable="true"][role="textbox"], div[data-tab="10"][contenteditable="true"], [role="textbox"][contenteditable="true"]',
    sendButtonSelector:
      'button[data-testid="compose-btn-send"], button[aria-label="Send"], button[aria-label="发送"]',
    ignoreInsideMessageSelector: '[data-wb-im-injected="1"]',
  },
}

export function parseCssColorLuminance(
  cssColor: string,
): { luminance: number; alpha: number } | null {
  const commaMatch =
    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+%?))?\s*\)/i.exec(
      cssColor,
    )
  const spaceMatch =
    !commaMatch &&
    /rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/i.exec(cssColor)
  const match = commaMatch || spaceMatch
  if (!match) return null
  const r = Number(match[1])
  const g = Number(match[2])
  const b = Number(match[3])
  if (![r, g, b].every(Number.isFinite)) return null
  let alpha = 1
  if (match[4] !== undefined) {
    alpha = match[4].endsWith('%') ? Number(match[4].slice(0, -1)) / 100 : Number(match[4])
    if (!Number.isFinite(alpha)) alpha = 1
  }
  return {
    luminance: 0.299 * r + 0.587 * g + 0.114 * b,
    alpha: Math.max(0, Math.min(1, alpha)),
  }
}

export function isDarkSurfaceForElement(el: HTMLElement | null): boolean {
  try {
    let cur: HTMLElement | null = el
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const parsed = parseCssColorLuminance(window.getComputedStyle(cur).backgroundColor)
      if (parsed && parsed.alpha >= 0.5) {
        return parsed.luminance < 130
      }
      cur = cur.parentElement
    }

    for (const root of [document.body, document.documentElement]) {
      if (!root) continue
      const parsed = parseCssColorLuminance(window.getComputedStyle(root).backgroundColor)
      if (parsed && parsed.alpha >= 0.5) {
        return parsed.luminance < 130
      }
    }

    if (el) {
      const textParsed = parseCssColorLuminance(window.getComputedStyle(el).color)
      if (textParsed && textParsed.alpha >= 0.2) {
        return textParsed.luminance >= 140
      }
    }
    return false
  } catch {
    return false
  }
}

function isPageDark(el?: HTMLElement | null): boolean {
  return isDarkSurfaceForElement(el ?? null)
}

function isComposerDescendant(el: HTMLElement): boolean {
  return Boolean(
    el.closest(
      '[contenteditable="true"], .ql-editor, [role="textbox"], [data-qa="message_input"], .c-texty_input_unstyled',
    ),
  )
}

function applyBilingualNoteStyles(noteEl: HTMLElement, dark: boolean): void {
  const textColor = dark ? '#e2e8f0' : '#334155'
  noteEl.style.display = 'block'
  noteEl.style.margin = '4px 0 2px'
  noteEl.style.padding = '3px 9px'
  noteEl.style.borderLeft = dark ? '2px solid #38bdf8' : '2px solid #0284c7'
  noteEl.style.borderRadius = '0 6px 6px 0'
  noteEl.style.background = dark ? 'rgba(56, 189, 248, 0.12)' : 'rgba(2, 132, 199, 0.06)'
  noteEl.style.color = textColor
  noteEl.style.webkitTextFillColor = textColor
  noteEl.style.fontFamily =
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif'
  noteEl.style.fontSize = '12.5px'
  noteEl.style.fontWeight = '400'
  noteEl.style.lineHeight = '1.45'
  noteEl.style.userSelect = 'text'
  noteEl.style.whiteSpace = 'pre-wrap'
  noteEl.style.wordBreak = 'break-word'
  noteEl.style.visibility = 'visible'
  noteEl.style.opacity = '1'
}

function extractCleanMessageText(el: HTMLElement, ignoreSelector: string): string {
  const clone = el.cloneNode(true) as HTMLElement
  if (ignoreSelector) {
    clone.querySelectorAll(ignoreSelector).forEach((node) => node.remove())
  }
  clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
  clone.querySelectorAll('p, div, li, blockquote').forEach((blk) => {
    if (blk.nextSibling) blk.append('\n')
  })
  return (clone.textContent || clone.innerText || '').replace(/\n{3,}/g, '\n\n').trim()
}

function normalizeTextForCompare(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

function getComposerText(el: HTMLElement): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    return el.value
  }
  return (el.innerText || el.textContent || '').replace(/\u200b/g, '')
}

export function replaceComposerText(el: HTMLElement, nextText: string): boolean {
  try {
    el.focus()
    const targetNorm = normalizeTextForCompare(nextText)
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      const proto =
        el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
      if (setter) {
        setter.call(el, nextText)
      } else {
        el.value = nextText
      }
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      return normalizeTextForCompare(getComposerText(el)) === targetNorm
    }

    const selectAll = (): void => {
      const sel = window.getSelection()
      if (sel) {
        const range = document.createRange()
        range.selectNodeContents(el)
        sel.removeAllRanges()
        sel.addRange(range)
      }
    }

    selectAll()
    let replaced = false
    try {
      replaced = document.execCommand('insertText', false, nextText)
    } catch {
      replaced = false
    }

    const afterExecNorm = normalizeTextForCompare(getComposerText(el))
    if (!replaced || afterExecNorm !== targetNorm) {
      selectAll()
      try {
        document.execCommand('delete', false)
      } catch {
        // Ignore if delete command is unsupported
      }
      try {
        const dt = new DataTransfer()
        dt.setData('text/plain', nextText)
        el.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
        )
      } catch {
        // Fallback below
      }
      const isLexical = el.hasAttribute('data-lexical-editor')
      if (!isLexical && normalizeTextForCompare(getComposerText(el)) !== targetNorm) {
        el.textContent = nextText
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: nextText }))
      }
    }
    return normalizeTextForCompare(getComposerText(el)) === targetNorm
  } catch {
    return false
  }
}

export function installImTranslatorBridge(initialEnabled = true): void {
  const platform = detectImPlatform(window.location.href)
  if (!platform) return

  const selectors = PLATFORM_SELECTORS[platform]
  let config: ImRuntimeConfig = { ...DEFAULT_IM_CONFIG }
  let moduleEnabled = initialEnabled
  let observersActive = false
  let lastGlobalDark: boolean | null = null
  const localIncomingCache = new Map<string, string>()
  const noteByMsgEl = new WeakMap<
    HTMLElement,
    { noteEl: HTMLElement; srcText: string; rawSnapshot: string }
  >()
  const skippedMsgRawSnapshot = new WeakMap<HTMLElement, string>()
  const siblingNoteOwner = new WeakMap<HTMLElement, HTMLElement>()
  const trackedSiblingNotes = new Set<HTMLElement>()

  let activeComposer: HTMLElement | null = null
  let composerResizeObserver: ResizeObserver | null = null
  let scanObserver: MutationObserver | null = null
  let scanIntervalId: number | null = null
  let scrollRafId: number | null = null
  let incomingFailCount = 0
  let incomingBackoffUntil = 0
  let popoverOpen = false
  let settingsMenuOpen = false
  let helpCardOpen = false
  let translating = false
  let bypassAutoEnter = false
  let outgoingReqSeq = 0
  let lastTranslatedText = ''
  let lastTranslatedComp: HTMLElement | null = null
  let lastCompositionEndAt = 0
  let currentDraftSource = ''
  let currentResult: ImOutgoingResult | null = null
  let errorText = ''
  let lastIncomingError = ''
  let toastText = ''
  let toastTimer: number | null = null

  const getLangMeta = (lang = config.targetOutgoingLang): { tag: string; name: string } => {
    if (lang === 'ja') return { tag: '日', name: '日文' }
    if (lang === 'ko') return { tag: '韩', name: '韩文' }
    return { tag: '英', name: '英文' }
  }

  const tripleSpace = createTripleSpaceTracker(850)

  const syncToast = (): void => {
    if (toastText && moduleEnabled) {
      toastEl.hidden = false
      toastEl.textContent = toastText
    } else {
      toastEl.hidden = true
    }
  }

  const updateMenuDiag = (): void => {
    if (!settingsMenuOpen) return
    const countEl = shadow.getElementById('wb-im-menu-count')
    if (countEl) {
      const noteCount = document.querySelectorAll('[data-wb-im-injected="1"]').length
      countEl.textContent = `已译 ${noteCount} 条`
    }
    const errEl = shadow.getElementById('wb-im-menu-err')
    if (errEl) {
      if (lastIncomingError) {
        errEl.hidden = false
        errEl.textContent = `异常：${lastIncomingError}`
      } else {
        errEl.hidden = true
        errEl.textContent = ''
      }
    }
  }

  const applyModuleEnabledState = (
    nextEnabled: boolean,
    nextConfig?: Partial<ImRuntimeConfig>,
  ): void => {
    moduleEnabled = nextEnabled
    if (nextConfig && typeof nextConfig === 'object') {
      config = { ...DEFAULT_IM_CONFIG, ...nextConfig }
    }
    if (!moduleEnabled) {
      outgoingReqSeq += 1
      popoverOpen = false
      settingsMenuOpen = false
      helpCardOpen = false
      translating = false
      currentResult = null
      errorText = ''
      pendingMsgSet.clear()
      stopRuntime()
      clearAllInjectedNotes()
      statusBtn.hidden = true
      menuEl.hidden = true
      composerBarEl.hidden = true
      helpCardEl.hidden = true
      popoverEl.hidden = true
      popoverEl.innerHTML = ''
      syncToast()
      return
    }
    incomingFailCount = 0
    incomingBackoffUntil = 0
    lastIncomingError = ''
    startRuntime()
    statusBtn.hidden = false
    applyThemeClass(true)
    syncUi()
    if (config.autoTranslateIncoming) {
      scheduleScan()
    } else {
      clearAllInjectedNotes()
    }
  }

  const formatIpcError = (err: unknown): string => {
    const raw = err instanceof Error ? err.message : String(err)
    return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim() || raw
  }

  const refreshConfig = async (): Promise<void> => {
    try {
      const remote = (await ipcRenderer.invoke(TAB_IM_GET_CONFIG_CHANNEL)) as Partial<ImRuntimeConfig>
      if (remote && typeof remote === 'object') {
        applyModuleEnabledState(true, remote)
      }
    } catch (err) {
      const msg = formatIpcError(err)
      if (/停用/.test(msg)) {
        applyModuleEnabledState(false)
      }
    }
  }

  const updateRemoteConfig = async (patch: Partial<ImRuntimeConfig>): Promise<void> => {
    config = { ...config, ...patch }
    syncUi()
    if (patch.autoTranslateIncoming === false) {
      clearAllInjectedNotes()
    } else if (patch.autoTranslateIncoming === true) {
      scheduleScan()
    }
    try {
      const saved = (await ipcRenderer.invoke(
        TAB_IM_UPDATE_CONFIG_CHANNEL,
        patch,
      )) as Partial<ImRuntimeConfig>
      if (saved && typeof saved === 'object') {
        config = { ...DEFAULT_IM_CONFIG, ...saved }
        syncUi()
      }
    } catch (err) {
      const msg = formatIpcError(err)
      if (/停用/.test(msg)) {
        applyModuleEnabledState(false)
      }
    }
  }

  const showToast = (msg: string): void => {
    toastText = msg
    syncToast()
    if (toastTimer) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      toastText = ''
      syncToast()
    }, 2400)
  }

  const clearAllInjectedNotes = (): void => {
    document.querySelectorAll('[data-wb-im-injected="1"]').forEach((n) => n.remove())
    trackedSiblingNotes.clear()
  }

  const ensurePageStyles = (): void => {
    if (document.getElementById('wb-im-page-style')) return
    const style = document.createElement('style')
    style.id = 'wb-im-page-style'
    style.textContent = `
      .wb-im-bilingual-note {
        margin: 4px 0 2px;
        padding: 3px 9px;
        border-left: 2.5px solid #0ea5e9;
        border-radius: 0 6px 6px 0;
        background: rgba(14, 165, 233, 0.08);
        color: #1e293b;
        font-size: 12.5px;
        line-height: 1.45;
        user-select: text;
        white-space: pre-wrap;
        word-break: break-word;
      }
      html[data-wb-im-dark="1"] .wb-im-bilingual-note {
        border-left-color: #38bdf8;
        background: rgba(56, 189, 248, 0.14);
        color: #e0f2fe;
      }
    `
    ;(document.head || document.documentElement).appendChild(style)
  }

  const applyThemeClass = (forceNotes = false): void => {
    const refEl =
      activeComposer ??
      (document.querySelector(selectors.messageSelector) as HTMLElement | null)
    const dark = isPageDark(refEl)
    if (!forceNotes && lastGlobalDark === dark) return
    lastGlobalDark = dark
    document.documentElement.setAttribute('data-wb-im-dark', dark ? '1' : '0')
    host.classList.toggle('is-dark', dark)
    document.querySelectorAll<HTMLElement>('[data-wb-im-injected="1"]').forEach((note) => {
      applyBilingualNoteStyles(note, isDarkSurfaceForElement(note.parentElement))
    })
  }

  // Shadow DOM Overlay UI (status chip, floating trigger, outgoing confirmation popover)
  const host = document.createElement('div')
  host.id = 'wb-im-translator-host'
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483640;'
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = `
    <style>
      [hidden] { display: none !important; }
      :host {
        --wb-bg: rgba(255, 255, 255, 0.96);
        --wb-surface: #f4f6f8;
        --wb-surface-hover: #eaeef2;
        --wb-border: rgba(15, 23, 42, 0.11);
        --wb-ink: #0f172a;
        --wb-muted: #64748b;
        --wb-accent: #0284c7;
        --wb-accent-soft: rgba(2, 132, 199, 0.10);
        --wb-accent-ink: #ffffff;
        --wb-shadow: 0 4px 16px rgba(15, 23, 42, 0.08), 0 1px 3px rgba(15, 23, 42, 0.06);
        --wb-shadow-lg: 0 14px 36px rgba(15, 23, 42, 0.14), 0 2px 8px rgba(15, 23, 42, 0.08);
        --wb-track: #cbd5e1;
        --wb-err: #dc2626;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
      }
      :host(.is-dark) {
        --wb-bg: rgba(26, 29, 33, 0.96);
        --wb-surface: #25292e;
        --wb-surface-hover: #2f343b;
        --wb-border: rgba(255, 255, 255, 0.12);
        --wb-ink: #f1f5f9;
        --wb-muted: #94a3b8;
        --wb-accent: #38bdf8;
        --wb-accent-soft: rgba(56, 189, 248, 0.15);
        --wb-accent-ink: #0f172a;
        --wb-shadow: 0 4px 16px rgba(0, 0, 0, 0.35), 0 1px 3px rgba(0, 0, 0, 0.25);
        --wb-shadow-lg: 0 16px 40px rgba(0, 0, 0, 0.50), 0 2px 10px rgba(0, 0, 0, 0.30);
        --wb-track: #475569;
        --wb-err: #f87171;
      }
      * { box-sizing: border-box; }
      button, select { font-family: inherit; }
      .wb-im-pill-wrap {
        position: fixed;
        top: 50px;
        right: 16px;
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 6px;
      }
      .wb-im-status-pill {
        height: 26px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 0 10px;
        border-radius: 999px;
        border: 1px solid var(--wb-border);
        background: var(--wb-bg);
        color: var(--wb-ink);
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        backdrop-filter: blur(12px);
        box-shadow: var(--wb-shadow);
        transition: background 0.15s ease, border-color 0.15s ease;
      }
      .wb-im-status-pill:hover { background: var(--wb-surface); }
      .wb-im-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: #22c55e;
        flex-shrink: 0;
      }
      .wb-im-dot.is-off { background: #94a3b8; }
      .wb-im-caret {
        font-size: 9px;
        color: var(--wb-muted);
        margin-left: -1px;
      }
      .wb-im-menu {
        width: 268px;
        max-height: calc(100vh - 80px);
        overflow-y: auto;
        padding: 12px;
        border-radius: 12px;
        border: 1px solid var(--wb-border);
        background: var(--wb-bg);
        color: var(--wb-ink);
        font-size: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        backdrop-filter: blur(16px);
        box-shadow: var(--wb-shadow-lg);
      }
      .wb-im-menu-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 12px;
        font-weight: 600;
        color: var(--wb-ink);
      }
      .wb-im-menu-count {
        font-size: 11px;
        font-weight: 400;
        color: var(--wb-muted);
      }
      .wb-im-seg-wrap {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }
      .wb-im-seg-label {
        font-size: 11px;
        color: var(--wb-muted);
      }
      .wb-im-seg {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        padding: 2px;
        border-radius: 8px;
        background: var(--wb-surface);
        border: 1px solid var(--wb-border);
        gap: 2px;
      }
      .wb-im-seg-btn {
        border: none;
        background: transparent;
        color: var(--wb-muted);
        border-radius: 6px;
        padding: 4px 2px;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .wb-im-seg-btn:hover { color: var(--wb-ink); }
      .wb-im-seg-btn.is-active {
        background: var(--wb-bg);
        color: var(--wb-accent);
        font-weight: 600;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.10);
      }
      .wb-im-seg-desc {
        font-size: 11px;
        color: var(--wb-muted);
        line-height: 1.4;
      }
      .wb-im-menu-divider {
        height: 1px;
        background: var(--wb-border);
      }
      .wb-im-menu-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 12px;
        color: var(--wb-ink);
      }
      .wb-im-switch {
        position: relative;
        width: 30px;
        height: 17px;
        display: inline-block;
        flex-shrink: 0;
        cursor: pointer;
      }
      .wb-im-switch input {
        opacity: 0;
        width: 0;
        height: 0;
        position: absolute;
      }
      .wb-im-slider {
        position: absolute;
        inset: 0;
        border-radius: 999px;
        background: var(--wb-track);
        transition: background 0.18s ease;
      }
      .wb-im-slider::before {
        content: "";
        position: absolute;
        width: 13px;
        height: 13px;
        left: 2px;
        top: 2px;
        border-radius: 50%;
        background: #ffffff;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
        transition: transform 0.18s ease;
      }
      .wb-im-switch input:checked + .wb-im-slider {
        background: var(--wb-accent);
      }
      .wb-im-switch input:checked + .wb-im-slider::before {
        transform: translateX(13px);
      }
      .wb-im-menu-grid2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }
      .wb-im-field {
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .wb-im-field span {
        font-size: 10.5px;
        color: var(--wb-muted);
      }
      .wb-im-select {
        background: var(--wb-surface);
        color: var(--wb-ink);
        border: 1px solid var(--wb-border);
        border-radius: 7px;
        padding: 4px 6px;
        font-size: 11.5px;
        width: 100%;
        outline: none;
      }
      .wb-im-select:focus-visible,
      .wb-im-btn:focus-visible,
      .wb-im-seg-btn:focus-visible {
        outline: 2px solid var(--wb-accent);
        outline-offset: 1px;
      }
      .wb-im-details {
        border-radius: 8px;
        background: var(--wb-surface);
        border: 1px solid var(--wb-border);
        padding: 6px 9px;
        font-size: 11px;
        color: var(--wb-muted);
      }
      .wb-im-details summary {
        cursor: pointer;
        user-select: none;
        font-weight: 500;
        color: var(--wb-ink);
        list-style: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .wb-im-details summary::after {
        content: "▸";
        font-size: 10px;
        color: var(--wb-muted);
      }
      .wb-im-details[open] summary::after {
        content: "▾";
      }
      .wb-im-details-body {
        margin-top: 6px;
        line-height: 1.55;
        color: var(--wb-muted);
      }
      .wb-im-composer-bar {
        position: fixed;
        pointer-events: auto;
        height: 26px;
        display: inline-flex;
        align-items: stretch;
        border-radius: 999px;
        border: 1px solid var(--wb-border);
        background: var(--wb-bg);
        box-shadow: var(--wb-shadow);
        backdrop-filter: blur(10px);
        overflow: hidden;
      }
      .wb-im-bar-btn {
        border: none;
        background: transparent;
        color: var(--wb-ink);
        font-size: 11px;
        font-weight: 500;
        padding: 0 9px;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        cursor: pointer;
        white-space: nowrap;
        transition: background 0.14s ease;
      }
      .wb-im-bar-btn:hover { background: var(--wb-surface-hover); }
      .wb-im-bar-btn + .wb-im-bar-btn {
        border-left: 1px solid var(--wb-border);
      }
      .wb-im-mode-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--wb-accent);
        flex-shrink: 0;
      }
      .wb-im-mode-dot.is-send { background: #22c55e; }
      .wb-im-mode-dot.is-manual { background: #94a3b8; }
      .wb-im-trigger-btn {
        color: var(--wb-accent);
        font-weight: 600;
      }
      .wb-im-help-btn {
        padding: 0 8px;
        color: var(--wb-muted);
        font-weight: 600;
      }
      .wb-im-help-btn.is-open {
        background: var(--wb-accent-soft);
        color: var(--wb-accent);
      }
      .wb-im-help-card {
        position: fixed;
        width: 312px;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 80px);
        overflow-y: auto;
        pointer-events: auto;
        border-radius: 12px;
        border: 1px solid var(--wb-border);
        background: var(--wb-bg);
        color: var(--wb-ink);
        padding: 11px 13px;
        display: flex;
        flex-direction: column;
        gap: 7px;
        font-size: 11.5px;
        line-height: 1.5;
        backdrop-filter: blur(16px);
        box-shadow: var(--wb-shadow-lg);
      }
      .wb-im-help-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-weight: 600;
        font-size: 12px;
        color: var(--wb-ink);
      }
      .wb-im-help-list {
        margin: 0;
        padding-left: 15px;
        color: var(--wb-muted);
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .wb-im-help-list b { color: var(--wb-ink); }
      .wb-im-popover {
        position: fixed;
        width: 420px;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 80px);
        overflow-y: auto;
        pointer-events: auto;
        border-radius: 13px;
        border: 1px solid var(--wb-border);
        background: var(--wb-bg);
        color: var(--wb-ink);
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        box-shadow: var(--wb-shadow-lg);
        backdrop-filter: blur(16px);
      }
      .wb-im-pop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 12px;
      }
      .wb-im-pop-head-right {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .wb-im-close-btn {
        width: 22px;
        height: 22px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 1px solid transparent;
        background: transparent;
        color: var(--wb-muted);
        border-radius: 6px;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
        padding: 0;
      }
      .wb-im-close-btn:hover {
        background: var(--wb-surface-hover);
        color: var(--wb-ink);
      }
      .wb-im-menu-btn {
        width: 100%;
        border: 1px solid var(--wb-border);
        background: var(--wb-surface);
        color: var(--wb-ink);
        border-radius: 8px;
        padding: 6px 10px;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.14s ease;
      }
      .wb-im-menu-btn:hover {
        background: var(--wb-surface-hover);
      }
      .wb-im-menu-err {
        font-size: 11px;
        color: var(--wb-err);
        word-break: break-word;
      }
      .wb-im-badge {
        font-size: 10.5px;
        font-weight: 500;
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--wb-accent-soft);
        color: var(--wb-accent);
      }
      .wb-im-tones {
        display: inline-flex;
        padding: 2px;
        border-radius: 7px;
        background: var(--wb-surface);
        border: 1px solid var(--wb-border);
        gap: 2px;
      }
      .wb-im-tone-btn {
        border: none;
        background: transparent;
        color: var(--wb-muted);
        border-radius: 5px;
        padding: 2px 7px;
        font-size: 11px;
        cursor: pointer;
      }
      .wb-im-tone-btn.is-active {
        background: var(--wb-bg);
        color: var(--wb-accent);
        font-weight: 600;
        box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
      }
      .wb-im-main-text {
        font-size: 13.5px;
        line-height: 1.5;
        color: var(--wb-ink);
        background: var(--wb-surface);
        border: 1px solid var(--wb-border);
        border-radius: 9px;
        padding: 9px 11px;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .wb-im-alts { display: flex; flex-direction: column; gap: 5px; }
      .wb-im-alt {
        text-align: left;
        border: 1px solid var(--wb-border);
        background: transparent;
        color: var(--wb-muted);
        border-radius: 8px;
        padding: 6px 9px;
        font-size: 12px;
        cursor: pointer;
      }
      .wb-im-alt:hover {
        border-color: var(--wb-accent);
        color: var(--wb-ink);
        background: var(--wb-surface);
      }
      .wb-im-pop-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11.5px;
        color: var(--wb-muted);
      }
      .wb-im-pop-foot label {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        cursor: pointer;
        user-select: none;
      }
      .wb-im-pop-actions { display: flex; gap: 6px; }
      .wb-im-btn {
        border: 1px solid var(--wb-border);
        background: var(--wb-surface);
        color: var(--wb-ink);
        border-radius: 7px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .wb-im-btn:hover { background: var(--wb-surface-hover); }
      .wb-im-btn--primary {
        background: var(--wb-accent);
        border-color: var(--wb-accent);
        color: var(--wb-accent-ink);
        font-weight: 600;
      }
      .wb-im-btn--primary:hover { opacity: 0.92; }
      .wb-im-err { color: var(--wb-err); font-size: 12px; }
      .wb-im-toast {
        position: fixed;
        bottom: 22px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(15, 23, 42, 0.90);
        color: #f8fafc;
        border: 1px solid rgba(255, 255, 255, 0.14);
        padding: 6px 14px;
        border-radius: 999px;
        font-size: 11.5px;
        pointer-events: none;
        backdrop-filter: blur(8px);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
      }
    </style>
    <div class="wb-im-pill-wrap">
      <button type="button" class="wb-im-status-pill" id="wb-im-status-btn"></button>
      <div class="wb-im-menu" id="wb-im-menu" hidden></div>
    </div>
    <div class="wb-im-composer-bar" id="wb-im-composer-bar" hidden>
      <button type="button" class="wb-im-bar-btn" id="wb-im-mode-btn" title="点击切换中译英模式"></button>
      <button type="button" class="wb-im-bar-btn wb-im-trigger-btn" id="wb-im-float-btn" title="翻译输入框内容">译</button>
      <button type="button" class="wb-im-bar-btn wb-im-help-btn" id="wb-im-help-btn" title="操作说明">?</button>
    </div>
    <div class="wb-im-help-card" id="wb-im-help-card" hidden></div>
    <div class="wb-im-popover" id="wb-im-popover" hidden></div>
    <div class="wb-im-toast" id="wb-im-toast" hidden></div>
  `

  const statusBtn = shadow.getElementById('wb-im-status-btn') as HTMLButtonElement
  const menuEl = shadow.getElementById('wb-im-menu') as HTMLDivElement
  const composerBarEl = shadow.getElementById('wb-im-composer-bar') as HTMLDivElement
  const modeBtn = shadow.getElementById('wb-im-mode-btn') as HTMLButtonElement
  const floatBtn = shadow.getElementById('wb-im-float-btn') as HTMLButtonElement
  const helpBtn = shadow.getElementById('wb-im-help-btn') as HTMLButtonElement
  const helpCardEl = shadow.getElementById('wb-im-help-card') as HTMLDivElement
  const popoverEl = shadow.getElementById('wb-im-popover') as HTMLDivElement
  const toastEl = shadow.getElementById('wb-im-toast') as HTMLDivElement

  const collectRecentContext = (): string[] => {
    const nodes = Array.from(document.querySelectorAll(selectors.messageSelector)) as HTMLElement[]
    const out: string[] = []
    for (let i = Math.max(0, nodes.length - 8); i < nodes.length; i += 1) {
      const node = nodes[i]!
      if (node.closest('[contenteditable="true"]')) continue
      const text = extractCleanMessageText(node, selectors.ignoreInsideMessageSelector)
      if (text && text.length >= 2) {
        out.push(text.slice(0, 260))
      }
    }
    return out.slice(-4)
  }

  const positionAroundComposer = (): void => {
    if (!moduleEnabled || !activeComposer || !document.contains(activeComposer)) {
      composerBarEl.hidden = true
      helpCardEl.hidden = true
      if (!popoverOpen) popoverEl.hidden = true
      return
    }
    const style = window.getComputedStyle(activeComposer)
    const rect = activeComposer.getBoundingClientRect()
    const inViewport =
      rect.bottom >= 0 && rect.top <= (window.innerHeight || 900) && rect.right >= 0 && rect.left <= (window.innerWidth || 1400)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      rect.width < 40 ||
      rect.height < 14 ||
      !inViewport
    ) {
      composerBarEl.hidden = true
      helpCardEl.hidden = true
      if (!popoverOpen) popoverEl.hidden = true
      return
    }

    const rightOffset = Math.max(8, window.innerWidth - rect.right)
    if (config.showFloatingButton && !popoverOpen) {
      composerBarEl.hidden = false
      composerBarEl.style.right = `${rightOffset}px`
      composerBarEl.style.top = `${Math.max(8, rect.top - 32)}px`
    } else {
      composerBarEl.hidden = true
    }

    if (helpCardOpen && !popoverOpen) {
      helpCardEl.hidden = false
      const cardHeight = helpCardEl.offsetHeight || 220
      helpCardEl.style.right = `${rightOffset}px`
      helpCardEl.style.top = `${Math.max(8, rect.top - cardHeight - 38)}px`
    } else {
      helpCardEl.hidden = true
    }

    if (popoverOpen) {
      const popWidth = popoverEl.offsetWidth || Math.min(420, window.innerWidth - 24)
      const left = Math.max(12, Math.min(window.innerWidth - popWidth - 12, rect.left))
      const popHeight = popoverEl.offsetHeight || 190
      const top = Math.max(12, rect.top - popHeight - 10)
      popoverEl.style.left = `${left}px`
      popoverEl.style.top = `${top}px`
    }
  }

  const triggerComposerSend = (comp: HTMLElement): boolean => {
    const preferredRoots = [
      comp.closest('.p-message_pane_input'),
      comp.closest('.c-wysiwyg_container'),
      comp.closest('[data-qa="message_input"]')?.parentElement,
      comp.closest('.Composer'),
      comp.closest('footer'),
      comp.closest('.input-message-container'),
    ].filter((n): n is HTMLElement => Boolean(n))

    for (const root of preferredRoots) {
      const sendBtn = root.querySelector<HTMLElement>(selectors.sendButtonSelector)
      if (sendBtn) {
        sendBtn.click()
        return true
      }
    }

    let cur: HTMLElement | null = comp.parentElement
    for (let depth = 0; cur && depth < 7; depth += 1) {
      const sendBtn = cur.querySelector<HTMLElement>(selectors.sendButtonSelector)
      if (sendBtn) {
        sendBtn.click()
        return true
      }
      cur = cur.parentElement
    }

    bypassAutoEnter = true
    try {
      comp.focus()
      const dispatched = comp.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        }),
      )
      return dispatched
    } finally {
      window.setTimeout(() => {
        bypassAutoEnter = false
      }, 0)
    }
  }

  const closePopover = (refocusComposer = false): void => {
    outgoingReqSeq += 1
    popoverOpen = false
    translating = false
    currentResult = null
    errorText = ''
    popoverEl.innerHTML = ''
    popoverEl.hidden = true
    syncUi()
    if (refocusComposer) {
      activeComposer?.focus()
    }
  }

  const applyTranslationToComposer = (chosenText: string): void => {
    if (!activeComposer) return
    const target = activeComposer
    outgoingReqSeq += 1
    popoverOpen = false
    translating = false
    currentResult = null
    errorText = ''
    popoverEl.innerHTML = ''
    popoverEl.hidden = true
    syncUi()
    const ok = replaceComposerText(target, chosenText)
    if (ok) {
      lastTranslatedComp = target
      lastTranslatedText = normalizeTextForCompare(chosenText)
      showToast('已替换进输入框，确认后按 Enter 发送')
    }
  }

  const triggerOutgoingTranslation = async (
    rawOverrideText?: string,
    overrideTone?: ImOutgoingTone,
  ): Promise<void> => {
    if (!moduleEnabled) return
    if (!activeComposer || !document.contains(activeComposer)) {
      showToast('请先点击聊天输入框并输入中文')
      return
    }
    const target = activeComposer
    const draft = (rawOverrideText?.trim() || getComposerText(target)).trim()
    if (!draft) {
      showToast('输入框为空，请先输入中文内容')
      return
    }
    const reqId = ++outgoingReqSeq
    currentDraftSource = draft
    currentResult = null
    translating = true
    errorText = ''
    if (!config.directReplace) {
      popoverOpen = true
    }
    syncUi()

    try {
      const res = (await ipcRenderer.invoke(TAB_IM_TRANSLATE_OUTGOING_CHANNEL, {
        text: draft,
        targetLang: config.targetOutgoingLang,
        tone: overrideTone ?? config.tone,
        engine: config.engine,
        recentContext: collectRecentContext(),
      })) as ImOutgoingResult

      if (reqId !== outgoingReqSeq || !moduleEnabled) return
      currentResult = res
      translating = false
      if (config.directReplace && !overrideTone) {
        applyTranslationToComposer(res.translated)
        return
      }
      popoverOpen = true
      syncUi()
    } catch (err) {
      if (reqId !== outgoingReqSeq || !moduleEnabled) return
      translating = false
      errorText = formatIpcError(err)
      popoverOpen = true
      syncUi()
    }
  }

  const handleAutoEnterTranslation = async (comp: HTMLElement, draft: string): Promise<void> => {
    if (translating || !moduleEnabled) return
    const { name: targetName } = getLangMeta()
    const reqId = ++outgoingReqSeq
    currentDraftSource = draft
    currentResult = null
    translating = true
    errorText = ''
    showToast(`正在译为${targetName}…`)
    syncUi()

    try {
      const res = (await ipcRenderer.invoke(TAB_IM_TRANSLATE_OUTGOING_CHANNEL, {
        text: draft,
        targetLang: config.targetOutgoingLang,
        tone: config.tone,
        engine: config.engine,
        recentContext: collectRecentContext(),
      })) as ImOutgoingResult

      translating = false
      if (reqId !== outgoingReqSeq || !moduleEnabled || !document.contains(comp)) {
        syncUi()
        return
      }
      if (normalizeTextForCompare(getComposerText(comp)) !== normalizeTextForCompare(draft)) {
        syncUi()
        return
      }

      const ok = replaceComposerText(comp, res.translated)
      syncUi()
      if (!ok) {
        errorText = '译文写回输入框失败，请手动复制确认'
        currentResult = res
        popoverOpen = true
        syncUi()
        return
      }

      lastTranslatedComp = comp
      lastTranslatedText = normalizeTextForCompare(res.translated)

      if (config.outgoingMode === 'enter-send') {
        const expectedNorm = normalizeTextForCompare(res.translated)
        window.setTimeout(() => {
          if (!moduleEnabled || !document.contains(comp)) return
          const currentText = getComposerText(comp).trim()
          const currentNorm = normalizeTextForCompare(currentText)
          const safeToSend = currentText.length > 0 && currentNorm === expectedNorm
          if (!safeToSend) {
            currentResult = res
            errorText = ''
            popoverOpen = true
            syncUi()
            showToast('译文填入未生效，请手动确认后发送')
            return
          }
          const sent = triggerComposerSend(comp)
          lastTranslatedText = ''
          lastTranslatedComp = null
          showToast(sent ? `已译为${targetName}并发送` : `已译为${targetName}，请按发送键确认`)
        }, 60)
      } else {
        showToast(`已译为${targetName}，确认后按 Enter 发送（Cmd+Z 撤回）`)
      }
    } catch (err) {
      if (reqId !== outgoingReqSeq || !moduleEnabled) {
        translating = false
        syncUi()
        return
      }
      translating = false
      errorText = formatIpcError(err)
      popoverOpen = true
      syncUi()
    }
  }

  const syncUi = (): void => {
    applyThemeClass()
    const { tag: langTag, name: targetName } = getLangMeta()
    const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
    const shortcutTag = isMac ? '⌘⇧E' : 'Ctrl+Shift+E'

    modeBtn.title = `点击切换中译${langTag}模式`
    floatBtn.textContent = `中→${langTag}`
    floatBtn.title = `翻译输入框内容为${targetName}`
    const modeMeta =
      config.outgoingMode === 'enter-send'
        ? {
            short: `回车直发${langTag}`,
            dotClass: ' is-send',
            desc: `输入中文按 Enter 自动译${langTag}并直接发送`,
          }
        : config.outgoingMode === 'manual'
          ? {
              short: '仅发中文',
              dotClass: ' is-manual',
              desc: `Enter 原样发中文；3 空格 / ${shortcutTag} 转${langTag}`,
            }
          : {
              short: `回车译${langTag}`,
              dotClass: '',
              desc: `输入中文按 Enter 先变${langTag}文，确认再按 Enter 发送`,
            }

    modeBtn.innerHTML = `<span class="wb-im-mode-dot${modeMeta.dotClass}"></span><span>${modeMeta.short}</span>`
    helpBtn.classList.toggle('is-open', helpCardOpen)
    statusBtn.innerHTML = `<span class="wb-im-dot${config.autoTranslateIncoming ? '' : ' is-off'}"></span><span>${
      config.autoTranslateIncoming ? '双语' : '双语已停'
    }</span><span class="wb-im-caret">▾</span>`

    if (helpCardOpen && !popoverOpen) {
      helpCardEl.innerHTML = `
        <div class="wb-im-help-title">
          <span>IM 翻译操作说明</span>
          <button type="button" class="wb-im-close-btn" id="wb-im-help-close-btn" title="关闭">×</button>
        </div>
        <ul class="wb-im-help-list">
          <li><b>看对方消息</b>：非中文消息下方自动附中文译文。</li>
          <li><b>回车译${langTag}（默认）</b>：输入中文按 <b>Enter</b> 变${langTag}文，再按 <b>Enter</b> 发送。</li>
          <li><b>回车直发${langTag}</b>：输入中文按 <b>Enter</b> 自动译为${langTag}文并直接发送。</li>
          <li><b>仅发中文</b>：按 Enter 原样发中文；可用 <b>3 连空格</b> / <b>${shortcutTag}</b> / 点 <b>「中→${langTag}」</b> 转译。</li>
          <li><b>其他</b>：换行用 <b>Shift+Enter</b>；撤销用 <b>${isMac ? 'Cmd+Z' : 'Ctrl+Z'}</b>；关闭按 <b>Esc</b>。</li>
        </ul>
      `
      const helpCloseBtn = shadow.getElementById('wb-im-help-close-btn')
      if (helpCloseBtn) {
        helpCloseBtn.onclick = () => {
          helpCardOpen = false
          syncUi()
          activeComposer?.focus()
        }
      }
    }

    if (settingsMenuOpen) {
      menuEl.hidden = false
      const noteCount = document.querySelectorAll('[data-wb-im-injected="1"]').length
      menuEl.innerHTML = `
        <div class="wb-im-menu-head">
          <span>IM 双向翻译</span>
          <span class="wb-im-menu-count" id="wb-im-menu-count">已译 ${noteCount} 条</span>
        </div>
        <div class="wb-im-seg-wrap">
          <div class="wb-im-seg-label">发消息模式</div>
          <div class="wb-im-seg">
            <button type="button" class="wb-im-seg-btn${config.outgoingMode === 'enter-replace' ? ' is-active' : ''}" data-mode="enter-replace">回车译${langTag}</button>
            <button type="button" class="wb-im-seg-btn${config.outgoingMode === 'enter-send' ? ' is-active' : ''}" data-mode="enter-send">回车直发</button>
            <button type="button" class="wb-im-seg-btn${config.outgoingMode === 'manual' ? ' is-active' : ''}" data-mode="manual">仅发中文</button>
          </div>
          <div class="wb-im-seg-desc">${modeMeta.desc}</div>
        </div>
        <div class="wb-im-menu-divider"></div>
        <div class="wb-im-menu-row">
          <span>收消息自动双语</span>
          <label class="wb-im-switch"><input type="checkbox" data-cfg="autoTranslateIncoming" ${
            config.autoTranslateIncoming ? 'checked' : ''
          }/><span class="wb-im-slider"></span></label>
        </div>
        <div class="wb-im-menu-row">
          <span>点「中→${langTag}」直接替换</span>
          <label class="wb-im-switch"><input type="checkbox" data-cfg="directReplace" ${
            config.directReplace ? 'checked' : ''
          }/><span class="wb-im-slider"></span></label>
        </div>
        <div class="wb-im-menu-row">
          <span>连按 3 次空格触发</span>
          <label class="wb-im-switch"><input type="checkbox" data-cfg="enableTripleSpace" ${
            config.enableTripleSpace ? 'checked' : ''
          }/><span class="wb-im-slider"></span></label>
        </div>
        <div class="wb-im-menu-row">
          <span>输入框快捷胶囊</span>
          <label class="wb-im-switch"><input type="checkbox" data-cfg="showFloatingButton" ${
            config.showFloatingButton ? 'checked' : ''
          }/><span class="wb-im-slider"></span></label>
        </div>
        <div class="wb-im-menu-grid2">
          <div class="wb-im-field">
            <span>目标语言</span>
            <select class="wb-im-select" data-sel="targetOutgoingLang">
              <option value="en" ${config.targetOutgoingLang === 'en' ? 'selected' : ''}>English</option>
              <option value="ja" ${config.targetOutgoingLang === 'ja' ? 'selected' : ''}>日本語</option>
              <option value="ko" ${config.targetOutgoingLang === 'ko' ? 'selected' : ''}>한국어</option>
            </select>
          </div>
          <div class="wb-im-field">
            <span>默认语气</span>
            <select class="wb-im-select" data-sel="tone">
              <option value="business" ${config.tone === 'business' ? 'selected' : ''}>商务专业</option>
              <option value="concise" ${config.tone === 'concise' ? 'selected' : ''}>简洁直白</option>
              <option value="friendly" ${config.tone === 'friendly' ? 'selected' : ''}>友好礼貌</option>
            </select>
          </div>
        </div>
        <details class="wb-im-details">
          <summary>查看操作说明</summary>
          <div class="wb-im-details-body">
            • <b>回车译${langTag}</b>：打中文按 Enter 变${langTag}文，再按 Enter 发送<br/>
            • <b>手动触发</b>：3 连空格 / ${shortcutTag} / 点「中→${langTag}」<br/>
            • <b>换行</b>：Shift + Enter；<b>撤回</b>：${isMac ? 'Cmd+Z' : 'Ctrl+Z'}
          </div>
        </details>
        <button type="button" class="wb-im-menu-btn" id="wb-im-rescan-btn">立即扫描当前消息</button>
        <div class="wb-im-menu-err" id="wb-im-menu-err" hidden></div>
      `
      updateMenuDiag()
      menuEl.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
        btn.onclick = () => {
          const next = btn.dataset.mode as ImOutgoingMode
          void updateRemoteConfig({ outgoingMode: next })
        }
      })
      const rescanBtn = shadow.getElementById('wb-im-rescan-btn')
      if (rescanBtn) {
        rescanBtn.onclick = () => {
          incomingFailCount = 0
          incomingBackoffUntil = 0
          lastIncomingError = ''
          scanVisibleMessages()
          showToast('正在扫描当前可见消息…')
          syncUi()
        }
      }
      menuEl.querySelectorAll<HTMLInputElement>('input[data-cfg]').forEach((inp) => {
        inp.onchange = () => {
          const key = inp.dataset.cfg as keyof ImRuntimeConfig
          void updateRemoteConfig({ [key]: inp.checked })
        }
      })
      menuEl.querySelectorAll<HTMLSelectElement>('select[data-sel]').forEach((sel) => {
        sel.onchange = () => {
          const key = sel.dataset.sel as keyof ImRuntimeConfig
          void updateRemoteConfig({ [key]: sel.value as never })
        }
      })
    } else {
      menuEl.hidden = true
    }

    if (popoverOpen) {
      popoverEl.hidden = false
      const tonesHtml = (
        [
          ['business', '商务'],
          ['concise', '简洁'],
          ['friendly', '友好'],
        ] as Array<[ImOutgoingTone, string]>
      )
        .map(
          ([id, label]) =>
            `<button type="button" class="wb-im-tone-btn${
              config.tone === id ? ' is-active' : ''
            }" data-tone="${id}">${label}</button>`,
        )
        .join('')

      const engineLabel =
        currentResult?.usedEngine === 'ai'
          ? `AI 润色 · ${currentResult.latencyMs}ms`
          : currentResult
            ? `免费通道 · ${currentResult.latencyMs}ms`
            : '正在翻译…'

      const bodyHtml = translating
        ? `<div class="wb-im-main-text">正在结合最近对话语境生成地道译文…</div>`
        : errorText
          ? `<div class="wb-im-err" id="wb-im-err-msg"></div>`
          : currentResult
            ? `<div class="wb-im-main-text" id="wb-im-main-preview"></div>
               ${
                 currentResult.alternatives.length > 0
                   ? `<div class="wb-im-alts">${currentResult.alternatives
                       .map(
                         (_alt, idx) =>
                           `<button type="button" class="wb-im-alt" data-alt-idx="${idx}"></button>`,
                       )
                       .join('')}</div>`
                   : ''
               }`
            : ''

      popoverEl.innerHTML = `
        <div class="wb-im-pop-head">
          <span class="wb-im-badge">${engineLabel}</span>
          <div class="wb-im-pop-head-right">
            <div class="wb-im-tones">${tonesHtml}</div>
            <button type="button" class="wb-im-close-btn" id="wb-im-close-btn" title="关闭 (Esc)">×</button>
          </div>
        </div>
        ${bodyHtml}
        <div class="wb-im-pop-foot">
          <label><input type="checkbox" id="wb-im-direct-cb" ${
            config.directReplace ? 'checked' : ''
          }/> 下次直替</label>
          <div class="wb-im-pop-actions">
            <button type="button" class="wb-im-btn" id="wb-im-cancel-btn">取消 (Esc)</button>
            ${
              errorText && !translating
                ? `<button type="button" class="wb-im-btn wb-im-btn--primary" id="wb-im-retry-btn">重试 (Enter)</button>`
                : `<button type="button" class="wb-im-btn wb-im-btn--primary" id="wb-im-apply-btn" ${
                    !currentResult ? 'disabled' : ''
                  }>替换填入 (Enter)</button>`
            }
          </div>
        </div>
      `
      if (errorText) {
        const errEl = shadow.getElementById('wb-im-err-msg')
        if (errEl) errEl.textContent = errorText
      }
      if (currentResult) {
        const previewEl = shadow.getElementById('wb-im-main-preview')
        if (previewEl) previewEl.textContent = currentResult.translated
        popoverEl.querySelectorAll<HTMLButtonElement>('[data-alt-idx]').forEach((btn) => {
          const idx = Number(btn.dataset.altIdx)
          const alt = currentResult?.alternatives[idx] ?? ''
          btn.textContent = `备选：${alt}`
          btn.onclick = () => applyTranslationToComposer(alt)
        })
      }
      popoverEl.querySelectorAll<HTMLButtonElement>('[data-tone]').forEach((btn) => {
        btn.onclick = () => {
          const nextTone = btn.dataset.tone as ImOutgoingTone
          void updateRemoteConfig({ tone: nextTone })
          void triggerOutgoingTranslation(currentDraftSource, nextTone)
        }
      })
      const directCb = shadow.getElementById('wb-im-direct-cb') as HTMLInputElement | null
      if (directCb) {
        directCb.onchange = () => {
          void updateRemoteConfig({ directReplace: directCb.checked })
        }
      }
      const closeBtn = shadow.getElementById('wb-im-close-btn')
      if (closeBtn) {
        closeBtn.onclick = () => closePopover(true)
      }
      const cancelBtn = shadow.getElementById('wb-im-cancel-btn')
      if (cancelBtn) {
        cancelBtn.onclick = () => closePopover(true)
      }
      const applyBtn = shadow.getElementById('wb-im-apply-btn')
      if (applyBtn && currentResult) {
        applyBtn.onclick = () => applyTranslationToComposer(currentResult!.translated)
      }
      const retryBtn = shadow.getElementById('wb-im-retry-btn')
      if (retryBtn) {
        retryBtn.onclick = () => {
          void triggerOutgoingTranslation(currentDraftSource || undefined)
        }
      }
    } else {
      popoverEl.hidden = true
    }

    syncToast()
    positionAroundComposer()
  }

  statusBtn.onclick = () => {
    settingsMenuOpen = !settingsMenuOpen
    syncUi()
  }
  const cycleOutgoingMode = (): void => {
    const { name: targetName } = getLangMeta()
    const next: ImOutgoingMode =
      config.outgoingMode === 'enter-replace'
        ? 'enter-send'
        : config.outgoingMode === 'enter-send'
          ? 'manual'
          : 'enter-replace'
    void updateRemoteConfig({ outgoingMode: next })
    const msg =
      next === 'enter-replace'
        ? `已切换：中文按 Enter 先译为${targetName}，再按 Enter 发送`
        : next === 'enter-send'
          ? `已切换：中文按 Enter 自动译为${targetName}并直接发送`
          : `已切换：手动模式（Enter 原样发中文，3空格/快捷键转${targetName}）`
    showToast(msg)
  }
  modeBtn.onmousedown = (ev) => {
    ev.preventDefault()
  }
  modeBtn.onclick = cycleOutgoingMode
  floatBtn.onmousedown = (ev) => {
    ev.preventDefault()
  }
  floatBtn.onclick = () => {
    helpCardOpen = false
    void triggerOutgoingTranslation()
  }
  helpBtn.onmousedown = (ev) => {
    ev.preventDefault()
  }
  helpBtn.onclick = () => {
    helpCardOpen = !helpCardOpen
    syncUi()
  }

  // Incoming visible message scanning & batched translation
  let scanTimer: number | null = null
  const pendingMsgSet = new Set<HTMLElement>()
  let batchInFlight = false

  const removeInjectedNoteFor = (el: HTMLElement): void => {
    const prev = noteByMsgEl.get(el)
    if (prev) {
      trackedSiblingNotes.delete(prev.noteEl)
      if (document.contains(prev.noteEl)) prev.noteEl.remove()
      noteByMsgEl.delete(el)
    }
    el.querySelector(':scope > [data-wb-im-injected="1"]')?.remove()
    if (
      el.nextElementSibling instanceof HTMLElement &&
      el.nextElementSibling.getAttribute('data-wb-im-injected') === '1'
    ) {
      trackedSiblingNotes.delete(el.nextElementSibling)
      el.nextElementSibling.remove()
    }
  }

  const flushBatch = async (): Promise<void> => {
    if (
      !moduleEnabled ||
      !config.autoTranslateIncoming ||
      batchInFlight ||
      pendingMsgSet.size === 0 ||
      Date.now() < incomingBackoffUntil
    ) {
      return
    }
    batchInFlight = true
    try {
      const batchEls: Array<{ el: HTMLElement; text: string }> = []
      for (const el of pendingMsgSet) {
        pendingMsgSet.delete(el)
        if (!document.contains(el)) continue
        const clean = extractCleanMessageText(el, selectors.ignoreInsideMessageSelector)
        if (!shouldTranslateIncomingText(clean)) {
          removeInjectedNoteFor(el)
          skippedMsgRawSnapshot.set(el, el.textContent || '')
          continue
        }
        const existing = noteByMsgEl.get(el)
        if (existing && existing.srcText === clean && document.contains(existing.noteEl)) continue
        batchEls.push({ el, text: clean })
        if (batchEls.length >= 12) break
      }
      if (batchEls.length === 0) return

      const toFetch: string[] = []
      const toFetchSet = new Set<string>()
      for (const item of batchEls) {
        if (!localIncomingCache.has(item.text) && !toFetchSet.has(item.text)) {
          toFetchSet.add(item.text)
          toFetch.push(item.text)
        }
      }

      if (toFetch.length > 0) {
        const translatedList = (await ipcRenderer.invoke(
          TAB_IM_TRANSLATE_BATCH_CHANNEL,
          toFetch,
          'zh-CN',
        )) as string[]
        for (let i = 0; i < toFetch.length; i += 1) {
          const src = toFetch[i]!
          const dst = translatedList[i]?.trim() ?? ''
          if (localIncomingCache.size >= 800) {
            const firstKey = localIncomingCache.keys().next().value
            if (firstKey !== undefined) localIncomingCache.delete(firstKey)
          }
          // Cache sentinel '' when unchanged so emoji/short tokens do not poll every 1.5s forever
          localIncomingCache.set(src, dst && dst !== src ? dst : '')
        }
      }

      ensurePageStyles()
      for (const { el, text } of batchEls) {
        const translated = localIncomingCache.get(text)
        if (!translated || !document.contains(el)) {
          if (translated === '') removeInjectedNoteFor(el)
          continue
        }
        const dark = isDarkSurfaceForElement(el)
        const prev = noteByMsgEl.get(el)
        const existingChild = el.querySelector(':scope > [data-wb-im-injected="1"]') as HTMLElement | null
        const existingSibling =
          el.nextElementSibling instanceof HTMLElement &&
          el.nextElementSibling.getAttribute('data-wb-im-injected') === '1'
            ? el.nextElementSibling
            : null
        const existingNote =
          (prev && document.contains(prev.noteEl) ? prev.noteEl : null) ??
          existingChild ??
          existingSibling

        if (existingNote) {
          applyBilingualNoteStyles(existingNote, dark)
          existingNote.textContent = translated
          skippedMsgRawSnapshot.delete(el)
          noteByMsgEl.set(el, {
            noteEl: existingNote,
            srcText: text,
            rawSnapshot: el.textContent || '',
          })
        } else {
          const noteEl = document.createElement('div')
          noteEl.className = 'wb-im-bilingual-note'
          noteEl.setAttribute('data-wb-im-injected', '1')
          applyBilingualNoteStyles(noteEl, dark)
          noteEl.textContent = translated
          const isBlockEl = ['DIV', 'P', 'SECTION', 'ARTICLE'].includes(el.tagName)
          if (isBlockEl) {
            el.appendChild(noteEl)
          } else {
            el.insertAdjacentElement('afterend', noteEl)
            siblingNoteOwner.set(noteEl, el)
            trackedSiblingNotes.add(noteEl)
          }
          skippedMsgRawSnapshot.delete(el)
          noteByMsgEl.set(el, {
            noteEl,
            srcText: text,
            rawSnapshot: el.textContent || '',
          })
        }
      }
      incomingFailCount = 0
      incomingBackoffUntil = 0
      lastIncomingError = ''
      updateMenuDiag()
    } catch (err) {
      const msg = formatIpcError(err)
      if (/停用/.test(msg)) {
        applyModuleEnabledState(false)
        return
      }
      incomingFailCount += 1
      incomingBackoffUntil = Date.now() + Math.min(30_000, 3000 * Math.pow(2, incomingFailCount - 1))
      lastIncomingError = msg
      updateMenuDiag()
    } finally {
      batchInFlight = false
      if (
        pendingMsgSet.size > 0 &&
        moduleEnabled &&
        config.autoTranslateIncoming &&
        Date.now() >= incomingBackoffUntil
      ) {
        scheduleScan()
      }
    }
  }

  const pruneOrphanSiblingNotes = (): void => {
    for (const note of trackedSiblingNotes) {
      if (!document.contains(note)) {
        trackedSiblingNotes.delete(note)
        continue
      }
      const owner = siblingNoteOwner.get(note)
      if (!owner || !document.contains(owner)) {
        note.remove()
        trackedSiblingNotes.delete(note)
      }
    }
  }

  const scanVisibleMessages = (): void => {
    scanTimer = null
    if (!moduleEnabled || !config.autoTranslateIncoming) return
    pruneOrphanSiblingNotes()
    applyThemeClass()
    if (Date.now() < incomingBackoffUntil) return
    const candidates = Array.from(
      document.querySelectorAll(selectors.messageSelector),
    ) as HTMLElement[]
    const vh = window.innerHeight || 900
    for (const el of candidates) {
      if (isComposerDescendant(el) || el.closest('[data-wb-im-injected="1"]')) continue
      if (el.parentElement?.closest(selectors.messageSelector)) {
        continue
      }
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      if (rect.bottom < -240 || rect.top > vh + 240) continue
      const rawText = el.textContent || ''
      const existing = noteByMsgEl.get(el)
      if (existing && existing.rawSnapshot === rawText && document.contains(existing.noteEl)) continue
      if (skippedMsgRawSnapshot.get(el) === rawText) continue
      const clean = extractCleanMessageText(el, selectors.ignoreInsideMessageSelector)
      if (!shouldTranslateIncomingText(clean)) {
        removeInjectedNoteFor(el)
        skippedMsgRawSnapshot.set(el, el.textContent || '')
        continue
      }
      if (localIncomingCache.get(clean) === '') {
        removeInjectedNoteFor(el)
        skippedMsgRawSnapshot.set(el, el.textContent || '')
        continue
      }
      if (existing && existing.srcText === clean && document.contains(existing.noteEl)) {
        existing.rawSnapshot = el.textContent || ''
        continue
      }
      pendingMsgSet.add(el)
    }
    if (pendingMsgSet.size > 0) {
      void flushBatch()
    }
  }

  const scheduleScan = (): void => {
    if (!moduleEnabled || !config.autoTranslateIncoming || scanTimer !== null) return
    scanTimer = window.setTimeout(scanVisibleMessages, 180)
  }

  const findComposerTarget = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof HTMLElement)) return null
    const matched = target.closest(selectors.composerSelector) as HTMLElement | null
    if (!matched) return null
    if (matched.closest('[role="search"], [data-tab="3"], [aria-label*="Search" i], [aria-label*="搜索"]')) {
      return null
    }
    return matched
  }

  document.addEventListener(
    'compositionend',
    () => {
      lastCompositionEndAt = Date.now()
    },
    true,
  )

  document.addEventListener(
    'input',
    (ev) => {
      const comp = findComposerTarget(ev.target)
      if (comp && lastTranslatedComp === comp) {
        if (normalizeTextForCompare(getComposerText(comp)) !== lastTranslatedText) {
          lastTranslatedText = ''
          lastTranslatedComp = null
        }
      }
      if (comp) {
        positionAroundComposer()
      }
    },
    true,
  )

  document.addEventListener(
    'focusin',
    (ev) => {
      if (!moduleEnabled) return
      const comp = findComposerTarget(ev.target)
      if (comp) {
        activeComposer = comp
        tripleSpace.reset()
        composerResizeObserver?.disconnect()
        if (typeof ResizeObserver !== 'undefined') {
          composerResizeObserver = new ResizeObserver(() => {
            positionAroundComposer()
          })
          composerResizeObserver.observe(comp)
        }
        positionAroundComposer()
      }
    },
    true,
  )

  document.addEventListener(
    'mousedown',
    (ev) => {
      const path = typeof ev.composedPath === 'function' ? ev.composedPath() : []
      if (popoverOpen && !path.includes(popoverEl) && !path.includes(floatBtn)) {
        closePopover(false)
      }
      if (settingsMenuOpen && !path.includes(menuEl) && !path.includes(statusBtn)) {
        settingsMenuOpen = false
        syncUi()
      }
      if (helpCardOpen && !path.includes(helpCardEl) && !path.includes(helpBtn)) {
        helpCardOpen = false
        syncUi()
      }
    },
    true,
  )

  window.addEventListener(
    'keydown',
    (ev) => {
      if (ev.key === 'Escape') {
        if (popoverOpen) {
          ev.preventDefault()
          ev.stopPropagation()
          closePopover(true)
          return
        }
        if (helpCardOpen) {
          ev.preventDefault()
          ev.stopPropagation()
          helpCardOpen = false
          syncUi()
          activeComposer?.focus()
          return
        }
        if (settingsMenuOpen) {
          ev.preventDefault()
          ev.stopPropagation()
          settingsMenuOpen = false
          syncUi()
        }
      }
    },
    true,
  )

  const isAutocompleteMenuOpen = (): boolean =>
    Boolean(
      document.querySelector(
        '[data-qa="autocomplete_popover"], .c-texty_autocomplete, .Composer-autocomplete, [data-testid="mention-list"]',
      ),
    )

  document.addEventListener(
    'keydown',
    (ev) => {
      if (!moduleEnabled) return
      if (popoverOpen) {
        if (ev.key === 'Escape') {
          ev.preventDefault()
          closePopover(true)
          return
        }
        if (ev.key === 'Enter' && !ev.shiftKey) {
          ev.preventDefault()
          ev.stopPropagation()
          ev.stopImmediatePropagation?.()
          if (currentResult) {
            applyTranslationToComposer(currentResult.translated)
          } else if (errorText && !translating) {
            void triggerOutgoingTranslation(currentDraftSource || undefined)
          }
          return
        }
      }

      const isImeActive =
        ev.isComposing || ev.keyCode === 229 || Date.now() - lastCompositionEndAt < 90

      const targetComposer = findComposerTarget(ev.target)
      if (
        !popoverOpen &&
        !bypassAutoEnter &&
        !isImeActive &&
        ev.key === 'Enter' &&
        !ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey &&
        targetComposer &&
        !isAutocompleteMenuOpen() &&
        (config.outgoingMode === 'enter-replace' || config.outgoingMode === 'enter-send')
      ) {
        activeComposer = targetComposer
        const draft = getComposerText(targetComposer).trim()
        const draftNorm = normalizeTextForCompare(draft)
        if (
          lastTranslatedComp === targetComposer &&
          lastTranslatedText &&
          draftNorm === lastTranslatedText
        ) {
          lastTranslatedText = ''
          lastTranslatedComp = null
          return
        }
        if (draft && shouldAutoTranslateOutgoingDraft(draft, config.targetOutgoingLang)) {
          ev.preventDefault()
          ev.stopPropagation()
          ev.stopImmediatePropagation?.()
          void handleAutoEnterTranslation(targetComposer, draft)
          return
        }
      }

      const comp = targetComposer ?? activeComposer
      if (!comp) return
      activeComposer = comp

      if (
        config.enableShortcut &&
        (ev.metaKey || ev.ctrlKey) &&
        ev.shiftKey &&
        ev.key.toLowerCase() === 'e'
      ) {
        ev.preventDefault()
        ev.stopPropagation()
        void triggerOutgoingTranslation()
        return
      }

      if (
        config.enableTripleSpace &&
        targetComposer &&
        !popoverOpen &&
        !ev.repeat &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey
      ) {
        const hit = tripleSpace.onKey(ev.key, isImeActive, Date.now())
        if (hit) {
          const clean = trimTrailingTripleSpace(getComposerText(targetComposer))
          if (clean) {
            ev.preventDefault()
            ev.stopPropagation()
            void triggerOutgoingTranslation(clean)
          }
        }
      }
    },
    true,
  )

  const onScroll = (): void => {
    if (!moduleEnabled) return
    scheduleScan()
    if (scrollRafId !== null) return
    scrollRafId = window.requestAnimationFrame(() => {
      scrollRafId = null
      positionAroundComposer()
    })
  }
  const onOnline = (): void => {
    if (!moduleEnabled) return
    incomingFailCount = 0
    incomingBackoffUntil = 0
    if (config.autoTranslateIncoming) {
      scheduleScan()
    }
  }
  const onStateSync = (
    _ev: unknown,
    payload: { enabled?: boolean; config?: Partial<ImRuntimeConfig> },
  ): void => {
    if (payload && typeof payload === 'object') {
      applyModuleEnabledState(payload.enabled !== false, payload.config)
    }
  }

  document.addEventListener('scroll', onScroll, { capture: true, passive: true })
  window.addEventListener('resize', positionAroundComposer)
  window.addEventListener('online', onOnline)

  const isOwnNode = (node: Node | null): boolean =>
    Boolean(
      node instanceof HTMLElement &&
        (node.id === 'wb-im-translator-host' ||
          node.getAttribute('data-wb-im-injected') === '1' ||
          node.closest('#wb-im-translator-host, [data-wb-im-injected="1"]')),
    )

  const startRuntime = (): void => {
    if (!document.getElementById('wb-im-translator-host') && document.documentElement) {
      document.documentElement.appendChild(host)
    }
    ensurePageStyles()
    if (observersActive) return
    observersActive = true

    scanObserver?.disconnect()
    scanObserver = new MutationObserver((mutations) => {
      if (!moduleEnabled || !config.autoTranslateIncoming) return
      const touchesOwnOnly = mutations.every((m) => {
        if (isOwnNode(m.target) || (m.target instanceof Text && isOwnNode(m.target.parentNode))) {
          return true
        }
        if (m.type === 'childList') {
          const addedAllOwn = Array.from(m.addedNodes).every((n) => isOwnNode(n))
          const removedAllOwn = Array.from(m.removedNodes).every((n) => isOwnNode(n))
          return addedAllOwn && removedAllOwn && (m.addedNodes.length > 0 || m.removedNodes.length > 0)
        }
        return false
      })
      if (!touchesOwnOnly) {
        scheduleScan()
        if (activeComposer && !document.contains(activeComposer)) {
          activeComposer = null
          positionAroundComposer()
        }
      }
    })
    if (document.documentElement) {
      scanObserver.observe(document.documentElement, { childList: true, subtree: true })
    }
    if (scanIntervalId !== null) window.clearInterval(scanIntervalId)
    scanIntervalId = window.setInterval(() => {
      if (moduleEnabled && config.autoTranslateIncoming && document.visibilityState === 'visible') {
        scheduleScan()
      }
    }, 1500)
  }

  const stopRuntime = (): void => {
    observersActive = false
    scanObserver?.disconnect()
    scanObserver = null
    if (scanIntervalId !== null) {
      window.clearInterval(scanIntervalId)
      scanIntervalId = null
    }
    if (scanTimer !== null) {
      window.clearTimeout(scanTimer)
      scanTimer = null
    }
  }

  const mount = (): void => {
    ipcRenderer.on(TAB_IM_STATE_SYNC_CHANNEL, onStateSync)
    window.addEventListener(
      'pagehide',
      () => {
        stopRuntime()
        composerResizeObserver?.disconnect()
        if (toastTimer !== null) {
          window.clearTimeout(toastTimer)
          toastTimer = null
        }
        if (scrollRafId !== null) {
          window.cancelAnimationFrame(scrollRafId)
          scrollRafId = null
        }
        document.removeEventListener('scroll', onScroll, true)
        window.removeEventListener('resize', positionAroundComposer)
        window.removeEventListener('online', onOnline)
        ipcRenderer.removeListener?.(TAB_IM_STATE_SYNC_CHANNEL, onStateSync)
      },
      { once: true },
    )
    if (moduleEnabled) {
      startRuntime()
      applyThemeClass(true)
      syncUi()
      scheduleScan()
      void refreshConfig()
    } else {
      statusBtn.hidden = true
      menuEl.hidden = true
      composerBarEl.hidden = true
      helpCardEl.hidden = true
      popoverEl.hidden = true
    }
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', mount, { once: true })
  } else {
    mount()
  }
}
