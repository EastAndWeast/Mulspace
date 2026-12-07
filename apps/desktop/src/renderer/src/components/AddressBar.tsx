import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  NEW_TAB_URL,
  type OmniboxSuggestion,
  type TabId,
  type ThemeMode,
  type WorkspaceId,
} from '@wb/contracts'
import { Globe, Lock, Search } from 'lucide-react'

interface AddressBarProps {
  workspaceId: WorkspaceId
  tabId?: string | null
  tabUrl?: string
  themeId: string
  themeMode: ThemeMode
  seedColorOverride?: string
  overlayBlocked?: boolean
  onNavigate: (input: string) => void
  onActivateTab: (tabId: TabId) => void
  onOpenHistory: () => void
}

function getDisplayUrl(tabUrl?: string): string {
  return !tabUrl || tabUrl === NEW_TAB_URL ? '' : tabUrl
}

export const AddressBar = memo(function AddressBar({
  workspaceId,
  tabId,
  tabUrl,
  themeId,
  themeMode,
  seedColorOverride,
  overlayBlocked = false,
  onNavigate,
  onActivateTab,
  onOpenHistory,
}: AddressBarProps) {
  const [addressInput, setAddressInput] = useState('')
  const [popupOpen, setPopupOpen] = useState(false)
  const [suggestions, setSuggestions] = useState<OmniboxSuggestion[]>([])
  const [selectedIndex, setSelectedIndex] = useState(-1)
  const [activeQuery, setActiveQuery] = useState('')

  const formRef = useRef<HTMLFormElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const isUserEditingRef = useRef(false)
  const requestSeqRef = useRef(0)
  const remoteTimerRef = useRef<number | null>(null)
  const blurTimerRef = useRef<number | null>(null)
  const lastQueryRef = useRef('')

  const clearTimers = useCallback((): void => {
    if (remoteTimerRef.current !== null) {
      window.clearTimeout(remoteTimerRef.current)
      remoteTimerRef.current = null
    }
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current)
      blurTimerRef.current = null
    }
  }, [])

  const closePopup = useCallback((): void => {
    if (remoteTimerRef.current !== null) {
      window.clearTimeout(remoteTimerRef.current)
      remoteTimerRef.current = null
    }
    isUserEditingRef.current = false
    setPopupOpen(false)
    setSelectedIndex(-1)
    setSuggestions([])
  }, [])

  const executeSuggestion = useCallback(
    (suggestion: OmniboxSuggestion): void => {
      closePopup()
      inputRef.current?.blur()
      if (suggestion.kind === 'open-tab' && suggestion.tabId) {
        onActivateTab(suggestion.tabId)
        return
      }
      const target = suggestion.url ?? suggestion.query
      if (target) {
        onNavigate(target)
      }
    },
    [closePopup, onActivateTab, onNavigate],
  )

  const fetchSuggestions = useCallback(
    (query: string, includeRemote: boolean, highlightFirst: boolean): void => {
      lastQueryRef.current = query
      setActiveQuery(query)
      const seq = ++requestSeqRef.current
      void window.browserApi
        .queryOmniboxSuggestions({
          workspaceId,
          activeTabId: tabId,
          query,
          includeRemote,
        })
        .then((items) => {
          if (seq !== requestSeqRef.current) return
          setSuggestions(items)
          setPopupOpen(items.length > 0)
          setSelectedIndex(highlightFirst && items.length > 0 ? 0 : -1)
        })
        .catch(() => {
          if (seq !== requestSeqRef.current) return
          if (!includeRemote) {
            setSuggestions([])
            setPopupOpen(false)
          }
        })
    },
    [workspaceId, tabId],
  )

  const openSuggestions = useCallback(
    (query: string, withRemoteDebounce: boolean): void => {
      if (overlayBlocked) return
      if (remoteTimerRef.current !== null) {
        window.clearTimeout(remoteTimerRef.current)
        remoteTimerRef.current = null
      }
      const trimmedQuery = query.trim()
      fetchSuggestions(trimmedQuery, false, trimmedQuery.length > 0)
      if (withRemoteDebounce && trimmedQuery.length > 0) {
        remoteTimerRef.current = window.setTimeout(() => {
          remoteTimerRef.current = null
          fetchSuggestions(trimmedQuery, true, true)
        }, 140)
      }
    },
    [overlayBlocked, fetchSuggestions],
  )

  useEffect(() => {
    return window.browserApi.onFocusOmnibox(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
      isUserEditingRef.current = false
      openSuggestions('', false)
    })
  }, [openSuggestions])

  useEffect(() => {
    if (document.activeElement !== inputRef.current && !isUserEditingRef.current) {
      setAddressInput(getDisplayUrl(tabUrl))
    }
  }, [tabId, tabUrl])

  // Close popup cleanly when tab/workspace switches or modal dialogs open
  useEffect(() => {
    closePopup()
    if (document.activeElement !== inputRef.current) {
      setAddressInput(getDisplayUrl(tabUrl))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, tabId])

  useEffect(() => {
    if (overlayBlocked) {
      closePopup()
    }
  }, [overlayBlocked, closePopup])

  useEffect(() => () => clearTimers(), [clearTimers])

  // Listen to selection / delete-history / open-history / close actions coming back from floating popup WebContentsView
  useEffect(() => {
    return window.browserApi.onOmniboxPopupAction((action) => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current)
        blurTimerRef.current = null
      }
      switch (action.type) {
        case 'select':
          executeSuggestion(action.suggestion)
          break
        case 'history-deleted':
          setSuggestions((prev) => prev.filter((item) => item.historyEntryId !== action.entryId))
          fetchSuggestions(lastQueryRef.current, false, false)
          inputRef.current?.focus()
          break
        case 'search-history-deleted':
          setSuggestions((prev) =>
            prev.filter((item) => item.searchHistoryEntryId !== action.entryId),
          )
          fetchSuggestions(lastQueryRef.current, false, false)
          inputRef.current?.focus()
          break
        case 'open-history':
          closePopup()
          inputRef.current?.blur()
          onOpenHistory()
          break
        case 'close':
          closePopup()
          break
        default:
          break
      }
    })
  }, [closePopup, executeSuggestion, fetchSuggestions, onOpenHistory])

  const syncPopupToHost = useCallback((): void => {
    const rect = formRef.current?.getBoundingClientRect()
    const shouldShow = popupOpen && !overlayBlocked && suggestions.length > 0 && Boolean(rect)
    void window.browserApi.updateOmniboxPopup({
      open: shouldShow,
      query: activeQuery,
      selectedIndex,
      suggestions: shouldShow ? suggestions : [],
      workspaceId,
      theme: {
        themeId,
        themeMode,
        seedColorOverride,
      },
      anchor: rect
        ? {
            x: rect.left,
            y: rect.bottom + 4,
            width: rect.width,
          }
        : undefined,
    })
  }, [
    popupOpen,
    overlayBlocked,
    suggestions,
    activeQuery,
    selectedIndex,
    workspaceId,
    themeId,
    themeMode,
    seedColorOverride,
  ])

  useEffect(() => {
    syncPopupToHost()
  }, [syncPopupToHost])

  useEffect(() => {
    if (!popupOpen || !formRef.current) return
    const observer = new ResizeObserver(() => syncPopupToHost())
    observer.observe(formRef.current)
    return () => observer.disconnect()
  }, [popupOpen, syncPopupToHost])

  const trimmed = addressInput.trim()
  const showNewTab = tabUrl === NEW_TAB_URL
  const isSecureHttps = !showNewTab && /^https:\/\//i.test(trimmed)
  const isNavUrl = !showNewTab && /^[a-z][a-z\d+\-.]*:/i.test(trimmed)

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      closePopup()
      setAddressInput(getDisplayUrl(tabUrl))
      inputRef.current?.blur()
      return
    }
    if (!popupOpen || suggestions.length === 0) {
      if (e.key === 'ArrowDown' && !overlayBlocked) {
        e.preventDefault()
        openSuggestions(isUserEditingRef.current ? trimmed : '', false)
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      const nextIdx = selectedIndex + 1 < suggestions.length ? selectedIndex + 1 : 0
      setSelectedIndex(nextIdx)
      const chosen = suggestions[nextIdx]
      if (chosen) {
        setAddressInput(chosen.url ?? chosen.query ?? chosen.title)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const nextIdx = selectedIndex > 0 ? selectedIndex - 1 : suggestions.length - 1
      setSelectedIndex(nextIdx)
      const chosen = suggestions[nextIdx]
      if (chosen) {
        setAddressInput(chosen.url ?? chosen.query ?? chosen.title)
      }
    }
  }

  return (
    <form
      ref={formRef}
      onSubmit={(e) => {
        e.preventDefault()
        const highlighted =
          popupOpen && selectedIndex >= 0 ? suggestions[selectedIndex] : undefined
        if (highlighted) {
          executeSuggestion(highlighted)
          return
        }
        if (!trimmed) return
        closePopup()
        inputRef.current?.blur()
        onNavigate(trimmed)
      }}
      className="wb-address"
    >
      <span className="wb-address__icon" aria-hidden="true">
        {isSecureHttps ? (
          <Lock size={13} strokeWidth={1.8} className="wb-address__secure" />
        ) : isNavUrl ? (
          <Globe size={14} strokeWidth={1.7} />
        ) : (
          <Search size={14} strokeWidth={1.7} />
        )}
      </span>
      <input
        ref={inputRef}
        className="wb-omnibox"
        value={addressInput}
        onChange={(e) => {
          const val = e.target.value
          isUserEditingRef.current = true
          setAddressInput(val)
          openSuggestions(val, true)
        }}
        onFocus={(e) => {
          if (blurTimerRef.current !== null) {
            window.clearTimeout(blurTimerRef.current)
            blurTimerRef.current = null
          }
          e.currentTarget.select()
          isUserEditingRef.current = false
          openSuggestions('', false)
        }}
        onClick={() => {
          if (!popupOpen && !overlayBlocked) {
            openSuggestions(isUserEditingRef.current ? trimmed : '', false)
          }
        }}
        onBlur={() => {
          if (blurTimerRef.current !== null) {
            window.clearTimeout(blurTimerRef.current)
          }
          blurTimerRef.current = window.setTimeout(() => {
            blurTimerRef.current = null
            closePopup()
          }, 160)
        }}
        onKeyDown={handleKeyDown}
        placeholder="输入网址或搜索…"
        aria-label="地址栏"
        aria-autocomplete="list"
        aria-expanded={popupOpen}
        spellCheck={false}
      />
    </form>
  )
})
