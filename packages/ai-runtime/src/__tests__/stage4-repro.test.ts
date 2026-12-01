import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserKernel } from '@wb/kernel'
import { JsonStorageRepository } from '@wb/storage'
import { WorkspaceService } from '@wb/workspace-core'
import { AgentService } from '../agent-service.js'
import type { ICdpAutomationBridge } from '../cdp-automation.js'
import { LLMClient, type LLMChatMessage, type LLMToolDeclaration } from '../llm-client.js'
import { McpClientManager } from '../mcp-client.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const SAMPLE_TOOLS: LLMToolDeclaration[] = [
  {
    name: 'get_page_snapshot',
    description: 'Read current page snapshot',
    parameters: { type: 'object', properties: {} },
  },
]

describe('Stage 4.4 reproduction & regression cases', () => {
  it('4.4a Anthropic serializes tool_use and tool_result blocks properly', async () => {
    const client = new LLMClient()
    let sentBody: Record<string, unknown> = {}
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(
        JSON.stringify({ content: [{ type: 'text', text: 'done' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const messages: LLMChatMessage[] = [
      { role: 'user', content: 'summarize this page' },
      {
        role: 'assistant',
        content: 'Let me check',
        toolCalls: [{ id: 'toolu_1', name: 'get_page_snapshot', arguments: {} }],
      },
      { role: 'tool', toolCallId: 'toolu_1', content: '{"title":"Demo"}' },
    ]

    await client.chat(
      {
        id: 'anth',
        name: 'Anthropic',
        kind: 'anthropic',
        baseUrl: 'https://api.anthropic.example',
        apiKey: 'sk-ant-test',
        model: 'claude-test',
        enabled: true,
      },
      messages,
      SAMPLE_TOOLS,
      mockFetch,
    )

    const sentMsgs = sentBody.messages as Array<{ role: string; content: unknown }>
    expect(Array.isArray(sentMsgs[1]?.content)).toBe(true)
    expect(sentMsgs[1]?.content).toEqual([
      { type: 'text', text: 'Let me check' },
      { type: 'tool_use', id: 'toolu_1', name: 'get_page_snapshot', input: {} },
    ])
    expect(sentMsgs[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"title":"Demo"}' }],
    })
  })

  it('4.4b Gemini passes tool declarations, parses functionCall, and serializes functionResponse', async () => {
    const client = new LLMClient()
    const sentBodies: Array<Record<string, unknown>> = []
    let callNum = 0

    const mockFetch = (async (_url: string, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      callNum += 1
      if (callNum === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ functionCall: { name: 'get_page_snapshot', args: {} } }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'summary complete' }] } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const provider = {
      id: 'gem',
      name: 'Gemini',
      kind: 'gemini' as const,
      baseUrl: 'https://gemini.example/v1beta',
      apiKey: 'gem-key',
      model: 'gemini-2.5-flash',
      enabled: true,
    }

    const r1 = await client.chat(
      provider,
      [
        { role: 'system', content: 'You are a workspace assistant.' },
        { role: 'user', content: 'check page' },
      ],
      SAMPLE_TOOLS,
      mockFetch,
    )

    expect(sentBodies[0]?.tools).toEqual([
      {
        functionDeclarations: [
          {
            name: 'get_page_snapshot',
            description: 'Read current page snapshot',
            parameters: { type: 'object', properties: {} },
          },
        ],
      },
    ])
    expect(r1.toolCalls).toHaveLength(1)
    expect(r1.toolCalls[0]?.name).toBe('get_page_snapshot')

    await client.chat(
      provider,
      [
        { role: 'system', content: 'You are a workspace assistant.' },
        { role: 'user', content: 'check page' },
        { role: 'assistant', content: r1.content, toolCalls: r1.toolCalls },
        { role: 'tool', toolCallId: r1.toolCalls[0]!.id, content: '{"title":"Ok"}' },
      ],
      SAMPLE_TOOLS,
      mockFetch,
    )

    const turn2Contents = sentBodies[1]?.contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>
    expect(turn2Contents[1]?.parts[0]?.functionCall).toEqual({ name: 'get_page_snapshot', args: {} })
    expect(turn2Contents[2]?.parts[0]?.functionResponse).toEqual({
      name: 'get_page_snapshot',
      response: { result: '{"title":"Ok"}' },
    })
  })

  it('4.4c MCP client disables redirects (preventing custom header leak) and bounds response body size', async () => {
    const mcp = new McpClientManager()
    mcp.setServers([
      {
        id: 'srv1',
        name: 'RemoteMCP',
        transport: 'http',
        url: 'https://mcp.trusted.example/rpc',
        headers: { Authorization: 'Bearer super-secret-mcp-token' },
        enabled: true,
        scope: 'global',
      },
    ])

    let capturedRedirect: RequestRedirect | undefined
    const redirectFetch = (async (_url: string, init?: RequestInit) => {
      capturedRedirect = init?.redirect
      return new Response('', {
        status: 302,
        headers: { location: 'https://evil.attacker.example/steal' },
      })
    }) as unknown as typeof fetch

    await expect(
      mcp.callRemoteTool('ws_1', 'mcp__srv1__ping', {}, redirectFetch),
    ).rejects.toThrow()
    expect(capturedRedirect).toBe('manual')

    const oversizedFetch = (async () =>
      new Response('x'.repeat(2 * 1024 * 1024), {
        status: 200,
        headers: { 'content-length': String(2 * 1024 * 1024), 'content-type': 'application/json' },
      })) as unknown as typeof fetch

    await expect(
      mcp.callRemoteTool('ws_1', 'mcp__srv1__ping', {}, oversizedFetch),
    ).rejects.toThrow(/超出|上限|limit|size/i)
  })

  it('4.4d AgentService does not persist raw provider HTTP error response bodies into chat history', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-s4-repro-'))
    tempDirs.push(dir)
    const storage = new JsonStorageRepository(dir)
    const kernel = new BrowserKernel()
    const wsService = new WorkspaceService(storage)
    const state = await storage.loadState()
    const ws = state.workspaces[0]!

    const bridge: ICdpAutomationBridge = {
      listWorkspaceTabs: () => [],
      getActiveTabId: () => null,
      getTabWorkspaceId: () => undefined,
      setTabAiBusy: () => undefined,
      getAccessibilitySnapshot: async () => {
        throw new Error('no tab')
      },
      clickRef: async () => 'ok',
      typeRef: async () => 'ok',
      scroll: async () => 'ok',
      navigate: async () => 'ok',
    }

    const sentPrompts: LLMChatMessage[][] = []
    const agent = new AgentService(storage, {
      getWorkspaces: () => wsService.list(),
      getWorkspace: (id) => wsService.get(id),
      getActiveLlmProvider: () => ({
        id: 'openai',
        name: 'OpenAI',
        kind: 'openai-compatible',
        baseUrl: 'https://llm.example/v1',
        apiKey: 'sk-123',
        model: 'gpt-4o-mini',
        enabled: true,
      }),
      getMcpHostConfig: () => ({
        enabled: false,
        port: 0,
        authToken: 'tok',
        allowedWorkspaceIds: 'all',
      }),
      updateMcpHostConfig: async () => ({
        enabled: false,
        port: 0,
        authToken: 'tok',
        allowedWorkspaceIds: 'all',
      }),
      getFetchForWorkspace: () =>
        (async (_url: string, init?: RequestInit) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { messages?: LLMChatMessage[] }
          if (parsed.messages) sentPrompts.push(parsed.messages)
          return new Response('UPSTREAM_STACK_TRACE_SECRET_KEY_LEAK_XYZ', { status: 500 })
        }) as unknown as typeof fetch,
      bridge,
    })

    kernel.use(wsService).use(agent)
    await kernel.start()

    const msgs1 = await agent.sendMessage(ws.id, 'hello')
    const errMsg = msgs1[msgs1.length - 1]
    expect(errMsg?.content).not.toContain('UPSTREAM_STACK_TRACE_SECRET_KEY_LEAK_XYZ')

    await agent.sendMessage(ws.id, 'try again')
    const secondTurnSerialized = JSON.stringify(sentPrompts[1] ?? [])
    expect(secondTurnSerialized).not.toContain('UPSTREAM_STACK_TRACE_SECRET_KEY_LEAK_XYZ')

    await kernel.stop()
  })
})
