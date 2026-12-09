import { describe, expect, it } from 'vitest'
import {
  isSecureNotificationOrigin,
  normalizePermissionOrigin,
  resolveNotificationPermissionState,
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

  it('keeps notifications fail-closed by default and scopes temporary once grants to the initiating tab', () => {
    const store = new WorkspacePermissionStore()

    // Never-visited secure HTTPS & loopback origins must NOT auto-grant notifications
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/', undefined, undefined, 101),
    ).toBe(false)
    expect(
      store.checkPermission('ws_1', 'notifications', 'http://localhost:5173/', undefined, undefined, 101),
    ).toBe(false)
    expect(
      store.checkPermission('ws_1', 'notifications', 'http://example.com/', undefined, undefined, 101),
    ).toBe(false)

    // Temporary "allow this time" grant only applies to tabKey 101, not tabKey 102 or other workspaces
    store.grantOnce('ws_1', 101, 'https://eb.meituan.com/orders', 'notifications')
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/', undefined, undefined, 101),
    ).toBe(true)
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/', undefined, undefined, 102),
    ).toBe(false)
    expect(
      store.checkPermission('ws_2', 'notifications', 'https://eb.meituan.com/', undefined, undefined, 101),
    ).toBe(false)

    // Closing the tab clears temporary grants
    store.clearTabTemporaryGrants(101)
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/', undefined, undefined, 101),
    ).toBe(false)

    // Explicit workspace grant applies across tabs in ws_1 only, and explicit denial blocks
    store.grant('ws_1', 'https://eb.meituan.com/orders', 'notifications')
    expect(store.getDecision('ws_1', 'https://eb.meituan.com/', 'notifications', 102)).toBe('granted')
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/', undefined, undefined, 102),
    ).toBe(true)

    store.deny('ws_1', 'https://eb.meituan.com/orders', 'notifications')
    expect(store.getDecision('ws_1', 'https://eb.meituan.com/', 'notifications', 102)).toBe('denied')
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://eb.meituan.com/', undefined, undefined, 102),
    ).toBe(false)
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

  it('exposes 3-state notification permission (default/granted/denied), honors SW temporary grants, and round-trips persistence', () => {
    const store = new WorkspacePermissionStore()

    // Unvisited secure origin must report 'default' for Web Notification API while checkPermission stays fail-closed
    expect(
      resolveNotificationPermissionState(store, 'ws_1', 'https://web-push-book.gauntface.com', 101),
    ).toBe('default')
    expect(
      resolveNotificationPermissionState(store, 'ws_1', 'http://localhost:8080', 101),
    ).toBe('default')
    expect(
      resolveNotificationPermissionState(store, 'ws_1', 'http://insecure.example.com', 101),
    ).toBe('denied')

    // Temporary grant on tab 101 allows Service Worker check (tabKey = undefined) in ws_1 only
    store.grantOnce('ws_1', 101, 'https://web-push-book.gauntface.com/demos/notification-examples/', 'notifications')
    expect(
      resolveNotificationPermissionState(store, 'ws_1', 'https://web-push-book.gauntface.com', undefined),
    ).toBe('granted')
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://web-push-book.gauntface.com/', undefined, undefined, undefined),
    ).toBe(true)
    expect(
      store.checkPermission('ws_2', 'notifications', 'https://web-push-book.gauntface.com/', undefined, undefined, undefined),
    ).toBe(false)

    // Closing the tab clears the temporary grant so SW is back to default/blocked
    store.clearTabTemporaryGrants(101)
    expect(
      resolveNotificationPermissionState(store, 'ws_1', 'https://web-push-book.gauntface.com', undefined),
    ).toBe('default')
    expect(
      store.checkPermission('ws_1', 'notifications', 'https://web-push-book.gauntface.com/', undefined, undefined, undefined),
    ).toBe(false)

    // Explicit grant & deny persist across store restarts; temporary grants do not
    store.grant('ws_1', 'https://web-push-book.gauntface.com', 'notifications')
    store.deny('ws_2', 'https://spam.example.com', 'notifications')
    const exported = store.exportPersistedData()

    const reloaded = new WorkspacePermissionStore()
    reloaded.importPersistedData(exported)
    reloaded.importPersistedData({ schemaVersion: 1, workspaces: { __proto__: { granted: ['x|y'] } } })

    expect(
      resolveNotificationPermissionState(reloaded, 'ws_1', 'https://web-push-book.gauntface.com', 201),
    ).toBe('granted')
    expect(
      resolveNotificationPermissionState(reloaded, 'ws_2', 'https://spam.example.com', 202),
    ).toBe('denied')
    expect(
      resolveNotificationPermissionState(reloaded, 'ws_2', 'https://web-push-book.gauntface.com', 202),
    ).toBe('default')
  })
})
