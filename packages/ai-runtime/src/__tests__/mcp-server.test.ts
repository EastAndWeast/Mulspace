import { createHash } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import type { McpHostConfig, Tab, Workspace } from '@wb/contracts'
import { BrowserMcpServer } from '../mcp-server.js'
import type { ICdpAutomationBridge } from '../cdp-automation.js'
import { WorkspaceBoundaryGuard } from '../security-guard.js'

const servers: BrowserMcpServer[] = []

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.stop()
  }
})

function rawHttp(
  urlStr: string,
  options: {
    method?: string
    headers?: Record<string, string>
    body?: string
  } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  const parsed = new URL(urlStr)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

function makeWorkspace(id: string, name: string): Workspace {
  return {
    id,
    name,
    icon: '🧭',
    seedColor: '#1F5AE0',
    partition: `persist:ws-${id}`,
    isolation: { webrtcPolicy: 'default' },
    proxy: { mode: 'direct' },
    agentPolicy: {
      enabled: true,
      isolatedMemory: true,
      allowCrossWorkspaceRead: false,
      enabledSkillIds: [],
      enabledMcpServerIds: [],
    },
    pinnedTabIds: [],
    activeTabId: `tab_${id}`,
    createdAt: 1,
    updatedAt: 1,
  }
}

function makeTab(id: string, wsId: string, url = 'https://example.com'): Tab {
  return {
    id,
    workspaceId: wsId,
    url,
    title: 'Example',
    state: 'active',
    pinned: false,
    muted: false,
    audible: false,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    aiBusy: false,
    lockedFromDiscard: false,
    lastActiveAt: Date.now(),
  }
}

function createServerFixture(allowedWorkspaceIds: string[] | 'all' = ['ws_a']) {
  const wsA = makeWorkspace('ws_a', '工作区 A')
  const wsB = makeWorkspace('ws_b', '工作区 B')
  const tabs: Tab[] = [makeTab('tab_ws_a', 'ws_a'), makeTab('tab_ws_b', 'ws_b')]
  const cfg: McpHostConfig = {
    enabled: true,
    port: 0,
    authToken: 'wb_test_static_token_123456',
    allowedWorkspaceIds,
  }
  const bridge: ICdpAutomationBridge = {
    listWorkspaceTabs: (wsId) => tabs.filter((t) => t.workspaceId === wsId),
    getActiveTabId: (wsId) => tabs.find((t) => t.workspaceId === wsId)?.id ?? null,
    getTabWorkspaceId: (tabId) => tabs.find((t) => t.id === tabId)?.workspaceId,
    setTabAiBusy: async () => undefined,
    getAccessibilitySnapshot: async (tabId) => ({
      tabId,
      url: 'https://example.com',
      title: 'Example',
      elements: [{ ref: 'wb_1', role: 'button', name: 'OK' }],
      textExcerpt: 'Hello',
    }),
    clickRef: async (_t, ref) => `clicked ${ref}`,
    typeRef: async (_t, ref, text) => `typed ${text} into ${ref}`,
    scroll: async (_t, dir, amount) => `scrolled ${dir} ${amount}`,
    navigate: async (_t, url) => `navigated ${url}`,
    openTab: async (wsId, url) => {
      const next = makeTab(`tab_new_${tabs.length}`, wsId, url ?? 'about:blank')
      tabs.push(next)
      return { tabId: next.id, url: next.url }
    },
    switchTab: async (_wsId, tabId) => `switched ${tabId}`,
    takeScreenshot: async () => ({
      dataBase64: Buffer.from('fake-jpeg').toString('base64'),
      mimeType: 'image/jpeg',
    }),
  }
  const server = new BrowserMcpServer({
    getConfig: () => cfg,
    listWorkspaces: () => [wsA, wsB],
    bridge,
    guard: new WorkspaceBoundaryGuard(),
  })
  servers.push(server)
  return { server, cfg }
}

describe('BrowserMcpServer MCP 2.0 & OAuth 2.1', () => {
  it('supports Streamable HTTP negotiation, notifications 202, DELETE 204, and GET 405', async () => {
    const { server, cfg } = createServerFixture(['ws_a'])
    await server.start()
    const endpoint = server.getStatus().endpointUrl!
    const auth = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.authToken}`,
    }

    const initRes = await rawHttp(endpoint, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }),
    })
    expect(initRes.status).toBe(200)
    expect(initRes.headers['mcp-session-id']).toBeTruthy()
    const initJson = JSON.parse(initRes.body)
    expect(initJson.result.protocolVersion).toBe('2025-03-26')

    const notifyRes = await rawHttp(endpoint, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
    expect(notifyRes.status).toBe(202)

    const getRes = await rawHttp(endpoint, { method: 'GET', headers: auth })
    expect(getRes.status).toBe(405)

    const delRes = await rawHttp(endpoint, {
      method: 'DELETE',
      headers: {
        ...auth,
        'Mcp-Session-Id': String(initRes.headers['mcp-session-id']),
      },
    })
    expect(delRes.status).toBe(204)
  })

  it('exposes scroll_page, open_tab, switch_tab, and take_screenshot with workspace boundary enforcement', async () => {
    const { server, cfg } = createServerFixture(['ws_a'])
    await server.start()
    const endpoint = server.getStatus().endpointUrl!

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await rawHttp(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.authToken}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      })
      return JSON.parse(res.body) as {
        result?: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
        error?: { code: number; message: string }
      }
    }

    const scrollRes = await callTool('scroll_page', {
      workspaceId: 'ws_a',
      direction: 'down',
      amount: 600,
    })
    expect(scrollRes.result?.content[0]?.text).toBe('scrolled down 600')

    const shotRes = await callTool('take_screenshot', { workspaceId: 'ws_a' })
    expect(shotRes.result?.content[0]?.type).toBe('image')
    expect(shotRes.result?.content[0]?.mimeType).toBe('image/jpeg')

    const openRes = await callTool('open_tab', {
      workspaceId: 'ws_a',
      url: 'https://example.org',
      activate: true,
    })
    expect(openRes.result?.content[0]?.text).toContain('example.org')

    const switchOk = await callTool('switch_tab', { workspaceId: 'ws_a', tabId: 'tab_ws_a' })
    expect(switchOk.result?.content[0]?.text).toBe('switched tab_ws_a')

    const switchCrossWs = await callTool('switch_tab', { workspaceId: 'ws_a', tabId: 'tab_ws_b' })
    expect(switchCrossWs.error).toBeDefined()
  })

  it('completes OAuth 2.1 DCR + PKCE + 6-digit PIN flow and revokes tokens when tunnel closes', async () => {
    const { server } = createServerFixture(['ws_a'])
    await server.start()
    const port = server.getListeningPort()!
    const publicOrigin = 'https://mulspace-test.trycloudflare.com'
    const publicHost = 'mulspace-test.trycloudflare.com'
    const { pairingPin } = server.setPublicTunnelOrigin(publicOrigin)
    expect(pairingPin).toMatch(/^\d{6}$/)

    // Unauthenticated /mcp returns 401 with WWW-Authenticate resource_metadata
    const unauth = await rawHttp(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { Host: publicHost, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    expect(unauth.status).toBe(401)
    expect(String(unauth.headers['www-authenticate'])).toContain(
      `resource_metadata="${publicOrigin}/.well-known/oauth-protected-resource"`,
    )

    // Discovery metadata
    const meta = await rawHttp(`http://127.0.0.1:${port}/.well-known/oauth-authorization-server`, {
      headers: { Host: publicHost },
    })
    expect(meta.status).toBe(200)
    expect(JSON.parse(meta.body).registration_endpoint).toBe(`${publicOrigin}/oauth/register`)

    // Reject disallowed redirect_uri
    const badReg = await rawHttp(`http://127.0.0.1:${port}/oauth/register`, {
      method: 'POST',
      headers: { Host: publicHost, 'Content-Type': 'application/json' },
      body: JSON.stringify({ redirect_uris: ['https://evil.attacker.example/cb'] }),
    })
    expect(badReg.status).toBe(400)

    // Register valid ChatGPT client
    const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect'
    const reg = await rawHttp(`http://127.0.0.1:${port}/oauth/register`, {
      method: 'POST',
      headers: { Host: publicHost, 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'ChatGPT', redirect_uris: [redirectUri] }),
    })
    expect(reg.status).toBe(201)
    const { client_id: clientId } = JSON.parse(reg.body) as { client_id: string }

    const codeVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')

    // Wrong PIN -> 403
    const wrongPin = await rawHttp(`http://127.0.0.1:${port}/oauth/authorize`, {
      method: 'POST',
      headers: {
        Host: publicHost,
        Origin: publicOrigin,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state: 'st_1',
        pin: '000000',
      }).toString(),
    })
    expect(wrongPin.status).toBe(403)

    // Correct PIN -> 302 with code
    const authOk = await rawHttp(`http://127.0.0.1:${port}/oauth/authorize`, {
      method: 'POST',
      headers: {
        Host: publicHost,
        Origin: publicOrigin,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state: 'st_1',
        pin: pairingPin!,
      }).toString(),
    })
    expect(authOk.status).toBe(302)
    const loc = new URL(String(authOk.headers.location))
    const code = loc.searchParams.get('code')!
    expect(loc.searchParams.get('state')).toBe('st_1')

    // Bad PKCE verifier consumes the single-use code and fails
    const badPkce = await rawHttp(`http://127.0.0.1:${port}/oauth/token`, {
      method: 'POST',
      headers: { Host: publicHost, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: 'wrong-verifier',
      }).toString(),
    })
    expect(badPkce.status).toBe(400)

    // Re-authorize cleanly & exchange valid token
    const authOk2 = await rawHttp(`http://127.0.0.1:${port}/oauth/authorize`, {
      method: 'POST',
      headers: {
        Host: publicHost,
        Origin: publicOrigin,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        pin: pairingPin!,
      }).toString(),
    })
    const code2 = new URL(String(authOk2.headers.location)).searchParams.get('code')!
    const tokenRes = await rawHttp(`http://127.0.0.1:${port}/oauth/token`, {
      method: 'POST',
      headers: { Host: publicHost, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code2,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      }).toString(),
    })
    expect(tokenRes.status).toBe(200)
    const { access_token: accessToken } = JSON.parse(tokenRes.body) as { access_token: string }

    // Use OAuth token against /mcp with public Host header
    const wsRes = await rawHttp(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        Host: publicHost,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'list_workspaces', arguments: {} },
      }),
    })
    expect(wsRes.status).toBe(200)
    expect(wsRes.body).toContain('ws_a')

    // Closing tunnel immediately revokes OAuth token
    server.setPublicTunnelOrigin(null)
    const revoked = await rawHttp(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    })
    expect(revoked.status).toBe(401)
  })
})
