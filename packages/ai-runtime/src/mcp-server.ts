import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { McpHostConfig, McpHostStatus, Workspace, WorkspaceId } from '@wb/contracts'
import {
  detectHumanTakeoverNeeded,
  type ICdpAutomationBridge,
  type PageSnapshotResult,
} from './cdp-automation.js'
import { WorkspaceBoundaryGuard } from './security-guard.js'

class McpRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
    this.name = 'McpRpcError'
  }
}

interface JsonRpcRequest {
  jsonrpc?: string
  id?: string | number | null
  method: string
  params?: Record<string, unknown>
}

interface OAuthClientRecord {
  clientId: string
  redirectUris: string[]
  clientName?: string
}

interface OAuthCodeRecord {
  code: string
  clientId: string
  redirectUri: string
  codeChallenge: string
  expiresAt: number
}

interface OAuthTokenRecord {
  token: string
  clientId: string
  expiresAt: number
}

export type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

export interface BrowserMcpServerDeps {
  getConfig(): McpHostConfig
  listWorkspaces(): Workspace[]
  bridge: ICdpAutomationBridge
  guard: WorkspaceBoundaryGuard
}

const MCP_TOOLS = [
  {
    name: 'list_workspaces',
    description: '列出当前允许外部 Agent 访问的工作区 ID 与名称',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_tabs',
    description: '列出指定工作区内的所有标签页',
    inputSchema: {
      type: 'object',
      properties: { workspaceId: { type: 'string' } },
      required: ['workspaceId'],
    },
  },
  {
    name: 'open_tab',
    description: '在指定工作区打开一个新标签页（可选指定目标 URL 与是否立即切换激活）',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        url: { type: 'string' },
        activate: { type: 'boolean' },
      },
      required: ['workspaceId'],
    },
  },
  {
    name: 'switch_tab',
    description: '切换激活指定工作区内的某个标签页',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        tabId: { type: 'string' },
      },
      required: ['workspaceId', 'tabId'],
    },
  },
  {
    name: 'navigate',
    description: '控制指定工作区标签页导航到目标 URL',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        tabId: { type: 'string' },
        url: { type: 'string' },
      },
      required: ['workspaceId', 'url'],
    },
  },
  {
    name: 'get_page_snapshot',
    description: '获取指定工作区标签页的精简 Accessibility Tree 与文本摘要',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        tabId: { type: 'string' },
      },
      required: ['workspaceId'],
    },
  },
  {
    name: 'click_element',
    description: '点击快照中的指定元素 ref',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        tabId: { type: 'string' },
        ref: { type: 'string' },
      },
      required: ['workspaceId', 'ref'],
    },
  },
  {
    name: 'type_text',
    description: '向快照中的指定输入框 ref 输入文本',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        tabId: { type: 'string' },
        ref: { type: 'string' },
        text: { type: 'string' },
        submit: { type: 'boolean' },
      },
      required: ['workspaceId', 'ref', 'text'],
    },
  },
  {
    name: 'scroll_page',
    description: '滚动指定工作区标签页的网页视图',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        tabId: { type: 'string' },
        direction: { type: 'string', enum: ['up', 'down'] },
        amount: { type: 'number' },
      },
      required: ['workspaceId', 'direction'],
    },
  },
  {
    name: 'take_screenshot',
    description: '截取指定工作区标签页当前可视画面（返回 JPEG 图像）',
    inputSchema: {
      type: 'object',
      properties: {
        workspaceId: { type: 'string' },
        tabId: { type: 'string' },
      },
      required: ['workspaceId'],
    },
  },
]

const AUTH_FAIL_WINDOW_MS = 60_000
const MAX_AUTH_FAILURES_PER_WINDOW = 10
const OAUTH_CODE_TTL_MS = 60_000
const OAUTH_TOKEN_TTL_SECONDS = 86_400
const MAX_OAUTH_CLIENTS = 32
const MAX_OAUTH_CODES = 64
const MAX_OAUTH_TOKENS = 32
const ALLOWED_OAUTH_REDIRECT_DOMAINS = ['chatgpt.com', 'openai.com', 'claude.ai', 'anthropic.com']

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isAllowedOAuthRedirectUri(raw: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  const hostname = parsed.hostname.toLowerCase()
  if (parsed.protocol === 'http:') {
    return hostname === '127.0.0.1' || hostname === 'localhost'
  }
  if (parsed.protocol === 'https:') {
    return ALLOWED_OAUTH_REDIRECT_DOMAINS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
    )
  }
  return false
}

function evictOldestIfFull<K, V>(map: Map<K, V>, maxSize: number): void {
  while (map.size >= maxSize) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

async function readRequestBody(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<Buffer | null> {
  let totalBytes = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.byteLength
    if (totalBytes > maxBytes) {
      return null
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

export class BrowserMcpServer {
  private server: Server | null = null
  private listeningPort: number | null = null
  private lastError: string | undefined
  private publicOrigin: string | null = null
  private publicHost: string | null = null
  private pairingPin: string | null = null
  private readonly sessionIds = new Set<string>()
  private readonly authFailuresByIp = new Map<string, { count: number; resetAt: number }>()
  private readonly oauthClients = new Map<string, OAuthClientRecord>()
  private readonly oauthCodes = new Map<string, OAuthCodeRecord>()
  private readonly oauthTokens = new Map<string, OAuthTokenRecord>()

  constructor(private readonly deps: BrowserMcpServerDeps) {}

  getListeningPort(): number | null {
    return this.listeningPort
  }

  getPublicOrigin(): string | null {
    return this.publicOrigin
  }

  getPairingPin(): string | null {
    return this.pairingPin
  }

  setPublicTunnelOrigin(origin: string | null): { pairingPin: string | null } {
    if (!origin) {
      this.publicOrigin = null
      this.publicHost = null
      this.pairingPin = null
      this.revokeAllOAuthTokens()
      return { pairingPin: null }
    }
    let parsed: URL
    try {
      parsed = new URL(origin)
    } catch {
      throw new Error('无效的公网隧道地址')
    }
    if (parsed.protocol !== 'https:') {
      throw new Error('公网隧道地址必须使用 HTTPS 协议')
    }
    this.publicOrigin = parsed.origin
    this.publicHost = parsed.host.toLowerCase()
    this.pairingPin = String(randomInt(100_000, 1_000_000))
    return { pairingPin: this.pairingPin }
  }

  revokeAllOAuthTokens(): void {
    this.oauthCodes.clear()
    this.oauthTokens.clear()
    this.oauthClients.clear()
  }

  async start(): Promise<void> {
    const cfg = this.deps.getConfig()
    if (!cfg.enabled) {
      await this.stop()
      return
    }
    if (this.server && (cfg.port === 0 || this.listeningPort === cfg.port)) {
      return
    }
    await this.stop()

    this.server = createServer((req, res) => {
      void this.handleHttp(req, res)
    })

    await new Promise<void>((resolve) => {
      this.server!.once('error', (err) => {
        this.lastError = err.message
        resolve()
      })
      this.server!.listen(cfg.port, '127.0.0.1', () => {
        const addr = this.server?.address()
        this.listeningPort = typeof addr === 'object' && addr ? addr.port : cfg.port
        this.lastError = undefined
        resolve()
      })
    })
  }

  async stop(): Promise<void> {
    this.revokeAllOAuthTokens()
    this.sessionIds.clear()
    if (!this.server) return
    const srv = this.server
    this.server = null
    this.listeningPort = null
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }

  getStatus(): McpHostStatus {
    const config = this.deps.getConfig()
    const running = this.server !== null && this.listeningPort !== null
    const localEndpoint = running ? `http://127.0.0.1:${this.listeningPort}/mcp` : null
    const configuredEndpoint = localEndpoint ?? `http://127.0.0.1:${config.port || 19388}/mcp`
    const generic = JSON.stringify(
      {
        mcpServers: {
          mulspace: {
            url: configuredEndpoint,
            headers: {
              Authorization: `Bearer ${config.authToken}`,
            },
          },
        },
      },
      null,
      2,
    )
    const claude = generic
    const codex = [
      '[mcp_servers.mulspace]',
      `url = "${configuredEndpoint}"`,
      `http_headers = { Authorization = "Bearer ${config.authToken}" }`,
    ].join('\n')
    const chatgpt = this.publicOrigin
      ? [
          `ChatGPT 桌面端 / 网页端 → 设置 → Apps / Connectors → 添加自定义 MCP`,
          `MCP Server URL: ${this.publicOrigin}/mcp`,
          `认证方式 (Authentication): OAuth`,
          `6 位配对码: ${this.pairingPin ?? '（未生成）'}`,
        ].join('\n')
      : [
          `请先在上方点击「开启 ChatGPT 远程隧道」生成安全 HTTPS 地址和 6 位配对码，`,
          `再在 ChatGPT 桌面端 → 设置 → Apps / Connectors 中添加自定义 MCP（选择 OAuth）。`,
        ].join('\n')

    return {
      running,
      endpointUrl: localEndpoint,
      config,
      clientSnippet: generic,
      clientSnippets: {
        generic,
        codex,
        claude,
        chatgpt,
      },
      lastError: this.lastError,
    }
  }

  private getAllowedWorkspaces(): Workspace[] {
    const cfg = this.deps.getConfig()
    return this.deps
      .listWorkspaces()
      .filter((w) => cfg.allowedWorkspaceIds === 'all' || cfg.allowedWorkspaceIds.includes(w.id))
  }

  private assertWorkspaceAllowed(workspaceId: WorkspaceId): void {
    const cfg = this.deps.getConfig()
    if (cfg.allowedWorkspaceIds !== 'all' && !cfg.allowedWorkspaceIds.includes(workspaceId)) {
      throw new Error(`工作区 "${workspaceId}" 未授权给外部 MCP 客户端访问`)
    }
  }

  private resolveTargetTabId(workspaceId: WorkspaceId, tabId?: string): string {
    const resolved = tabId || this.deps.bridge.getActiveTabId(workspaceId)
    if (!resolved) {
      throw new Error(`工作区 "${workspaceId}" 当前没有可用标签页`)
    }
    const ownerWs = this.deps.bridge.getTabWorkspaceId(resolved)
    if (!ownerWs) {
      throw new Error('无法验证目标标签页所属工作区，已拒绝访问')
    }
    this.deps.guard.assertSameWorkspace(workspaceId, ownerWs)
    return resolved
  }

  private isRateLimited(remoteIp: string, res: ServerResponse): boolean {
    const now = Date.now()
    const failState = this.authFailuresByIp.get(remoteIp)
    if (!failState) return false
    if (now >= failState.resetAt) {
      this.authFailuresByIp.delete(remoteIp)
      return false
    }
    if (failState.count >= MAX_AUTH_FAILURES_PER_WINDOW) {
      const retryAfter = Math.max(1, Math.ceil((failState.resetAt - now) / 1000))
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'Retry-After': String(retryAfter),
      })
      res.end(JSON.stringify({ error: 'Too Many Requests: repeated authentication failures' }))
      return true
    }
    return false
  }

  private recordAuthFailure(remoteIp: string): void {
    const now = Date.now()
    const cur = this.authFailuresByIp.get(remoteIp)
    if (!cur || now >= cur.resetAt) {
      this.authFailuresByIp.set(remoteIp, { count: 1, resetAt: now + AUTH_FAIL_WINDOW_MS })
    } else {
      cur.count += 1
    }
  }

  private verifyBearerToken(authHeader: string, staticToken: string): boolean {
    const actualDigest = sha256Digest(authHeader)
    if (staticToken && staticToken.length >= 8) {
      const expectedStatic = sha256Digest(`Bearer ${staticToken}`)
      if (timingSafeEqual(expectedStatic, actualDigest)) {
        return true
      }
    }
    const now = Date.now()
    let matched = false
    for (const [token, rec] of this.oauthTokens) {
      if (now >= rec.expiresAt) {
        this.oauthTokens.delete(token)
        continue
      }
      const expectedOAuth = sha256Digest(`Bearer ${token}`)
      if (timingSafeEqual(expectedOAuth, actualDigest)) {
        matched = true
      }
    }
    return matched
  }

  private renderOAuthConsentPage(params: {
    clientId: string
    redirectUri: string
    codeChallenge: string
    codeChallengeMethod: string
    state: string
    clientName?: string
    errorMsg?: string
  }): string {
    const workspaces = this.getAllowedWorkspaces()
    const wsListHtml =
      workspaces.length > 0
        ? workspaces.map((w) => `<li>${escapeHtml(w.name)}</li>`).join('')
        : '<li>当前未授权任何工作区（请先在 Mulspace 中勾选授权工作区）</li>'
    const errorHtml = params.errorMsg
      ? `<p class="err" role="alert">${escapeHtml(params.errorMsg)}</p>`
      : ''
    const appLabel = escapeHtml(params.clientName || 'ChatGPT / 外部 MCP 客户端')

    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>授权访问 Mulspace</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:16px}
    .card{width:100%;max-width:420px;background:#1e293b;border:1px solid #334155;border-radius:14px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.4)}
    h1{margin:0 0 8px;font-size:19px}
    p{margin:0 0 14px;font-size:13px;line-height:1.55;color:#cbd5e1}
    ul{margin:0 0 16px;padding-left:20px;font-size:13px;color:#f8fafc}
    label{display:block;font-size:12px;color:#94a3b8;margin-bottom:6px}
    input[type=text]{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:8px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:20px;letter-spacing:6px;text-align:center}
    button{margin-top:16px;width:100%;padding:11px 14px;border:none;border-radius:8px;background:#2563eb;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
    button:hover{background:#1d4ed8}
    .err{color:#fca5a5;background:rgba(220,38,38,.15);border:1px solid rgba(248,113,113,.35);padding:8px 10px;border-radius:8px}
  </style>
</head>
<body>
  <div class="card">
    <h1>授权访问 Mulspace 浏览器</h1>
    <p><strong>${appLabel}</strong> 正在请求操作以下已授权的工作区：</p>
    <ul>${wsListHtml}</ul>
    ${errorHtml}
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.codeChallengeMethod)}" />
      <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
      <label for="pin">请输入 Mulspace「AI 配置 → MCP」面板显示的 6 位配对码</label>
      <input id="pin" name="pin" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="10" placeholder="000000" required />
      <button type="submit">同意授权并连接</button>
    </form>
  </div>
</body>
</html>`
  }

  private async handleOAuthDiscovery(pathname: string, res: ServerResponse): Promise<boolean> {
    if (!this.publicOrigin) return false
    if (
      pathname === '/.well-known/oauth-protected-resource' ||
      pathname === '/.well-known/oauth-protected-resource/mcp'
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          resource: `${this.publicOrigin}/mcp`,
          authorization_servers: [this.publicOrigin],
          bearer_methods_supported: ['header'],
        }),
      )
      return true
    }
    if (
      pathname === '/.well-known/oauth-authorization-server' ||
      pathname === '/.well-known/openid-configuration'
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          issuer: this.publicOrigin,
          authorization_endpoint: `${this.publicOrigin}/oauth/authorize`,
          token_endpoint: `${this.publicOrigin}/oauth/token`,
          registration_endpoint: `${this.publicOrigin}/oauth/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
        }),
      )
      return true
    }
    return false
  }

  private async handleOAuthRegister(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const bodyBuf = await readRequestBody(req, 64 * 1024)
    if (!bodyBuf) {
      res.writeHead(413, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'invalid_client_metadata', error_description: 'Payload too large' }))
      return
    }
    let parsed: Record<string, unknown>
    try {
      const raw = JSON.parse(bodyBuf.toString('utf8'))
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('invalid')
      }
      parsed = raw as Record<string, unknown>
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'invalid_client_metadata', error_description: 'Invalid JSON body' }))
      return
    }

    const redirectUris = Array.isArray(parsed.redirect_uris)
      ? parsed.redirect_uris.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      : []
    if (redirectUris.length === 0 || !redirectUris.every(isAllowedOAuthRedirectUri)) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          error: 'invalid_redirect_uri',
          error_description: 'Redirect URI must be an allowed HTTPS client origin or localhost',
        }),
      )
      return
    }

    const clientId = `mulspace_client_${randomBytes(12).toString('hex')}`
    const clientName =
      typeof parsed.client_name === 'string' ? parsed.client_name.trim().slice(0, 80) : undefined
    evictOldestIfFull(this.oauthClients, MAX_OAUTH_CLIENTS)
    this.oauthClients.set(clientId, { clientId, redirectUris, clientName })

    res.writeHead(201, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        redirect_uris: redirectUris,
        ...(clientName ? { client_name: clientName } : {}),
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    )
  }

  private async handleOAuthAuthorize(
    req: IncomingMessage,
    parsedUrl: URL,
    remoteIp: string,
    res: ServerResponse,
  ): Promise<void> {
    if (req.method === 'GET') {
      const clientId = parsedUrl.searchParams.get('client_id') ?? ''
      const redirectUri = parsedUrl.searchParams.get('redirect_uri') ?? ''
      const responseType = parsedUrl.searchParams.get('response_type') ?? ''
      const codeChallenge = parsedUrl.searchParams.get('code_challenge') ?? ''
      const codeChallengeMethod = parsedUrl.searchParams.get('code_challenge_method') ?? ''
      const state = parsedUrl.searchParams.get('state') ?? ''

      const client = this.oauthClients.get(clientId)
      if (!client || !client.redirectUris.includes(redirectUri)) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_client', error_description: 'Unknown client or redirect_uri' }))
        return
      }
      if (responseType !== 'code' || !codeChallenge || codeChallengeMethod !== 'S256') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_request', error_description: 'Requires response_type=code and PKCE S256' }))
        return
      }

      const html = this.renderOAuthConsentPage({
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        state,
        clientName: client.clientName,
      })
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
        'Cache-Control': 'no-store',
      })
      res.end(html)
      return
    }

    if (req.method === 'POST') {
      if (req.headers.origin && req.headers.origin !== this.publicOrigin) {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Forbidden: invalid Origin' }))
        return
      }
      if (this.isRateLimited(remoteIp, res)) return

      const bodyBuf = await readRequestBody(req, 32 * 1024)
      if (!bodyBuf) {
        res.writeHead(413, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Payload too large' }))
        return
      }
      const form = new URLSearchParams(bodyBuf.toString('utf8'))
      const clientId = form.get('client_id') ?? ''
      const redirectUri = form.get('redirect_uri') ?? ''
      const codeChallenge = form.get('code_challenge') ?? ''
      const codeChallengeMethod = form.get('code_challenge_method') ?? ''
      const state = form.get('state') ?? ''
      const submittedPin = (form.get('pin') ?? '').replace(/\s+/g, '')

      const client = this.oauthClients.get(clientId)
      if (!client || !client.redirectUris.includes(redirectUri)) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_client', error_description: 'Unknown client or redirect_uri' }))
        return
      }
      if (!codeChallenge || codeChallengeMethod !== 'S256') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_request', error_description: 'Invalid PKCE parameters' }))
        return
      }

      const pinOk =
        Boolean(this.pairingPin) &&
        timingSafeEqual(sha256Digest(this.pairingPin!), sha256Digest(submittedPin))
      if (!pinOk) {
        this.recordAuthFailure(remoteIp)
        const html = this.renderOAuthConsentPage({
          clientId,
          redirectUri,
          codeChallenge,
          codeChallengeMethod,
          state,
          clientName: client.clientName,
          errorMsg: '配对码不正确，请核对 Mulspace 面板显示的 6 位配对码。',
        })
        res.writeHead(403, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
          'Cache-Control': 'no-store',
        })
        res.end(html)
        return
      }

      this.authFailuresByIp.delete(remoteIp)
      const code = `mbc_${randomBytes(24).toString('hex')}`
      evictOldestIfFull(this.oauthCodes, MAX_OAUTH_CODES)
      this.oauthCodes.set(code, {
        code,
        clientId,
        redirectUri,
        codeChallenge,
        expiresAt: Date.now() + OAUTH_CODE_TTL_MS,
      })

      const target = new URL(redirectUri)
      target.searchParams.set('code', code)
      if (state) {
        target.searchParams.set('state', state)
      }
      res.writeHead(302, {
        Location: target.toString(),
        'Cache-Control': 'no-store',
      })
      res.end()
      return
    }

    res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'GET, POST' })
    res.end(JSON.stringify({ error: 'Method Not Allowed' }))
  }

  private async handleOAuthToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST' })
      res.end(JSON.stringify({ error: 'Method Not Allowed' }))
      return
    }
    const bodyBuf = await readRequestBody(req, 64 * 1024)
    if (!bodyBuf) {
      res.writeHead(413, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'invalid_request', error_description: 'Payload too large' }))
      return
    }
    const contentType = (req.headers['content-type'] ?? '').toLowerCase()
    const rawStr = bodyBuf.toString('utf8')
    let grantType = ''
    let code = ''
    let clientId = ''
    let redirectUri = ''
    let codeVerifier = ''

    if (contentType.includes('application/json')) {
      try {
        const obj = JSON.parse(rawStr) as Record<string, unknown>
        grantType = typeof obj.grant_type === 'string' ? obj.grant_type : ''
        code = typeof obj.code === 'string' ? obj.code : ''
        clientId = typeof obj.client_id === 'string' ? obj.client_id : ''
        redirectUri = typeof obj.redirect_uri === 'string' ? obj.redirect_uri : ''
        codeVerifier = typeof obj.code_verifier === 'string' ? obj.code_verifier : ''
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_request', error_description: 'Invalid JSON body' }))
        return
      }
    } else {
      const form = new URLSearchParams(rawStr)
      grantType = form.get('grant_type') ?? ''
      code = form.get('code') ?? ''
      clientId = form.get('client_id') ?? ''
      redirectUri = form.get('redirect_uri') ?? ''
      codeVerifier = form.get('code_verifier') ?? ''
    }

    if (!clientId && req.headers.authorization?.toLowerCase().startsWith('basic ')) {
      try {
        const decoded = Buffer.from(req.headers.authorization.slice(6).trim(), 'base64').toString('utf8')
        const colonIdx = decoded.indexOf(':')
        const userPart = colonIdx >= 0 ? decoded.slice(0, colonIdx) : decoded
        clientId = decodeURIComponent(userPart)
      } catch {
        // Leave clientId empty so validation rejects invalid credentials
      }
    }

    if (grantType !== 'authorization_code') {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'unsupported_grant_type' }))
      return
    }

    const stored = this.oauthCodes.get(code)
    this.oauthCodes.delete(code)
    if (!stored || Date.now() >= stored.expiresAt) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Authorization code is invalid or expired' }))
      return
    }
    if (
      stored.clientId !== clientId ||
      (redirectUri && stored.redirectUri !== redirectUri)
    ) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Client or redirect_uri mismatch' }))
      return
    }
    if (!codeVerifier) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Missing code_verifier' }))
      return
    }

    const computedChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
    const challengeOk = timingSafeEqual(
      sha256Digest(computedChallenge),
      sha256Digest(stored.codeChallenge),
    )
    if (!challengeOk) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'PKCE verification failed' }))
      return
    }

    const accessToken = `mbo_${randomBytes(32).toString('hex')}`
    evictOldestIfFull(this.oauthTokens, MAX_OAUTH_TOKENS)
    this.oauthTokens.set(accessToken, {
      token: accessToken,
      clientId,
      expiresAt: Date.now() + OAUTH_TOKEN_TTL_SECONDS * 1000,
    })

    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    })
    res.end(
      JSON.stringify({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: OAUTH_TOKEN_TTL_SECONDS,
      }),
    )
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const hostHeader = (req.headers.host ?? '').trim().toLowerCase()
      const isLocalHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(hostHeader)
      const isPublicHost = Boolean(this.publicHost && hostHeader === this.publicHost)
      if (!isLocalHost && !isPublicHost) {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Forbidden: invalid Host header' }))
        return
      }

      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathname = parsedUrl.pathname
      const remoteIp = req.socket?.remoteAddress || '127.0.0.1'

      if (this.publicOrigin) {
        if (req.method === 'GET' && (await this.handleOAuthDiscovery(pathname, res))) {
          return
        }
        if (pathname === '/oauth/register' && req.method === 'POST') {
          await this.handleOAuthRegister(req, res)
          return
        }
        if (pathname === '/oauth/authorize') {
          await this.handleOAuthAuthorize(req, parsedUrl, remoteIp, res)
          return
        }
        if (pathname === '/oauth/token') {
          await this.handleOAuthToken(req, res)
          return
        }
      }

      if (req.headers.origin) {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Forbidden: browser Origin not allowed' }))
        return
      }

      if (this.isRateLimited(remoteIp, res)) return

      const cfg = this.deps.getConfig()
      const authHeader = req.headers.authorization ?? ''
      if (!this.verifyBearerToken(authHeader, cfg.authToken)) {
        this.recordAuthFailure(remoteIp)
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        if (this.publicOrigin) {
          headers['WWW-Authenticate'] = `Bearer resource_metadata="${this.publicOrigin}/.well-known/oauth-protected-resource"`
        }
        res.writeHead(401, headers)
        res.end(JSON.stringify({ error: 'Unauthorized: invalid MCP Bearer token' }))
        return
      }
      this.authFailuresByIp.delete(remoteIp)

      if (req.method === 'GET' && pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, workspaces: this.deps.listWorkspaces().length }))
        return
      }

      if (pathname !== '/mcp' && pathname !== '/') {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: `Not Found: ${pathname}` }))
        return
      }

      if (req.method === 'DELETE') {
        const sid = req.headers['mcp-session-id']
        if (typeof sid === 'string') {
          this.sessionIds.delete(sid)
        }
        res.writeHead(204)
        res.end()
        return
      }

      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST, DELETE' })
        res.end(JSON.stringify({ error: 'Method Not Allowed' }))
        return
      }

      const bodyBuf = await readRequestBody(req, 1024 * 1024)
      if (!bodyBuf) {
        res.writeHead(413, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Payload Too Large' }))
        return
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(bodyBuf.toString('utf8'))
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error' },
          }),
        )
        return
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid Request' },
          }),
        )
        return
      }

      const rawObj = parsed as Record<string, unknown>
      const rpc = parsed as JsonRpcRequest
      if (
        ('jsonrpc' in rawObj && rawObj.jsonrpc !== '2.0') ||
        typeof rawObj.method !== 'string' ||
        !rawObj.method.trim()
      ) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            error: { code: -32600, message: 'Invalid Request: missing method' },
          }),
        )
        return
      }

      const isNotification =
        rpc.method.startsWith('notifications/') || !('id' in rawObj) || rawObj.id === undefined
      if (isNotification) {
        res.writeHead(202)
        res.end()
        return
      }

      try {
        const result = await this.dispatchRpc(rpc)
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        if (rpc.method === 'initialize') {
          const sid = `mbs_${randomBytes(16).toString('hex')}`
          evictOldestIfFull(this.sessionIds as unknown as Map<string, unknown>, 64)
          this.sessionIds.add(sid)
          headers['Mcp-Session-Id'] = sid
        }
        res.writeHead(200, headers)
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? null, result }))
      } catch (err) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            error: {
              code: err instanceof McpRpcError ? err.code : -32000,
              message: err instanceof Error ? err.message : String(err),
            },
          }),
        )
      }
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
      }
      if (!res.writableEnded) {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          }),
        )
      }
    }
  }

  private async dispatchRpc(rpc: JsonRpcRequest): Promise<unknown> {
    if (rpc.method === 'initialize') {
      const requested = rpc.params?.protocolVersion
      const protocolVersion = requested === '2025-03-26' ? '2025-03-26' : '2024-11-05'
      return {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'mulspace-browser-mcp', version: '1.0.0' },
      }
    }
    if (rpc.method === 'ping') {
      return {}
    }
    if (rpc.method === 'tools/list') {
      return { tools: MCP_TOOLS }
    }
    if (rpc.method === 'tools/call') {
      const name = typeof rpc.params?.name === 'string' ? rpc.params.name : ''
      if (!name) {
        throw new McpRpcError(-32602, 'Invalid params: tool name must be a non-empty string')
      }
      const content = await this.executeTool(name, rpc.params?.arguments)
      return { content }
    }
    throw new McpRpcError(-32601, `Method not found: ${rpc.method}`)
  }

  private validateToolArguments(name: string, rawArgs: unknown): Record<string, unknown> {
    const tool = MCP_TOOLS.find((t) => t.name === name)
    if (!tool) {
      throw new McpRpcError(-32601, `Unknown tool: ${name}`)
    }
    if (
      rawArgs !== undefined &&
      (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))
    ) {
      throw new McpRpcError(-32602, 'Invalid params: arguments must be an object')
    }
    const args = (rawArgs ?? {}) as Record<string, unknown>
    const schema = tool.inputSchema as unknown as {
      properties?: Record<string, { type?: string; enum?: string[] }>
      required?: string[]
    }
    const properties = schema.properties ?? {}
    for (const reqKey of schema.required ?? []) {
      if (!(reqKey in args) || args[reqKey] === undefined || args[reqKey] === null) {
        throw new McpRpcError(-32602, `Invalid params: missing required argument "${reqKey}"`)
      }
    }
    for (const [key, val] of Object.entries(args)) {
      if (val === undefined) continue
      const prop = properties[key]
      if (!prop) {
        throw new McpRpcError(-32602, `Invalid params: unknown argument "${key}" for tool "${name}"`)
      }
      if (prop.type === 'string') {
        if (typeof val !== 'string') {
          throw new McpRpcError(-32602, `Invalid params: "${key}" must be a string`)
        }
        if (key !== 'text' && !val.trim()) {
          throw new McpRpcError(-32602, `Invalid params: "${key}" must be a non-empty string`)
        }
        if (Array.isArray(prop.enum) && !prop.enum.includes(val)) {
          throw new McpRpcError(-32602, `Invalid params: "${key}" must be one of ${prop.enum.join(', ')}`)
        }
      } else if (prop.type === 'boolean') {
        if (typeof val !== 'boolean') {
          throw new McpRpcError(-32602, `Invalid params: "${key}" must be a boolean`)
        }
      } else if (prop.type === 'number') {
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          throw new McpRpcError(-32602, `Invalid params: "${key}" must be a finite number`)
        }
      }
    }
    return args
  }

  private async executeTool(name: string, rawArgs: unknown): Promise<McpContentBlock[]> {
    const args = this.validateToolArguments(name, rawArgs)
    if (name === 'list_workspaces') {
      const list = this.getAllowedWorkspaces().map((w) => ({
        id: w.id,
        name: w.name,
        icon: w.icon,
        proxyMode: w.proxy.mode,
      }))
      return [{ type: 'text', text: JSON.stringify(list, null, 2) }]
    }

    const workspaceId = args.workspaceId as string
    this.assertWorkspaceAllowed(workspaceId)

    if (name === 'list_tabs') {
      const tabs = this.deps.bridge.listWorkspaceTabs(workspaceId).map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url,
        state: t.state,
      }))
      return [{ type: 'text', text: JSON.stringify(tabs, null, 2) }]
    }

    if (name === 'open_tab') {
      if (!this.deps.bridge.openTab) {
        throw new Error('当前环境不支持新建标签页')
      }
      let safeUrl: string | undefined
      if (typeof args.url === 'string' && args.url.trim()) {
        const ws = this.deps.listWorkspaces().find((w) => w.id === workspaceId)
        const allowUnresolvedWhenProxied = ws?.proxy.mode === 'custom'
        safeUrl = await this.deps.guard.assertSafeNavigationUrlAsync(args.url.trim(), {
          allowUnresolvedWhenProxied,
        })
      }
      const created = await this.deps.bridge.openTab(
        workspaceId,
        safeUrl,
        args.activate !== false,
      )
      return [{ type: 'text', text: JSON.stringify(created, null, 2) }]
    }

    if (name === 'switch_tab') {
      if (!this.deps.bridge.switchTab) {
        throw new Error('当前环境不支持切换标签页')
      }
      const tabId = args.tabId as string
      const ownerWs = this.deps.bridge.getTabWorkspaceId(tabId)
      if (!ownerWs) {
        throw new Error('无法验证目标标签页所属工作区，已拒绝访问')
      }
      this.deps.guard.assertSameWorkspace(workspaceId, ownerWs)
      const msg = await this.deps.bridge.switchTab(workspaceId, tabId)
      return [{ type: 'text', text: msg }]
    }

    const tabId = this.resolveTargetTabId(
      workspaceId,
      typeof args.tabId === 'string' ? args.tabId : undefined,
    )
    if (name === 'get_page_snapshot') {
      const snap = await this.deps.bridge.getAccessibilitySnapshot(tabId)
      return [{ type: 'text', text: JSON.stringify(snap, null, 2) }]
    }

    if (name === 'scroll_page') {
      const direction = args.direction as 'up' | 'down'
      const amount = typeof args.amount === 'number' ? args.amount : 500
      const msg = await this.deps.bridge.scroll(tabId, direction, amount)
      return [{ type: 'text', text: msg }]
    }

    if (name === 'take_screenshot') {
      if (!this.deps.bridge.takeScreenshot) {
        throw new Error('当前环境不支持页面截图')
      }
      const shot = await this.deps.bridge.takeScreenshot(tabId)
      return [{ type: 'image', data: shot.dataBase64, mimeType: shot.mimeType }]
    }

    if (name === 'navigate' || name === 'click_element' || name === 'type_text') {
      let snap: PageSnapshotResult | null = null
      try {
        snap = await this.deps.bridge.getAccessibilitySnapshot(tabId)
      } catch (err) {
        if (name !== 'navigate') throw err
      }
      if (snap && detectHumanTakeoverNeeded(snap)) {
        throw new Error(
          '安全护栏拦截：检测到当前页面存在验证码、人机校验或二次验证（2FA），已暂停执行，请人工完成验证后继续。',
        )
      }
    }

    if (name === 'navigate') {
      const ws = this.deps.listWorkspaces().find((w) => w.id === workspaceId)
      const allowUnresolvedWhenProxied = ws?.proxy.mode === 'custom'
      const safeUrl = await this.deps.guard.assertSafeNavigationUrlAsync(args.url as string, {
        allowUnresolvedWhenProxied,
      })
      const msg = await this.deps.bridge.navigate(tabId, safeUrl)
      return [{ type: 'text', text: msg }]
    }
    if (name === 'click_element') {
      const msg = await this.deps.bridge.clickRef(tabId, args.ref as string)
      return [{ type: 'text', text: msg }]
    }
    if (name === 'type_text') {
      const msg = await this.deps.bridge.typeRef(
        tabId,
        args.ref as string,
        args.text as string,
        args.submit === true,
      )
      return [{ type: 'text', text: msg }]
    }

    throw new McpRpcError(-32601, `Unknown tool: ${name}`)
  }
}
