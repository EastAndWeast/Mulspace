import { describe, expect, it } from 'vitest'
import {
  applyDisabledWebAuthnPermissionsPolicy,
  isWebAuthnPolicyTarget,
  shouldDisableWebAuthnForPlatform,
} from '../webauthn-policy.js'

describe('webauthn-policy', () => {
  it('disables WebAuthn only on non-Windows platforms', () => {
    expect(shouldDisableWebAuthnForPlatform('darwin')).toBe(true)
    expect(shouldDisableWebAuthnForPlatform('linux')).toBe(true)
    expect(shouldDisableWebAuthnForPlatform('win32')).toBe(false)
  })

  it('targets only top-level and sub-frame HTTP(S) documents', () => {
    expect(isWebAuthnPolicyTarget('mainFrame', 'https://login.live.com/')).toBe(true)
    expect(isWebAuthnPolicyTarget('subFrame', 'http://localhost:3000/auth')).toBe(true)
    expect(isWebAuthnPolicyTarget('script', 'https://login.live.com/app.js')).toBe(false)
    expect(isWebAuthnPolicyTarget('xhr', 'https://login.live.com/api')).toBe(false)
    expect(isWebAuthnPolicyTarget('mainFrame', 'data:text/html,hi')).toBe(false)
    expect(isWebAuthnPolicyTarget('mainFrame', 'chrome-extension://id/index.html')).toBe(false)
  })

  it('injects WebAuthn disable directives when responseHeaders are missing or empty', () => {
    expect(applyDisabledWebAuthnPermissionsPolicy(undefined)).toEqual({
      'Permissions-Policy': ['publickey-credentials-get=(), publickey-credentials-create=()'],
    })
    expect(applyDisabledWebAuthnPermissionsPolicy({ 'Content-Type': ['text/html'] })).toEqual({
      'Content-Type': ['text/html'],
      'Permissions-Policy': ['publickey-credentials-get=(), publickey-credentials-create=()'],
    })
  })

  it('replaces existing publickey-credentials directives while preserving other policies', () => {
    const merged = applyDisabledWebAuthnPermissionsPolicy({
      'content-type': ['text/html; charset=utf-8'],
      'permissions-policy': [
        'publickey-credentials-get=(self), camera=(self "https://teams.microsoft.com"), publickey-credentials-create=*',
      ],
      'Permissions-Policy': ['geolocation=()'],
    })

    expect(merged['permissions-policy']).toBeUndefined()
    expect(merged['content-type']).toEqual(['text/html; charset=utf-8'])
    expect(merged['Permissions-Policy']).toEqual([
      'camera=(self "https://teams.microsoft.com"), geolocation=(), publickey-credentials-get=(), publickey-credentials-create=()',
    ])
  })
})
