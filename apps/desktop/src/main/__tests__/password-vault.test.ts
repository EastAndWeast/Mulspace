import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { normalizeCredentialOrigin, PasswordVault, PasswordVaultLockedError } from '../password-vault.js'
import type { VaultCipher } from '../session-cookie-store.js'

const TEST_CIPHER: VaultCipher = {
  encrypt: (plain) => `cipher:${Buffer.from(plain, 'utf8').toString('base64')}`,
  decrypt: (cipher) => {
    if (!cipher.startsWith('cipher:')) throw new Error('Invalid ciphertext')
    return Buffer.from(cipher.slice('cipher:'.length), 'base64').toString('utf8')
  },
}

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('normalizeCredentialOrigin', () => {
  it('accepts only http/https origins and marks insecure http', () => {
    expect(normalizeCredentialOrigin('https://login.example.com/path?a=1')).toEqual({
      origin: 'https://login.example.com',
      host: 'login.example.com',
      isInsecureHttp: false,
    })
    expect(normalizeCredentialOrigin('http://localhost:3000/signin')).toEqual({
      origin: 'http://localhost:3000',
      host: 'localhost:3000',
      isInsecureHttp: true,
    })
    expect(normalizeCredentialOrigin('file:///etc/passwd')).toBeNull()
    expect(normalizeCredentialOrigin('data:text/html,hi')).toBeNull()
    expect(normalizeCredentialOrigin('javascript:alert(1)')).toBeNull()
    expect(normalizeCredentialOrigin('mulspace://newtab')).toBeNull()
  })
})

describe('PasswordVault', () => {
  it('refuses plaintext storage when cipher is unavailable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-pw-test-'))
    tempDirs.push(dir)

    const vault = new PasswordVault(dir, undefined)
    expect(vault.isAvailable()).toBe(false)
    expect((await vault.listStatus('ws_1')).available).toBe(false)
    await expect(
      vault.saveCredential({
        workspaceId: 'ws_1',
        origin: 'https://example.com',
        username: 'alice',
        password: 'Password!123',
      }),
    ).rejects.toThrow()
  })

  it('encrypts secrets on disk, isolates workspaces, enforces strict origin matching, and never exposes password in summaries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-pw-test-'))
    tempDirs.push(dir)

    const vault = new PasswordVault(dir, TEST_CIPHER)
    expect(vault.isAvailable()).toBe(true)

    const saved = await vault.saveCredential({
      workspaceId: 'ws_alpha',
      origin: 'https://app.example.com/login',
      username: 'alice@example.com',
      password: 'UltraSecret!Password99',
      title: 'Example Login',
    })

    expect(saved.origin).toBe('https://app.example.com')
    expect(saved.host).toBe('app.example.com')
    expect('password' in saved).toBe(false)

    // Verify ciphertext on disk has no plaintext password or username
    const rawDisk = await readFile(join(dir, 'passwords-ws_alpha.enc'), 'utf8')
    expect(rawDisk).not.toContain('UltraSecret!Password99')
    expect(rawDisk).not.toContain('alice@example.com')

    // Strict workspace isolation
    expect(await vault.listForOrigin('ws_beta', 'https://app.example.com')).toHaveLength(0)
    expect(await vault.getDecryptedCredential('ws_beta', saved.id)).toBeNull()

    // Strict origin isolation (no scheme downgrade, no subdomain spillover)
    expect(await vault.listForOrigin('ws_alpha', 'http://app.example.com/login')).toHaveLength(0)
    expect(await vault.listForOrigin('ws_alpha', 'https://example.com/login')).toHaveLength(0)
    expect(await vault.listForOrigin('ws_alpha', 'https://sub.app.example.com/login')).toHaveLength(0)
    const exactList = await vault.listForOrigin('ws_alpha', 'https://app.example.com/dashboard')
    expect(exactList).toHaveLength(1)
    expect('password' in exactList[0]!).toBe(false)

    // Summary listing strips password
    const status = await vault.listStatus('ws_alpha')
    expect(status.entries).toHaveLength(1)
    expect('password' in status.entries[0]!).toBe(false)

    // On-demand decryption scoped to workspace works
    const decrypted = await vault.getDecryptedCredential('ws_alpha', saved.id)
    expect(decrypted?.password).toBe('UltraSecret!Password99')

    // Evaluate candidate decisions
    expect(
      await vault.evaluateCandidate('ws_alpha', 'https://app.example.com', 'alice@example.com', 'UltraSecret!Password99'),
    ).toBe('exact-match')
    expect(
      await vault.evaluateCandidate('ws_alpha', 'https://app.example.com', 'alice@example.com', 'NewSecret!2026'),
    ).toBe('update')
    expect(
      await vault.evaluateCandidate('ws_alpha', 'https://app.example.com', 'bob@example.com', 'BobSecret!1'),
    ).toBe('save')

    // Never-save origin suppression and recovery
    await vault.addNeverSaveOrigin('ws_alpha', 'https://app.example.com/settings')
    expect(
      await vault.evaluateCandidate('ws_alpha', 'https://app.example.com', 'bob@example.com', 'BobSecret!1'),
    ).toBe('ignored')
    const afterRemoveNever = await vault.removeNeverSaveOrigin('ws_alpha', 'https://app.example.com')
    expect(afterRemoveNever.neverSaveOrigins).toHaveLength(0)

    // Clearing workspace wipes vault file & memory
    await vault.clearWorkspace('ws_alpha')
    expect((await vault.listStatus('ws_alpha')).entries).toHaveLength(0)
  })

  it('refuses to overwrite existing credentials when decryption fails and preserves them after unlock', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-pw-locked-'))
    tempDirs.push(dir)

    let unlocked = true
    const lockableCipher: VaultCipher = {
      encrypt: (plain) => TEST_CIPHER.encrypt(plain),
      decrypt: (ct) => {
        if (!unlocked) throw new Error('Keychain locked')
        return TEST_CIPHER.decrypt(ct)
      },
    }

    const v1 = new PasswordVault(dir, lockableCipher)
    await v1.saveCredential({
      workspaceId: 'ws_lock',
      origin: 'https://accounts.google.com',
      username: 'alice',
      password: 'Password!Alice',
    })

    // Cold process while keychain is locked
    unlocked = false
    const v2 = new PasswordVault(dir, lockableCipher)
    const lockedStatus = await v2.listStatus('ws_lock')
    expect(lockedStatus.available).toBe(false)
    expect(lockedStatus.error).toContain('解密')
    await expect(
      v2.saveCredential({
        workspaceId: 'ws_lock',
        origin: 'https://other.example',
        username: 'bob',
        password: 'Password!Bob',
      }),
    ).rejects.toThrow(PasswordVaultLockedError)

    // After keychain unlocks, previously stored credential is intact and readable
    unlocked = true
    await v2.saveCredential({
      workspaceId: 'ws_lock',
      origin: 'https://other.example',
      username: 'bob',
      password: 'Password!Bob',
    })
    const recovered = await v2.listStatus('ws_lock')
    expect(recovered.entries.map((e) => e.username).sort()).toEqual(['alice', 'bob'])
  })

  it('does not mutate cached entries when persistence fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-pw-fail-'))
    tempDirs.push(dir)

    const vault = new PasswordVault(dir, TEST_CIPHER, {
      rename: async () => {
        const err = new Error('disk full') as NodeJS.ErrnoException
        err.code = 'ENOSPC'
        throw err
      },
    })

    await expect(
      vault.saveCredential({
        workspaceId: 'ws_fail',
        origin: 'https://example.com',
        username: 'alice',
        password: 'Password!1',
      }),
    ).rejects.toThrow('disk full')

    const status = await vault.listStatus('ws_fail')
    expect(status.entries).toHaveLength(0)
  })

  it('retries transient EPERM/EBUSY rename locks and succeeds without leaking temp files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-pw-retry-'))
    tempDirs.push(dir)

    let attempts = 0
    const sleepCalls: number[] = []
    const vault = new PasswordVault(dir, TEST_CIPHER, {
      rename: async (oldPath, newPath) => {
        attempts += 1
        if (attempts <= 2) {
          const err = new Error('file locked by AV') as NodeJS.ErrnoException
          err.code = attempts === 1 ? 'EPERM' : 'EBUSY'
          throw err
        }
        return rename(oldPath, newPath)
      },
      sleep: async (ms) => {
        sleepCalls.push(ms)
      },
    })

    const saved = await vault.saveCredential({
      workspaceId: 'ws_retry',
      origin: 'https://login.example.com',
      username: 'alice',
      password: 'Password!Retry',
    })

    expect(saved.username).toBe('alice')
    expect(attempts).toBe(3)
    expect(sleepCalls).toEqual([40, 80])
    const files = await readdir(dir)
    expect(files).toEqual(['passwords-ws_retry.enc'])
  })

  it('falls back to direct write when rename keeps hitting EPERM and cleans up temp file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-pw-fallback-'))
    tempDirs.push(dir)

    let attempts = 0
    const sleepCalls: number[] = []
    const vault = new PasswordVault(dir, TEST_CIPHER, {
      rename: async () => {
        attempts += 1
        const err = new Error('persistent EPERM') as NodeJS.ErrnoException
        err.code = 'EPERM'
        throw err
      },
      sleep: async (ms) => {
        sleepCalls.push(ms)
      },
    })

    const saved = await vault.saveCredential({
      workspaceId: 'ws_fallback',
      origin: 'https://login.example.com',
      username: 'bob',
      password: 'Password!Fallback',
    })

    expect(saved.username).toBe('bob')
    expect(attempts).toBe(5)
    expect(sleepCalls).toEqual([40, 80, 160, 320])
    const files = await readdir(dir)
    expect(files).toEqual(['passwords-ws_fallback.enc'])

    const reloaded = new PasswordVault(dir, TEST_CIPHER)
    const status = await reloaded.listStatus('ws_fallback')
    expect(status.entries).toHaveLength(1)
    expect(status.entries[0]!.username).toBe('bob')
  })

  it('serializes concurrent saves on the same workspace and truncates long titles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-pw-conc-'))
    tempDirs.push(dir)

    const vault = new PasswordVault(dir, TEST_CIPHER)
    const longTitle = 'T'.repeat(400)

    const results = await Promise.all([
      vault.saveCredential({
        workspaceId: 'ws_conc',
        origin: 'https://one.example.com',
        username: 'user1',
        password: 'Password!1',
        title: longTitle,
      }),
      vault.saveCredential({
        workspaceId: 'ws_conc',
        origin: 'https://two.example.com',
        username: 'user2',
        password: 'Password!2',
      }),
      vault.saveCredential({
        workspaceId: 'ws_conc',
        origin: 'https://three.example.com',
        username: 'user3',
        password: 'Password!3',
      }),
    ])

    expect(results[0]!.title?.length).toBe(256)
    const reloaded = new PasswordVault(dir, TEST_CIPHER)
    const status = await reloaded.listStatus('ws_conc')
    expect(status.entries.map((e) => e.username).sort()).toEqual(['user1', 'user2', 'user3'])
  })
})
