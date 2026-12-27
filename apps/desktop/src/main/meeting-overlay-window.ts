import { BrowserWindow, screen, session, type WebContents } from 'electron'
import { is } from '@electron-toolkit/utils'
import {
  IPC_CHANNELS,
  type MeetingCopilotState,
  type MeetingIncomingAudioEvent,
} from '@wb/contracts'
import { join } from 'node:path'

export interface MeetingOverlayWindowOptions {
  onUserClosed?: () => void
  onWebContentsCreated?: (webContentsId: number) => void
  onWebContentsDestroyed?: (webContentsId: number) => void
  isTrustedChrome?: (wc: WebContents) => boolean
}

export class MeetingOverlayWindow {
  private win: BrowserWindow | null = null
  private loadPromise: Promise<void> | null = null
  private lastState: MeetingCopilotState | null = null
  private destroying = false
  private wantVisible = false
  private permissionInstalled = false
  private protectedFromCapture = true
  private wsAuthHookInstalled = false
  private realtimeAuth: { host: string; headers: Record<string, string> } | null = null

  constructor(private readonly options: MeetingOverlayWindowOptions = {}) {}

  private ensureOverlayAudioPermission(): void {
    if (this.permissionInstalled) return
    this.permissionInstalled = true
    const ses = session.defaultSession
    const isAllowed = (webContents: WebContents | null | undefined, permission: string): boolean => {
      if (!webContents || webContents.isDestroyed()) return false
      const isClipboard =
        permission === 'clipboard-sanitized-write' || permission === 'clipboard-read'
      const isAudio = permission === 'media' || permission === 'audioCapture'
      if (!isClipboard && !isAudio) return false
      if (this.options.isTrustedChrome?.(webContents)) return true
      return Boolean(this.win && !this.win.isDestroyed() && webContents.id === this.win.webContents.id)
    }
    ses.setPermissionCheckHandler((webContents, permission) => isAllowed(webContents, permission))
    ses.setPermissionRequestHandler((webContents, permission, callback) => {
      callback(isAllowed(webContents, permission))
    })
  }

  getWebContentsId(): number | null {
    if (!this.win || this.win.isDestroyed()) return null
    return this.win.webContents.id
  }

  isVisible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible())
  }

  async show(initialState?: MeetingCopilotState): Promise<void> {
    this.wantVisible = true
    if (initialState) {
      this.lastState = initialState
    }
    const win = this.ensureWindow()
    if (this.loadPromise) {
      await this.loadPromise.catch(() => undefined)
    }
    if (!this.wantVisible || win.isDestroyed()) return
    win.showInactive()
    win.setAlwaysOnTop(true, 'floating')
    if (this.lastState && !win.webContents.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.MEETING_STATE_UPDATED, this.lastState)
    }
  }

  hide(): void {
    this.wantVisible = false
    if (this.win && !this.win.isDestroyed()) {
      this.win.hide()
    }
  }

  sendState(state: MeetingCopilotState): void {
    this.lastState = state
    if (this.win && !this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send(IPC_CHANNELS.MEETING_STATE_UPDATED, state)
    }
  }

  sendIncomingAudio(payload: MeetingIncomingAudioEvent): void {
    if (!this.isVisible() || !this.win || this.win.webContents.isDestroyed()) return
    this.win.webContents.send(IPC_CHANNELS.MEETING_INCOMING_AUDIO, payload)
  }

  setContentProtection(enabled: boolean): void {
    this.protectedFromCapture = enabled
    if (this.win && !this.win.isDestroyed()) {
      this.win.setContentProtection(enabled)
    }
  }

  setRealtimeAuth(auth: { host: string; headers: Record<string, string> } | null): void {
    this.realtimeAuth = auth
    if (!auth || this.wsAuthHookInstalled) return
    this.wsAuthHookInstalled = true
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['wss://*/*', 'ws://*/*'] },
      (details, callback) => {
        const currentAuth = this.realtimeAuth
        if (
          currentAuth &&
          this.win &&
          !this.win.isDestroyed() &&
          details.webContentsId === this.win.webContents.id
        ) {
          try {
            const reqHost = new URL(details.url).hostname.toLowerCase()
            if (reqHost === currentAuth.host.toLowerCase()) {
              callback({
                requestHeaders: {
                  ...details.requestHeaders,
                  ...currentAuth.headers,
                },
              })
              return
            }
          } catch {
            // ignore malformed URL
          }
        }
        callback({ requestHeaders: details.requestHeaders })
      },
    )
  }

  destroy(): void {
    this.destroying = true
    if (this.win && !this.win.isDestroyed()) {
      const wcId = this.win.webContents.id
      this.options.onWebContentsDestroyed?.(wcId)
      this.win.destroy()
    }
    this.win = null
    this.loadPromise = null
  }

  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) {
      return this.win
    }

    this.ensureOverlayAudioPermission()

    const workArea = screen.getPrimaryDisplay().workArea
    const width = 740
    const height = 290
    const x = Math.round(workArea.x + (workArea.width - width) / 2)
    const y = Math.round(workArea.y + workArea.height - height - 28)

    const overlayWin = new BrowserWindow({
      width,
      height,
      minWidth: 560,
      minHeight: 200,
      x,
      y,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: true,
      show: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })

    const overlayWcId = overlayWin.webContents.id
    this.options.onWebContentsCreated?.(overlayWcId)

    overlayWin.setAlwaysOnTop(true, 'floating')
    overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    overlayWin.setContentProtection(this.protectedFromCapture)

    overlayWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    overlayWin.webContents.on('will-navigate', (event, navUrl) => {
      const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
      if (devUrl) {
        try {
          if (new URL(navUrl).origin === new URL(devUrl).origin) return
        } catch {
          // block malformed
        }
      } else if (navUrl.startsWith('file://')) {
        return
      }
      event.preventDefault()
    })

    overlayWin.on('close', (event) => {
      if (this.destroying) return
      event.preventDefault()
      this.wantVisible = false
      overlayWin.hide()
      this.options.onUserClosed?.()
    })

    overlayWin.on('closed', () => {
      this.options.onWebContentsDestroyed?.(overlayWcId)
      if (this.win === overlayWin) {
        this.win = null
        this.loadPromise = null
      }
    })

    overlayWin.webContents.once('did-finish-load', () => {
      if (this.lastState && !overlayWin.webContents.isDestroyed()) {
        overlayWin.webContents.send(IPC_CHANNELS.MEETING_STATE_UPDATED, this.lastState)
      }
    })

    this.loadPromise = (async () => {
      const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
      if (devUrl) {
        const target = new URL(devUrl)
        target.searchParams.set('surface', 'meeting-overlay')
        await overlayWin.webContents.loadURL(target.toString())
      } else {
        await overlayWin.webContents.loadFile(join(__dirname, '../renderer/index.html'), {
          query: { surface: 'meeting-overlay' },
        })
      }
    })().catch(() => undefined)

    this.win = overlayWin
    return overlayWin
  }
}
