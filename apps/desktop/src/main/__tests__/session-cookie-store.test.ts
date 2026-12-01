import type { Cookie, CookiesSetDetails, Session } from 'electron'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCookieSetDetails,
  SessionCookieStore,
  type VaultCipher,
} from '../session-cookie-store.js'

const TEST_CIPHER: VaultCipher = {
  encrypt: (plain) => `cipher:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (cipher) => {
    if (!cipher.startsWith('cipher:')) throw new Error('Invalid ciphertext')
    return Buffer.from(cipher.slice('cipher:'.length), 'base64').toString('utf8')
  },
}

function createMockSession(initialCookies: Cookie[] = []): {
  ses: Session
  setCalls: CookiesSetDetails[]
  cookies: Cookie[]
} {
  const cookies = [...initialCookies]
  const setCalls: CookiesSetDetails[] = []
  const ses = {
    cookies: {
      get: async () => [...cookies],
      set: async (details: CookiesSetDetails) => {
        setCalls.push(details)
        cookies.push({
          name: details.name ?? '',
          value: details.value ?? '',
          domain: details.domain ?? new URL(details.url).hostname,
          hostOnly: !details.domain,
          path: details.path ?? '/',
          secure: Boolean(details.secure),
          httpOnly: Boolean(details.httpOnly),
          session: details.expirationDate === undefined,
          sameSite: details.sameSite ?? 'unspecified',
        })
      },
    },
  } as unknown as Session

  return { ses, setCalls, cookies }
}

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('buildCookieSetDetails', () => {
  it('omits domain for hostOnly and __Host- cookies and preserves secure/httpOnly/sameSite', () => {
    const hostOnlyDetails = buildCookieSetDetails({
      name: 'sid',
      value: 'secret-token',
      domain: 'app.example.com',
      hostOnly: true,
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
    })
    expect(hostOnlyDetails.url).toBe('https://app.example.com/')
    expect(hostOnlyDetails.domain).toBeUndefined()
    expect(hostOnlyDetails.secure).toBe(true)
    expect(hostOnlyDetails.httpOnly).toBe(true)
    expect(hostOnlyDetails.sameSite).toBe('lax')
    expect(hostOnlyDetails.expirationDate).toBeUndefined()

    const prefixHostDetails = buildCookieSetDetails({
      name: '__Host-auth',
      value: 'v1',
      domain: 'auth.example.com',
      hostOnly: false,
      path: '/',
      secure: true,
      httpOnly: true,
    })
    expect(prefixHostDetails.domain).toBeUndefined()

    const domainDetails = buildCookieSetDetails({
      name: 'prefs',
      value: 'dark',
      domain: '.example.com',
      hostOnly: false,
      path: '/app',
      secure: false,
      httpOnly: false,
    })
    expect(domainDetails.url).toBe('http://example.com/app')
    expect(domainDetails.domain).toBe('.example.com')
  })
})

describe('SessionCookieStore', () => {
  it('refuses to write plaintext cookies when cipher is unavailable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-cookie-test-'))
    tempDirs.push(dir)

    const store = new SessionCookieStore(dir, undefined)
    const { ses } = createMockSession([
      {
        name: 'SESSION_ID',
        value: 'super-secret-cookie',
        domain: 'example.com',
        hostOnly: true,
        path: '/',
        secure: true,
        httpOnly: true,
        session: true,
        sameSite: 'lax',
      },
    ])

    expect(await store.captureFromSession('ws_1', ses)).toBe(0)
    expect(await store.restoreToSession('ws_1', ses)).toBe(0)
  })

  it('captures only session cookies encrypted, isolates per workspace, and never overwrites fresher cookies', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-cookie-test-'))
    tempDirs.push(dir)

    const store = new SessionCookieStore(dir, TEST_CIPHER)
    const { ses: srcSes } = createMockSession([
      {
        name: 'SID',
        value: 'session-only-secret-xyz',
        domain: 'partner.example.com',
        hostOnly: true,
        path: '/',
        secure: true,
        httpOnly: true,
        session: true,
        sameSite: 'strict',
      },
      {
        name: 'PERSIST_ME',
        value: 'persistent-cookie-ignored',
        domain: 'partner.example.com',
        hostOnly: true,
        path: '/',
        secure: true,
        httpOnly: false,
        session: false,
        expirationDate: Math.floor(Date.now() / 1000) + 86400,
        sameSite: 'lax',
      },
    ])

    const capturedCount = await store.captureFromSession('ws_a', srcSes)
    expect(capturedCount).toBe(1)

    const diskRaw = await readFile(join(dir, 'session-cookies-ws_a.enc'), 'utf8')
    expect(diskRaw).not.toContain('session-only-secret-xyz')
    expect(diskRaw).not.toContain('partner.example.com')

    // Different workspace must NOT see ws_a cookies
    const { ses: otherWsSes, setCalls: otherCalls } = createMockSession()
    expect(await store.restoreToSession('ws_b', otherWsSes)).toBe(0)
    expect(otherCalls).toHaveLength(0)

    // Pre-existing fresher SID in ws_a is preserved; missing cookie gets restored cleanly
    const { ses: dstWithExisting } = createMockSession([
      {
        name: 'SID',
        value: 'fresher-token',
        domain: 'partner.example.com',
        hostOnly: true,
        path: '/',
        secure: true,
        httpOnly: true,
        session: true,
        sameSite: 'strict',
      },
    ])
    expect(await store.restoreToSession('ws_a', dstWithExisting)).toBe(0)
    await expect(dstWithExisting.cookies.get({})).resolves.toHaveLength(1)

    // Fresh restarted session for ws_a gets session cookie restored
    const { ses: freshRestartSes, setCalls } = createMockSession()
    expect(await store.restoreToSession('ws_a', freshRestartSes)).toBe(1)
    expect(setCalls[0]?.name).toBe('SID')
    expect(setCalls[0]?.value).toBe('session-only-secret-xyz')

    // Clear removes file on disk
    await store.clearWorkspace('ws_a')
    const { ses: afterClearSes } = createMockSession()
    expect(await store.restoreToSession('ws_a', afterClearSes)).toBe(0)
  })

  it('refuses to overwrite existing session cookies when decryption fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-cookie-lock-'))
    tempDirs.push(dir)

    let unlocked = true
    const lockableCipher: VaultCipher = {
      encrypt: (plain) => TEST_CIPHER.encrypt(plain),
      decrypt: (ct) => {
        if (!unlocked) throw new Error('Keychain locked')
        return TEST_CIPHER.decrypt(ct)
      },
    }

    const s1 = new SessionCookieStore(dir, lockableCipher)
    const { ses } = createMockSession([
      {
        name: 'AUTH',
        value: 'keep-me',
        domain: 'example.com',
        hostOnly: true,
        path: '/',
        secure: true,
        httpOnly: true,
        session: true,
        sameSite: 'lax',
      },
    ])
    expect(await s1.captureFromSession('ws_cookie_lock', ses)).toBe(1)

    unlocked = false
    const s2 = new SessionCookieStore(dir, lockableCipher)
    const { ses: emptySes } = createMockSession()
    await expect(s2.restoreToSession('ws_cookie_lock', emptySes)).rejects.toThrow(/解密/)
    await expect(s2.captureFromSession('ws_cookie_lock', emptySes)).rejects.toThrow(/拒绝覆盖/)

    unlocked = true
    expect(await s2.restoreToSession('ws_cookie_lock', emptySes)).toBe(1)
  })
})
