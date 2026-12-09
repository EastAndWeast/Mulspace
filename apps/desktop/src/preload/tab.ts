import { ipcRenderer, webFrame } from 'electron'
import type { IPC_CHANNELS, WebNotificationPermissionState } from '@wb/contracts'

const TAB_PASSWORD_CANDIDATE_CHANNEL: typeof IPC_CHANNELS.TAB_PASSWORD_CANDIDATE =
  'wb:tab:password-candidate'
const TAB_NOTIFICATION_PERMISSION_GET_CHANNEL: typeof IPC_CHANNELS.TAB_NOTIFICATION_PERMISSION_GET =
  'wb:tab:notification-permission-get'
const TAB_NOTIFICATION_PERMISSION_REQUEST_CHANNEL: typeof IPC_CHANNELS.TAB_NOTIFICATION_PERMISSION_REQUEST =
  'wb:tab:notification-permission-request'

if (window === window.top) {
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
