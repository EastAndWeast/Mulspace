import { useEffect, useRef, type ReactNode } from 'react'
import { IconButton } from './IconButton.js'

export interface FocusableElementLike {
  focus: () => void
  disabled?: boolean
  tabIndex?: number
}

export interface FocusContainerLike {
  querySelectorAll: (selector: string) => ArrayLike<FocusableElementLike>
}

export interface TabKeyEventLike {
  key: string
  shiftKey?: boolean
  preventDefault: () => void
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

export function getFocusableElements(container: FocusContainerLike | null): FocusableElementLike[] {
  if (!container) return []
  const raw = container.querySelectorAll(FOCUSABLE_SELECTOR)
  const list: FocusableElementLike[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const el = raw[i]
    if (!el || el.disabled) continue
    if (typeof el.tabIndex === 'number' && el.tabIndex < 0) continue
    list.push(el)
  }
  return list
}

export function trapFocusInContainer(
  container: FocusContainerLike | null,
  event: TabKeyEventLike,
  activeElement: unknown,
): boolean {
  if (event.key !== 'Tab' || !container) return false
  const focusables = getFocusableElements(container)
  if (focusables.length === 0) {
    event.preventDefault()
    return true
  }
  const first = focusables[0]!
  const last = focusables[focusables.length - 1]!
  const currentIdx = focusables.indexOf(activeElement as FocusableElementLike)

  if (event.shiftKey) {
    if (currentIdx <= 0) {
      event.preventDefault()
      last.focus()
      return true
    }
  } else {
    if (currentIdx === -1 || currentIdx >= focusables.length - 1) {
      event.preventDefault()
      first.focus()
      return true
    }
  }
  return false
}

const activeDialogStack: symbol[] = []

export interface DialogProps {
  open: boolean
  title: string
  onClose: () => void
  footer?: ReactNode
  backdropClassName?: string
  children: ReactNode
}

export function Dialog({ open, title, onClose, footer, backdropClassName, children }: DialogProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    const dialogId = Symbol('wb-dialog')
    activeDialogStack.push(dialogId)

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    const focusTimer = window.requestAnimationFrame(() => {
      const panel = panelRef.current
      if (!panel) return
      const active = document.activeElement
      if (active instanceof Node && panel.contains(active)) return
      const body = panel.querySelector('.wb-dialog__body')
      const autoFocusEl = body?.querySelector<HTMLElement>('[data-autofocus]')
      if (autoFocusEl && !autoFocusEl.hasAttribute('disabled')) {
        autoFocusEl.focus()
        return
      }
      const bodyFocusables = body ? getFocusableElements(body) : []
      if (bodyFocusables[0]) {
        bodyFocusables[0].focus()
        return
      }
      const focusables = getFocusableElements(panel)
      if (focusables[0]) {
        focusables[0].focus()
      } else {
        panel.focus()
      }
    })

    const onKeyDown = (event: KeyboardEvent): void => {
      if (activeDialogStack[activeDialogStack.length - 1] !== dialogId) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        onCloseRef.current()
        return
      }
      if (event.key === 'Tab') {
        trapFocusInContainer(panelRef.current, event, document.activeElement)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.cancelAnimationFrame(focusTimer)
      window.removeEventListener('keydown', onKeyDown, true)
      const idx = activeDialogStack.lastIndexOf(dialogId)
      if (idx >= 0) {
        activeDialogStack.splice(idx, 1)
      }
      const prev = previousFocusRef.current
      previousFocusRef.current = null
      if (prev && prev.isConnected) {
        prev.focus()
      }
    }
  }, [open])

  if (!open) return null

  return (
    <div
      className={backdropClassName ? `wb-dialog-backdrop ${backdropClassName}` : 'wb-dialog-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="wb-dialog" ref={panelRef} tabIndex={-1}>
        <div className="wb-dialog__header">
          <span>{title}</span>
          <IconButton aria-label="关闭" onClick={onClose}>
            ✕
          </IconButton>
        </div>
        <div className="wb-dialog__body">{children}</div>
        {footer ? <div className="wb-dialog__footer">{footer}</div> : null}
      </div>
    </div>
  )
}
