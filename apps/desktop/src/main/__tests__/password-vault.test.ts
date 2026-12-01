import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
})
