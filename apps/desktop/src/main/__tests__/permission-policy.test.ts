import { describe, expect, it } from 'vitest'
import {
  isSecureNotificationOrigin,
  normalizePermissionOrigin,
  WorkspacePermissionStore,
} from '../permission-policy.js'

describe('permission-policy', () => {
  it('normalizes trailing slashes and paths consistently between check and request handlers', () => {
    expect(normalizePermissionOrigin('https://eb.meituan.com/')).toBe('https://eb.meituan.com')
    expect(normalizePermissionOrigin('https://eb.meituan.com/hotel/orders?tab=1')).toBe(
      'https://eb.meituan.com',
    )
    expect(
      normalizePermissionOrigin('', {
        securityOrigin: 'https://login.live.com/',
        requestingUrl: 'https://login.live.com/oauth20_authorize.srf',
      }.securityOrigin),
    ).toBe('https://login.live.com')
    expect(isSecureNotificationOrigin('https://eb.meituan.com')).toBe(true)
    expect(isSecureNotificationOrigin('http://localhost:3000')).toBe(true)
    expect(isSecureNotificationOrigin('http://example.com')).toBe(false)
  })

  it('defaults notifications to granted on secure origins and honors explicit deny/grant across workspaces', () => {
    const store = new WorkspacePermissionStore()

    // Secure HTTPS & loopback HTTP origins do not report 'denied' before requesting
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/'),
    ).toBe(true)
    expect(
      store.checkPermission('ws_1', 'notifications', 'http://localhost:5173/'),
    ).toBe(true)
    // Insecure HTTP remains blocked by default
    expect(
      store.checkPermission('ws_1', 'notifications', 'http://example.com/'),
    ).toBe(false)

    // Explicit denial in ws_1 flips notifications to denied for ws_1 only
    store.deny('ws_1', 'https://eb.meituan.com/orders', 'notifications')
    expect(store.getDecision('ws_1', 'https://eb.meituan.com/', 'notifications')).toBe('denied')
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/'),
    ).toBe(false)
    expect(
      store.checkPermission('ws_2', 'notifications', 'https://eb.meituan.com/'),
    ).toBe(true)

    // Granting overrides denial and matches checkPermission trailing-slash origin
    store.grant('ws_1', 'https://eb.meituan.com/orders', 'notifications')
    expect(store.getDecision('ws_1', 'https://eb.meituan.com/', 'notifications')).toBe('granted')
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/'),
    ).toBe(true)
  })

  it('keeps sensitive permissions fail-closed until granted and isolates grants per workspace', () => {
    const store = new WorkspacePermissionStore()

    for (const perm of ['media', 'audioCapture', 'clipboard-read', 'geolocation', 'hid']) {
      expect(store.checkPermission('ws_1', perm, 'https://app.example.com/')).toBe(false)
    }

    // Grant stored without trailing slash must match checkPermission called with trailing slash
    store.grant('ws_1', 'https://app.example.com', 'clipboard-read')
    expect(store.checkPermission('ws_1', 'clipboard-read', 'https://app.example.com/')).toBe(true)
    expect(store.checkPermission('ws_2', 'clipboard-read', 'https://app.example.com/')).toBe(false)

    // Fall back to details.requestingUrl / securityOrigin when rawOrigin is empty
    expect(
      store.checkPermission('ws_1', 'clipboard-read', '', {
        securityOrigin: 'https://app.example.com/',
      }),
    ).toBe(true)

    store.clearWorkspace('ws_1')
    expect(store.checkPermission('ws_1', 'clipboard-read', 'https://app.example.com/')).toBe(false)
  })
})
