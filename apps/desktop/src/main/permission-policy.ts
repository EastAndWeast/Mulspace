import type { WebNotificationPermissionState, WorkspaceId } from '@wb/contracts'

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

export interface PersistedSitePermissions {
  schemaVersion: 1
  workspaces: Record<
    WorkspaceId,
    {
      granted: string[]
      denied: string[]
    }
  >
}

export function resolveNotificationPermissionState(
  store: WorkspacePermissionStore,
  workspaceId: WorkspaceId,
  origin: string,
  tabKey?: number | string,
): WebNotificationPermissionState {
  if (!origin || !isSecureNotificationOrigin(origin)) {
    return 'denied'
  }
  const decision = store.getDecision(workspaceId, origin, 'notifications', tabKey)
  if (decision === 'granted') return 'granted'
  if (decision === 'denied') return 'denied'
  return 'default'
}

/**
 * Workspace-isolated permission store synchronizing `PermissionCheckHandler`
 * and `PermissionRequestHandler` on normalized origins.
 */
export class WorkspacePermissionStore {
  private readonly granted = new Map<WorkspaceId, Set<string>>()
  private readonly denied = new Map<WorkspaceId, Set<string>>()
  private readonly temporaryGrants = new Map<string, Set<string>>()

  private buildKey(origin: string, permission: string): string {
    return `${origin}|${permission}`
  }

  private buildTempBucketKey(workspaceId: WorkspaceId, tabKey: number | string): string {
    return `${workspaceId}|${String(tabKey)}`
  }

  private hasWorkspaceTemporaryGrant(workspaceId: WorkspaceId, key: string): boolean {
    const prefix = `${workspaceId}|`
    for (const [bucketKey, tempSet] of this.temporaryGrants.entries()) {
      if (bucketKey.startsWith(prefix) && tempSet.has(key)) {
        return true
      }
    }
    return false
  }

  getDecision(
    workspaceId: WorkspaceId,
    origin: string,
    permission: string,
    tabKey?: number | string,
  ): PermissionDecision {
    const normalized = normalizePermissionOrigin(origin)
    if (!normalized) return 'prompt'
    const key = this.buildKey(normalized, permission)
    if (this.denied.get(workspaceId)?.has(key)) return 'denied'
    if (this.granted.get(workspaceId)?.has(key)) return 'granted'
    if (tabKey !== undefined) {
      const bucket = this.temporaryGrants.get(this.buildTempBucketKey(workspaceId, tabKey))
      if (bucket?.has(key)) return 'granted'
    } else if (permission === 'notifications' && this.hasWorkspaceTemporaryGrant(workspaceId, key)) {
      // Service Worker notification checks pass webContents = null (no tabKey); honor an active
      // tab's "allow this time" grant within the same workspace until that tab closes.
      return 'granted'
    }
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

  grantOnce(
    workspaceId: WorkspaceId,
    tabKey: number | string,
    origin: string,
    permission: string,
  ): void {
    const normalized = normalizePermissionOrigin(origin)
    if (!normalized) return
    const key = this.buildKey(normalized, permission)
    const bucketKey = this.buildTempBucketKey(workspaceId, tabKey)
    let set = this.temporaryGrants.get(bucketKey)
    if (!set) {
      set = new Set<string>()
      this.temporaryGrants.set(bucketKey, set)
    }
    set.add(key)
    this.denied.get(workspaceId)?.delete(key)
  }

  clearTabTemporaryGrants(tabKey: number | string): void {
    const suffix = `|${String(tabKey)}`
    for (const bucketKey of this.temporaryGrants.keys()) {
      if (bucketKey.endsWith(suffix)) {
        this.temporaryGrants.delete(bucketKey)
      }
    }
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
    const prefix = `${workspaceId}|`
    for (const [bucketKey, tempSet] of this.temporaryGrants.entries()) {
      if (bucketKey.startsWith(prefix)) {
        tempSet.delete(key)
      }
    }
  }

  clearWorkspace(workspaceId: WorkspaceId): void {
    this.granted.delete(workspaceId)
    this.denied.delete(workspaceId)
    const prefix = `${workspaceId}|`
    for (const bucketKey of this.temporaryGrants.keys()) {
      if (bucketKey.startsWith(prefix)) {
        this.temporaryGrants.delete(bucketKey)
      }
    }
  }

  exportPersistedData(): PersistedSitePermissions {
    const workspaces: PersistedSitePermissions['workspaces'] = {}
    const wsIds = new Set([...this.granted.keys(), ...this.denied.keys()])
    for (const wsId of wsIds) {
      const grantedList = [...(this.granted.get(wsId) ?? [])]
      const deniedList = [...(this.denied.get(wsId) ?? [])]
      if (grantedList.length > 0 || deniedList.length > 0) {
        workspaces[wsId] = {
          granted: grantedList,
          denied: deniedList,
        }
      }
    }
    return {
      schemaVersion: 1,
      workspaces,
    }
  }

  importPersistedData(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const rec = raw as { schemaVersion?: unknown; workspaces?: unknown }
    if (rec.schemaVersion !== 1 || !rec.workspaces || typeof rec.workspaces !== 'object' || Array.isArray(rec.workspaces)) {
      return
    }
    for (const [wsId, entry] of Object.entries(rec.workspaces as Record<string, unknown>)) {
      if (!wsId || wsId === '__proto__' || wsId === 'constructor' || wsId === 'prototype') continue
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const obj = entry as { granted?: unknown; denied?: unknown }
      if (Array.isArray(obj.granted)) {
        const set = new Set(
          obj.granted.filter((item): item is string => typeof item === 'string' && item.includes('|') && item.length <= 1024),
        )
        if (set.size > 0) this.granted.set(wsId, set)
      }
      if (Array.isArray(obj.denied)) {
        const set = new Set(
          obj.denied.filter((item): item is string => typeof item === 'string' && item.includes('|') && item.length <= 1024),
        )
        if (set.size > 0) this.denied.set(wsId, set)
      }
    }
  }

  checkPermission(
    workspaceId: WorkspaceId,
    permission: string,
    rawOrigin: string,
    details?: PermissionCheckDetailsLike,
    webContentsUrl?: string,
    tabKey?: number | string,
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
    if (permission === 'notifications' && !isSecureNotificationOrigin(origin)) {
      return false
    }

    const decision = this.getDecision(workspaceId, origin, permission, tabKey)
    if (decision === 'granted') return true

    return false
  }
}
