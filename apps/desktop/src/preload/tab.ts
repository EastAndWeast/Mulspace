import { ipcRenderer, webFrame } from 'electron'
import type {
  IPC_CHANNELS,
  PasswordEntrySummary,
  PasswordFillResult,
  TabPasswordAutofillList,
  TabPreloadModuleFlags,
  WebNotificationPermissionState,
} from '@wb/contracts'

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

if (window === window.top) {
  let preloadModuleFlags: TabPreloadModuleFlags = {
    passwordCapture: true,
    passwordAutofill: true,
  }
  try {
    const raw = ipcRenderer.sendSync(TAB_GET_ENABLED_MODULES_CHANNEL) as Partial<TabPreloadModuleFlags> | undefined
    if (raw && typeof raw === 'object') {
      preloadModuleFlags = {
        passwordCapture: raw.passwordCapture !== false,
        passwordAutofill: raw.passwordAutofill !== false,
      }
    }
  } catch {
    // Keep safe defaults if sync channel is unavailable
  }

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
