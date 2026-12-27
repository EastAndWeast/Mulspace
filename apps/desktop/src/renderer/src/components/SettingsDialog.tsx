import { useState } from 'react'
import {
  SEARCH_ENGINE_OPTIONS,
  type AppSettings,
  type SearchEngineId,
  type TabMemorySummary,
  type ThemeManifest,
  type ThemeMode,
  type UpdateState,
} from '@wb/contracts'
import { Button, Dialog } from '@wb/ui-kit'
import { Check } from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'
import { describeUpdateStatus } from '../utils/update-status.js'

export interface SettingsDialogProps {
  open: boolean
  settings: AppSettings
  themes: ThemeManifest[]
  memorySummary: TabMemorySummary
  updateState: UpdateState
  extensionsEnabled?: boolean
  onClose: () => void
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>
  onSweepMemory: () => Promise<void>
  onCheckForUpdates: () => Promise<void>
  onOpenUpdateCenter: () => void
  onOpenWallpaperDialog: () => void
  onOpenExtensions: () => void
  onOpenChromeWebStore: () => void
}

export function SettingsDialog({
  open,
  settings,
  themes,
  memorySummary,
  updateState,
  extensionsEnabled = true,
  onClose,
  onUpdateSettings,
  onSweepMemory,
  onCheckForUpdates,
  onOpenUpdateCenter,
  onOpenWallpaperDialog,
  onOpenExtensions,
  onOpenChromeWebStore,
}: SettingsDialogProps) {
  const [themeJsonText, setThemeJsonText] = useState('')
  const [themeMsg, setThemeMsg] = useState<string | null>(null)
  const [themeDetailsOpen, setThemeDetailsOpen] = useState(false)
  const [sweeping, setSweeping] = useState(false)

  const updateSummary = describeUpdateStatus(updateState)

  return (
    <Dialog
      open={open}
      title="设置"
      onClose={onClose}
    >
      <div className="wb-field-label">
        <span>主题</span>
        <div className="wb-theme-list">
          {themes.map((theme) => {
            const active = settings.themeId === theme.id
            return (
              <div key={theme.id} className="wb-theme-choice">
                <button
                  type="button"
                  className="wb-theme-choice__select"
                  aria-pressed={active}
                  onClick={() => void onUpdateSettings({ themeId: theme.id })}
                >
                  <span
                    className="wb-theme-choice__sample"
                    style={{ color: theme.defaultSeedColor }}
                    aria-hidden="true"
                  />
                  <span className="wb-theme-choice__text">
                    <strong>{theme.name}</strong>
                  </span>
                  {active ? (
                    <Check className="wb-theme-choice__check" size={15} strokeWidth={1.9} aria-hidden="true" />
                  ) : null}
                </button>
                <Button
                  variant="text"
                  onClick={async () => {
                    try {
                      const json = await window.browserApi.exportThemeJson(theme.id)
                      setThemeJsonText(json)
                      setThemeDetailsOpen(true)
                      await navigator.clipboard?.writeText(json).catch(() => undefined)
                      setThemeMsg(`已导出「${theme.name}」（已复制到剪贴板）`)
                    } catch (err) {
                      setThemeDetailsOpen(true)
                      setThemeMsg(formatIpcError(err))
                    }
                  }}
                >
                  导出
                </Button>
              </div>
            )
          })}
        </div>
      </div>

      <div className="wb-field-label">
        <span>外观</span>
        <div className="wb-segmented" role="group" aria-label="外观模式">
          {(['system', 'light', 'dark'] as ThemeMode[]).map((mode) => {
            const active = settings.themeMode === mode
            return (
              <button
                key={mode}
                type="button"
                className={`wb-segmented__item ${active ? 'wb-segmented__item--active' : ''}`}
                aria-pressed={active}
                onClick={() => void onUpdateSettings({ themeMode: mode })}
              >
                {mode === 'system' ? '跟随系统' : mode === 'light' ? '浅色' : '深色'}
              </button>
            )
          })}
        </div>
      </div>

      <div className="wb-setting-row">
        <span className="wb-setting-row__title">强调色跟随当前工作区</span>
        <button
          type="button"
          role="switch"
          aria-checked={settings.followWorkspaceColor}
          aria-label="强调色跟随当前工作区"
          className={`wb-switch-btn ${settings.followWorkspaceColor ? 'wb-switch-btn--on' : ''}`}
          onClick={() => void onUpdateSettings({ followWorkspaceColor: !settings.followWorkspaceColor })}
        />
      </div>

      <details
        className="wb-details"
        open={themeDetailsOpen}
        onToggle={(e) => setThemeDetailsOpen(e.currentTarget.open)}
      >
        <summary>导入自定义主题 JSON</summary>
        <div className="wb-details__body">
          <textarea
            className="wb-input wb-details__textarea"
            value={themeJsonText}
            onChange={(e) => setThemeJsonText(e.target.value)}
            placeholder='{"id":"my-theme","name":"My Theme","density":"comfortable","defaultSeedColor":"#147A6B"}'
          />
          <div className="wb-details__actions">
            <Button
              variant="tonal"
              disabled={!themeJsonText.trim()}
              onClick={async () => {
                try {
                  await window.browserApi.importThemeJson(themeJsonText)
                  setThemeMsg('主题已导入')
                } catch (err) {
                  setThemeMsg(formatIpcError(err))
                }
              }}
            >
              导入
            </Button>
            {themeMsg ? <span className="wb-details__msg">{themeMsg}</span> : null}
          </div>
        </div>
      </details>

      <div className="wb-dialog-card">
        <div className="wb-dialog-card__head">
          <div className="wb-dialog-card__title">搜索与新标签页</div>
          <Button
            variant="tonal"
            onClick={() => {
              onClose()
              onOpenWallpaperDialog()
            }}
          >
            壁纸设置
          </Button>
        </div>
        <label className="wb-field-label">
          <span>默认搜索引擎</span>
          <select
            className="wb-input"
            value={settings.defaultSearchEngine ?? 'baidu'}
            onChange={(e) =>
              void onUpdateSettings({ defaultSearchEngine: e.target.value as SearchEngineId })
            }
          >
            {SEARCH_ENGINE_OPTIONS.map((engine) => (
              <option key={engine.id} value={engine.id}>
                {engine.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="wb-dialog-card">
        <div className="wb-dialog-card__head">
          <div className="wb-dialog-card__title">标签页内存</div>
          <Button
            variant="tonal"
            disabled={sweeping}
            onClick={async () => {
              if (sweeping) return
              setSweeping(true)
              try {
                await onSweepMemory()
              } finally {
                setSweeping(false)
              }
            }}
          >
            {sweeping ? '正在休眠…' : '立即休眠闲置标签'}
          </Button>
        </div>
        <div className="wb-stat-strip">
          <div className="wb-stat-cell">
            <strong>{memorySummary.activeTabs}</strong>
            <span>活跃</span>
          </div>
          <div className="wb-stat-cell">
            <strong>{memorySummary.frozenTabs}</strong>
            <span>休眠</span>
          </div>
          <div className="wb-stat-cell">
            <strong>{memorySummary.discardedTabs}</strong>
            <span>已释放</span>
          </div>
          <div className="wb-stat-cell">
            <strong>{memorySummary.totalTabs}</strong>
            <span>总计</span>
          </div>
        </div>
      </div>

      <div className="wb-setting-row">
        <span className="wb-setting-row__title">功能与扩展市场</span>
        <div style={{ display: 'flex', gap: 6 }}>
          <Button
            variant="outlined"
            onClick={() => {
              onClose()
              onOpenExtensions()
            }}
          >
            打开市场
          </Button>
          {extensionsEnabled ? (
            <Button
              variant="tonal"
              onClick={() => {
                onClose()
                onOpenChromeWebStore()
              }}
            >
              Chrome 商店
            </Button>
          ) : null}
        </div>
      </div>

      <div className="wb-dialog-card">
        <div className="wb-dialog-card__head">
          <div>
            <div className="wb-dialog-card__title">版本更新</div>
            <div className="wb-dialog-card__sub">
              v{updateState.currentVersion} · {updateSummary}
            </div>
          </div>
          <div className="wb-dialog-actions">
            {!updateState.managedByStore ? (
              <Button
                variant="tonal"
                disabled={updateState.status === 'checking' || updateState.status === 'downloading'}
                onClick={() => void onCheckForUpdates()}
              >
                {updateState.status === 'checking' ? '检查中…' : '检查更新'}
              </Button>
            ) : null}
            <Button
              variant="filled"
              onClick={() => {
                onClose()
                onOpenUpdateCenter()
              }}
            >
              {updateState.status === 'downloaded' ? '重启安装' : '更新中心'}
            </Button>
          </div>
        </div>

        {!updateState.managedByStore ? (
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <label className="wb-check-row">
              <input
                type="checkbox"
                checked={settings.autoCheckUpdates}
                onChange={(e) => void onUpdateSettings({ autoCheckUpdates: e.target.checked })}
              />
              <span>自动检查更新</span>
            </label>
            <label className="wb-check-row">
              <input
                type="checkbox"
                checked={settings.autoDownloadUpdates}
                onChange={(e) => void onUpdateSettings({ autoDownloadUpdates: e.target.checked })}
              />
              <span>后台自动下载</span>
            </label>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
