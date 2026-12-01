import type {
  MultabPrefsPatch,
  MultabState,
  MultabWallpaperAutoRotate,
  MultabWallpaperGallery,
} from '@wb/contracts'
import { Button, Dialog } from '@wb/ui-kit'
import { Check, ImagePlus, RefreshCw, Shuffle } from 'lucide-react'
import { useState } from 'react'
import { formatIpcError } from '../utils/format-error.js'
import { BUILTIN_WALLPAPERS } from '../utils/wallpapers.js'

const ROTATE_OPTIONS: Array<{ value: MultabWallpaperAutoRotate; label: string }> = [
  { value: 'off', label: '关闭自动更换' },
  { value: 'newtab', label: '每次打开新标签页' },
  { value: 'hourly', label: '每小时自动更换' },
  { value: 'daily', label: '每天自动更换' },
]

export interface WallpaperDialogProps {
  open: boolean
  multabState: MultabState
  gallery: MultabWallpaperGallery
  onClose: () => void
  onUpdatePrefs: (patch: MultabPrefsPatch) => void
  onShuffleWallpaper: () => void
  onRefreshBingWallpapers: () => Promise<void>
  onPickCustomWallpaper: () => Promise<void>
  onToast: (message: string) => void
}

export function WallpaperDialog({
  open,
  multabState,
  gallery,
  onClose,
  onUpdatePrefs,
  onShuffleWallpaper,
  onRefreshBingWallpapers,
  onPickCustomWallpaper,
  onToast,
}: WallpaperDialogProps) {
  const [refreshing, setRefreshing] = useState(false)
  const wallpaperEnabled = multabState.wallpaperEnabled ?? true
  const bingWallpaperEnabled = Boolean(multabState.bingWallpaperEnabled)
  const activeId = multabState.wallpaperId ?? 'builtin:night-harbor'
  const rotateMode: MultabWallpaperAutoRotate = multabState.wallpaperAutoRotate ?? 'daily'

  const selectWallpaper = (id: string): void => {
    onUpdatePrefs({
      wallpaperEnabled: true,
      ...(id.startsWith('bing:') ? { bingWallpaperEnabled: true } : {}),
      wallpaperId: id,
      wallpaperLastRotatedAt: Date.now(),
    })
  }

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await onRefreshBingWallpapers()
      onToast('已刷新每日高清壁纸库')
    } catch (err) {
      onToast(formatIpcError(err))
    } finally {
      setRefreshing(false)
    }
  }

  const handleToggleBing = (enabled: boolean): void => {
    onUpdatePrefs({ bingWallpaperEnabled: enabled })
    if (enabled) {
      void handleRefresh()
    }
  }

  return (
    <Dialog
      open={open}
      title="新标签页壁纸与轮播设置"
      onClose={onClose}
      footer={
        <Button variant="filled" onClick={onClose}>
          完成
        </Button>
      }
    >
      <div className="wb-dialog-card">
        <div className="wb-wallpaper-controls">
          <label className="wb-check-row">
            <input
              type="checkbox"
              checked={wallpaperEnabled}
              onChange={(e) => onUpdatePrefs({ wallpaperEnabled: e.target.checked })}
            />
            <span>启用导航主页壁纸背景（关闭则显示跟随主题的纯色背景）</span>
          </label>

          <label className="wb-check-row">
            <input
              type="checkbox"
              checked={bingWallpaperEnabled}
              onChange={(e) => handleToggleBing(e.target.checked)}
            />
            <span>启用必应每日在线壁纸（默认关闭；开启后将通过当前工作区网络从 cn.bing.com 获取壁纸）</span>
          </label>

          <div className="wb-wallpaper-row">
            <label className="wb-field-label wb-wallpaper-row__select">
              <span>自动更换频率</span>
              <select
                className="wb-input"
                value={rotateMode}
                disabled={!wallpaperEnabled}
                onChange={(e) =>
                  onUpdatePrefs({
                    wallpaperAutoRotate: e.target.value as MultabWallpaperAutoRotate,
                    wallpaperLastRotatedAt: Date.now(),
                  })
                }
              >
                {ROTATE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="wb-dialog-actions">
              <Button variant="tonal" onClick={onShuffleWallpaper}>
                <Shuffle size={14} /> 换一张
              </Button>
              <Button
                variant="tonal"
                disabled={refreshing || !bingWallpaperEnabled}
                onClick={() => void handleRefresh()}
              >
                <RefreshCw size={14} /> {refreshing ? '刷新中…' : '刷新每日壁纸'}
              </Button>
              <Button
                variant="tonal"
                onClick={() =>
                  void onPickCustomWallpaper().catch((err) => onToast(formatIpcError(err)))
                }
              >
                <ImagePlus size={14} /> 本地图片…
              </Button>
            </div>
          </div>
        </div>
      </div>

      {gallery.customWallpaperDataUrl ? (
        <div className="wb-dialog-card">
          <div className="wb-dialog-card__title">本地自定义壁纸</div>
          <div className="wb-wallpaper-grid">
            <button
              type="button"
              className={`wb-wallpaper-card ${
                wallpaperEnabled && activeId === 'custom' ? 'wb-wallpaper-card--active' : ''
              }`}
              onClick={() => selectWallpaper('custom')}
            >
              <span
                className="wb-wallpaper-card__preview"
                style={{ backgroundImage: `url(${gallery.customWallpaperDataUrl})` }}
              />
              <span className="wb-wallpaper-card__label">我的本地壁纸</span>
              {wallpaperEnabled && activeId === 'custom' ? (
                <span className="wb-wallpaper-card__check" aria-hidden="true">
                  <Check size={12} strokeWidth={2.4} />
                </span>
              ) : null}
            </button>
          </div>
        </div>
      ) : null}

      <div className="wb-dialog-card">
        <div className="wb-dialog-card__head">
          <div>
            <div className="wb-dialog-card__title">每日高清风景（必应精选 · 可选联网）</div>
            <div className="wb-dialog-card__sub">
              {!bingWallpaperEnabled
                ? '已关闭在线壁纸（默认仅使用本地内置壁纸）。如需使用必应每日壁纸，请勾选上方“启用必应每日在线壁纸”。'
                : gallery.bingWallpapers.length > 0
                  ? '近 8 期高清摄影作品（已通过工作区网络缓存），支持按天或按小时自动轮播'
                  : '当前离线或工作区代理未就绪，暂未获取到在线图库，已自动使用本地内置壁纸'}
            </div>
          </div>
        </div>
        {bingWallpaperEnabled && gallery.bingWallpapers.length > 0 ? (
          <div className="wb-wallpaper-grid">
            {gallery.bingWallpapers.map((item) => {
              const selected = wallpaperEnabled && activeId === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.credit || item.name}
                  className={`wb-wallpaper-card ${selected ? 'wb-wallpaper-card--active' : ''}`}
                  onClick={() => selectWallpaper(item.id)}
                >
                  <span
                    className="wb-wallpaper-card__preview"
                    style={item.imageUrl ? { backgroundImage: `url(${item.imageUrl})` } : undefined}
                  />
                  <span className="wb-wallpaper-card__label">{item.name}</span>
                  {selected ? (
                    <span className="wb-wallpaper-card__check" aria-hidden="true">
                      <Check size={12} strokeWidth={2.4} />
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>

      <div className="wb-dialog-card">
        <div className="wb-dialog-card__title">内置精选壁纸（离线可用）</div>
        <div className="wb-wallpaper-grid">
          {BUILTIN_WALLPAPERS.map((item) => {
            const selected = wallpaperEnabled && activeId === item.id
            return (
              <button
                key={item.id}
                type="button"
                className={`wb-wallpaper-card ${selected ? 'wb-wallpaper-card--active' : ''}`}
                onClick={() => selectWallpaper(item.id)}
              >
                <span
                  className="wb-wallpaper-card__preview"
                  style={
                    item.imageUrl
                      ? { backgroundImage: `url(${item.imageUrl})` }
                      : item.cssBackground
                        ? { backgroundImage: item.cssBackground }
                        : undefined
                  }
                />
                <span className="wb-wallpaper-card__label">{item.name}</span>
                {selected ? (
                  <span className="wb-wallpaper-card__check" aria-hidden="true">
                    <Check size={12} strokeWidth={2.4} />
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      </div>
    </Dialog>
  )
}
