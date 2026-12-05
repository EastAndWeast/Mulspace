import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  decryptPairingPayload,
  deriveSyncSlotId,
  encryptPairingPayload,
  formatPairingToken,
  generatePairingCode,
  generateVaultCredentials,
  PAIRING_CODE_ALPHABET,
  parsePairingToken,
  SCRYPT_PARAMS,
  validateSnapshot,
} from '../multab/multab-crypto.js'
import { normalizeRelayUrl, readBoundedJson } from '../multab/multab-service.js'
import {
  createSyncServer,
  getClientSubnetKey,
  normalizeClientIpKey,
} from '../../../../../servers/mulspace-sync/server.mjs'

const tempDirs: string[] = []
const closeCallbacks: Array<() => Promise<void>> = []

afterEach(async () => {
  while (closeCallbacks.length > 0) {
    await closeCallbacks.pop()!()
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('Stage 2 pairing crypto and snapshot validation', () => {
  it('generates 12-char Base32 pairing codes in 3 groups + scrypt-derived 64-hex slot IDs and uses scrypt + slot AAD', () => {
    const code = generatePairingCode()
    expect(code.split('-')).toHaveLength(3)
    for (const group of code.split('-')) {
      expect(group).toHaveLength(4)
      for (const ch of group) {
        expect(PAIRING_CODE_ALPHABET).toContain(ch)
      }
    }

    const slotA = deriveSyncSlotId(code)
    const slotB = deriveSyncSlotId(generatePairingCode())
    expect(slotA).toMatch(/^[a-f0-9]{64}$/)
    expect(slotA).toBe(deriveSyncSlotId(code.toLowerCase().replace(/-/g, ' ')))
    expect(slotA).not.toBe(slotB)

    const token = formatPairingToken(slotA, code)
    expect(token).toBe(code)
    expect(parsePairingToken(code)).toEqual({
      slotId: slotA,
      code: code.replace(/-/g, ''),
    })
    expect(parsePairingToken(` ${code.toLowerCase().replace(/-/g, ' ')} `)).toEqual({
      slotId: slotA,
      code: code.replace(/-/g, ''),
    })

    const vault = generateVaultCredentials()
    const now = Date.now()
    const state = {
      schemaVersion: 1 as const,
      searchEngine: 'baidu' as const,
      categories: [
        { id: 'c1', name: '工作', icon: 'briefcase', order: 0, createdAt: now, updatedAt: now },
      ],
      items: [
        {
          id: 'i1',
          categoryId: 'c1',
          title: 'GitHub',
          url: 'https://github.com/',
          order: 0,
          createdAt: now,
          updatedAt: now,
        },
      ],
    }

    const env = encryptPairingPayload(code, vault, state, slotA)
    expect(env.version).toBe(2)
    expect(env.kdf).toBe('scrypt')
    expect(env.kdfParams).toEqual(SCRYPT_PARAMS)

    // Matching slot AAD decrypts cleanly; mismatched slot AAD or legacy 6-digit code fails
    const decrypted = decryptPairingPayload(code, env, slotA)
    expect(decrypted.vaultId).toBe(vault.vaultId)
    expect(() => decryptPairingPayload(code, env, slotB)).toThrow(/同步码错误/)
    expect(() => decryptPairingPayload('123456', env, slotA)).toThrow(/12 位配对码/)

    // Rejects legacy v1 envelope shape
    expect(() =>
      decryptPairingPayload(code, { version: 1, salt: 'a', iv: 'b', tag: 'c', ciphertext: 'd' }),
    ).toThrow(/版本不受支持/)
  })

  it('rejects oversized or malformed category/item payloads during snapshot validation', () => {
    const now = Date.now()
    expect(() =>
      validateSnapshot({
        schemaVersion: 1,
        categories: Array.from({ length: 201 }, (_, i) => ({
          id: `c_${i}`,
          name: 'x',
          order: i,
          createdAt: now,
          updatedAt: now,
        })),
        items: [],
      }),
    ).toThrow(/分组数量/)

    expect(() =>
      validateSnapshot({
        schemaVersion: 1,
        categories: [{ id: 'c1', name: 'ok', order: 0, createdAt: now, updatedAt: now }],
        items: [
          {
            id: 'bad_js',
            categoryId: 'c1',
            title: 'Bad',
            url: 'javascript:alert(1)',
            order: 0,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }),
    ).toThrow(/http\/https/)
  })

  it('enforces https on remote relay URLs (allowing loopback http) and bounds response JSON sizes', async () => {
    expect(normalizeRelayUrl('https://sync.tianao1128.top/')).toBe('https://sync.tianao1128.top')
    expect(normalizeRelayUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787')
    expect(normalizeRelayUrl('http://localhost:8787')).toBe('http://localhost:8787')
    expect(() => normalizeRelayUrl('http://sync.tianao1128.top')).toThrow(/https:\/\//)

    const huge = new Response('x'.repeat(2048), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    await expect(readBoundedJson(huge, 1024)).rejects.toThrow(/超出 1024 字节/)
  })
})

describe('Stage 2 Node sync relay server hardening', () => {
  const randomHex = (bytes: number) => randomBytes(bytes).toString('hex')
  const sampleEnvelope = (size = 64) => ({
    version: 2,
    iv: 'AAAA',
    tag: 'AAAA',
    ciphertext: 'A'.repeat(size),
  })

  it('ignores spoofed XFF and X-Real-IP headers unless trustProxy is enabled on loopback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-sync-ip-'))
    tempDirs.push(dir)
    const server = createSyncServer({
      dataDir: dir,
      trustProxy: false,
      pullRateMaxPerIp: 3,
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    closeCallbacks.push(() => new Promise((r) => server.close(() => r())))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    const statuses: number[] = []
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`${base}/v1/sync/pull`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `10.0.0.${i + 1}`,
          'X-Real-IP': `198.51.100.${i + 1}`,
        },
        body: JSON.stringify({ slotId: randomHex(16) }),
      })
      statuses.push(res.status)
    }
    expect(statuses.slice(0, 3)).toEqual([404, 404, 404])
    expect(statuses.slice(3)).toEqual([429, 429, 429])

    // With trustProxy: true on loopback, X-Real-IP is honored while XFF is still ignored
    const proxyDir = await mkdtemp(join(tmpdir(), 'wb-sync-proxy-'))
    tempDirs.push(proxyDir)
    const trustedServer = createSyncServer({
      dataDir: proxyDir,
      trustProxy: true,
      pullRateMaxPerIp: 2,
    })
    await new Promise<void>((r) => trustedServer.listen(0, '127.0.0.1', () => r()))
    closeCallbacks.push(() => new Promise((r) => trustedServer.close(() => r())))
    const proxyBase = `http://127.0.0.1:${(trustedServer.address() as { port: number }).port}`

    for (let i = 0; i < 4; i++) {
      const res = await fetch(`${proxyBase}/v1/sync/pull`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `10.1.0.${i + 1}`,
          'X-Real-IP': '203.0.113.9',
        },
        body: JSON.stringify({ slotId: randomHex(16) }),
      })
      expect(res.status).toBe(i < 2 ? 404 : 429)
    }
  })

  it('enforces push rate limit, capacity rejection (503 without evicting), 409 overwrite block, mandatory burn, and 413 responses', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-sync-slot-'))
    tempDirs.push(dir)
    const server = createSyncServer({
      dataDir: dir,
      trustProxy: true,
      maxActiveSlots: 2,
      pushRateMaxPerIp: 4,
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    closeCallbacks.push(() => new Promise((r) => server.close(() => r())))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    const victimSlot = randomHex(16)
    const push1 = await fetch(`${base}/v1/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.1' },
      body: JSON.stringify({
        slotId: victimSlot,
        envelope: sampleEnvelope(),
        burnAfterRead: false, // client tries to disable burn; server must ignore
      }),
    })
    expect(push1.status).toBe(200)

    // Overwriting an active slot must return 409
    const overwrite = await fetch(`${base}/v1/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.2' },
      body: JSON.stringify({ slotId: victimSlot, envelope: sampleEnvelope() }),
    })
    expect(overwrite.status).toBe(409)

    // Second slot fills capacity (2/2)
    const secondSlot = randomHex(16)
    const push2 = await fetch(`${base}/v1/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.3' },
      body: JSON.stringify({ slotId: secondSlot, envelope: sampleEnvelope() }),
    })
    expect(push2.status).toBe(200)

    // Third push must fail with 503 instead of evicting victimSlot
    const push3 = await fetch(`${base}/v1/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.4' },
      body: JSON.stringify({ slotId: randomHex(16), envelope: sampleEnvelope() }),
    })
    expect(push3.status).toBe(503)

    // Victim slot survives and burns unconditionally on first pull
    const pull1 = await fetch(`${base}/v1/sync/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.5' },
      body: JSON.stringify({ slotId: victimSlot }),
    })
    expect(pull1.status).toBe(200)
    const pull2 = await fetch(`${base}/v1/sync/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.5' },
      body: JSON.stringify({ slotId: victimSlot }),
    })
    expect(pull2.status).toBe(404)

    // Oversized push must return HTTP 413 cleanly
    const tooBig = await fetch(`${base}/v1/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.6' },
      body: JSON.stringify({ slotId: randomHex(16), envelope: sampleEnvelope(600 * 1024) }),
    })
    expect(tooBig.status).toBe(413)

    // Push rate limit from same IP triggers 429
    const pushStatuses: number[] = []
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${base}/v1/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.77' },
        body: JSON.stringify({ slotId: randomHex(16), envelope: sampleEnvelope() }),
      })
      pushStatuses.push(r.status)
    }
    expect(pushStatuses).toContain(429)
  })

  it('enforces vault creation quota, auth failure throttling, and idle vault reclamation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-sync-vault-'))
    tempDirs.push(dir)
    const server = createSyncServer({
      dataDir: dir,
      maxVaultCreatesPerIp: 2,
      maxVaultAuthFailsPerIp: 3,
      vaultIdleTtlMs: 80,
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    closeCallbacks.push(() => new Promise((r) => server.close(() => r())))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    const token = `tok_${randomHex(24)}`
    const v1 = randomHex(16)
    const v2 = randomHex(16)
    const v3 = randomHex(16)

    const r1 = await fetch(`${base}/v1/vault/${v1}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ expectedRevision: 0, envelope: sampleEnvelope() }),
    })
    const r2 = await fetch(`${base}/v1/vault/${v2}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ expectedRevision: 0, envelope: sampleEnvelope() }),
    })
    const r3 = await fetch(`${base}/v1/vault/${v3}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ expectedRevision: 0, envelope: sampleEnvelope() }),
    })
    expect([r1.status, r2.status, r3.status]).toEqual([200, 200, 429])

    // Failed auth attempts trigger 429
    const authStatuses: number[] = []
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${base}/v1/vault/${v1}`, {
        headers: { Authorization: `Bearer wrong_${randomHex(20)}` },
      })
      authStatuses.push(r.status)
    }
    expect(authStatuses).toEqual([403, 403, 403, 429])

    // Wait past idle TTL -> periodic sweep removes stale vault files
    await new Promise((r) => setTimeout(r, 220))
    const filesLeft = await readdir(join(dir, 'vaults'))
    expect(filesLeft.filter((name) => name.endsWith('.json'))).toEqual([])
  })

  it('aggregates IPv6 /64 prefixes, throttles by pairing slotId, and enforces subnet/global caps', async () => {
    expect(normalizeClientIpKey('2001:db8:85a3:1:aa::1')).toBe('2001:0db8:85a3:0001::/64')
    expect(normalizeClientIpKey('2001:db8:85a3:1:ffff:1234::9')).toBe('2001:0db8:85a3:0001::/64')
    expect(normalizeClientIpKey('::ffff:198.51.100.7')).toBe('198.51.100.7')
    expect(getClientSubnetKey('198.51.100.7')).toBe('198.51.100.0/24')

    const dir = await mkdtemp(join(tmpdir(), 'wb-sync-quotas-'))
    tempDirs.push(dir)
    const server = createSyncServer({
      dataDir: dir,
      trustProxy: true,
      maxActiveSlots: 20,
      maxActiveSlotsPerSubnet: 3,
      pushRateMaxPerSubnet: 10,
      pullRateMaxPerIp: 20,
      slotRateMaxPerCode: 3,
      globalPushRateMax: 12,
      globalVaultCreateMax: 3,
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    closeCallbacks.push(() => new Promise((r) => server.close(() => r())))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    // Rotating hosts inside same /64 share one subnet quota -> capped at 3 slots (4th -> 429),
    // while another subnet succeeds (200)
    const v6Statuses: number[] = []
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${base}/v1/sync/push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Real-IP': `2001:db8:1:2::${i + 10}`,
        },
        body: JSON.stringify({ slotId: randomHex(16), envelope: sampleEnvelope() }),
      })
      v6Statuses.push(r.status)
    }
    expect(v6Statuses).toEqual([200, 200, 200, 429])

    const otherSubnetPush = await fetch(`${base}/v1/sync/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '192.0.2.50' },
      body: JSON.stringify({ slotId: randomHex(16), envelope: sampleEnvelope() }),
    })
    expect(otherSubnetPush.status).toBe(200)

    // Per-pairing-code rate limit stops repeated pulls on one slotId across distinct IPs
    const targetSlot = randomHex(16)
    const slotPulls: number[] = []
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${base}/v1/sync/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Real-IP': `198.51.${i + 1}.10` },
        body: JSON.stringify({ slotId: targetSlot }),
      })
      slotPulls.push(r.status)
    }
    expect(slotPulls).toEqual([404, 404, 404, 429])

    // Global vault creation limit stops distinct-IP/distinct-subnet creation floods
    const vaultStatuses: number[] = []
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${base}/v1/vault/${randomHex(16)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer tok_${randomHex(24)}`,
          'X-Real-IP': `203.0.${i + 1}.1`,
        },
        body: JSON.stringify({ expectedRevision: 0, envelope: sampleEnvelope() }),
      })
      vaultStatuses.push(r.status)
    }
    expect(vaultStatuses).toEqual([200, 200, 200, 429])
  })
})
