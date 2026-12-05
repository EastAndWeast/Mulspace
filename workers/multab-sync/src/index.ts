import { DurableObject } from 'cloudflare:workers'

export interface Env {
  SYNC_SLOTS: DurableObjectNamespace<SyncSlotDO>
  SYNC_VAULTS: DurableObjectNamespace<SyncVaultDO>
  RATE_LIMITER: DurableObjectNamespace<RateLimiterDO>
}

interface SlotRow {
  envelope: string
  expires_at: number
}

interface VaultRow {
  token_hash: string
  revision: number
  updated_at: number
  last_accessed_at: number
  envelope: string
}

const SLOT_ID_RE = /^[a-f0-9]{32,64}$/
const VAULT_ID_RE = /^[a-f0-9]{32,64}$/
const MAX_SLOT_BYTES = 512 * 1024
const MAX_PULL_BYTES = 16 * 1024
const MAX_VAULT_BYTES = 1024 * 1024
const DEFAULT_TTL_SECONDS = 300

const PULL_RATE_WINDOW_MS = 60_000
const PULL_RATE_MAX_PER_IP = 15
const PULL_RATE_MAX_PER_SUBNET = 80
const PUSH_RATE_WINDOW_MS = 60_000
const PUSH_RATE_MAX_PER_IP = 10
const PUSH_RATE_MAX_PER_SUBNET = 60
const GLOBAL_PUSH_RATE_MAX = 600
const SLOT_RATE_WINDOW_MS = 60_000
const SLOT_RATE_MAX_PER_CODE = 15
const VAULT_CREATE_WINDOW_MS = 60 * 60 * 1000
const VAULT_CREATE_MAX_PER_IP = 5
const VAULT_CREATE_MAX_PER_SUBNET = 50
const GLOBAL_VAULT_CREATE_MAX = 250
const VAULT_AUTH_FAIL_WINDOW_MS = 60_000
const VAULT_AUTH_FAIL_MAX_PER_IP = 15
const VAULT_IDLE_TTL_MS = 90 * 24 * 60 * 60 * 1000
const RATE_EVENT_RETENTION_MS = 60 * 60 * 1000

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  })
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('Authorization')
  if (!auth) return null
  const match = /^Bearer\s+([^\s]{16,256})$/i.exec(auth.trim())
  return match?.[1] ?? null
}

/** Normalizes client IPs and aggregates IPv6 addresses to /64 prefixes to prevent address-rotation bypass. */
export function normalizeClientIpKey(rawIp: string): string {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() || ''
  if (!cleaned) return 'unknown'
  const v4Mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(cleaned)
  if (v4Mapped?.[1]) return v4Mapped[1]
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(cleaned)) return cleaned
  if (!cleaned.includes(':')) return cleaned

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

export function getClientSubnetKey(rawIp: string): string {
  const norm = normalizeClientIpKey(rawIp)
  const v4 = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(norm)
  if (v4?.[1]) return `${v4[1]}.0/24`
  return norm
}

function getClientIp(request: Request): string {
  // Trust only Cloudflare's verified edge header; never read spoofable X-Forwarded-For / X-Real-IP.
  const raw = request.headers.get('CF-Connecting-IP')?.trim() || 'unknown'
  return normalizeClientIpKey(raw)
}

async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }> {
  const headerLen = Number(request.headers.get('Content-Length') || '0')
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    return { ok: false, status: 413, error: `同步数据包超出 ${maxBytes} 字节限制` }
  }
  if (!request.body) {
    return { ok: true, text: '' }
  }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value || value.byteLength === 0) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return { ok: false, status: 413, error: `同步数据包超出 ${maxBytes} 字节限制` }
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, text: new TextDecoder().decode(merged) }
}

/** Single-slot SQLite Durable Object guaranteeing atomic burn-after-read and overwrite rejection. */
export class SyncSlotDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS slot (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          envelope TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        )
      `)
    })
  }

  async pushSlot(
    envelopeJson: string,
    ttlSeconds: number,
  ): Promise<{ status: number; payload: unknown }> {
    const now = Date.now()
    this.ctx.storage.sql.exec('DELETE FROM slot WHERE id = 1 AND expires_at <= ?', now)
    const existing = this.ctx.storage.sql
      .exec<{ id: number }>('SELECT id FROM slot WHERE id = 1')
      .toArray()
    if (existing.length > 0) {
      return { status: 409, payload: { error: '该同步槽位已被占用，请重新生成' } }
    }

    const expiresAt = now + ttlSeconds * 1000
    this.ctx.storage.sql.exec(
      'INSERT INTO slot (id, envelope, expires_at) VALUES (1, ?, ?)',
      envelopeJson,
      expiresAt,
    )
    await this.ctx.storage.setAlarm(expiresAt)
    return { status: 200, payload: { ok: true, expiresInSeconds: ttlSeconds } }
  }

  async pullSlot(): Promise<{ status: number; payload: unknown }> {
    const now = Date.now()
    const rows = this.ctx.storage.sql
      .exec<SlotRow>('SELECT envelope, expires_at FROM slot WHERE id = 1')
      .toArray()
    this.ctx.storage.sql.exec('DELETE FROM slot WHERE id = 1')
    await this.ctx.storage.deleteAlarm()

    const row = rows[0]
    if (!row || row.expires_at <= now) {
      return { status: 404, payload: { error: '配对口令不存在或已过期' } }
    }
    return { status: 200, payload: { ok: true, envelope: JSON.parse(row.envelope) as unknown } }
  }

  async alarm(): Promise<void> {
    const now = Date.now()
    this.ctx.storage.sql.exec('DELETE FROM slot WHERE id = 1 AND expires_at <= ?', now)
  }
}

/** Per-vault SQLite Durable Object providing strictly serialized optimistic locking and idle TTL. */
export class SyncVaultDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS vault (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          token_hash TEXT NOT NULL,
          revision INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_accessed_at INTEGER NOT NULL,
          envelope TEXT NOT NULL
        )
      `)
    })
  }

  async getVault(
    tokenHash: string,
    sinceRevision: number,
  ): Promise<{ status: number; payload?: unknown }> {
    const now = Date.now()
    const rows = this.ctx.storage.sql
      .exec<VaultRow>(
        'SELECT token_hash, revision, updated_at, last_accessed_at, envelope FROM vault WHERE id = 1',
      )
      .toArray()
    const row = rows[0]
    if (!row) {
      return { status: 404, payload: { error: '同步库尚未初始化' } }
    }
    if (now - row.last_accessed_at >= VAULT_IDLE_TTL_MS) {
      this.ctx.storage.sql.exec('DELETE FROM vault WHERE id = 1')
      await this.ctx.storage.deleteAlarm()
      return { status: 404, payload: { error: '同步库尚未初始化' } }
    }
    if (!safeEqualHex(row.token_hash, tokenHash)) {
      return { status: 403, payload: { error: '同步密钥验证失败' } }
    }

    this.ctx.storage.sql.exec('UPDATE vault SET last_accessed_at = ? WHERE id = 1', now)
    await this.ctx.storage.setAlarm(now + VAULT_IDLE_TTL_MS)

    if (Number.isFinite(sinceRevision) && sinceRevision >= row.revision) {
      return { status: 204 }
    }
    return {
      status: 200,
      payload: {
        ok: true,
        revision: row.revision,
        updatedAt: row.updated_at,
        envelope: JSON.parse(row.envelope) as unknown,
      },
    }
  }

  async putVault(
    tokenHash: string,
    expectedRevision: number,
    minRevision: number,
    force: boolean,
    envelopeJson: string,
  ): Promise<{ status: number; created: boolean; payload: unknown }> {
    const now = Date.now()
    const rows = this.ctx.storage.sql
      .exec<VaultRow>(
        'SELECT token_hash, revision, updated_at, last_accessed_at, envelope FROM vault WHERE id = 1',
      )
      .toArray()
    let row = rows[0]
    if (row && now - row.last_accessed_at >= VAULT_IDLE_TTL_MS) {
      this.ctx.storage.sql.exec('DELETE FROM vault WHERE id = 1')
      row = undefined
    }

    if (!row) {
      const revision = force && minRevision > 1 ? minRevision : 1
      this.ctx.storage.sql.exec(
        'INSERT INTO vault (id, token_hash, revision, updated_at, last_accessed_at, envelope) VALUES (1, ?, ?, ?, ?, ?)',
        tokenHash,
        revision,
        now,
        now,
        envelopeJson,
      )
      await this.ctx.storage.setAlarm(now + VAULT_IDLE_TTL_MS)
      return {
        status: 200,
        created: true,
        payload: { ok: true, revision, updatedAt: now },
      }
    }

    if (!safeEqualHex(row.token_hash, tokenHash)) {
      return {
        status: 403,
        created: false,
        payload: { error: '同步密钥验证失败' },
      }
    }

    if (!force && expectedRevision !== row.revision) {
      return {
        status: 409,
        created: false,
        payload: {
          error: 'conflict',
          revision: row.revision,
          updatedAt: row.updated_at,
          envelope: JSON.parse(row.envelope) as unknown,
        },
      }
    }

    const nextRevision = force && minRevision > row.revision ? minRevision : row.revision + 1
    this.ctx.storage.sql.exec(
      'UPDATE vault SET revision = ?, updated_at = ?, last_accessed_at = ?, envelope = ? WHERE id = 1',
      nextRevision,
      now,
      now,
      envelopeJson,
    )
    await this.ctx.storage.setAlarm(now + VAULT_IDLE_TTL_MS)
    return {
      status: 200,
      created: false,
      payload: { ok: true, revision: nextRevision, updatedAt: now },
    }
  }

  async alarm(): Promise<void> {
    const cutoff = Date.now() - VAULT_IDLE_TTL_MS
    this.ctx.storage.sql.exec('DELETE FROM vault WHERE id = 1 AND last_accessed_at <= ?', cutoff)
  }
}

/** Per-IP SQLite Durable Object tracking sliding-window rate limits and creation quotas. */
export class RateLimiterDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          bucket TEXT NOT NULL,
          ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_bucket_ts ON events(bucket, ts);
      `)
    })
  }

  async checkAndRecord(bucket: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now()
    const cutoff = now - windowMs
    this.ctx.storage.sql.exec('DELETE FROM events WHERE bucket = ? AND ts <= ?', bucket, cutoff)
    const countRow = this.ctx.storage.sql
      .exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM events WHERE bucket = ?', bucket)
      .one()
    if (countRow.cnt >= limit) {
      return false
    }
    this.ctx.storage.sql.exec('INSERT INTO events (bucket, ts) VALUES (?, ?)', bucket, now)
    await this.ctx.storage.setAlarm(now + RATE_EVENT_RETENTION_MS)
    return true
  }

  async isBlocked(bucket: string, limit: number, windowMs: number): Promise<boolean> {
    const cutoff = Date.now() - windowMs
    this.ctx.storage.sql.exec('DELETE FROM events WHERE bucket = ? AND ts <= ?', bucket, cutoff)
    const countRow = this.ctx.storage.sql
      .exec<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM events WHERE bucket = ?', bucket)
      .one()
    return countRow.cnt >= limit
  }

  async record(bucket: string, windowMs: number): Promise<void> {
    const now = Date.now()
    this.ctx.storage.sql.exec('DELETE FROM events WHERE bucket = ? AND ts <= ?', bucket, now - windowMs)
    this.ctx.storage.sql.exec('INSERT INTO events (bucket, ts) VALUES (?, ?)', bucket, now)
    await this.ctx.storage.setAlarm(now + RATE_EVENT_RETENTION_MS)
  }

  async releaseLatest(bucket: string): Promise<void> {
    this.ctx.storage.sql.exec(
      'DELETE FROM events WHERE id = (SELECT id FROM events WHERE bucket = ? ORDER BY id DESC LIMIT 1)',
      bucket,
    )
  }

  async alarm(): Promise<void> {
    const cutoff = Date.now() - RATE_EVENT_RETENTION_MS
    this.ctx.storage.sql.exec('DELETE FROM events WHERE ts <= ?', cutoff)
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    const url = new URL(request.url)

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({ ok: true, service: 'mulspace-sync', version: 2, node: 'cloudflare' })
    }

    const clientIp = getClientIp(request)
    const subnetKey = getClientSubnetKey(clientIp)
    const limiter = env.RATE_LIMITER.getByName(clientIp)
    const subnetLimiter = env.RATE_LIMITER.getByName(`subnet:${subnetKey}`)
    const globalLimiter = env.RATE_LIMITER.getByName('__global__')

    if (request.method === 'POST' && url.pathname === '/v1/sync/push') {
      const [ipAllowed, subnetAllowed, globalAllowed] = await Promise.all([
        limiter.checkAndRecord('push', PUSH_RATE_MAX_PER_IP, PUSH_RATE_WINDOW_MS),
        subnetLimiter.checkAndRecord('push-subnet', PUSH_RATE_MAX_PER_SUBNET, PUSH_RATE_WINDOW_MS),
        globalLimiter.checkAndRecord('push-global', GLOBAL_PUSH_RATE_MAX, PUSH_RATE_WINDOW_MS),
      ])
      if (!ipAllowed || !subnetAllowed || !globalAllowed) {
        return jsonResponse({ error: '推送配对码过于频繁，请 1 分钟后再试' }, 429)
      }

      const rawResult = await readBoundedText(request, MAX_SLOT_BYTES)
      if (!rawResult.ok) {
        return jsonResponse({ error: rawResult.error }, rawResult.status)
      }

      let body: {
        slotId?: unknown
        envelope?: unknown
        ttlSeconds?: unknown
      }
      try {
        body = JSON.parse(rawResult.text || '{}') as typeof body
      } catch {
        return jsonResponse({ error: '请求体 JSON 格式无效' }, 400)
      }

      if (typeof body.slotId !== 'string' || !SLOT_ID_RE.test(body.slotId)) {
        return jsonResponse({ error: '无效的 slotId' }, 400)
      }
      const codeLimiter = env.RATE_LIMITER.getByName(`slot:${body.slotId}`)
      if (
        !(await codeLimiter.checkAndRecord('slot-op', SLOT_RATE_MAX_PER_CODE, SLOT_RATE_WINDOW_MS))
      ) {
        return jsonResponse({ error: '该配对口令操作过于频繁，请稍后再试' }, 429)
      }
      if (!body.envelope || typeof body.envelope !== 'object') {
        return jsonResponse({ error: '缺少加密信封 envelope' }, 400)
      }

      const ttl =
        typeof body.ttlSeconds === 'number' && body.ttlSeconds >= 60 && body.ttlSeconds <= 600
          ? Math.trunc(body.ttlSeconds)
          : DEFAULT_TTL_SECONDS

      const slotStub = env.SYNC_SLOTS.getByName(body.slotId)
      const res = await slotStub.pushSlot(JSON.stringify(body.envelope), ttl)
      return jsonResponse(res.payload, res.status)
    }

    if (request.method === 'POST' && url.pathname === '/v1/sync/pull') {
      const [ipAllowed, subnetAllowed] = await Promise.all([
        limiter.checkAndRecord('pull', PULL_RATE_MAX_PER_IP, PULL_RATE_WINDOW_MS),
        subnetLimiter.checkAndRecord('pull-subnet', PULL_RATE_MAX_PER_SUBNET, PULL_RATE_WINDOW_MS),
      ])
      if (!ipAllowed || !subnetAllowed) {
        return jsonResponse({ error: '尝试过于频繁，请 1 分钟后再试' }, 429)
      }

      const rawResult = await readBoundedText(request, MAX_PULL_BYTES)
      if (!rawResult.ok) {
        return jsonResponse({ error: rawResult.error }, rawResult.status)
      }

      let body: { slotId?: unknown }
      try {
        body = JSON.parse(rawResult.text || '{}') as { slotId?: unknown }
      } catch {
        return jsonResponse({ error: '请求体 JSON 格式无效' }, 400)
      }

      if (typeof body.slotId !== 'string' || !SLOT_ID_RE.test(body.slotId)) {
        return jsonResponse({ error: '无效的 slotId' }, 400)
      }
      const codeLimiter = env.RATE_LIMITER.getByName(`slot:${body.slotId}`)
      if (
        !(await codeLimiter.checkAndRecord('slot-op', SLOT_RATE_MAX_PER_CODE, SLOT_RATE_WINDOW_MS))
      ) {
        return jsonResponse({ error: '该配对口令尝试过于频繁，请 1 分钟后再试' }, 429)
      }

      const slotStub = env.SYNC_SLOTS.getByName(body.slotId)
      const res = await slotStub.pullSlot()
      return jsonResponse(res.payload, res.status)
    }

    const vaultMatch = /^\/v1\/vault\/([a-f0-9]{32,64})$/.exec(url.pathname)
    if (vaultMatch) {
      const vaultId = vaultMatch[1]!
      if (!VAULT_ID_RE.test(vaultId)) {
        return jsonResponse({ error: '无效的 vaultId' }, 400)
      }
      if (
        await limiter.isBlocked(
          'vault-auth-fail',
          VAULT_AUTH_FAIL_MAX_PER_IP,
          VAULT_AUTH_FAIL_WINDOW_MS,
        )
      ) {
        return jsonResponse({ error: '同步密钥验证失败次数过多，请 1 分钟后再试' }, 429)
      }

      const token = extractBearerToken(request)
      if (!token) {
        return jsonResponse({ error: '缺少同步授权令牌' }, 401)
      }
      const tokenHash = await sha256Hex(token)
      const vaultStub = env.SYNC_VAULTS.getByName(vaultId)

      if (request.method === 'GET') {
        const sinceParam = Number(url.searchParams.get('sinceRevision') ?? '-1')
        const res = await vaultStub.getVault(tokenHash, sinceParam)
        if (res.status === 403) {
          await limiter.record('vault-auth-fail', VAULT_AUTH_FAIL_WINDOW_MS)
        }
        if (res.status === 204) {
          return new Response(null, { status: 204, headers: CORS_HEADERS })
        }
        return jsonResponse(res.payload, res.status)
      }

      if (request.method === 'PUT') {
        const rawResult = await readBoundedText(request, MAX_VAULT_BYTES)
        if (!rawResult.ok) {
          return jsonResponse({ error: rawResult.error }, rawResult.status)
        }

        let body: {
          expectedRevision?: unknown
          minRevision?: unknown
          force?: unknown
          envelope?: unknown
        }
        try {
          body = JSON.parse(rawResult.text || '{}') as typeof body
        } catch {
          return jsonResponse({ error: '请求体 JSON 格式无效' }, 400)
        }
        if (!body.envelope || typeof body.envelope !== 'object') {
          return jsonResponse({ error: '缺少加密数据 envelope' }, 400)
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

        let reservedCreateQuota = false
        if (expectedRevision === 0) {
          // Atomically reserve creation quotas inside Durable Objects before calling SyncVaultDO
          // so concurrent creates cannot race past isBlocked().
          const ipAllowed = await limiter.checkAndRecord(
            'vault-create',
            VAULT_CREATE_MAX_PER_IP,
            VAULT_CREATE_WINDOW_MS,
          )
          if (!ipAllowed) {
            return jsonResponse({ error: '创建同步库过于频繁，请稍后再试' }, 429)
          }
          const subnetAllowed = await subnetLimiter.checkAndRecord(
            'vault-create-subnet',
            VAULT_CREATE_MAX_PER_SUBNET,
            VAULT_CREATE_WINDOW_MS,
          )
          if (!subnetAllowed) {
            await limiter.releaseLatest('vault-create')
            return jsonResponse({ error: '当前网段创建同步库过于频繁，请稍后再试' }, 429)
          }
          const globalAllowed = await globalLimiter.checkAndRecord(
            'vault-create-global',
            GLOBAL_VAULT_CREATE_MAX,
            VAULT_CREATE_WINDOW_MS,
          )
          if (!globalAllowed) {
            await Promise.all([
              limiter.releaseLatest('vault-create'),
              subnetLimiter.releaseLatest('vault-create-subnet'),
            ])
            return jsonResponse({ error: '全局新建同步库已达临时上限，请稍后再试' }, 429)
          }
          reservedCreateQuota = true
        }

        const res = await vaultStub.putVault(
          tokenHash,
          expectedRevision,
          minRevision,
          force,
          JSON.stringify(body.envelope),
        )
        if (reservedCreateQuota && !res.created) {
          await Promise.all([
            limiter.releaseLatest('vault-create'),
            subnetLimiter.releaseLatest('vault-create-subnet'),
            globalLimiter.releaseLatest('vault-create-global'),
          ])
        }
        if (res.status === 403) {
          await limiter.record('vault-auth-fail', VAULT_AUTH_FAIL_WINDOW_MS)
        }
        return jsonResponse(res.payload, res.status)
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404)
  },
}
