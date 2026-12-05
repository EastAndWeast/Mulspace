import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const SLOT_ID_RE = /^[a-f0-9]{32,64}$/
const VAULT_ID_RE = /^[a-f0-9]{32,64}$/
const MAX_SLOT_BYTES = 512 * 1024
const MAX_VAULT_BYTES = 1024 * 1024
const DEFAULT_MAX_ACTIVE_SLOTS = 2_000
const DEFAULT_MAX_TOTAL_SLOT_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_ACTIVE_SLOTS_PER_SUBNET = 60
const DEFAULT_MAX_TOTAL_VAULTS = 10_000
const DEFAULT_MAX_TOTAL_VAULT_BYTES = 512 * 1024 * 1024
const DEFAULT_TTL_SECONDS = 300
const PULL_RATE_WINDOW_MS = 60_000
const DEFAULT_PULL_RATE_MAX_PER_IP = 15
const DEFAULT_PULL_RATE_MAX_PER_SUBNET = 80
const PUSH_RATE_WINDOW_MS = 60_000
const DEFAULT_PUSH_RATE_MAX_PER_IP = 10
const DEFAULT_PUSH_RATE_MAX_PER_SUBNET = 60
const DEFAULT_GLOBAL_PUSH_RATE_MAX = 600
const SLOT_RATE_WINDOW_MS = 60_000
const DEFAULT_SLOT_RATE_MAX_PER_CODE = 15
const VAULT_CREATE_WINDOW_MS = 60 * 60 * 1000
const DEFAULT_VAULT_CREATE_MAX_PER_IP = 5
const DEFAULT_VAULT_CREATE_MAX_PER_SUBNET = 50
const DEFAULT_GLOBAL_VAULT_CREATE_MAX = 250
const VAULT_AUTH_FAIL_WINDOW_MS = 60_000
const DEFAULT_VAULT_AUTH_FAIL_MAX_PER_IP = 15
const DEFAULT_VAULT_IDLE_TTL_MS = 90 * 24 * 60 * 60 * 1000

const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false
  }
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

function jsonResponse(res, data, status = 200, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...CORS_HEADERS,
    ...extraHeaders,
  })
  res.end(JSON.stringify(data))
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolveBody, rejectBody) => {
    const headerLength = Number(req.headers['content-length'] || '0')
    if (Number.isFinite(headerLength) && headerLength > maxBytes) {
      req.resume()
      const err = new Error(`Payload exceeds ${maxBytes} bytes`)
      err.statusCode = 413
      rejectBody(err)
      return
    }

    const chunks = []
    let total = 0
    let aborted = false

    req.on('data', (chunk) => {
      if (aborted) return
      total += chunk.length
      if (total > maxBytes) {
        aborted = true
        chunks.length = 0
        const err = new Error(`Payload exceeds ${maxBytes} bytes`)
        err.statusCode = 413
        rejectBody(err)
        // Drain remaining bytes cleanly so client receives HTTP 413 instead of ECONNRESET.
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (aborted) return
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolveBody(JSON.parse(text || '{}'))
      } catch {
        const err = new Error('请求体 JSON 格式无效')
        err.statusCode = 400
        rejectBody(err)
      }
    })
    req.on('error', (err) => {
      if (!aborted) rejectBody(err)
    })
  })
}

export function normalizeClientIpKey(rawIp) {
  if (typeof rawIp !== 'string') return 'unknown'
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase()
  if (!cleaned) return 'unknown'
  const v4Mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(cleaned)
  if (v4Mapped) return v4Mapped[1]
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(cleaned)) return cleaned
  if (!cleaned.includes(':')) return cleaned

  // Expand IPv6 and normalize to /64 prefix so host rotation within a /64 shares one quota bucket.
  const halves = cleaned.split('::')
  if (halves.length > 2) return cleaned
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : []
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : []
  const missing = 8 - (left.length + right.length)
  if (missing < 0) return cleaned
  const groups = [
    ...left,
    ...Array.from({ length: missing }, () => '0'),
    ...right,
  ].slice(0, 8)
  const prefix = groups
    .slice(0, 4)
    .map((g) => g.padStart(4, '0'))
    .join(':')
  return `${prefix}::/64`
}

export function getClientSubnetKey(rawIp) {
  const norm = normalizeClientIpKey(rawIp)
  const v4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(norm)
  if (v4) return `${v4[1]}.0/24`
  return norm
}

function getClientIp(req, trustProxy) {
  const peerIp = req.socket?.remoteAddress || 'unknown'
  if (!trustProxy || !LOOPBACK_IPS.has(peerIp)) {
    return normalizeClientIpKey(peerIp)
  }
  // Only trust X-Real-IP overwritten by the local Nginx reverse proxy; never trust X-Forwarded-For.
  const realIp = req.headers['x-real-ip']
  if (typeof realIp === 'string' && realIp.trim()) {
    return normalizeClientIpKey(realIp.trim())
  }
  return normalizeClientIpKey(peerIp)
}

function extractBearerToken(req) {
  const auth = req.headers.authorization
  if (typeof auth !== 'string') return null
  const match = /^Bearer\s+([^\s]{16,256})$/i.exec(auth.trim())
  return match ? match[1] : null
}

function checkSlidingWindow(map, key, maxCount, windowMs, now = Date.now()) {
  const prev = (map.get(key) || []).filter((ts) => now - ts < windowMs)
  if (prev.length >= maxCount) {
    map.set(key, prev)
    return false
  }
  prev.push(now)
  map.set(key, prev)
  return true
}

function isWindowBlocked(map, key, maxCount, windowMs, now = Date.now()) {
  const prev = (map.get(key) || []).filter((ts) => now - ts < windowMs)
  if (prev.length === 0) {
    map.delete(key)
    return false
  }
  map.set(key, prev)
  return prev.length >= maxCount
}

function recordWindowEvent(map, key, windowMs, now = Date.now()) {
  const prev = (map.get(key) || []).filter((ts) => now - ts < windowMs)
  prev.push(now)
  map.set(key, prev)
}

function pruneWindowMap(map, windowMs, now) {
  for (const [key, timestamps] of map.entries()) {
    const kept = timestamps.filter((ts) => now - ts < windowMs)
    if (kept.length === 0) map.delete(key)
    else map.set(key, kept)
  }
}

export function createSyncServer(options = {}) {
  const dataDir = resolve(options.dataDir || process.env.SYNC_DATA_DIR || './data')
  const vaultsDir = join(dataDir, 'vaults')
  const nodeName = options.nodeName || process.env.SYNC_NODE_NAME || 'aliyun'
  const trustProxy =
    options.trustProxy !== undefined
      ? Boolean(options.trustProxy)
      : process.env.SYNC_TRUST_PROXY === '1' || process.env.SYNC_TRUST_PROXY === 'true'

  const maxActiveSlots = options.maxActiveSlots ?? DEFAULT_MAX_ACTIVE_SLOTS
  const maxTotalSlotBytes = options.maxTotalSlotBytes ?? DEFAULT_MAX_TOTAL_SLOT_BYTES
  const maxActiveSlotsPerSubnet =
    options.maxActiveSlotsPerSubnet ?? DEFAULT_MAX_ACTIVE_SLOTS_PER_SUBNET
  const pullRateMaxPerIp = options.pullRateMaxPerIp ?? DEFAULT_PULL_RATE_MAX_PER_IP
  const pullRateMaxPerSubnet = options.pullRateMaxPerSubnet ?? DEFAULT_PULL_RATE_MAX_PER_SUBNET
  const pushRateMaxPerIp = options.pushRateMaxPerIp ?? DEFAULT_PUSH_RATE_MAX_PER_IP
  const pushRateMaxPerSubnet = options.pushRateMaxPerSubnet ?? DEFAULT_PUSH_RATE_MAX_PER_SUBNET
  const globalPushRateMax = options.globalPushRateMax ?? DEFAULT_GLOBAL_PUSH_RATE_MAX
  const slotRateMaxPerCode = options.slotRateMaxPerCode ?? DEFAULT_SLOT_RATE_MAX_PER_CODE
  const maxVaultCreatesPerIp = options.maxVaultCreatesPerIp ?? DEFAULT_VAULT_CREATE_MAX_PER_IP
  const maxVaultCreatesPerSubnet =
    options.maxVaultCreatesPerSubnet ?? DEFAULT_VAULT_CREATE_MAX_PER_SUBNET
  const globalVaultCreateMax = options.globalVaultCreateMax ?? DEFAULT_GLOBAL_VAULT_CREATE_MAX
  const maxVaultAuthFailsPerIp = options.maxVaultAuthFailsPerIp ?? DEFAULT_VAULT_AUTH_FAIL_MAX_PER_IP
  const maxTotalVaults = options.maxTotalVaults ?? DEFAULT_MAX_TOTAL_VAULTS
  const maxTotalVaultBytes = options.maxTotalVaultBytes ?? DEFAULT_MAX_TOTAL_VAULT_BYTES
  const vaultIdleTtlMs = options.vaultIdleTtlMs ?? DEFAULT_VAULT_IDLE_TTL_MS

  /** @type {Map<string, { envelope: unknown, byteLength: number, expiresAt: number, subnetKey: string }>} */
  const slots = new Map()
  let totalSlotBytes = 0

  /** @type {Map<string, number[]>} */
  const pullAttemptsByIp = new Map()
  /** @type {Map<string, number[]>} */
  const pullAttemptsBySubnet = new Map()
  /** @type {Map<string, number[]>} */
  const pushAttemptsByIp = new Map()
  /** @type {Map<string, number[]>} */
  const pushAttemptsBySubnet = new Map()
  /** @type {Map<string, number[]>} */
  const globalPushAttempts = new Map()
  /** @type {Map<string, number[]>} */
  const slotAttemptsByCode = new Map()
  /** @type {Map<string, number[]>} */
  const vaultCreatesByIp = new Map()
  /** @type {Map<string, number[]>} */
  const vaultCreatesBySubnet = new Map()
  /** @type {Map<string, number[]>} */
  const globalVaultCreates = new Map()
  /** @type {Map<string, number[]>} */
  const vaultAuthFailsByIp = new Map()

  /** @type {Map<string, Promise<unknown>>} */
  const vaultLocks = new Map()
  /** @type {Map<string, { bytes: number, lastAccessedAt: number }>} */
  const vaultMeta = new Map()
  let totalVaultBytes = 0

  let initPromise = null
  async function ensureVaultsDir() {
    if (!initPromise) {
      initPromise = (async () => {
        await mkdir(vaultsDir, { recursive: true })
        const entries = await readdir(vaultsDir, { withFileTypes: true }).catch(() => [])
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith('.json')) continue
          const vaultId = entry.name.slice(0, -'.json'.length)
          if (!VAULT_ID_RE.test(vaultId)) continue
          try {
            const info = await stat(join(vaultsDir, entry.name))
            vaultMeta.set(vaultId, { bytes: info.size, lastAccessedAt: info.mtimeMs })
            totalVaultBytes += info.size
          } catch {
            // ignore vanished files
          }
        }
      })()
    }
    await initPromise
  }

  function deleteSlot(slotId) {
    const existing = slots.get(slotId)
    if (!existing) return
    slots.delete(slotId)
    totalSlotBytes = Math.max(0, totalSlotBytes - existing.byteLength)
  }

  function sweepExpiredSlots(now = Date.now()) {
    for (const [k, v] of slots.entries()) {
      if (v.expiresAt <= now) {
        deleteSlot(k)
      }
    }
  }

  async function sweepIdleVaults(now = Date.now()) {
    await ensureVaultsDir()
    const staleIds = []
    for (const [vaultId, meta] of vaultMeta.entries()) {
      if (now - meta.lastAccessedAt >= vaultIdleTtlMs) {
        staleIds.push(vaultId)
      }
    }
    for (const vaultId of staleIds) {
      await withVaultLock(vaultId, async () => {
        const currentMeta = vaultMeta.get(vaultId)
        if (!currentMeta || now - currentMeta.lastAccessedAt < vaultIdleTtlMs) return
        await rm(join(vaultsDir, `${vaultId}.json`), { force: true }).catch(() => undefined)
        totalVaultBytes = Math.max(0, totalVaultBytes - currentMeta.bytes)
        vaultMeta.delete(vaultId)
      })
    }
  }

  async function withVaultLock(vaultId, fn) {
    const prev = vaultLocks.get(vaultId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(fn)
    vaultLocks.set(vaultId, next)
    try {
      return await next
    } finally {
      if (vaultLocks.get(vaultId) === next) {
        vaultLocks.delete(vaultId)
      }
    }
  }

  async function readVault(vaultId) {
    await ensureVaultsDir()
    try {
      const filePath = join(vaultsDir, `${vaultId}.json`)
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      const byteLen = Buffer.byteLength(raw, 'utf8')
      const now = Date.now()
      const prevMeta = vaultMeta.get(vaultId)
      if (!prevMeta) {
        vaultMeta.set(vaultId, { bytes: byteLen, lastAccessedAt: now })
        totalVaultBytes += byteLen
      } else {
        prevMeta.lastAccessedAt = now
      }
      if (parsed && typeof parsed === 'object' && now - (parsed.lastAccessedAt ?? parsed.updatedAt ?? now) >= vaultIdleTtlMs) {
        await rm(filePath, { force: true }).catch(() => undefined)
        totalVaultBytes = Math.max(0, totalVaultBytes - (vaultMeta.get(vaultId)?.bytes ?? 0))
        vaultMeta.delete(vaultId)
        return null
      }
      return parsed
    } catch {
      return null
    }
  }

  async function writeVault(vaultId, record) {
    await ensureVaultsDir()
    const serialized = JSON.stringify(record)
    const byteLen = Buffer.byteLength(serialized, 'utf8')
    const filePath = join(vaultsDir, `${vaultId}.json`)
    const tmpPath = `${filePath}.${Date.now()}.tmp`
    await writeFile(tmpPath, serialized, 'utf8')
    await rename(tmpPath, filePath)
    const prevMeta = vaultMeta.get(vaultId)
    if (prevMeta) {
      totalVaultBytes = Math.max(0, totalVaultBytes - prevMeta.bytes) + byteLen
      prevMeta.bytes = byteLen
      prevMeta.lastAccessedAt = record.lastAccessedAt ?? record.updatedAt ?? Date.now()
    } else {
      vaultMeta.set(vaultId, {
        bytes: byteLen,
        lastAccessedAt: record.lastAccessedAt ?? record.updatedAt ?? Date.now(),
      })
      totalVaultBytes += byteLen
    }
  }

  const sweepTimer = setInterval(() => {
    const now = Date.now()
    sweepExpiredSlots(now)
    pruneWindowMap(pullAttemptsByIp, PULL_RATE_WINDOW_MS, now)
    pruneWindowMap(pullAttemptsBySubnet, PULL_RATE_WINDOW_MS, now)
    pruneWindowMap(pushAttemptsByIp, PUSH_RATE_WINDOW_MS, now)
    pruneWindowMap(pushAttemptsBySubnet, PUSH_RATE_WINDOW_MS, now)
    pruneWindowMap(globalPushAttempts, PUSH_RATE_WINDOW_MS, now)
    pruneWindowMap(slotAttemptsByCode, SLOT_RATE_WINDOW_MS, now)
    pruneWindowMap(vaultCreatesByIp, VAULT_CREATE_WINDOW_MS, now)
    pruneWindowMap(vaultCreatesBySubnet, VAULT_CREATE_WINDOW_MS, now)
    pruneWindowMap(globalVaultCreates, VAULT_CREATE_WINDOW_MS, now)
    pruneWindowMap(vaultAuthFailsByIp, VAULT_AUTH_FAIL_WINDOW_MS, now)
    void sweepIdleVaults(now)
  }, Math.min(60_000, Math.max(50, vaultIdleTtlMs)))
  sweepTimer.unref?.()

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS)
        res.end()
        return
      }

      const url = new URL(req.url || '/', 'http://localhost')
      const clientIp = getClientIp(req, trustProxy)
      const clientSubnet = getClientSubnetKey(clientIp)

      if (req.method === 'GET' && url.pathname === '/health') {
        jsonResponse(res, { ok: true, service: 'mulspace-sync', version: 2, node: nodeName })
        return
      }

      if (req.method === 'POST' && url.pathname === '/v1/sync/push') {
        if (
          !checkSlidingWindow(pushAttemptsByIp, clientIp, pushRateMaxPerIp, PUSH_RATE_WINDOW_MS) ||
          !checkSlidingWindow(
            pushAttemptsBySubnet,
            clientSubnet,
            pushRateMaxPerSubnet,
            PUSH_RATE_WINDOW_MS,
          ) ||
          !checkSlidingWindow(
            globalPushAttempts,
            '__global__',
            globalPushRateMax,
            PUSH_RATE_WINDOW_MS,
          )
        ) {
          jsonResponse(res, { error: '推送配对码过于频繁，请 1 分钟后再试' }, 429)
          return
        }

        const body = await readJsonBody(req, MAX_SLOT_BYTES)
        if (typeof body.slotId !== 'string' || !SLOT_ID_RE.test(body.slotId)) {
          jsonResponse(res, { error: '无效的 slotId' }, 400)
          return
        }
        if (
          !checkSlidingWindow(
            slotAttemptsByCode,
            body.slotId,
            slotRateMaxPerCode,
            SLOT_RATE_WINDOW_MS,
          )
        ) {
          jsonResponse(res, { error: '该配对口令操作过于频繁，请稍后再试' }, 429)
          return
        }
        if (!body.envelope || typeof body.envelope !== 'object') {
          jsonResponse(res, { error: '缺少加密信封 envelope' }, 400)
          return
        }

        const now = Date.now()
        sweepExpiredSlots(now)

        const existing = slots.get(body.slotId)
        if (existing && existing.expiresAt > now) {
          jsonResponse(res, { error: '该同步槽位已被占用，请重新生成' }, 409)
          return
        }

        let subnetActiveCount = 0
        for (const s of slots.values()) {
          if (s.subnetKey === clientSubnet) subnetActiveCount += 1
        }
        if (subnetActiveCount >= maxActiveSlotsPerSubnet) {
          jsonResponse(res, { error: '当前网段活跃配对槽位已达上限，请稍后再试' }, 429)
          return
        }

        const entryBytes = Buffer.byteLength(JSON.stringify(body.envelope), 'utf8')
        if (slots.size >= maxActiveSlots || totalSlotBytes + entryBytes > maxTotalSlotBytes) {
          jsonResponse(res, { error: '同步中转服务暂时繁忙，请稍后重试' }, 503)
          return
        }

        const ttlSeconds =
          typeof body.ttlSeconds === 'number' && body.ttlSeconds >= 60 && body.ttlSeconds <= 600
            ? Math.trunc(body.ttlSeconds)
            : DEFAULT_TTL_SECONDS

        slots.set(body.slotId, {
          envelope: body.envelope,
          byteLength: entryBytes,
          expiresAt: now + ttlSeconds * 1000,
          subnetKey: clientSubnet,
        })
        totalSlotBytes += entryBytes

        jsonResponse(res, { ok: true, expiresInSeconds: ttlSeconds })
        return
      }

      if (req.method === 'POST' && url.pathname === '/v1/sync/pull') {
        if (
          !checkSlidingWindow(pullAttemptsByIp, clientIp, pullRateMaxPerIp, PULL_RATE_WINDOW_MS) ||
          !checkSlidingWindow(
            pullAttemptsBySubnet,
            clientSubnet,
            pullRateMaxPerSubnet,
            PULL_RATE_WINDOW_MS,
          )
        ) {
          jsonResponse(res, { error: '尝试过于频繁，请 1 分钟后再试' }, 429)
          return
        }

        const body = await readJsonBody(req, 16 * 1024)
        if (typeof body.slotId !== 'string' || !SLOT_ID_RE.test(body.slotId)) {
          jsonResponse(res, { error: '无效的 slotId' }, 400)
          return
        }
        if (
          !checkSlidingWindow(
            slotAttemptsByCode,
            body.slotId,
            slotRateMaxPerCode,
            SLOT_RATE_WINDOW_MS,
          )
        ) {
          jsonResponse(res, { error: '该配对口令尝试过于频繁，请 1 分钟后再试' }, 429)
          return
        }

        const entry = slots.get(body.slotId)
        if (!entry || entry.expiresAt <= Date.now()) {
          deleteSlot(body.slotId)
          jsonResponse(res, { error: '配对口令不存在或已过期' }, 404)
          return
        }

        // Unconditional burn-after-read regardless of client request fields.
        deleteSlot(body.slotId)
        jsonResponse(res, { ok: true, envelope: entry.envelope })
        return
      }

      const vaultMatch = /^\/v1\/vault\/([a-f0-9]{32,64})$/.exec(url.pathname)
      if (vaultMatch) {
        const vaultId = vaultMatch[1]
        if (!VAULT_ID_RE.test(vaultId)) {
          jsonResponse(res, { error: '无效的 vaultId' }, 400)
          return
        }
        if (
          isWindowBlocked(
            vaultAuthFailsByIp,
            clientIp,
            maxVaultAuthFailsPerIp,
            VAULT_AUTH_FAIL_WINDOW_MS,
          )
        ) {
          jsonResponse(res, { error: '同步密钥验证失败次数过多，请 1 分钟后再试' }, 429)
          return
        }

        const token = extractBearerToken(req)
        if (!token) {
          jsonResponse(res, { error: '缺少同步授权令牌' }, 401)
          return
        }
        const tokenHash = sha256Hex(token)

        if (req.method === 'GET') {
          const existing = await withVaultLock(vaultId, () => readVault(vaultId))
          if (!existing) {
            jsonResponse(res, { error: '同步库尚未初始化' }, 404)
            return
          }
          if (!safeEqualHex(existing.tokenHash, tokenHash)) {
            recordWindowEvent(vaultAuthFailsByIp, clientIp, VAULT_AUTH_FAIL_WINDOW_MS)
            jsonResponse(res, { error: '同步密钥验证失败' }, 403)
            return
          }
          const sinceParam = Number(url.searchParams.get('sinceRevision') ?? '-1')
          if (Number.isFinite(sinceParam) && sinceParam >= existing.revision) {
            res.writeHead(204, CORS_HEADERS)
            res.end()
            return
          }
          jsonResponse(res, {
            ok: true,
            revision: existing.revision,
            updatedAt: existing.updatedAt,
            envelope: existing.envelope,
          })
          return
        }

        if (req.method === 'PUT') {
          const body = await readJsonBody(req, MAX_VAULT_BYTES)
          if (!body.envelope || typeof body.envelope !== 'object') {
            jsonResponse(res, { error: '缺少加密数据 envelope' }, 400)
            return
          }
          const expectedRevision =
            typeof body.expectedRevision === 'number' && Number.isFinite(body.expectedRevision)
              ? Math.trunc(body.expectedRevision)
              : 0
          const minRevision =
            typeof body.minRevision === 'number' && Number.isFinite(body.minRevision)
              ? Math.trunc(body.minRevision)
              : 1
          const force = body.force === true

          const result = await withVaultLock(vaultId, async () => {
            const current = await readVault(vaultId)
            const now = Date.now()
            if (!current) {
              await sweepIdleVaults(now)
              if (
                !checkSlidingWindow(
                  vaultCreatesByIp,
                  clientIp,
                  maxVaultCreatesPerIp,
                  VAULT_CREATE_WINDOW_MS,
                  now,
                ) ||
                !checkSlidingWindow(
                  vaultCreatesBySubnet,
                  clientSubnet,
                  maxVaultCreatesPerSubnet,
                  VAULT_CREATE_WINDOW_MS,
                  now,
                ) ||
                !checkSlidingWindow(
                  globalVaultCreates,
                  '__global__',
                  globalVaultCreateMax,
                  VAULT_CREATE_WINDOW_MS,
                  now,
                )
              ) {
                return { status: 429, payload: { error: '创建同步库过于频繁，请稍后再试' } }
              }

              const estimatedBytes = Buffer.byteLength(JSON.stringify(body.envelope), 'utf8') + 128
              if (
                vaultMeta.size >= maxTotalVaults ||
                totalVaultBytes + estimatedBytes > maxTotalVaultBytes
              ) {
                return { status: 503, payload: { error: '同步存储空间暂时已满，请稍后重试' } }
              }

              const revision = force && minRevision > 1 ? minRevision : 1
              const created = {
                tokenHash,
                revision,
                updatedAt: now,
                lastAccessedAt: now,
                envelope: body.envelope,
              }
              await writeVault(vaultId, created)
              return { status: 200, payload: { ok: true, revision, updatedAt: now } }
            }

            if (!safeEqualHex(current.tokenHash, tokenHash)) {
              recordWindowEvent(vaultAuthFailsByIp, clientIp, VAULT_AUTH_FAIL_WINDOW_MS, now)
              return { status: 403, payload: { error: '同步密钥验证失败' } }
            }

            if (!force && expectedRevision !== current.revision) {
              return {
                status: 409,
                payload: {
                  error: 'conflict',
                  revision: current.revision,
                  updatedAt: current.updatedAt,
                  envelope: current.envelope,
                },
              }
            }

            const nextRevision =
              force && minRevision > current.revision ? minRevision : current.revision + 1
            await writeVault(vaultId, {
              tokenHash: current.tokenHash,
              revision: nextRevision,
              updatedAt: now,
              lastAccessedAt: now,
              envelope: body.envelope,
            })
            return { status: 200, payload: { ok: true, revision: nextRevision, updatedAt: now } }
          })

          jsonResponse(res, result.payload, result.status)
          return
        }
      }

      jsonResponse(res, { error: 'Not Found' }, 404)
    } catch (err) {
      const status = typeof err?.statusCode === 'number' ? err.statusCode : 500
      const extraHeaders = status === 413 ? { Connection: 'close' } : {}
      jsonResponse(
        res,
        { error: err instanceof Error ? err.message : 'Internal Server Error' },
        status,
        extraHeaders,
      )
    }
  })

  server.on('close', () => {
    clearInterval(sweepTimer)
  })

  return server
}

const isEntryPoint =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isEntryPoint) {
  const port = Number(process.env.PORT || 8787)
  const host = process.env.HOST || '0.0.0.0'
  const server = createSyncServer()
  server.listen(port, host, () => {
    console.log(`[mulspace-sync] listening on http://${host}:${port}`)
  })
}
