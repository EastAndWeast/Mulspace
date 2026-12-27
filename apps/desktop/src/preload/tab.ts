import { ipcRenderer, webFrame } from 'electron'
import type {
  IPC_CHANNELS,
  PasswordEntrySummary,
  PasswordFillResult,
  TabMeetingCommand,
  TabPasswordAutofillList,
  TabPreloadModuleFlags,
  WebNotificationPermissionState,
} from '@wb/contracts'
import { installImTranslatorBridge } from './im-translator.js'

const TAB_PASSWORD_CANDIDATE_CHANNEL: typeof IPC_CHANNELS.TAB_PASSWORD_CANDIDATE =
  'wb:tab:password-candidate'
const TAB_PASSWORD_AUTOFILL_LIST_CHANNEL: typeof IPC_CHANNELS.TAB_PASSWORD_AUTOFILL_LIST =
  'wb:tab:password-autofill-list'
const TAB_PASSWORD_AUTOFILL_FILL_CHANNEL: typeof IPC_CHANNELS.TAB_PASSWORD_AUTOFILL_FILL =
  'wb:tab:password-autofill-fill'
const TAB_GET_ENABLED_MODULES_CHANNEL: typeof IPC_CHANNELS.TAB_GET_ENABLED_MODULES =
  'wb:tab:get-enabled-modules'
const TAB_NOTIFICATION_PERMISSION_GET_CHANNEL: typeof IPC_CHANNELS.TAB_NOTIFICATION_PERMISSION_GET =
  'wb:tab:notification-permission-get'
const TAB_NOTIFICATION_PERMISSION_REQUEST_CHANNEL: typeof IPC_CHANNELS.TAB_NOTIFICATION_PERMISSION_REQUEST =
  'wb:tab:notification-permission-request'
const TAB_MEETING_CAPTION_CHANNEL: typeof IPC_CHANNELS.TAB_MEETING_CAPTION =
  'wb:tab:meeting-caption'
const TAB_MEETING_STATUS_CHANNEL: typeof IPC_CHANNELS.TAB_MEETING_STATUS =
  'wb:tab:meeting-status'
const TAB_MEETING_COMMAND_CHANNEL: typeof IPC_CHANNELS.TAB_MEETING_COMMAND =
  'wb:tab:meeting-command'

if (window === window.top) {
  let preloadModuleFlags: TabPreloadModuleFlags = {
    passwordCapture: true,
    passwordAutofill: true,
    meetingCopilot: true,
    imTranslator: true,
    disableWebAuthn: false,
  }
  try {
    const raw = ipcRenderer.sendSync(TAB_GET_ENABLED_MODULES_CHANNEL) as Partial<TabPreloadModuleFlags> | undefined
    if (raw && typeof raw === 'object') {
      preloadModuleFlags = {
        passwordCapture: raw.passwordCapture !== false,
        passwordAutofill: raw.passwordAutofill !== false,
        meetingCopilot: raw.meetingCopilot !== false,
        imTranslator: raw.imTranslator !== false,
        disableWebAuthn: raw.disableWebAuthn === true,
      }
    }
  } catch {
    // Keep safe defaults if sync channel is unavailable
  }
  installImTranslatorBridge(preloadModuleFlags.imTranslator)

  let lastKey = ''
  let lastSentAt = 0

  const isVisibleInput = (el: HTMLInputElement): boolean => {
    if (el.disabled) return false
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  const isUsernameCandidate = (el: HTMLInputElement): boolean => {
    const type = (el.getAttribute('type') || 'text').toLowerCase()
    if (!['', 'text', 'email', 'tel', 'search'].includes(type)) return false
    if (!isVisibleInput(el)) return false
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase()
    if (auto === 'one-time-code') return false
    const hint = [
      el.name,
      el.id,
      el.placeholder,
      el.getAttribute('aria-label') || '',
      auto,
    ].join(' ')
    if (/otp|captcha|code|verify|sms|totp/i.test(hint)) return false
    return true
  }

  const findUsernameForPassword = (
    scope: ParentNode,
    pwInput: HTMLInputElement,
  ): string => {
    const allInputs = Array.from(scope.querySelectorAll('input')) as HTMLInputElement[]
    const pwIndex = allInputs.indexOf(pwInput)
    const candidates: HTMLInputElement[] = []

    for (let i = 0; i < allInputs.length; i += 1) {
      const inp = allInputs[i]!
      if (inp === pwInput) continue
      if (pwIndex >= 0 && i > pwIndex) continue
      if (!isUsernameCandidate(inp)) continue
      if (inp.value.trim().length > 0 && inp.value.trim().length <= 256) {
        candidates.push(inp)
      }
    }

    if (candidates.length === 0) return ''

    const preferred = candidates.find((inp) => {
      const auto = (inp.getAttribute('autocomplete') || '').toLowerCase()
      const type = (inp.getAttribute('type') || '').toLowerCase()
      return auto.includes('username') || auto.includes('email') || type === 'email'
    })

    return (preferred ?? candidates[candidates.length - 1]!).value.trim()
  }

  const scanAndSendCandidate = (rootHint: ParentNode | null): void => {
    const scopes: ParentNode[] = []
    if (rootHint && rootHint !== document) scopes.push(rootHint)
    scopes.push(document)

    for (const scope of scopes) {
      const pwInputs = Array.from(
        scope.querySelectorAll('input[type="password"]'),
      ) as HTMLInputElement[]

      const activePw = pwInputs.find(
        (el) => el.value.length >= 1 && el.value.length <= 1024 && isVisibleInput(el),
      )
      if (!activePw) continue

      const usernameScope = activePw.form ?? rootHint ?? document
      const username = findUsernameForPassword(usernameScope, activePw)
      const password = activePw.value
      const dedupeKey = `${username}\u0000${password}`
      const now = Date.now()
      if (dedupeKey === lastKey && now - lastSentAt < 1500) {
        return
      }
      lastKey = dedupeKey
      lastSentAt = now
      ipcRenderer.send(TAB_PASSWORD_CANDIDATE_CHANNEL, { username, password })
      return
    }
  }

  if (preloadModuleFlags.passwordCapture) {
    document.addEventListener(
      'submit',
      (event) => {
        const form = event.target instanceof HTMLFormElement ? event.target : null
        scanAndSendCandidate(form)
      },
      true,
    )

    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Enter') return
        const target = event.target
        if (target instanceof HTMLInputElement && target.type === 'password') {
          scanAndSendCandidate(target.form ?? target.closest('main, section, [role="dialog"]') ?? document)
        }
      },
      true,
    )

    document.addEventListener(
      'click',
      (event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const btn = target.closest(
          'button, input[type="submit"], input[type="button"], [role="button"]',
        )
        if (!btn) return
        const form = (btn as HTMLButtonElement).form ?? btn.closest('form, [role="dialog"], main, section')
        scanAndSendCandidate(form ?? document)
      },
      true,
    )
  }

  const proto = window.location.protocol
  if (preloadModuleFlags.passwordAutofill && (proto === 'http:' || proto === 'https:')) {
    const LOGIN_HINT_RE =
      /user|account|login|email|mail|phone|mobile|uid|uname|账号|账户|用户名|邮箱|手机/i
    const SEARCH_HINT_RE = /search|query|keyword|filter|搜索|查找/i

    const getAutofillInputKind = (el: HTMLInputElement): 'password' | 'username' | null => {
      if (el.disabled || el.readOnly || !isVisibleInput(el)) return null
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'password') return 'password'
      if (type === 'search') return null
      if ((el.getAttribute('role') || '').toLowerCase() === 'searchbox') return null
      if (!isUsernameCandidate(el)) return null

      const auto = (el.getAttribute('autocomplete') || '').toLowerCase()
      const hint = [
        el.name,
        el.id,
        el.placeholder,
        el.getAttribute('aria-label') || '',
        auto,
      ].join(' ')
      if (SEARCH_HINT_RE.test(hint)) return null

      const hasExplicitLoginSemantics =
        auto.includes('username') ||
        auto.includes('email') ||
        type === 'email' ||
        LOGIN_HINT_RE.test(hint)
      if (hasExplicitLoginSemantics) return 'username'

      const scope: ParentNode = el.form ?? document
      const hasVisiblePw = Array.from(scope.querySelectorAll('input[type="password"]')).some((pw) =>
        isVisibleInput(pw as HTMLInputElement),
      )
      return hasVisiblePw ? 'username' : null
    }

    let hostEl: HTMLDivElement | null = null
    let shadowRoot: ShadowRoot | null = null
    let panelEl: HTMLDivElement | null = null
    let wsBadgeEl: HTMLSpanElement | null = null
    let listEl: HTMLDivElement | null = null
    let itemEls: HTMLButtonElement[] = []

    let isOpen = false
    let activeInput: HTMLInputElement | null = null
    let activeInputKind: 'password' | 'username' | null = null
    let lastOpenTarget: HTMLInputElement | null = null
    let lastOpenAt = 0
    let lastFetchTarget: HTMLInputElement | null = null
    let lastFetchAt = 0
    let allEntries: PasswordEntrySummary[] = []
    let visibleEntries: PasswordEntrySummary[] = []
    let workspaceName = ''
    let highlightedIndex = -1
    let requestSeq = 0
    let suppressAutofillUntil = 0

    const ensurePopoverDom = (): void => {
      if (hostEl && shadowRoot && panelEl && wsBadgeEl && listEl) {
        if (!hostEl.isConnected && document.documentElement) {
          document.documentElement.appendChild(hostEl)
        }
        return
      }
      hostEl = document.createElement('div')
      hostEl.setAttribute('data-wb-autofill', '1')
      hostEl.style.cssText =
        'all: initial; position: fixed; left: 0; top: 0; z-index: 2147483647; display: none; pointer-events: auto;'
      shadowRoot = hostEl.attachShadow({ mode: 'closed' })

      const style = document.createElement('style')
      style.textContent = `
        :host { all: initial; }
        *, *::before, *::after { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
        .panel {
          min-width: 240px;
          max-width: 360px;
          background: #ffffff;
          color: #18181b;
          border: 1px solid rgba(15, 23, 42, 0.14);
          border-radius: 10px;
          box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
          overflow: hidden;
          user-select: none;
        }
        .head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 7px 10px;
          font-size: 11px;
          font-weight: 600;
          color: #52525b;
          background: #f8fafc;
          border-bottom: 1px solid rgba(15, 23, 42, 0.08);
        }
        .head-left {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          min-width: 0;
        }
        .head-left svg {
          flex-shrink: 0;
          color: #2563eb;
        }
        .ws-pill {
          max-width: 120px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-size: 10px;
          font-weight: 500;
          color: #1d4ed8;
          background: #eff6ff;
          border: 1px solid rgba(37, 99, 235, 0.18);
          border-radius: 999px;
          padding: 1px 7px;
          flex-shrink: 0;
        }
        .list {
          max-height: 220px;
          overflow-y: auto;
          padding: 4px;
        }
        .item {
          width: 100%;
          display: flex;
          align-items: center;
          gap: 9px;
          padding: 7px 8px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: inherit;
          text-align: left;
          cursor: pointer;
          outline: none;
          transition: background-color 110ms ease;
        }
        .item:hover, .item.active {
          background: #eff6ff;
        }
        .avatar {
          width: 24px;
          height: 24px;
          border-radius: 999px;
          background: #e2e8f0;
          color: #334155;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .item.active .avatar, .item:hover .avatar {
          background: #dbeafe;
          color: #1d4ed8;
        }
        .info {
          min-width: 0;
          flex: 1;
          display: flex;
          flex-direction: column;
          gap: 1px;
        }
        .user {
          font-size: 12.5px;
          font-weight: 600;
          line-height: 1.3;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .meta {
          font-size: 11px;
          line-height: 1.25;
          color: #64748b;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        @media (prefers-color-scheme: dark) {
          .panel {
            background: #1e2028;
            color: #f4f4f5;
            border-color: rgba(255, 255, 255, 0.14);
            box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52);
          }
          .head {
            background: #252833;
            color: #a1a1aa;
            border-bottom-color: rgba(255, 255, 255, 0.08);
          }
          .head-left svg {
            color: #60a5fa;
          }
          .ws-pill {
            color: #93c5fd;
            background: rgba(59, 130, 246, 0.16);
            border-color: rgba(96, 165, 250, 0.28);
          }
          .item:hover, .item.active {
            background: rgba(59, 130, 246, 0.18);
          }
          .avatar {
            background: #2e3342;
            color: #cbd5e1;
          }
          .item.active .avatar, .item:hover .avatar {
            background: rgba(59, 130, 246, 0.28);
            color: #93c5fd;
          }
          .meta {
            color: #9ca3af;
          }
        }
      `

      panelEl = document.createElement('div')
      panelEl.className = 'panel'

      const head = document.createElement('div')
      head.className = 'head'

      const headLeft = document.createElement('span')
      headLeft.className = 'head-left'
      headLeft.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 18v3c0 .6.4 1 1 1h4v-3h3v-3h2l1.4-1.4a6.5 6.5 0 1 0-4-4Z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/></svg><span>自动填充已保存密码</span>'

      wsBadgeEl = document.createElement('span')
      wsBadgeEl.className = 'ws-pill'

      head.append(headLeft, wsBadgeEl)

      listEl = document.createElement('div')
      listEl.className = 'list'

      panelEl.append(head, listEl)
      shadowRoot.append(style, panelEl)
      ;(document.documentElement ?? document.body)?.appendChild(hostEl)
    }

    const hideDropdown = (): void => {
      isOpen = false
      activeInput = null
      activeInputKind = null
      lastFetchTarget = null
      lastFetchAt = 0
      highlightedIndex = -1
      itemEls = []
      if (hostEl) {
        hostEl.style.display = 'none'
      }
    }

    const updateHighlight = (nextIndex: number): void => {
      highlightedIndex = nextIndex
      itemEls.forEach((btn, idx) => {
        if (idx === nextIndex) {
          btn.classList.add('active')
          btn.scrollIntoView({ block: 'nearest' })
        } else {
          btn.classList.remove('active')
        }
      })
    }

    const triggerFill = async (entryId: string): Promise<void> => {
      suppressAutofillUntil = Date.now() + 800
      const target = activeInput
      hideDropdown()
      try {
        await (ipcRenderer.invoke(
          TAB_PASSWORD_AUTOFILL_FILL_CHANNEL,
          entryId,
        ) as Promise<PasswordFillResult>)
      } catch {
        // Ignore IPC errors on torn-down pages
      } finally {
        suppressAutofillUntil = Date.now() + 500
        if (target && !target.isConnected) {
          hideDropdown()
        }
      }
    }

    const positionPopover = (el: HTMLInputElement): void => {
      if (!hostEl || !panelEl || !el.isConnected) return
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        hideDropdown()
        return
      }
      const targetWidth = Math.max(240, Math.min(rect.width, 360))
      panelEl.style.width = `${Math.round(targetWidth)}px`

      hostEl.style.display = 'block'
      const popRect = panelEl.getBoundingClientRect()
      const popHeight = popRect.height || 140
      const popWidth = popRect.width || targetWidth

      let top = rect.bottom + 4
      if (
        top + popHeight > window.innerHeight - 8 &&
        rect.top - 4 - popHeight >= 8
      ) {
        top = rect.top - 4 - popHeight
      }
      top = Math.max(8, Math.min(top, Math.max(8, window.innerHeight - popHeight - 8)))

      let left = rect.left
      left = Math.max(8, Math.min(left, Math.max(8, window.innerWidth - popWidth - 8)))

      hostEl.style.top = `${Math.round(top)}px`
      hostEl.style.left = `${Math.round(left)}px`
    }

    const renderEntries = (el: HTMLInputElement, entries: PasswordEntrySummary[]): void => {
      if (entries.length === 0) {
        hideDropdown()
        return
      }
      ensurePopoverDom()
      if (!wsBadgeEl || !listEl || !hostEl) return

      visibleEntries = entries
      highlightedIndex = -1
      wsBadgeEl.textContent = workspaceName || '当前工作区'
      listEl.textContent = ''
      itemEls = []

      for (const entry of entries) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'item'

        const avatar = document.createElement('span')
        avatar.className = 'avatar'
        avatar.innerHTML =
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 0 0-16 0"/></svg>'

        const info = document.createElement('span')
        info.className = 'info'

        const userSpan = document.createElement('span')
        userSpan.className = 'user'
        userSpan.textContent = entry.username || '（未记录账号）'

        const metaSpan = document.createElement('span')
        metaSpan.className = 'meta'
        metaSpan.textContent = `${entry.host} · ••••••••`

        info.append(userSpan, metaSpan)
        btn.append(avatar, info)

        btn.addEventListener('mousedown', (ev) => {
          // Keep focus inside the input while selecting an account
          ev.preventDefault()
        })
        btn.addEventListener('click', (ev) => {
          if (!ev.isTrusted) return
          ev.preventDefault()
          ev.stopPropagation()
          void triggerFill(entry.id)
        })

        listEl.appendChild(btn)
        itemEls.push(btn)
      }

      isOpen = true
      lastOpenTarget = el
      lastOpenAt = Date.now()
      positionPopover(el)
    }

    const openAutofillForInput = async (el: HTMLInputElement): Promise<void> => {
      if (Date.now() < suppressAutofillUntil) return
      const kind = getAutofillInputKind(el)
      if (!kind) {
        if (isOpen) hideDropdown()
        return
      }

      if (isOpen && activeInput === el && lastOpenTarget === el && Date.now() - lastOpenAt < 300) {
        positionPopover(el)
        return
      }
      if (lastFetchTarget === el && Date.now() - lastFetchAt < 300) {
        return
      }

      activeInput = el
      activeInputKind = kind
      lastFetchTarget = el
      lastFetchAt = Date.now()
      const seq = ++requestSeq

      try {
        const res = (await ipcRenderer.invoke(
          TAB_PASSWORD_AUTOFILL_LIST_CHANNEL,
        )) as TabPasswordAutofillList
        if (seq !== requestSeq) return
        if (!el.isConnected || !isVisibleInput(el) || document.activeElement !== el) return
        if (!res || !Array.isArray(res.entries) || res.entries.length === 0) {
          hideDropdown()
          return
        }
        workspaceName = res.workspaceName || '当前工作区'
        allEntries = res.entries
        renderEntries(el, allEntries)
      } catch {
        if (seq === requestSeq) {
          hideDropdown()
        }
      }
    }

    document.addEventListener(
      'focusin',
      (event) => {
        const target = event.target
        if (hostEl && target === hostEl) return
        if (target instanceof HTMLInputElement) {
          void openAutofillForInput(target)
        } else if (isOpen) {
          hideDropdown()
        }
      },
      true,
    )

    document.addEventListener(
      'click',
      (event) => {
        if (!event.isTrusted) return
        const target = event.target
        if (hostEl && (target === hostEl || (target instanceof Node && hostEl.contains(target)))) {
          return
        }
        if (target instanceof HTMLInputElement) {
          void openAutofillForInput(target)
        }
      },
      true,
    )

    document.addEventListener(
      'input',
      (event) => {
        if (!isOpen || !activeInput || event.target !== activeInput) return
        if (activeInputKind === 'password') {
          hideDropdown()
          return
        }
        const q = activeInput.value.trim().toLowerCase()
        const filtered = q
          ? allEntries.filter(
              (entry) =>
                entry.username.toLowerCase().includes(q) ||
                entry.host.toLowerCase().includes(q),
            )
          : allEntries
        if (filtered.length === 0) {
          hideDropdown()
          return
        }
        renderEntries(activeInput, filtered)
      },
      true,
    )

    document.addEventListener(
      'keydown',
      (event) => {
        if (!isOpen || !activeInput) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          hideDropdown()
          return
        }
        if (event.key === 'ArrowDown') {
          if (visibleEntries.length === 0) return
          event.preventDefault()
          const next = highlightedIndex < visibleEntries.length - 1 ? highlightedIndex + 1 : 0
          updateHighlight(next)
          return
        }
        if (event.key === 'ArrowUp') {
          if (visibleEntries.length === 0) return
          event.preventDefault()
          const prev = highlightedIndex > 0 ? highlightedIndex - 1 : visibleEntries.length - 1
          updateHighlight(prev)
          return
        }
        if (event.key === 'Enter' && highlightedIndex >= 0 && highlightedIndex < visibleEntries.length) {
          const picked = visibleEntries[highlightedIndex]
          if (!picked) return
          event.preventDefault()
          event.stopPropagation()
          void triggerFill(picked.id)
        }
      },
      true,
    )

    document.addEventListener(
      'mousedown',
      (event) => {
        if (!isOpen) return
        const target = event.target
        if (target === hostEl || target === activeInput) return
        hideDropdown()
      },
      true,
    )

    window.addEventListener(
      'scroll',
      (event) => {
        if (!isOpen) return
        if (hostEl && event.target === hostEl) return
        hideDropdown()
      },
      true,
    )

    window.addEventListener('resize', () => {
      if (isOpen) hideDropdown()
    })

    window.addEventListener('blur', () => {
      if (isOpen) hideDropdown()
    })

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && isOpen) {
        hideDropdown()
      }
    })
  }
}

function installWebNotificationShim(): void {
  const proto = window.location.protocol
  if (proto !== 'http:' && proto !== 'https:') return

  const getPermSync = (): WebNotificationPermissionState => {
    try {
      const res = ipcRenderer.sendSync(TAB_NOTIFICATION_PERMISSION_GET_CHANNEL)
      return res === 'granted' || res === 'default' || res === 'denied' ? res : 'denied'
    } catch {
      return 'denied'
    }
  }

  const initialPerm = getPermSync()
  const randomHex = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const handshakeToken = `__wbNotifPort_${randomHex}`

  try {
    let activePort: MessagePort | null = null
    const onHandshakeMessage = (ev: MessageEvent): void => {
      if (ev.source !== window || ev.data !== handshakeToken || !ev.ports?.[0]) return
      window.removeEventListener('message', onHandshakeMessage, true)
      const port = ev.ports[0]
      activePort = port
      port.onmessage = async (msgEv: MessageEvent): Promise<void> => {
        const data = msgEv.data as { id?: number; type?: string } | undefined
        if (!data || data.type !== 'request') return
        let nextPerm: WebNotificationPermissionState = 'denied'
        try {
          const res = await ipcRenderer.invoke(TAB_NOTIFICATION_PERMISSION_REQUEST_CHANNEL)
          nextPerm = res === 'granted' || res === 'default' || res === 'denied' ? res : 'denied'
        } catch {
          nextPerm = 'denied'
        }
        port.postMessage({ id: data.id, type: 'request-result', perm: nextPerm })
      }
      port.start()
    }
    window.addEventListener('message', onHandshakeMessage, true)

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && activePort) {
        activePort.postMessage({ type: 'perm-sync', perm: getPermSync() })
      }
    })

    const patchScript = `(() => {
      if (typeof window.Notification !== 'function') return;

      let cachedPerm = ${JSON.stringify(initialPerm)};
      let reqSeq = 0;
      const pendingRequests = new Map();
      const trackedStatuses = new Set();
      const mapPermToQueryState = (perm) => (perm === 'default' ? 'prompt' : perm);

      const notifyTrackedStatuses = (nextPerm) => {
        const nextQueryState = mapPermToQueryState(nextPerm);
        trackedStatuses.forEach((status) => {
          try {
            if (status && status._lastState !== nextQueryState) {
              status._lastState = nextQueryState;
              status.dispatchEvent(new Event('change'));
            }
          } catch {}
        });
      };

      const channel = new MessageChannel();
      const port = channel.port1;
      port.onmessage = (ev) => {
        const data = ev.data;
        if (!data || typeof data !== 'object') return;
        if (data.type === 'perm-sync') {
          const prev = cachedPerm;
          cachedPerm = data.perm;
          if (data.perm !== prev) notifyTrackedStatuses(data.perm);
          return;
        }
        if (data.type === 'request-result' && typeof data.id === 'number') {
          const resolver = pendingRequests.get(data.id);
          if (resolver) {
            pendingRequests.delete(data.id);
            resolver(data.perm);
          }
        }
      };
      port.start();
      window.postMessage(${JSON.stringify(handshakeToken)}, '*', [channel.port2]);

      const getCurrentPermission = () => cachedPerm;

      try {
        Object.defineProperty(window.Notification, 'permission', {
          configurable: true,
          enumerable: true,
          get: getCurrentPermission,
        });
      } catch {}

      try {
        window.Notification.requestPermission = function requestPermission(deprecatedCallback) {
          const prev = cachedPerm;
          const id = ++reqSeq;
          return new Promise((resolve) => {
            pendingRequests.set(id, (next) => {
              const normalized =
                next === 'granted' || next === 'default' || next === 'denied' ? next : 'denied';
              cachedPerm = normalized;
              if (normalized !== prev) {
                notifyTrackedStatuses(normalized);
              }
              if (typeof deprecatedCallback === 'function') {
                try {
                  deprecatedCallback(normalized);
                } catch {}
              }
              resolve(normalized);
            });
            port.postMessage({ id, type: 'request' });
          });
        };
      } catch {}

      try {
        const perms = navigator.permissions;
        if (perms && typeof perms.query === 'function') {
          const origQuery = perms.query.bind(perms);
          perms.query = async function query(permissionDesc) {
            const name = permissionDesc && typeof permissionDesc === 'object' ? permissionDesc.name : undefined;
            if (name !== 'notifications') {
              return origQuery(permissionDesc);
            }
            const status = await origQuery(permissionDesc);
            try {
              status._lastState = mapPermToQueryState(cachedPerm);
              Object.defineProperty(status, 'state', {
                configurable: true,
                enumerable: true,
                get: () => mapPermToQueryState(cachedPerm),
              });
              trackedStatuses.add(status);
            } catch {}
            return status;
          };
        }
      } catch {}
    })();`

    void webFrame.executeJavaScript(patchScript).catch(() => undefined)
  } catch {
    // Ignore if webFrame is unavailable on this document
  }
}

installWebNotificationShim()

function installGoogleMeetCopilotBridge(): void {
  if (window !== window.top) return
  if (!/^meet\.google\.com$/i.test(window.location.hostname)) return
  try {
    const raw = ipcRenderer.sendSync(TAB_GET_ENABLED_MODULES_CHANNEL) as
      | Partial<TabPreloadModuleFlags>
      | undefined
    if (raw && raw.meetingCopilot === false) return
  } catch {
    // Keep default enabled if sync check fails
  }

  const randomHex = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const handshakeToken = `__wbMeetPort_${randomHex}`

  let mainWorldPort: MessagePort | null = null
  let hookState = {
    hookInstalled: false,
    micStreamReady: false,
    captionsDetected: false,
    aiSpeaking: false,
    realMicMutedByCopilot: false,
  }

  const pushStatus = (): void => {
    try {
      ipcRenderer.send(TAB_MEETING_STATUS_CHANNEL, {
        ...hookState,
        url: window.location.href,
      })
    } catch {
      // ignore if preload tearing down
    }
  }

  const pendingPortCommands: TabMeetingCommand[] = []

  const onHandshakeMessage = (ev: MessageEvent): void => {
    if (ev.source !== window || ev.data !== handshakeToken || !ev.ports?.[0]) return
    window.removeEventListener('message', onHandshakeMessage, true)
    const port = ev.ports[0]
    mainWorldPort = port
    port.onmessage = (msgEv: MessageEvent): void => {
      const data = msgEv.data as Record<string, unknown> | undefined
      if (!data || data.type !== 'status') return
      hookState = {
        hookInstalled: Boolean(data.hookInstalled),
        micStreamReady: Boolean(data.micStreamReady),
        captionsDetected: hookState.captionsDetected,
        aiSpeaking: Boolean(data.aiSpeaking),
        realMicMutedByCopilot: Boolean(data.realMicMutedByCopilot),
      }
      pushStatus()
    }
    port.start()
    while (pendingPortCommands.length > 0) {
      const queued = pendingPortCommands.shift()
      if (queued) {
        try {
          port.postMessage(queued)
        } catch {
          // ignore
        }
      }
    }
  }
  window.addEventListener('message', onHandshakeMessage, true)

  const bridgeScript = `(() => {
    if (window.__wbMeetVirtualMicInstalled) return;
    window.__wbMeetVirtualMicInstalled = true;

    const channel = new MessageChannel();
    const port = channel.port1;
    let audioCtx = null;
    let destNode = null;
    let realMicGain = null;
    let aiOutputGain = null;
    let monitorGain = null;
    let manualMuted = false;
    let aiPlayCount = 0;
    let mutePlayCount = 0;
    let activeHookedMicTracks = 0;
    let aiSpeakingHoldTimer = null;
    let holdingAiSpeaking = false;
    let lastStatusSig = '';
    const activeSources = new Set();
    let outgoingMicMode = 'ptt-mute';
    let outgoingRealMicVolume = 0.15;
    let outgoingAiVolume = 1.0;
    let incomingRemoteVolume = 1.0;
    let remoteDuckTimer = null;
    let nextScheduledTime = 0;
    let audioQueue = Promise.resolve();
    let audioStopGen = 0;
    const copilotMutedEls = new WeakSet();

    const isAiSpeakingNow = () => aiPlayCount > 0 || holdingAiSpeaking;
    const isRealMicMutedNow = () =>
      outgoingMicMode === 'ai-only' ||
      manualMuted ||
      (outgoingMicMode === 'ptt-mute' && (mutePlayCount > 0 || holdingAiSpeaking));

    const sendStatus = (force = false) => {
      try {
        const payload = {
          type: 'status',
          hookInstalled: true,
          micStreamReady: activeHookedMicTracks > 0,
          aiSpeaking: isAiSpeakingNow(),
          realMicMutedByCopilot: isRealMicMutedNow(),
        };
        const sig =
          (payload.hookInstalled ? '1' : '0') +
          (payload.micStreamReady ? '1' : '0') +
          (payload.aiSpeaking ? '1' : '0') +
          (payload.realMicMutedByCopilot ? '1' : '0');
        if (!force && sig === lastStatusSig) return;
        lastStatusSig = sig;
        port.postMessage(payload);
      } catch {}
    };

    const syncRealMicGain = () => {
      if (!realMicGain || !audioCtx) return;
      let targetGain = 1;
      if (outgoingMicMode === 'ai-only') {
        targetGain = 0;
      } else if (outgoingMicMode === 'mix') {
        targetGain = manualMuted ? 0 : Math.max(0, Math.min(1, outgoingRealMicVolume));
      } else {
        targetGain = manualMuted || mutePlayCount > 0 || holdingAiSpeaking ? 0 : 1;
      }
      try {
        realMicGain.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.015);
      } catch {
        realMicGain.gain.value = targetGain;
      }
    };

    const scheduleReleaseHold = () => {
      if (aiSpeakingHoldTimer) {
        clearTimeout(aiSpeakingHoldTimer);
      }
      holdingAiSpeaking = true;
      aiSpeakingHoldTimer = setTimeout(() => {
        aiSpeakingHoldTimer = null;
        if (aiPlayCount === 0) {
          holdingAiSpeaking = false;
          nextScheduledTime = 0;
          syncRealMicGain();
          sendStatus();
        }
      }, 280);
    };

    const clearReleaseHold = () => {
      if (aiSpeakingHoldTimer) {
        clearTimeout(aiSpeakingHoldTimer);
        aiSpeakingHoldTimer = null;
      }
      holdingAiSpeaking = false;
    };

    const applyVolumeToRemoteElements = () => {
      const vol = Math.max(0, Math.min(1, incomingRemoteVolume));
      const nodes = document.querySelectorAll('audio, video');
      for (const el of nodes) {
        try {
          if (el.tagName === 'VIDEO') {
            if (!el.src && !el.srcObject) continue;
            if (el.readyState === 0) continue;
            if (el.muted && !copilotMutedEls.has(el)) continue;
          }
          if (el.tagName === 'AUDIO' && el.muted && !copilotMutedEls.has(el) && vol > 0.001) {
            continue;
          }
          if (el.tagName === 'AUDIO' || el.srcObject || el.src) {
            el.volume = vol;
            if (vol <= 0.001) {
              if (!el.muted) {
                copilotMutedEls.add(el);
                el.muted = true;
              }
            } else if (copilotMutedEls.has(el)) {
              el.muted = false;
              copilotMutedEls.delete(el);
            }
          }
        } catch {}
      }
    };

    const syncRemoteAudioVolume = () => {
      applyVolumeToRemoteElements();
      const vol = Math.max(0, Math.min(1, incomingRemoteVolume));
      if (vol < 0.99) {
        if (!remoteDuckTimer) {
          remoteDuckTimer = setInterval(applyVolumeToRemoteElements, 1000);
        }
      } else if (remoteDuckTimer) {
        clearInterval(remoteDuckTimer);
        remoteDuckTimer = null;
      }
    };

    const ensureAudioGraph = () => {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!audioCtx) {
        audioCtx = new AudioCtx();
      }
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => undefined);
      }
      if (!destNode) {
        destNode = audioCtx.createMediaStreamDestination();
      }
      if (!realMicGain) {
        realMicGain = audioCtx.createGain();
        realMicGain.connect(destNode);
      }
      syncRealMicGain();
      if (!aiOutputGain) {
        aiOutputGain = audioCtx.createGain();
        aiOutputGain.gain.value = Math.max(0, Math.min(1, outgoingAiVolume));
        aiOutputGain.connect(destNode);
      }
      if (!monitorGain) {
        monitorGain = audioCtx.createGain();
        monitorGain.gain.value = 0.22;
        monitorGain.connect(audioCtx.destination);
      }
      return audioCtx;
    };

    const decodeBase64ToArrayBuffer = (b64) => {
      const bin = atob(b64);
      const len = bin.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      return bytes.buffer;
    };

    port.onmessage = async (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'probe-status') {
        sendStatus(true);
        return;
      }
      if (msg.type === 'stop-audio') {
        audioStopGen += 1;
        clearReleaseHold();
        for (const src of Array.from(activeSources)) {
          try { src.onended = null; src.stop(); } catch {}
          try { src.disconnect(); } catch {}
        }
        activeSources.clear();
        aiPlayCount = 0;
        mutePlayCount = 0;
        nextScheduledTime = 0;
        syncRealMicGain();
        sendStatus(true);
        return;
      }
      if (msg.type === 'set-real-mic-muted') {
        manualMuted = Boolean(msg.muted);
        ensureAudioGraph();
        syncRealMicGain();
        sendStatus();
        return;
      }
      if (msg.type === 'set-audio-mix') {
        if (
          msg.outgoingMicMode === 'ai-only' ||
          msg.outgoingMicMode === 'ptt-mute' ||
          msg.outgoingMicMode === 'mix'
        ) {
          outgoingMicMode = msg.outgoingMicMode;
        }
        if (typeof msg.outgoingRealMicVolume === 'number' && Number.isFinite(msg.outgoingRealMicVolume)) {
          outgoingRealMicVolume = Math.max(0, Math.min(1, msg.outgoingRealMicVolume));
        }
        if (typeof msg.outgoingAiVolume === 'number' && Number.isFinite(msg.outgoingAiVolume)) {
          outgoingAiVolume = Math.max(0, Math.min(1, msg.outgoingAiVolume));
        }
        if (typeof msg.incomingRemoteVolume === 'number' && Number.isFinite(msg.incomingRemoteVolume)) {
          incomingRemoteVolume = Math.max(0, Math.min(1, msg.incomingRemoteVolume));
        }
        ensureAudioGraph();
        if (aiOutputGain && audioCtx) {
          try {
            aiOutputGain.gain.setTargetAtTime(outgoingAiVolume, audioCtx.currentTime, 0.015);
          } catch {
            aiOutputGain.gain.value = outgoingAiVolume;
          }
        }
        syncRealMicGain();
        syncRemoteAudioVolume();
        sendStatus();
        return;
      }
      if (msg.type === 'inject-audio' && typeof msg.audioBase64 === 'string') {
        const ctx = ensureAudioGraph();
        if (!ctx || !destNode) return;
        const gen = audioStopGen;
        audioQueue = audioQueue
          .catch(() => {})
          .then(async () => {
            if (gen !== audioStopGen) return;
            let incremented = false;
            try {
              if (ctx.state === 'suspended') {
                await ctx.resume();
                if (gen !== audioStopGen) return;
              }
              const arrayBuf = decodeBase64ToArrayBuffer(msg.audioBase64);
              const audioBuf = await ctx.decodeAudioData(arrayBuf);
              if (gen !== audioStopGen) return;
              const source = ctx.createBufferSource();
              source.buffer = audioBuf;
              const rate =
                typeof msg.rate === 'number' && msg.rate >= 0.75 && msg.rate <= 1.4 ? msg.rate : 1.0;
              source.playbackRate.value = rate;

              clearReleaseHold();
              aiPlayCount += 1;
              incremented = true;
              const shouldMute = msg.muteRealMic !== false;
              if (shouldMute) {
                mutePlayCount += 1;
                syncRealMicGain();
              }
              activeSources.add(source);
              sendStatus();

              source.connect(aiOutputGain || destNode);
              if (monitorGain) {
                source.connect(monitorGain);
              }
              const now = ctx.currentTime;
              const startAt = Math.max(now + 0.015, nextScheduledTime);
              nextScheduledTime = startAt + audioBuf.duration / rate;
              source.onended = () => {
                activeSources.delete(source);
                if (incremented) {
                  aiPlayCount = Math.max(0, aiPlayCount - 1);
                  if (shouldMute) {
                    mutePlayCount = Math.max(0, mutePlayCount - 1);
                  }
                  if (aiPlayCount === 0) {
                    scheduleReleaseHold();
                  } else {
                    syncRealMicGain();
                  }
                }
              };
              source.start(startAt);
            } catch {
              if (incremented) {
                aiPlayCount = Math.max(0, aiPlayCount - 1);
                if (msg.muteRealMic !== false) {
                  mutePlayCount = Math.max(0, mutePlayCount - 1);
                }
                if (aiPlayCount === 0) {
                  clearReleaseHold();
                  nextScheduledTime = 0;
                }
                syncRealMicGain();
                sendStatus();
              }
            }
          });
        return;
      }
      if (msg.type === 'inject-pcm' && typeof msg.pcmBase64 === 'string') {
        const ctx = ensureAudioGraph();
        if (!ctx || !destNode) return;
        const gen = audioStopGen;
        audioQueue = audioQueue
          .catch(() => {})
          .then(async () => {
            if (gen !== audioStopGen) return;
            let incremented = false;
            try {
              if (ctx.state === 'suspended') {
                await ctx.resume();
                if (gen !== audioStopGen) return;
              }
              const rawBytes = decodeBase64ToArrayBuffer(msg.pcmBase64);
              if (rawBytes.byteLength < 4) return;
              const usableByteLen = rawBytes.byteLength - (rawBytes.byteLength % 2);
              const int16 = new Int16Array(rawBytes, 0, usableByteLen / 2);
              const float32 = new Float32Array(int16.length);
              for (let i = 0; i < int16.length; i += 1) {
                float32[i] = int16[i] / 32768;
              }
              const sr =
                typeof msg.sampleRate === 'number' && Number.isFinite(msg.sampleRate)
                  ? Math.max(8000, Math.min(48000, Math.round(msg.sampleRate)))
                  : 24000;
              const audioBuf = ctx.createBuffer(1, float32.length, sr);
              audioBuf.copyToChannel(float32, 0);

              const source = ctx.createBufferSource();
              source.buffer = audioBuf;
              clearReleaseHold();
              aiPlayCount += 1;
              incremented = true;
              const shouldMute = msg.muteRealMic !== false;
              if (shouldMute) {
                mutePlayCount += 1;
                syncRealMicGain();
              }
              activeSources.add(source);
              sendStatus();

              source.connect(aiOutputGain || destNode);
              if (monitorGain) {
                source.connect(monitorGain);
              }
              const now = ctx.currentTime;
              const startAt = nextScheduledTime > now ? nextScheduledTime : now + 0.06;
              nextScheduledTime = startAt + audioBuf.duration;
              source.onended = () => {
                activeSources.delete(source);
                if (incremented) {
                  aiPlayCount = Math.max(0, aiPlayCount - 1);
                  if (shouldMute) {
                    mutePlayCount = Math.max(0, mutePlayCount - 1);
                  }
                  if (aiPlayCount === 0) {
                    scheduleReleaseHold();
                  } else {
                    syncRealMicGain();
                  }
                }
              };
              source.start(startAt);
            } catch {
              if (incremented) {
                aiPlayCount = Math.max(0, aiPlayCount - 1);
                if (msg.muteRealMic !== false) {
                  mutePlayCount = Math.max(0, mutePlayCount - 1);
                }
                if (aiPlayCount === 0) {
                  clearReleaseHold();
                  nextScheduledTime = 0;
                }
                syncRealMicGain();
                sendStatus();
              }
            }
          });
      }
    };
    port.start();
    window.postMessage(${JSON.stringify(handshakeToken)}, '*', [channel.port2]);

    const md = navigator.mediaDevices;
    if (md && typeof md.getUserMedia === 'function') {
      const origGetUserMedia = md.getUserMedia.bind(md);
      md.getUserMedia = async function wrappedGetUserMedia(constraints) {
        const stream = await origGetUserMedia(constraints);
        if (!constraints || !constraints.audio) {
          return stream;
        }
        try {
          const ctx = ensureAudioGraph();
          if (!ctx || !destNode || !realMicGain) {
            return stream;
          }
          const audioTracks = stream.getAudioTracks();
          if (audioTracks.length === 0) {
            return stream;
          }
          const micOnlyStream = new MediaStream(audioTracks);
          const micSource = ctx.createMediaStreamSource(micOnlyStream);
          micSource.connect(realMicGain);

          const outTracks = [
            ...stream.getVideoTracks(),
            ...destNode.stream.getAudioTracks().map((t) => t.clone()),
          ];
          const mixed = new MediaStream(outTracks);
          activeHookedMicTracks += 1;
          let released = false;
          for (const outAudio of mixed.getAudioTracks()) {
            const origStop = outAudio.stop.bind(outAudio);
            outAudio.stop = function wrappedStop() {
              if (!released) {
                released = true;
                activeHookedMicTracks = Math.max(0, activeHookedMicTracks - 1);
                try {
                  micSource.disconnect();
                } catch {}
                audioTracks.forEach((t) => {
                  try {
                    t.stop();
                  } catch {}
                });
                sendStatus();
              }
              return origStop();
            };
          }
          sendStatus();
          return mixed;
        } catch {
          return stream;
        }
      };
    }

    sendStatus();
  })();`

  try {
    void webFrame.executeJavaScript(bridgeScript).catch(() => undefined)
  } catch {
    // Ignore if webFrame is unavailable
  }

  const tryEnableMeetCaptions = (): void => {
    const selectors = [
      'button[aria-label*="Turn on captions" i]',
      'button[aria-label*="captions" i]',
      'button[aria-label*="开启字幕"]',
      'button[aria-label*="字幕"]',
    ]
    for (const sel of selectors) {
      const btns = Array.from(document.querySelectorAll(sel)) as HTMLButtonElement[]
      for (const btn of btns) {
        const pressed = btn.getAttribute('aria-pressed')
        if (pressed === 'false' || (!pressed && /turn on|开启/i.test(btn.getAttribute('aria-label') || ''))) {
          btn.click()
          return
        }
      }
    }
  }

  const trySendMeetChat = async (text: string): Promise<void> => {
    const findChatTextarea = (): HTMLTextAreaElement | null => {
      const candidates = Array.from(document.querySelectorAll('textarea')) as HTMLTextAreaElement[]
      return (
        candidates.find((ta) => {
          const label = `${ta.getAttribute('aria-label') || ''} ${ta.placeholder || ''} ${ta.name || ''}`
          return /message|chat|消息|发送/i.test(label)
        }) ?? null
      )
    }

    let textarea = findChatTextarea()
    if (!textarea) {
      const chatBtn = document.querySelector(
        'button[aria-label*="Chat with everyone" i], button[aria-label*="与所有人聊天"], button[data-panel-id="2"]',
      ) as HTMLButtonElement | null
      if (chatBtn) {
        chatBtn.click()
        await new Promise((r) => window.setTimeout(r, 280))
        textarea = findChatTextarea()
      }
    }
    if (!textarea) return

    textarea.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    if (setter) {
      setter.call(textarea, text)
    } else {
      textarea.value = text
    }
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    textarea.dispatchEvent(new Event('change', { bubbles: true }))

    await new Promise((r) => window.setTimeout(r, 60))
    const sendBtn = document.querySelector(
      'button[aria-label*="Send a message" i], button[aria-label*="发送消息"], button[aria-label="发送"]',
    ) as HTMLButtonElement | null
    if (sendBtn && !sendBtn.disabled) {
      sendBtn.click()
      return
    }
    textarea.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
    )
  }

  ipcRenderer.on(TAB_MEETING_COMMAND_CHANNEL, (_ev, cmd: TabMeetingCommand) => {
    if (!cmd || typeof cmd !== 'object') return
    if (cmd.type === 'enable-captions') {
      tryEnableMeetCaptions()
      return
    }
    if (cmd.type === 'send-chat') {
      void trySendMeetChat(cmd.text)
      return
    }
    if (mainWorldPort) {
      mainWorldPort.postMessage(cmd)
    } else {
      if (pendingPortCommands.length >= 24) {
        pendingPortCommands.shift()
      }
      pendingPortCommands.push(cmd)
    }
  })

  // Live Google Meet CC Caption Observer
  window.addEventListener('DOMContentLoaded', () => {
    let lastCaptionKey = ''
    let captionScanTimer: number | null = null

    const scanCaptions = (): void => {
      captionScanTimer = null
      const regionCandidates = Array.from(
        document.querySelectorAll(
          'div[role="region"][aria-label*="Captions" i], div[role="region"][aria-label*="字幕"], div[jsname="dsyhDe"], .a4cQT, [data-is-spoken="true"]',
        ),
      ) as HTMLElement[]

      let foundText = ''
      let foundSpeaker = '对方'

      for (const region of regionCandidates) {
        if (!region || region.closest('[role="alert"]')) continue
        const style = window.getComputedStyle(region)
        if (style.display === 'none' || style.visibility === 'hidden') continue
        const rect = region.getBoundingClientRect()
        if (rect.width < 120 || rect.height < 20) continue

        // Prefer Meet's caption utterance lines if present
        const textNodes = Array.from(
          region.querySelectorAll('div[jsname="tgaKEf"], .bh44bd, .VbkSUe'),
        ) as HTMLElement[]

        if (textNodes.length > 0) {
          const latestBlock = textNodes[textNodes.length - 1]!
          const raw = (latestBlock.innerText || latestBlock.textContent || '').trim()
          if (raw.length >= 2) {
            foundText = raw
            const parent = latestBlock.parentElement
            const speakerEl = parent?.querySelector('.NWpY1d, .KcIKyf, .zs7s8d, img[alt]') as HTMLElement | null
            if (speakerEl) {
              const sp = (speakerEl.innerText || speakerEl.getAttribute('alt') || '').trim()
              if (sp && sp.length < 48) foundSpeaker = sp
            }
          }
        } else {
          const lines = (region.innerText || '')
            .split(/\n+/)
            .map((s) => s.trim())
            .filter(Boolean)
          if (lines.length >= 2) {
            const candidateSpeaker = lines[lines.length - 2]!
            const candidateText = lines[lines.length - 1]!
            if (candidateText.length >= 2 && candidateSpeaker.length <= 40) {
              foundSpeaker = candidateSpeaker
              foundText = candidateText
            }
          } else if (lines.length === 1 && lines[0]!.length >= 3) {
            foundText = lines[0]!
          }
        }

        if (foundText) break
      }

      if (!foundText) return
      if (/^(you|你)$/i.test(foundSpeaker.trim())) {
        return
      }
      if (/^(you're muted|microphone muted|live captions|字幕|正在开启字幕)/i.test(foundText)) {
        return
      }

      if (!hookState.captionsDetected) {
        hookState.captionsDetected = true
        pushStatus()
      }

      const key = `${foundSpeaker}|${foundText}`
      if (key === lastCaptionKey) return
      lastCaptionKey = key

      ipcRenderer.send(TAB_MEETING_CAPTION_CHANNEL, {
        speaker: foundSpeaker,
        text: foundText,
        url: window.location.href,
      })
    }

    const scheduleScan = (): void => {
      if (captionScanTimer !== null) return
      captionScanTimer = window.setTimeout(scanCaptions, 60)
    }

    const observer = new MutationObserver(scheduleScan)
    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      })
    }
    pushStatus()
  })
}

installGoogleMeetCopilotBridge()

function installGoogleSignInAndWebAuthnCompatShims(): void {
  const proto = window.location.protocol
  if (proto !== 'http:' && proto !== 'https:') return

  let disableWebAuthn = false
  try {
    const raw = ipcRenderer.sendSync(TAB_GET_ENABLED_MODULES_CHANNEL) as
      | Partial<TabPreloadModuleFlags>
      | undefined
    disableWebAuthn = raw?.disableWebAuthn === true
  } catch {
    disableWebAuthn = false
  }

  const host = window.location.hostname.toLowerCase()
  const isGoogleSignInHost =
    proto === 'https:' &&
    (host === 'accounts.google.com' ||
      host === 'accounts.youtube.com' ||
      host === 'gds.google.com' ||
      host === 'consent.google.com')

  if (!disableWebAuthn && !isGoogleSignInHost) return

  const compatScript = `(() => {
    if (${JSON.stringify(disableWebAuthn)}) {
      try {
        const pkc = window.PublicKeyCredential;
        if (pkc) {
          pkc.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false);
          pkc.isConditionalMediationAvailable = () => Promise.resolve(false);
        }
      } catch {}
    }

    if (${JSON.stringify(isGoogleSignInHost)}) {
      try {
        const protoNav = Object.getPrototypeOf(navigator);
        Object.defineProperty(navigator, 'userAgentData', {
          configurable: true,
          get: () => undefined,
        });
        Object.defineProperty(navigator, 'vendor', {
          configurable: true,
          get: () => '',
        });
        const currentUa = String(navigator.userAgent || '');
        if (/Chrome\\/|Electron\\//i.test(currentUa)) {
          const plat = String((protoNav && navigator.platform) || '');
          const ffUa = /Win/i.test(plat) || /Windows NT/i.test(currentUa)
            ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0'
            : /Mac/i.test(plat) || /Macintosh|Mac OS X/i.test(currentUa)
              ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0'
              : 'Mozilla/5.0 (X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0';
          Object.defineProperty(navigator, 'userAgent', {
            configurable: true,
            get: () => ffUa,
          });
        }
      } catch {}
    }
  })();`

  try {
    void webFrame.executeJavaScript(compatScript).catch(() => undefined)
  } catch {
    // Ignore if webFrame is unavailable on this document
  }
}

installGoogleSignInAndWebAuthnCompatShims()
