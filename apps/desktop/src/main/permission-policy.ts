import type { WorkspaceId } from '@wb/contracts'

export const AUTO_ALLOWED_PERMISSIONS = new Set<string>([
  'fullscreen',
  'pointerLock',
  'clipboard-sanitized-write',
])

export const PROMPTABLE_PERMISSIONS = new Set<string>([
  'notifications',
  'media',
  'audioCapture',
  'clipboard-read',
  'geolocation',
])

export const PERMISSION_LABELS: Record<string, string> = {
  notifications: '桌面通知',
  media: '摄像头 / 麦克风',
  audioCapture: '麦克风音频录制',
  'clipboard-read': '读取剪贴板内容',
  geolocation: '获取地理位置',
}

export interface PermissionCheckDetailsLike {
  requestingUrl?: string
  securityOrigin?: string
  embeddingOrigin?: string
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/**
 * Normalizes a permission origin across `setPermissionCheckHandler` (which passes
 * trailing slashes such as `"https://example.com/"`) and `setPermissionRequestHandler`
 * (which passes `details.requestingUrl` / `webContents.getURL()`).
 */
export function normalizePermissionOrigin(
  ...candidates: Array<string | undefined | null>
): string {
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    try {
      const parsed = new URL(trimmed)
      if (parsed.origin && parsed.origin !== 'null') {
        return parsed.origin.toLowerCase()
      }
      return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}`
    } catch {
      const stripped = trimmed.replace(/\/+$/, '').toLowerCase()
      if (stripped) return stripped
    }
  }
  return ''
}

export function isSecureNotificationOrigin(normalizedOrigin: string): boolean {
  if (!normalizedOrigin) return false
  try {
    const parsed = new URL(normalizedOrigin)
    if (parsed.protocol === 'https:') return Boolean(parsed.hostname)
    if (parsed.protocol === 'http:') {
      return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
    }
    return false
  } catch {
    return false
  }
}

export type PermissionDecision = 'granted' | 'denied' | 'prompt'

/**
 * Workspace-isolated permission store synchronizing `PermissionCheckHandler`
 * and `PermissionRequestHandler` on normalized origins.
 */
export class WorkspacePermissionStore {
  private readonly granted = new Map<WorkspaceId, Set<string>>()
  private readonly denied = new Map<WorkspaceId, Set<string>>()

  private buildKey(origin: string, permission: string): string {
    return `${origin}|${permission}`
  }

  getDecision(workspaceId: WorkspaceId, origin: string, permission: string): PermissionDecision {
    const normalized = normalizePermissionOrigin(origin)
    if (!normalized) return 'prompt'
    const key = this.buildKey(normalized, permission)
    if (this.denied.get(workspaceId)?.has(key)) return 'denied'
    if (this.granted.get(workspaceId)?.has(key)) return 'granted'
    return 'prompt'
  }

  grant(workspaceId: WorkspaceId, origin: string, permission: string): void {
    const normalized = normalizePermissionOrigin(origin)
    if (!normalized) return
    const key = this.buildKey(normalized, permission)
    let set = this.granted.get(workspaceId)
    if (!set) {
      set = new Set<string>()
      this.granted.set(workspaceId, set)
    }
    set.add(key)
    this.denied.get(workspaceId)?.delete(key)
  }

  deny(workspaceId: WorkspaceId, origin: string, permission: string): void {
    const normalized = normalizePermissionOrigin(origin)
    if (!normalized) return
    const key = this.buildKey(normalized, permission)
    let set = this.denied.get(workspaceId)
    if (!set) {
      set = new Set<string>()
      this.denied.set(workspaceId, set)
    }
    set.add(key)
    this.granted.get(workspaceId)?.delete(key)
  }

  clearWorkspace(workspaceId: WorkspaceId): void {
    this.granted.delete(workspaceId)
    this.denied.delete(workspaceId)
  }

  checkPermission(
    workspaceId: WorkspaceId,
    permission: string,
    rawOrigin: string,
    details?: PermissionCheckDetailsLike,
    webContentsUrl?: string,
  ): boolean {
    if (AUTO_ALLOWED_PERMISSIONS.has(permission)) return true

    const origin = normalizePermissionOrigin(
      rawOrigin,
      details?.requestingUrl,
      details?.securityOrigin,
      details?.embeddingOrigin,
      webContentsUrl,
    )
    if (!origin) return false

    const decision = this.getDecision(workspaceId, origin, permission)
    if (decision === 'denied') return false
    if (decision === 'granted') return true

    // Electron's PermissionCheckHandler returns only boolean (true=granted, false=denied;
    // there is no 'default'/'prompt' enum). Returning false before a site calls
    // Notification.requestPermission() causes web apps to see Notification.permission === 'denied'
    // and silently disable desktop notifications.
    if (permission === 'notifications' && isSecureNotificationOrigin(origin)) {
      return true
    }

    return false
  }
}
