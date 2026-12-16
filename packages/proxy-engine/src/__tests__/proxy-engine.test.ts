import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserKernel } from '@wb/kernel'
import { JsonStorageRepository } from '@wb/storage'
import { WorkspaceService } from '@wb/workspace-core'
import { parse as parseYaml } from 'yaml'
import {
  generateMihomoConfig,
  generateSingBoxConfig,
  getCoreProxyName,
  parseCustomProxyUrl,
  parseProxyImport,
  PortAllocator,
  ProxyService,
  type SessionProxyConfig,
} from '../index.js'

const tempDirs: string[] = []

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'wb-proxy-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('proxy-engine', () => {
  it('parses Clash YAML, V2Ray base64, and individual protocol URIs', () => {
    const clashYaml = `
proxies:
  - name: "US-West-01"
    type: vless
    server: 1.2.3.4
    port: 443
    uuid: 11111111-1111-1111-1111-111111111111
  - name: "JP-Tokyo-01"
    type: trojan
    server: jp.example.com
    port: 443
    password: secret
`
    const parsedClash = parseProxyImport(clashYaml, 'sub_1')
    expect(parsedClash.format).toBe('clash-yaml')
    expect(parsedClash.nodes).toHaveLength(2)
    expect(parsedClash.nodes[0]?.protocol).toBe('vless')

    const vmessJson = Buffer.from(
      JSON.stringify({ add: 'hk.example.com', port: 443, id: 'uuid-1', ps: 'HK-VMess', net: 'ws', path: '/ws' }),
    ).toString('base64')
    const uriList = [
      `vmess://${vmessJson}`,
      'trojan://pass123@sg.example.com:443?sni=sg.example.com#SG-Trojan',
      `ss://${Buffer.from('aes-256-gcm:pw').toString('base64')}@de.example.com:8388#DE-SS`,
      'hysteria2://hyPass@uk.example.com:8443?insecure=1#UK-Hy2',
    ].join('\n')
    const b64Sub = Buffer.from(uriList).toString('base64')

    const parsedV2 = parseProxyImport(b64Sub, 'sub_2')
    expect(parsedV2.format).toBe('v2ray-base64')
    expect(parsedV2.nodes.map((n) => n.protocol)).toEqual(['vmess', 'trojan', 'ss', 'hysteria2'])

    const dupA = parseProxyImport(clashYaml, 'sub_dup_1')
    const dupB = parseProxyImport(clashYaml, 'sub_dup_2')
    expect(dupA.nodes[0]?.id).not.toBe(dupB.nodes[0]?.id)
    expect(() => parseProxyImport('proxies:\n  - name: "bad"\n\tbadIndent: true')).toThrow(
      /Clash YAML 语法格式无效/,
    )

    const custom = parseCustomProxyUrl('socks5://alice:p%40ss@127.0.0.1:10808')
    expect(custom).toEqual({
      proxyRules: 'socks5://127.0.0.1:10808',
      username: 'alice',
      password: 'p@ss',
    })
  })

  it('generates multi-listener Mihomo YAML and multi-inbound Sing-box JSON for independent workspaces', () => {
    const parsed = parseProxyImport(
      'trojan://p1@us.example.com:443#US-Node\nss://YWVzLTI1Ni1nY206cDE=@jp.example.com:8388#JP-Node',
    )
    const [usNode, jpNode] = parsed.nodes
    const mappings = [
      { workspaceId: 'ws_a', port: 18100, node: usNode! },
      { workspaceId: 'ws_b', port: 18101, node: jpNode! },
    ]

    const mihomoYaml = generateMihomoConfig({
      nodes: parsed.nodes,
      workspaceMappings: mappings,
      controllerPort: 19100,
      controllerSecret: 'sec',
    })
    const mihomoObj = parseYaml(mihomoYaml) as { listeners: Array<{ port: number; proxy: string }> }
    expect(mihomoObj.listeners).toHaveLength(2)
    expect(mihomoObj.listeners[0]).toMatchObject({ port: 18100, proxy: getCoreProxyName(usNode!) })
    expect(mihomoObj.listeners[1]).toMatchObject({ port: 18101, proxy: getCoreProxyName(jpNode!) })

    const singboxJson = JSON.parse(
      generateSingBoxConfig({
        nodes: parsed.nodes,
        workspaceMappings: mappings,
        controllerPort: 19100,
        controllerSecret: 'sec',
      }),
    ) as { inbounds: Array<{ listen_port: number }>; route: { rules: Array<{ outbound: string }> } }
    expect(singboxJson.inbounds.map((i) => i.listen_port)).toEqual([18100, 18101])
    expect(singboxJson.route.rules.map((r) => r.outbound)).toEqual([
      getCoreProxyName(usNode!),
      getCoreProxyName(jpNode!),
    ])
  })

  it('keeps duplicate display names from different subscriptions isolated by node id in generated configs', () => {
    const subA = parseProxyImport('trojan://pw@10.0.0.1:443#%E9%A6%99%E6%B8%AF01', 'subA').nodes[0]!
    const subB = parseProxyImport('trojan://pw@10.0.0.2:443#%E9%A6%99%E6%B8%AF01', 'subB').nodes[0]!
    expect(subA.name).toBe('香港01')
    expect(subB.name).toBe('香港01')
    expect(subA.id).not.toBe(subB.id)

    const mappings = [
      { workspaceId: 'ws_a', port: 20100, node: subA },
      { workspaceId: 'ws_b', port: 20101, node: subB },
    ]
    const mihomoObj = parseYaml(
      generateMihomoConfig({
        nodes: [subA, subB],
        workspaceMappings: mappings,
        controllerPort: 19100,
        controllerSecret: 'sec',
      }),
    ) as {
      proxies: Array<{ name: string; server: string }>
      listeners: Array<{ port: number; proxy: string }>
    }

    expect(mihomoObj.proxies).toHaveLength(2)
    expect(new Set(mihomoObj.proxies.map((p) => p.server))).toEqual(new Set(['10.0.0.1', '10.0.0.2']))
    expect(new Set(mihomoObj.proxies.map((p) => p.name))).toEqual(
      new Set([getCoreProxyName(subA), getCoreProxyName(subB)]),
    )
    expect(mihomoObj.listeners.find((l) => l.port === 20100)?.proxy).toBe(getCoreProxyName(subA))
    expect(mihomoObj.listeners.find((l) => l.port === 20101)?.proxy).toBe(getCoreProxyName(subB))

    const singbox = JSON.parse(
      generateSingBoxConfig({
        nodes: [subA, subB],
        workspaceMappings: mappings,
        controllerPort: 19100,
        controllerSecret: 'sec',
      }),
    ) as {
      outbounds: Array<{ tag: string; server?: string }>
      route: { rules: Array<{ outbound: string }> }
    }
    expect(singbox.outbounds.filter((o) => o.server).map((o) => o.server)).toEqual(['10.0.0.1', '10.0.0.2'])
    expect(singbox.route.rules.map((r) => r.outbound)).toEqual([
      getCoreProxyName(subA),
      getCoreProxyName(subB),
    ])
  })

  it('allocates unique ports and applies per-workspace custom proxies via ProxyService', async () => {
    const dir = await makeTempDir()
    const storage = new JsonStorageRepository(dir)
    const kernel = new BrowserKernel()
    const wsService = new WorkspaceService(storage)

    const applied = new Map<string, SessionProxyConfig>()
    const proxyService = new ProxyService(storage, {
      runtimeDir: join(dir, 'proxy-runtime'),
      getWorkspaces: () => wsService.list(),
      getProxyBinaryPath: () => undefined,
      updateWorkspaceProxy: (wsId, binding) => wsService.update(wsId, { proxy: binding }),
      applier: {
        applySessionProxy(ws, cfg) {
          applied.set(ws.id, cfg)
        },
      },
    })

    kernel.use(wsService).use(proxyService)
    await kernel.start()

    const ws1 = wsService.list()[0]!
    const ws2 = await wsService.create({ name: '账号空间 2', icon: '🔐', seedColor: '#147A6B' })
    await proxyService.setWorkspaceProxy(ws1.id, {
      mode: 'custom',
      customUrl: 'http://user1:pass1@10.0.0.2:8080',
    })
    await proxyService.setWorkspaceProxy(ws2.id, { mode: 'direct' })

    expect(applied.get(ws1.id)).toMatchObject({
      mode: 'fixed_servers',
      proxyRules: 'http://10.0.0.2:8080',
      auth: { username: 'user1', password: 'pass1' },
    })
    expect(applied.get(ws2.id)).toEqual({ mode: 'direct' })

    const allocator = new PortAllocator(18200, 18210)
    const p1 = await allocator.allocateForWorkspace('a')
    const p2 = await allocator.allocateForWorkspace('b')
    expect(p1).not.toBe(p2)

    // Suspending ProxyService switches sessions to system without destroying saved workspace proxy binding,
    // and resuming restores the persisted custom proxy.
    await proxyService.setSuspended(true)
    expect(proxyService.isSuspended()).toBe(true)
    expect(applied.get(ws1.id)).toEqual({ mode: 'system' })
    expect(wsService.get(ws1.id)?.proxy.mode).toBe('custom')

    await proxyService.setSuspended(false)
    expect(proxyService.isSuspended()).toBe(false)
    expect(applied.get(ws1.id)).toMatchObject({
      mode: 'fixed_servers',
      proxyRules: 'http://10.0.0.2:8080',
    })

    await kernel.stop()
  })

  it('enforces fail-closed blocking when mihomo binary is missing, bound node is deleted, or custom proxy is invalid', async () => {
    const dir = await makeTempDir()
    const storage = new JsonStorageRepository(dir)
    const kernel = new BrowserKernel()
    const wsService = new WorkspaceService(storage)

    const applied = new Map<string, SessionProxyConfig>()
    const proxyService = new ProxyService(storage, {
      runtimeDir: join(dir, 'proxy-runtime'),
      getWorkspaces: () => wsService.list(),
      getProxyBinaryPath: () => undefined,
      updateWorkspaceProxy: (wsId, binding) => wsService.update(wsId, { proxy: binding }),
      applier: {
        applySessionProxy(ws, cfg) {
          applied.set(ws.id, cfg)
        },
      },
    })

    kernel.use(wsService).use(proxyService)
    await kernel.start()

    const ws = wsService.list()[0]!
    const imported = await proxyService.importSubscription({
      name: 'sub',
      content: 'trojan://pw@198.51.100.7:443#Node-1',
    })
    const nodeId = imported.nodes[0]!.id

    // Missing mihomo binary -> fail-closed
    const stNoBin = await proxyService.setWorkspaceProxy(ws.id, {
      mode: 'managed-node',
      nodeId,
    })
    expect(applied.get(ws.id)?.mode).toBe('blocked')
    expect(stNoBin.workspaceStatuses[ws.id]?.blocked).toBe(true)

    // Deleted node -> fail-closed
    await proxyService.deleteSubscription(imported.subscription.id)
    const stDeleted = proxyService.getStatus()
    expect(applied.get(ws.id)?.mode).toBe('blocked')
    expect(stDeleted.workspaceStatuses[ws.id]?.blocked).toBe(true)

    // Invalid custom URL -> fail-closed
    const stInvalidCustom = await proxyService.setWorkspaceProxy(ws.id, {
      mode: 'custom',
      customUrl: 'not a valid proxy url',
    })
    expect(applied.get(ws.id)?.mode).toBe('blocked')
    expect(stInvalidCustom.workspaceStatuses[ws.id]?.blocked).toBe(true)

    await kernel.stop()
  })

  it('blocks workspace traffic on unexpected mihomo exit and automatically restarts with backoff', async () => {
    const dir = await makeTempDir()
    const fakeBin = join(dir, process.platform === 'win32' ? 'mihomo.exe' : 'mihomo')
    await writeFile(fakeBin, '#!/bin/sh\n', { mode: 0o755 })

    const storage = new JsonStorageRepository(dir)
    const kernel = new BrowserKernel()
    const wsService = new WorkspaceService(storage)

    class FakeChild extends EventEmitter {
      killed = false
      kill(): boolean {
        this.killed = true
        return true
      }
    }
    const spawned: FakeChild[] = []
    const appliedHistory: SessionProxyConfig[] = []

    const proxyService = new ProxyService(storage, {
      runtimeDir: join(dir, 'proxy-runtime'),
      getWorkspaces: () => wsService.list(),
      getProxyBinaryPath: () => fakeBin,
      updateWorkspaceProxy: (wsId, binding) => wsService.update(wsId, { proxy: binding }),
      applier: {
        applySessionProxy(_ws, cfg) {
          appliedHistory.push(cfg)
        },
      },
      coreAdapterOptions: {
        spawnFn: (() => {
          const child = new FakeChild()
          spawned.push(child)
          return child as unknown as ChildProcess
        }) as never,
        restartBackoffMs: [25, 50],
        maxRestartAttempts: 2,
        healthyResetMs: 5000,
      },
    })

    kernel.use(wsService).use(proxyService)
    await kernel.start()

    const ws = wsService.list()[0]!
    const imported = await proxyService.importSubscription({
      name: 'sub',
      content: 'trojan://pw@198.51.100.8:443#Node-Crash',
    })
    await proxyService.setWorkspaceProxy(ws.id, {
      mode: 'managed-node',
      nodeId: imported.nodes[0]!.id,
    })

    expect(spawned).toHaveLength(1)
    expect(appliedHistory[appliedHistory.length - 1]?.mode).toBe('fixed_servers')

    // Simulate unexpected core crash
    spawned[0]!.emit('exit', 1, null)
    await new Promise((r) => setTimeout(r, 5))
    expect(appliedHistory[appliedHistory.length - 1]?.mode).toBe('blocked')
    expect(proxyService.getStatus().workspaceStatuses[ws.id]?.blocked).toBe(true)

    // Wait for backoff restart
    await new Promise((r) => setTimeout(r, 80))
    expect(spawned).toHaveLength(2)
    expect(appliedHistory[appliedHistory.length - 1]?.mode).toBe('fixed_servers')
    expect(proxyService.getStatus().workspaceStatuses[ws.id]?.blocked).toBe(false)

    await kernel.stop()
  })

  it('tolerates malformed percent-encoding, deduplicates 20k same-named nodes fast, and restricts custom schemes', () => {
    const imported = parseProxyImport(
      [
        'trojan://pass@1.2.3.4:443#%E9%A6%99%E6%B8%AF01',
        'vless://11111111-2222-3333-4444-555555555555@5.6.7.8:443?security=tls#%E0%A4%A',
      ].join('\n'),
      'sub_malformed',
    )
    expect(imported.nodes).toHaveLength(2)

    const t0 = Date.now()
    const dup20k = parseProxyImport(
      Array.from({ length: 20_000 }, () => 'trojan://pw@1.1.1.1:443#same').join('\n'),
      'sub_20k',
    )
    expect(dup20k.nodes).toHaveLength(20_000)
    expect(Date.now() - t0).toBeLessThan(1500)

    for (const badScheme of ['ftp', 'file', 'javascript', 'socks4', 'gopher']) {
      expect(() => parseCustomProxyUrl(`${badScheme}://127.0.0.1:8080`)).toThrow(
        /仅支持 http、https 或 socks5|无效的自定义代理地址/,
      )
    }
    expect(parseCustomProxyUrl('https://127.0.0.1:8443').proxyRules).toBe('https://127.0.0.1:8443')
  })
})
