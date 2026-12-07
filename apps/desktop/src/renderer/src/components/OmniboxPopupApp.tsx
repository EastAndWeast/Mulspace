import { useEffect, useState, type ReactNode } from 'react'
import type { OmniboxPopupState, OmniboxSuggestion, ThemeManifest } from '@wb/contracts'
import { ThemeProvider } from '@wb/ui-kit'
import { AppWindow, Clock, Globe, History, Search, Star, X } from 'lucide-react'

function renderHighlightedText(text: string, query: string): ReactNode {
  const tokens = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  if (tokens.length === 0) return text

  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi')
  const parts = text.split(regex)
  if (parts.length <= 1) return text

  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx} className="wb-omnibox-item__match">
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

function SuggestionIcon({ suggestion }: { suggestion: OmniboxSuggestion }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const safeFaviconUrl =
    suggestion.faviconUrl && suggestion.faviconUrl.startsWith('data:image/')
      ? suggestion.faviconUrl
      : undefined

  if (safeFaviconUrl && failedUrl !== safeFaviconUrl) {
    return (
      <img
        className="wb-omnibox-item__favicon"
        src={safeFaviconUrl}
        alt=""
        onError={() => setFailedUrl(safeFaviconUrl ?? null)}
      />
    )
  }

  switch (suggestion.kind) {
    case 'history':
    case 'search-history':
      return <Clock size={14} strokeWidth={1.8} />
    case 'bookmark':
      return <Star size={14} strokeWidth={1.8} />
    case 'open-tab':
      return <AppWindow size={14} strokeWidth={1.8} />
    case 'url':
      return <Globe size={14} strokeWidth={1.8} />
    case 'search':
    case 'remote-search':
    default:
      return <Search size={14} strokeWidth={1.8} />
  }
}

export function OmniboxPopupApp() {
  const [popupState, setPopupState] = useState<OmniboxPopupState | null>(null)
  const [themes, setThemes] = useState<ThemeManifest[] | undefined>(undefined)

  useEffect(() => {
    void window.browserApi.getOmniboxPopupState().then((initial) => {
      if (initial) setPopupState(initial)
    })
    void window.browserApi
      .getState()
      .then((snap) => setThemes(snap.themes))
      .catch(() => undefined)
    return window.browserApi.onOmniboxPopupUpdated((next) => {
      setPopupState(next)
    })
  }, [])

  const theme = popupState?.theme ?? {
    themeId: 'glass-light',
    themeMode: 'light' as const,
  }

  const visible = Boolean(popupState?.open && popupState.suggestions.length > 0)

  return (
    <ThemeProvider
      themeId={theme.themeId}
      mode={theme.themeMode}
      themes={themes}
      seedColorOverride={theme.seedColorOverride}
    >
      {visible && popupState ? (
        <div className="wb-omnibox-popup" role="listbox" aria-label="网址与搜索建议">
          <div className="wb-omnibox-popup__list">
            {popupState.suggestions.map((item, idx) => {
              const isSelected = idx === popupState.selectedIndex
              const canDeleteHistory =
                item.kind === 'history' &&
                Boolean(item.historyEntryId) &&
                Boolean(popupState.workspaceId)
              const canDeleteSearchHistory =
                item.kind === 'search-history' &&
                Boolean(item.searchHistoryEntryId) &&
                Boolean(popupState.workspaceId)
              const canDeleteEntry = canDeleteHistory || canDeleteSearchHistory

              return (
                <div
                  key={item.id}
                  role="option"
                  aria-selected={isSelected}
                  className={`wb-omnibox-item ${isSelected ? 'wb-omnibox-item--active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    void window.browserApi.sendOmniboxPopupAction({
                      type: 'select',
                      suggestion: item,
                    })
                  }}
                >
                  <span className="wb-omnibox-item__icon" aria-hidden="true">
                    <SuggestionIcon suggestion={item} />
                  </span>
                  <div className="wb-omnibox-item__content">
                    <span className="wb-omnibox-item__title">
                      {renderHighlightedText(item.title, popupState.query)}
                    </span>
                    {item.subtitle ? (
                      <span className="wb-omnibox-item__sub">
                        {renderHighlightedText(item.subtitle, popupState.query)}
                      </span>
                    ) : null}
                  </div>
                  {item.badge ? (
                    <span className="wb-omnibox-item__badge">{item.badge}</span>
                  ) : null}
                  {canDeleteEntry ? (
                    <button
                      type="button"
                      className="wb-omnibox-item__remove"
                      title={canDeleteSearchHistory ? '删除此条搜索记录' : '删除此条历史记录'}
                      aria-label={canDeleteSearchHistory ? '删除此条搜索记录' : '删除此条历史记录'}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        if (canDeleteSearchHistory) {
                          void window.browserApi.sendOmniboxPopupAction({
                            type: 'delete-search-history',
                            entryId: item.searchHistoryEntryId!,
                            workspaceId: popupState.workspaceId!,
                          })
                        } else {
                          void window.browserApi.sendOmniboxPopupAction({
                            type: 'delete-history',
                            entryId: item.historyEntryId!,
                            workspaceId: popupState.workspaceId!,
                          })
                        }
                      }}
                    >
                      <X size={13} />
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>
          <div className="wb-omnibox-popup__footer">
            <span className="wb-omnibox-popup__hint">↑↓ 选择 · Enter 打开 · Esc 关闭</span>
            <button
              type="button"
              className="wb-omnibox-popup__history-btn"
              onMouseDown={(e) => {
                e.preventDefault()
                void window.browserApi.sendOmniboxPopupAction({ type: 'open-history' })
              }}
            >
              <History size={12} />
              <span>查看历史记录</span>
            </button>
          </div>
        </div>
      ) : null}
    </ThemeProvider>
  )
}
