import { useState } from 'react'
import type { AppSettings, UpdateInstallResult, UpdateState } from '@wb/contracts'
import { Button, Dialog } from '@wb/ui-kit'
import { formatIpcError } from '../utils/format-error.js'
import { formatBytes } from '../utils/format-bytes.js'
import { describeUpdateStatus } from '../utils/update-status.js'

export interface UpdateDialogProps {
  open: boolean
  updateState: UpdateState
  settings: AppSettings
  onClose: () => void
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>
  onCheckForUpdates: () => Promise<void>
  onDownloadNow: () => Promise<void>
  onCancelDownload: () => Promise<void>
  onInstallNow: () => Promise<UpdateInstallResult>
  onOpenExternalDownload: () => Promise<void>
  onToast: (message: string) => void
}

export function UpdateDialog({
  open,
  updateState,
  settings,
  onClose,
  onUpdateSettings,
  onCheckForUpdates,
  onDownloadNow,
  onCancelDownload,
  onInstallNow,
  onOpenExternalDownload,
  onToast,
}: UpdateDialogProps) {
  const [busyAction, setBusyAction] = useState<
    'check' | 'download' | 'install' | 'open' | null
  >(null)
  const [cancelling, setCancelling] = useState(false)
  const statusText = describeUpdateStatus(updateState)
  const pct = Math.max(0, Math.min(100, updateState.downloadProgress ?? 0))
  const isInstalling = updateState.status === 'installing' || busyAction === 'install'

  const runUpdateAction = async (
    action: 'check' | 'download' | 'install' | 'open',
    fn: () => Promise<void>,
  ): Promise<void> => {
    if (busyAction) return
    setBusyAction(action)
    try {
      await fn()
    } catch (err) {
      onToast(formatIpcError(err))
    } finally {
      setBusyAction(null)
    }
  }

  const handleCancelDownload = async (): Promise<void> => {
    if (cancelling || isInstalling) return
    setCancelling(true)
    try {
      await onCancelDownload()
    } catch (err) {
      onToast(formatIpcError(err))
    } finally {
      setCancelling(false)
    }
  }

  const handleInstall = (): Promise<void> =>
    runUpdateAction('install', async () => {
      const res = await onInstallNow()
      if (res.message) {
        onToast(res.message)
      }
      if (res.mode !== 'silent-relaunch' && res.mode !== 'cancelled') {
        onClose()
      }
    })

  const isPendingUpdate =
    updateState.status === 'available' ||
    updateState.status === 'downloading' ||
    updateState.status === 'downloaded'
  const isForceRemind = isPendingUpdate && updateState.remindMode === 'force'
  const showRemindBanner =
    isPendingUpdate &&
    (updateState.remindMode === 'force' || updateState.remindMode === 'prompt')

  return (
    <Dialog
      open={open}
      title={isForceRemind ? '重要版本升级提醒' : '软件更新中心'}
      onClose={() => {
        if (!isInstalling) onClose()
      }}
      footer={
        <Button variant="filled" disabled={isInstalling} onClick={onClose}>
          {showRemindBanner ? '稍后提醒' : '关闭'}
        </Button>
      }
    >
      {showRemindBanner ? (
        <div
          className={`wb-update-remind-banner${isForceRemind ? ' is-force' : ''}`}
          role="status"
        >
          <div className="wb-update-remind-banner__title">
            {updateState.remindTitle ||
              (isForceRemind ? `建议立即升级至 v${updateState.latestVersion}` : `发现新版本 v${updateState.latestVersion}`)}
          </div>
          {updateState.remindMessage ? (
            <div className="wb-update-remind-banner__desc">{updateState.remindMessage}</div>
          ) : null}
        </div>
      ) : null}

      <div className="wb-dialog-card">
        <div className="wb-dialog-card__head">
          <div>
            <div className="wb-dialog-card__title">
              当前版本 v{updateState.currentVersion}
              {updateState.latestVersion && updateState.latestVersion !== updateState.currentVersion
                ? ` → v${updateState.latestVersion}`
                : ''}
            </div>
            <div className="wb-dialog-card__sub">
              {statusText}
              {updateState.checkedAt
                ? ` · ${new Date(updateState.checkedAt).toLocaleTimeString()}`
                : ''}
            </div>
          </div>
          {!updateState.managedByStore ? (
            <Button
              variant="tonal"
              disabled={
                busyAction !== null ||
                updateState.status === 'checking' ||
                updateState.status === 'downloading' ||
                updateState.status === 'installing'
              }
              onClick={() => void runUpdateAction('check', onCheckForUpdates)}
            >
              {updateState.status === 'checking' || busyAction === 'check' ? '检查中…' : '检查更新'}
            </Button>
          ) : null}
        </div>

        {updateState.status === 'downloading' ? (
          <div className="wb-update-progress">
            <div className="wb-update-progress__meta">
              <span>{updateState.matchedAsset?.name ?? '安装包'}</span>
              <span>
                {formatBytes(updateState.downloadedBytes ?? 0)}
                {updateState.totalBytes ? ` / ${formatBytes(updateState.totalBytes)}` : ''} ({pct}%)
              </span>
            </div>
            <div className="wb-update-progress__track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="wb-update-progress__fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        ) : null}

        {updateState.releaseNotes ? (
          <pre className="wb-update-notes">{updateState.releaseNotes}</pre>
        ) : null}

        {!updateState.managedByStore ? (
          <div className="wb-update-actions">
            {updateState.status === 'downloaded' ? (
              <Button variant="filled" disabled={busyAction !== null} onClick={() => void handleInstall()}>
                {isInstalling ? '正在准备安装…' : '立即重启并安装更新'}
              </Button>
            ) : null}

            {updateState.status === 'available' || (updateState.status === 'error' && updateState.matchedAsset) ? (
              <Button
                variant="filled"
                disabled={busyAction !== null}
                onClick={() => void runUpdateAction('download', onDownloadNow)}
              >
                {updateState.status === 'error' ? '重试静默下载' : '后台静默下载'}
                {updateState.matchedAsset?.sizeBytes
                  ? ` (${formatBytes(updateState.matchedAsset.sizeBytes)})`
                  : ''}
              </Button>
            ) : null}

            {updateState.status === 'downloading' ? (
              <Button
                variant="tonal"
                disabled={cancelling || isInstalling}
                onClick={() => void handleCancelDownload()}
              >
                {cancelling ? '正在取消…' : '取消下载'}
              </Button>
            ) : null}

            {updateState.status === 'available' ||
            updateState.status === 'downloaded' ||
            updateState.status === 'error' ? (
              <Button
                variant="tonal"
                disabled={busyAction !== null}
                onClick={() => void runUpdateAction('open', onOpenExternalDownload)}
              >
                前往 GitHub 下载
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="wb-update-hint">
          {updateState.managedByStore
            ? '当前版本通过 Microsoft Store 分发，系统将在后台自动完成更新并保留固定图标。'
            : '升级采用原位替换安装，桌面快捷方式、任务栏与程序坞（Dock）固定图标将保持不变。'}
        </div>
      </div>

      {!updateState.managedByStore ? (
        <div className="wb-dialog-card">
          <label className="wb-check-row">
            <input
              type="checkbox"
              checked={settings.autoCheckUpdates}
              onChange={(e) =>
                void onUpdateSettings({ autoCheckUpdates: e.target.checked }).catch((err) =>
                  onToast(formatIpcError(err)),
                )
              }
            />
            <span>启动时及后台自动检查更新</span>
          </label>
          <label className="wb-check-row">
            <input
              type="checkbox"
              checked={settings.autoDownloadUpdates}
              onChange={(e) =>
                void onUpdateSettings({ autoDownloadUpdates: e.target.checked }).catch((err) =>
                  onToast(formatIpcError(err)),
                )
              }
            />
            <span>发现新版本时在后台静默下载安装包</span>
          </label>
        </div>
      ) : null}
    </Dialog>
  )
}
