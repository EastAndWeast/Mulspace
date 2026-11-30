import { ipcRenderer } from 'electron'
import type { IPC_CHANNELS } from '@wb/contracts'

const TAB_PASSWORD_CANDIDATE_CHANNEL: typeof IPC_CHANNELS.TAB_PASSWORD_CANDIDATE =
  'wb:tab:password-candidate'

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
