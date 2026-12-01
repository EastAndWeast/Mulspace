import type { McpServerConfig, WorkspaceId } from '@wb/contracts'

export interface RemoteMcpTool {
  serverId: string
  serverName: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const MAX_MCP_RESPONSE_BYTES = 1024 * 1024

async function readBoundedMcpJson<T = unknown>(
  res: Response,
  maxBytes = MAX_MCP_RESPONSE_BYTES,
): Promise<T> {
  const headerLen = Number(res.headers.get('content-length') || '0')
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error(`MCP 响应体积超出 ${maxBytes} 字节安全上限`)
  }

  let rawText: string
  if (!res.body) {
    rawText = await res.text()
    if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
      throw new Error(`MCP 响应体积超出 ${maxBytes} 字节安全上限`)
    }
  } else {
    const reader = res.body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`MCP 响应体积超出 ${maxBytes} 字节安全上限`)
      }
      chunks.push(Buffer.from(value))
    }
    rawText = Buffer.concat(chunks, total).toString('utf8')
  }

  return JSON.parse(rawText || '{}') as T
}

export class McpClientManager {
  private servers: McpServerConfig[] = []
  private readonly discoveryCache = new Map<string, { expiresAt: number; tools: RemoteMcpTool[] }>()

  setServers(servers: McpServerConfig[]): void {
    this.servers = servers.map((s) => structuredClone(s))
    this.discoveryCache.clear()
  }

  listServers(workspaceId?: WorkspaceId): McpServerConfig[] {
    if (!workspaceId) return this.servers.map((s) => structuredClone(s))
    return this.servers
      .filter((s) => s.scope === 'global' || s.scope === workspaceId)
      .map((s) => structuredClone(s))
  }

  async discoverTools(
    workspaceId: WorkspaceId,
    fetchFn: typeof fetch = fetch,
  ): Promise<RemoteMcpTool[]> {
    const activeHttpServers = this.listServers(workspaceId).filter(
      (s) => s.enabled && s.transport === 'http' && s.url && /^https?:\/\//i.test(s.url),
    )
    if (activeHttpServers.length === 0) return []

    const now = Date.now()
    const results = await Promise.allSettled(
      activeHttpServers.map(async (srv) => {
        const cacheKey = `${workspaceId}:${srv.id}`
        const cached = this.discoveryCache.get(cacheKey)
        if (cached && cached.expiresAt > now) {
          return cached.tools
        }
        const res = await fetchFn(srv.url!, {
          method: 'POST',
          redirect: 'manual',
          signal: AbortSignal.timeout(4000),
          headers: {
            'Content-Type': 'application/json',
            ...(srv.headers ?? {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        })
        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel().catch(() => undefined)
          throw new Error(`MCP 服务拒绝重定向 (HTTP ${res.status})`)
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined)
          return []
        }
        const json = await readBoundedMcpJson<{
          result?: { tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> }
        }>(res)
        const discovered: RemoteMcpTool[] = (json.result?.tools ?? []).map((t) => ({
          serverId: srv.id,
          serverName: srv.name,
          name: `mcp__${srv.id}__${t.name}`,
          description: `[MCP:${srv.name}] ${t.description ?? t.name}`,
          inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
        }))
        this.discoveryCache.set(cacheKey, { expiresAt: now + 60_000, tools: discovered })
        return discovered
      }),
    )

    const tools: RemoteMcpTool[] = []
    for (const outcome of results) {
      if (outcome.status === 'fulfilled') {
        tools.push(...outcome.value)
      }
    }
    return tools
  }

  async callRemoteTool(
    workspaceId: WorkspaceId,
    prefixedName: string,
    args: Record<string, unknown>,
    fetchFn: typeof fetch = fetch,
  ): Promise<string> {
    const match = prefixedName.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/)
    if (!match) {
      throw new Error(`Invalid remote MCP tool name: ${prefixedName}`)
    }
    const serverId = match[1]!
    const toolName = match[2]!
    const server = this.listServers(workspaceId).find((s) => s.id === serverId && s.enabled)
    if (!server || !server.url || !/^https?:\/\//i.test(server.url)) {
      throw new Error(`工作区未授权或找不到 MCP 服务器: ${serverId}`)
    }

    const res = await fetchFn(server.url, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
      headers: {
        'Content-Type': 'application/json',
        ...(server.headers ?? {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      }),
    })

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined)
      throw new Error(`MCP 服务拒绝重定向 (HTTP ${res.status})`)
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
      throw new Error(`MCP 调用失败: HTTP ${res.status}`)
    }
    const json = await readBoundedMcpJson<{
      result?: { content?: Array<{ text?: string }> }
      error?: { message?: string }
    }>(res)
    if (json.error) {
      throw new Error(json.error.message ?? 'MCP tool error')
    }
    return json.result?.content?.map((c) => c.text ?? '').join('\n') || JSON.stringify(json.result ?? {})
  }
}
