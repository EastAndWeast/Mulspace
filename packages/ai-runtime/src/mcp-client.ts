import type { McpServerConfig, WorkspaceId } from '@wb/contracts'

export interface RemoteMcpTool {
  serverId: string
  serverName: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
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

  async discoverTools(workspaceId: WorkspaceId): Promise<RemoteMcpTool[]> {
    const activeHttpServers = this.listServers(workspaceId).filter(
      (s) => s.enabled && s.transport === 'http' && s.url && /^https?:\/\//i.test(s.url),
    )
    if (activeHttpServers.length === 0) return []

    const now = Date.now()
    const results = await Promise.allSettled(
      activeHttpServers.map(async (srv) => {
        const cached = this.discoveryCache.get(srv.id)
        if (cached && cached.expiresAt > now) {
          return cached.tools
        }
        const res = await fetch(srv.url!, {
          method: 'POST',
          signal: AbortSignal.timeout(4000),
          headers: {
            'Content-Type': 'application/json',
            ...(srv.headers ?? {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        })
        if (!res.ok) return []
        const json = (await res.json()) as {
          result?: { tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> }
        }
        const discovered: RemoteMcpTool[] = (json.result?.tools ?? []).map((t) => ({
          serverId: srv.id,
          serverName: srv.name,
          name: `mcp__${srv.id}__${t.name}`,
          description: `[MCP:${srv.name}] ${t.description ?? t.name}`,
          inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
        }))
        this.discoveryCache.set(srv.id, { expiresAt: now + 60_000, tools: discovered })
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

    const res = await fetch(server.url, {
      method: 'POST',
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

    if (!res.ok) {
      throw new Error(`MCP 调用失败: HTTP ${res.status}`)
    }
    const json = (await res.json()) as {
      result?: { content?: Array<{ text?: string }> }
      error?: { message?: string }
    }
    if (json.error) {
      throw new Error(json.error.message ?? 'MCP tool error')
    }
    return json.result?.content?.map((c) => c.text ?? '').join('\n') || JSON.stringify(json.result ?? {})
  }
}
