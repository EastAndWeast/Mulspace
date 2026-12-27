import { useEffect, useRef, useState } from 'react'
import type { TranslatePageMode } from '@wb/contracts'
import { Dialog } from '@wb/ui-kit'
import { Languages } from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'

const TARGET_LANGUAGES = [
  { code: 'zh-CN', label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' },
  { code: 'en', label: 'English (英语)' },
  { code: 'ja', label: '日本語 (日语)' },
  { code: 'ko', label: '한국어 (韩语)' },
  { code: 'fr', label: 'Français (法语)' },
  { code: 'de', label: 'Deutsch (德语)' },
  { code: 'es', label: 'Español (西班牙语)' },
]

const LANG_STORAGE_KEY = 'mulspace:translate:target-lang'
const MODE_STORAGE_KEY = 'mulspace:translate:mode'

export interface TranslateDialogProps {
  open: boolean
  workspaceId: string
  tabId?: string
  hasWebPage: boolean
  isPageTranslated: boolean
  defaultTargetLang?: string
  defaultMode?: TranslatePageMode
  onClose: () => void
  onUpdatePrefs: (patch: {
    translateTargetLang?: string
    translateMode?: TranslatePageMode
  }) => Promise<void>
  onPageTranslatedChange: (targetTabId: string, translated: boolean) => void
  onToast: (message: string) => void
}

export function TranslateDialog({
  open,
  workspaceId,
  tabId,
  hasWebPage,
  isPageTranslated,
  defaultTargetLang,
  defaultMode,
  onClose,
  onUpdatePrefs,
  onPageTranslatedChange,
  onToast,
}: TranslateDialogProps) {
  const [targetLang, setTargetLang] = useState<string>(
    () => defaultTargetLang || window.localStorage.getItem(LANG_STORAGE_KEY) || 'zh-CN',
  )
  const [displayMode, setDisplayMode] = useState<TranslatePageMode>(() => {
    if (defaultMode === 'replace' || defaultMode === 'bilingual') return defaultMode
    const stored = window.localStorage.getItem(MODE_STORAGE_KEY)
    return stored === 'bilingual' ? 'bilingual' : 'replace'
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (defaultTargetLang) {
      setTargetLang(defaultTargetLang)
    }
  }, [defaultTargetLang])

  useEffect(() => {
    if (defaultMode === 'replace' || defaultMode === 'bilingual') {
      setDisplayMode(defaultMode)
    }
  }, [defaultMode])

  useEffect(() => {
    if (!open) return
    setError(null)
  }, [open, tabId])

  const getLangLabel = (code: string): string =>
    TARGET_LANGUAGES.find((item) => item.code === code)?.label ?? code

  const runTranslate = async (lang: string, mode: TranslatePageMode): Promise<void> => {
    if (!tabId || !hasWebPage) return
    const targetTabId = tabId
    const targetWorkspaceId = workspaceId
    const reqSeq = ++reqSeqRef.current
    setBusy(true)
    setError(null)
    try {
      const res = await window.browserApi.translatePage(targetWorkspaceId, targetTabId, lang, mode)
      if (!res || res.translatedCount === 0) {
        onToast('当前页面没有可翻译的文本内容')
        return
      }
      onPageTranslatedChange(targetTabId, true)
      const modeText = mode === 'bilingual' ? '原文 + 译文' : '仅译文'
      onToast(`已翻译为 ${getLangLabel(lang)}（${modeText}）`)
    } catch (err) {
      const msg = formatIpcError(err)
      if (mountedRef.current) {
        setError(msg)
      } else {
        onToast(`网页翻译失败：${msg}`)
      }
    } finally {
      if (mountedRef.current && reqSeqRef.current === reqSeq) {
        setBusy(false)
      }
    }
  }

  const handleToggleTranslate = async (): Promise<void> => {
    if (!tabId || !hasWebPage || busy) return
    if (!isPageTranslated) {
      await runTranslate(targetLang, displayMode)
      return
    }
    const targetTabId = tabId
    const targetWorkspaceId = workspaceId
    const reqSeq = ++reqSeqRef.current
    setBusy(true)
    setError(null)
    try {
      await window.browserApi.restoreTranslatedPage(targetWorkspaceId, targetTabId)
      onPageTranslatedChange(targetTabId, false)
      onToast('已恢复网页原文')
    } catch (err) {
      const msg = formatIpcError(err)
      if (mountedRef.current) {
        setError(msg)
      } else {
        onToast(`恢复原文失败：${msg}`)
      }
    } finally {
      if (mountedRef.current && reqSeqRef.current === reqSeq) {
        setBusy(false)
      }
    }
  }

  const handleChangeLang = (nextLang: string): void => {
    setTargetLang(nextLang)
    window.localStorage.setItem(LANG_STORAGE_KEY, nextLang)
    void onUpdatePrefs({ translateTargetLang: nextLang }).catch(() => undefined)
    if (isPageTranslated && hasWebPage && tabId) {
      void runTranslate(nextLang, displayMode)
    }
  }

  const handleChangeMode = (nextMode: TranslatePageMode): void => {
    if (nextMode === displayMode) return
    setDisplayMode(nextMode)
    window.localStorage.setItem(MODE_STORAGE_KEY, nextMode)
    void onUpdatePrefs({ translateMode: nextMode }).catch(() => undefined)
    if (isPageTranslated && hasWebPage && tabId) {
      void runTranslate(targetLang, nextMode)
    }
  }

  const statusLabel = !hasWebPage
    ? '请先打开网页'
    : busy
      ? '处理中…'
      : isPageTranslated
        ? '已开启'
        : '未开启'

  return (
    <Dialog
      open={open}
      title="网页翻译"
      onClose={onClose}
      backdropClassName="wb-translate-backdrop"
    >
      {error ? <div className="wb-multab-error">{error}</div> : null}

      <div className="wb-translate-toggle-row">
        <div className="wb-translate-toggle-info">
          <Languages size={17} />
          <div>
            <div className="wb-translate-toggle-title">翻译当前网页</div>
            <div
              className={`wb-translate-status ${
                isPageTranslated && hasWebPage ? 'wb-translate-status--on' : ''
              }`}
            >
              {statusLabel}
            </div>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isPageTranslated && hasWebPage}
          aria-label="翻译当前网页"
          disabled={busy || !hasWebPage}
          className={`wb-translate-switch ${
            isPageTranslated && hasWebPage ? 'wb-translate-switch--on' : ''
          }`}
          onClick={() => void handleToggleTranslate()}
        />
      </div>

      <div className="wb-translate-row">
        <label htmlFor="wb-translate-lang-select" className="wb-translate-row__label">
          目标语言
        </label>
        <select
          id="wb-translate-lang-select"
          className="wb-input wb-translate-select"
          disabled={busy}
          value={targetLang}
          onChange={(e) => handleChangeLang(e.target.value)}
        >
          {TARGET_LANGUAGES.map((lang) => (
            <option key={lang.code} value={lang.code}>
              {lang.label}
            </option>
          ))}
        </select>
      </div>

      <div className="wb-translate-row">
        <span className="wb-translate-row__label">默认显示</span>
        <div className="wb-translate-segmented" role="radiogroup" aria-label="默认显示模式">
          <button
            type="button"
            role="radio"
            aria-checked={displayMode === 'replace'}
            disabled={busy}
            className={`wb-translate-seg-btn ${
              displayMode === 'replace' ? 'wb-translate-seg-btn--active' : ''
            }`}
            onClick={() => handleChangeMode('replace')}
          >
            单语译文
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={displayMode === 'bilingual'}
            disabled={busy}
            className={`wb-translate-seg-btn ${
              displayMode === 'bilingual' ? 'wb-translate-seg-btn--active' : ''
            }`}
            onClick={() => handleChangeMode('bilingual')}
          >
            原文 + 译文
          </button>
        </div>
      </div>
    </Dialog>
  )
}
