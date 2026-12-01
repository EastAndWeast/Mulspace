interface KvNamespaceLike {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
  delete?(key: string): Promise<void>
}

interface Env {
  MULTAB_SYNC_KV: KvNamespaceLike
}

interface StoredVaultRecord {
  tokenHash: string
  revision: number
  updatedAt: number
  envelope: unknown
}

const SLOT_ID_RE = /^[a-f0-9]{64}$/
const VAULT_ID_RE = /^[a-f0-9]{32,64}$/
const MAX_SLOT_BYTES = 512 * 1024
const MAX_VAULT_BYTES = 1024 * 1024
const DEFAULT_TTL_SECONDS = 300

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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    const url = new URL(request.url)

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({ ok: true, service: 'mulspace-sync', version: 2, node: 'cloudflare' })
    }

    if (request.method === 'POST' && url.pathname === '/v1/sync/push') {
      const rawText = await request.text()
      if (rawText.length > MAX_SLOT_BYTES) {
        return jsonResponse({ error: '同步数据包超出 512KB 限制' }, 413)
      }

      let body: {
        slotId?: unknown
        envelope?: unknown
        ttlSeconds?: unknown
        burnAfterRead?: unknown
      }
      try {
        body = JSON.parse(rawText) as typeof body
      } catch {
        return jsonResponse({ error: '请求体 JSON 格式无效' }, 400)
      }

      if (typeof body.slotId !== 'string' || !SLOT_ID_RE.test(body.slotId)) {
        return jsonResponse({ error: '无效的 slotId' }, 400)
      }
      if (!body.envelope || typeof body.envelope !== 'object') {
        return jsonResponse({ error: '缺少加密信封 envelope' }, 400)
      }

      const ttl =
        typeof body.ttlSeconds === 'number' && body.ttlSeconds >= 60 && body.ttlSeconds <= 600
          ? Math.trunc(body.ttlSeconds)
          : DEFAULT_TTL_SECONDS

      await env.MULTAB_SYNC_KV.put(
        `slot:${body.slotId}`,
        JSON.stringify({
          envelope: body.envelope,
          burnAfterRead: body.burnAfterRead !== false,
        }),
        { expirationTtl: ttl },
      )

      return jsonResponse({ ok: true, expiresInSeconds: ttl })
    }

    if (request.method === 'POST' && url.pathname === '/v1/sync/pull') {
      let body: { slotId?: unknown }
      try {
        body = (await request.json()) as { slotId?: unknown }
      } catch {
        return jsonResponse({ error: '请求体 JSON 格式无效' }, 400)
      }

      if (typeof body.slotId !== 'string' || !SLOT_ID_RE.test(body.slotId)) {
        return jsonResponse({ error: '无效的 slotId' }, 400)
      }

      const key = `slot:${body.slotId}`
      const stored = await env.MULTAB_SYNC_KV.get(key)
      if (!stored) {
        return jsonResponse({ error: '同步码不存在或已过期' }, 404)
      }

      const parsed = JSON.parse(stored) as { envelope?: unknown; burnAfterRead?: boolean }
      const envelope = parsed && 'envelope' in parsed ? parsed.envelope : parsed
      if (parsed?.burnAfterRead !== false && env.MULTAB_SYNC_KV.delete) {
        await env.MULTAB_SYNC_KV.delete(key)
      }

      return jsonResponse({ ok: true, envelope })
    }

    const vaultMatch = /^\/v1\/vault\/([a-f0-9]{32,64})$/.exec(url.pathname)
    if (vaultMatch) {
      const vaultId = vaultMatch[1]!
      if (!VAULT_ID_RE.test(vaultId)) {
        return jsonResponse({ error: '无效的 vaultId' }, 400)
      }
      const token = extractBearerToken(request)
      if (!token) {
        return jsonResponse({ error: '缺少同步授权令牌' }, 401)
      }
      const tokenHash = await sha256Hex(token)
      const kvKey = `vault:${vaultId}`

      if (request.method === 'GET') {
        const raw = await env.MULTAB_SYNC_KV.get(kvKey)
        if (!raw) {
          return jsonResponse({ error: '同步库尚未初始化' }, 404)
        }
        const record = JSON.parse(raw) as StoredVaultRecord
        if (!safeEqualHex(record.tokenHash, tokenHash)) {
          return jsonResponse({ error: '同步密钥验证失败' }, 403)
        }
        const sinceParam = Number(url.searchParams.get('sinceRevision') ?? '-1')
        if (Number.isFinite(sinceParam) && sinceParam >= record.revision) {
          return new Response(null, { status: 204, headers: CORS_HEADERS })
        }
        return jsonResponse({
          ok: true,
          revision: record.revision,
          updatedAt: record.updatedAt,
          envelope: record.envelope,
        })
      }

      if (request.method === 'PUT') {
        const rawText = await request.text()
        if (rawText.length > MAX_VAULT_BYTES) {
          return jsonResponse({ error: '同步数据包超出 1MB 限制' }, 413)
        }
        let body: {
          expectedRevision?: unknown
          minRevision?: unknown
          force?: unknown
          envelope?: unknown
        }
        try {
          body = JSON.parse(rawText) as typeof body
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

        const existingRaw = await env.MULTAB_SYNC_KV.get(kvKey)
        const now = Date.now()

        if (!existingRaw) {
          const revision = force && minRevision > 1 ? minRevision : 1
          const created: StoredVaultRecord = {
            tokenHash,
            revision,
            updatedAt: now,
            envelope: body.envelope,
          }
          await env.MULTAB_SYNC_KV.put(kvKey, JSON.stringify(created))
          return jsonResponse({ ok: true, revision, updatedAt: now })
        }

        const current = JSON.parse(existingRaw) as StoredVaultRecord
        if (!safeEqualHex(current.tokenHash, tokenHash)) {
          return jsonResponse({ error: '同步密钥验证失败' }, 403)
        }
        if (!force && expectedRevision !== current.revision) {
          return jsonResponse(
            {
              error: 'conflict',
              revision: current.revision,
              updatedAt: current.updatedAt,
              envelope: current.envelope,
            },
            409,
          )
        }

        const nextRevision =
          force && minRevision > current.revision ? minRevision : current.revision + 1
        const updated: StoredVaultRecord = {
          tokenHash: current.tokenHash,
          revision: nextRevision,
          updatedAt: now,
          envelope: body.envelope,
        }
        await env.MULTAB_SYNC_KV.put(kvKey, JSON.stringify(updated))
        return jsonResponse({ ok: true, revision: nextRevision, updatedAt: now })
      }
    }

    return jsonResponse({ error: 'Not Found' }, 404)
  },
}
