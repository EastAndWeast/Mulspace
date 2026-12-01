import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const SLOT_ID_RE = /^[a-f0-9]{64}$/
const VAULT_ID_RE = /^[a-f0-9]{32,64}$/
const MAX_SLOT_BYTES = 512 * 1024
const MAX_VAULT_BYTES = 1024 * 1024
const MAX_ACTIVE_SLOTS = 10_000
const DEFAULT_TTL_SECONDS = 300
const PULL_RATE_WINDOW_MS = 60_000
const PULL_RATE_MAX_PER_IP = 15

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

function jsonResponse(res, data, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...CORS_HEADERS,
  })
  res.end(JSON.stringify(data))
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = []
    let total = 0
    let aborted = false

    req.on('data', (chunk) => {
      if (aborted) return
      total += chunk.length
      if (total > maxBytes) {
        aborted = true
        const err = new Error(`Payload exceeds ${maxBytes} bytes`)
        err.statusCode = 413
        rejectBody(err)
        req.destroy()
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

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for']
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim()
  }
  const realIp = req.headers['x-real-ip']
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim()
  }
  return req.socket?.remoteAddress || 'unknown'
}

function extractBearerToken(req) {
  const auth = req.headers.authorization
  if (typeof auth !== 'string') return null
  const match = /^Bearer\s+([^\s]{16,256})$/i.exec(auth.trim())
  return match ? match[1] : null
}

export function createSyncServer(options = {}) {
  const dataDir = resolve(options.dataDir || process.env.SYNC_DATA_DIR || './data')
  const vaultsDir = join(dataDir, 'vaults')
  const nodeName = options.nodeName || process.env.SYNC_NODE_NAME || 'aliyun'

  /** @type {Map<string, { envelope: unknown, expiresAt: number, burnAfterRead: boolean }>} */
  const slots = new Map()
  /** @type {Map<string, number[]>} */
  const pullAttemptsByIp = new Map()
  /** @type {Map<string, Promise<unknown>>} */
  const vaultLocks = new Map()

  let dirReady = false
  async function ensureVaultsDir() {
    if (dirReady) return
    await mkdir(vaultsDir, { recursive: true })
    dirReady = true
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
      const raw = await readFile(join(vaultsDir, `${vaultId}.json`), 'utf8')
      return JSON.parse(raw)
    } catch {
      return null
    }
  }

  async function writeVault(vaultId, record) {
    await ensureVaultsDir()
    const filePath = join(vaultsDir, `${vaultId}.json`)
    const tmpPath = `${filePath}.${Date.now()}.tmp`
    await writeFile(tmpPath, JSON.stringify(record), 'utf8')
    await rename(tmpPath, filePath)
  }

  const sweepTimer = setInterval(() => {
    const now = Date.now()
    for (const [k, v] of slots.entries()) {
      if (v.expiresAt <= now) slots.delete(k)
    }
    for (const [ip, timestamps] of pullAttemptsByIp.entries()) {
      const kept = timestamps.filter((ts) => now - ts < PULL_RATE_WINDOW_MS)
      if (kept.length === 0) pullAttemptsByIp.delete(ip)
      else pullAttemptsByIp.set(ip, kept)
    }
  }, 60_000)
  sweepTimer.unref?.()

  function checkPullRateLimit(ip) {
    const now = Date.now()
    const prev = (pullAttemptsByIp.get(ip) || []).filter((ts) => now - ts < PULL_RATE_WINDOW_MS)
    if (prev.length >= PULL_RATE_MAX_PER_IP) {
      pullAttemptsByIp.set(ip, prev)
      return false
    }
    prev.push(now)
    pullAttemptsByIp.set(ip, prev)
    return true
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS_HEADERS)
        res.end()
        return
      }

      const url = new URL(req.url || '/', 'http://localhost')

      if (req.method === 'GET' && url.pathname === '/health') {
        jsonResponse(res, { ok: true, service: 'mulspace-sync', version: 2, node: nodeName })
        return
      }

      if (req.method === 'POST' && url.pathname === '/v1/sync/push') {
        const body = await readJsonBody(req, MAX_SLOT_BYTES)
        if (typeof body.slotId !== 'string' || !SLOT_ID_RE.test(body.slotId)) {
          jsonResponse(res, { error: '无效的 slotId' }, 400)
          return
        }
        if (!body.envelope || typeof body.envelope !== 'object') {
          jsonResponse(res, { error: '缺少加密信封 envelope' }, 400)
          return
        }

        const now = Date.now()
        if (slots.size >= MAX_ACTIVE_SLOTS) {
          for (const [k, v] of slots.entries()) {
            if (v.expiresAt <= now) slots.delete(k)
          }
          if (slots.size >= MAX_ACTIVE_SLOTS) {
            const oldestKey = slots.keys().next().value
            if (oldestKey) slots.delete(oldestKey)
          }
        }

        const ttlSeconds =
          typeof body.ttlSeconds === 'number' && body.ttlSeconds >= 60 && body.ttlSeconds <= 600
            ? Math.trunc(body.ttlSeconds)
            : DEFAULT_TTL_SECONDS

        slots.set(body.slotId, {
          envelope: body.envelope,
          expiresAt: now + ttlSeconds * 1000,
          burnAfterRead: body.burnAfterRead !== false,
        })

        jsonResponse(res, { ok: true, expiresInSeconds: ttlSeconds })
        return
      }

      if (req.method === 'POST' && url.pathname === '/v1/sync/pull') {
        const ip = getClientIp(req)
        if (!checkPullRateLimit(ip)) {
          jsonResponse(res, { error: '尝试过于频繁，请 1 分钟后再试' }, 429)
          return
        }

        const body = await readJsonBody(req, 16 * 1024)
        if (typeof body.slotId !== 'string' || !SLOT_ID_RE.test(body.slotId)) {
          jsonResponse(res, { error: '无效的 slotId' }, 400)
          return
        }

        const entry = slots.get(body.slotId)
        if (!entry || entry.expiresAt <= Date.now()) {
          slots.delete(body.slotId)
          jsonResponse(res, { error: '同步码不存在或已过期' }, 404)
          return
        }

        if (entry.burnAfterRead) {
          slots.delete(body.slotId)
        }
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
              const revision = force && minRevision > 1 ? minRevision : 1
              const created = {
                tokenHash,
                revision,
                updatedAt: now,
                envelope: body.envelope,
              }
              await writeVault(vaultId, created)
              return { status: 200, payload: { ok: true, revision, updatedAt: now } }
            }

            if (!safeEqualHex(current.tokenHash, tokenHash)) {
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
      jsonResponse(
        res,
        { error: err instanceof Error ? err.message : 'Internal Server Error' },
        status,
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
