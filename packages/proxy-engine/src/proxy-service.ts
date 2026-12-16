import { randomUUID } from 'node:crypto'
import { Socket } from 'node:net'
import {
  createServiceToken,
  type IKernelContext,
  type IKernelModule,
  type ImportProxySubscriptionInput,
  type IStorageRepository,
  type ProxyEngineStatus,
  type ProxyNode,
  type ProxySubscription,
  type Workspace,
  type WorkspaceId,
  type WorkspaceProxyBinding,
  type WorkspaceProxyStatus,
} from '@wb/contracts'
import {
  MihomoCoreAdapter,
  type MihomoCoreAdapterOptions,
  type MihomoCoreStatusEvent,
} from './mihomo-adapter.js'
import { parseCustomProxyUrl, parseProxyImport } from './parsers.js'
import { PortAllocator } from './port-allocator.js'
import { getCoreProxyName, type WorkspaceListenerMapping } from './config-generator.js'

export const ProxyServiceToken = createServiceToken<ProxyService>('ProxyService')

export interface SessionProxyConfig {
  mode: 'direct' | 'system' | 'fixed_servers' | 'blocked'
  proxyRules?: string
  proxyBypassRules?: string
  auth?: { username: string; password: string }
  blockReason?: string
}

export interface ISessionProxyApplier {
  applySessionProxy(workspace: Workspace, config: SessionProxyConfig): Promise<void> | void
}

export interface ProxyServiceOptions {
  runtimeDir: string
  resourcesPath?: string
  getWorkspaces(): Workspace[]
  getProxyBinaryPath(): string | undefined
  updateWorkspaceProxy(workspaceId: WorkspaceId, binding: WorkspaceProxyBinding): Promise<Workspace>
  applier: ISessionProxyApplier
  coreAdapterOptions?: Omit<MihomoCoreAdapterOptions, 'onStatusChange'>
}

async function measureTcpConnectLatency(host: string, port: number, timeoutMs = 3500): Promise<number | null> {
  return new Promise((resolve) => {
    const start = Date.now()
    const socket = new Socket()
    let settled = false
    const finish = (latency: number | null): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(latency)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(Date.now() - start))
    socket.once('timeout', () => finish(null))
    socket.once('error', () => finish(null))
    socket.connect(port, host)
  })
}

export class ProxyService implements IKernelModule {
  readonly id = 'proxy-engine'

  private ctx!: IKernelContext
  private suspended = false
  private subscriptions: ProxySubscription[] = []
  private nodes: ProxyNode[] = []
  private readonly portAllocator = new PortAllocator()
  private readonly core: MihomoCoreAdapter
  private readonly workspaceStatuses = new Map<WorkspaceId, WorkspaceProxyStatus>()

  constructor(
    private readonly storage: IStorageRepository,
    private readonly options: ProxyServiceOptions,
  ) {
    this.core = new MihomoCoreAdapter(options.runtimeDir, {
      ...options.coreAdapterOptions,
      onStatusChange: (ev) => {
        void this.handleCoreStatusChange(ev)
      },
    })
  }

  async init(ctx: IKernelContext): Promise<void> {
    this.ctx = ctx
    const state = await this.storage.loadState()
    this.subscriptions = state.proxySubscriptions
    this.nodes = state.proxyNodes

    const needsManagedCore = this.options
      .getWorkspaces()
      .some((ws) => ws.proxy.mode === 'managed-node' && Boolean(ws.proxy.nodeId))
    if (needsManagedCore) {
      await this.core.findBinary(this.options.getProxyBinaryPath(), this.options.resourcesPath)
    } else {
      // Probe Mihomo binary in background without delaying startup
      void this.core
        .findBinary(this.options.getProxyBinaryPath(), this.options.resourcesPath)
        .then(() => this.emitUpdated())
        .catch(() => undefined)
    }

    ctx.events.on('workspace:created', ({ workspace }) => {
      void this.reconcileAllWorkspaces([workspace])
    })
    ctx.events.on('workspace:deleted', ({ workspaceId }) => {
      this.portAllocator.releaseWorkspace(workspaceId)
      this.workspaceStatuses.delete(workspaceId)
      void this.reconcileAllWorkspaces()
    })

    await this.reconcileAllWorkspaces()
    ctx.services.register(ProxyServiceToken, this)
  }

  async dispose(): Promise<void> {
    await this.core.stop()
  }

  listSubscriptions(): ProxySubscription[] {
    return this.subscriptions.map((s) => structuredClone(s))
  }

  listNodes(): ProxyNode[] {
    return this.nodes.map((n) => structuredClone(n))
  }

  listNodeSummaries(): ProxyNode[] {
    return this.nodes.map((n) => ({
      id: n.id,
      subscriptionId: n.subscriptionId,
      name: n.name,
      protocol: n.protocol,
      server: n.server,
      port: n.port,
      rawConfig: {},
      latencyMs: n.latencyMs,
    }))
  }

  getStatus(): ProxyEngineStatus {
    const coreStatus = this.core.getStatusSnapshot()
    const workspaceStatuses: Record<WorkspaceId, WorkspaceProxyStatus> = {}
    for (const [wsId, status] of this.workspaceStatuses.entries()) {
      workspaceStatuses[wsId] = structuredClone(status)
    }
    return {
      coreKind: 'mihomo',
      ...coreStatus,
      workspaceStatuses,
    }
  }

  async setBinaryPath(binaryPath: string): Promise<ProxyEngineStatus> {
    await this.core.findBinary(binaryPath || undefined, this.options.resourcesPath)
    await this.reconcileAllWorkspaces()
    return this.getStatus()
  }

  async importSubscription(input: ImportProxySubscriptionInput): Promise<{
    subscription: ProxySubscription
    nodes: ProxyNode[]
  }> {
    let rawContent = input.content?.trim() ?? ''
    if (!rawContent && input.url) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15_000)
      try {
        const res = await fetch(input.url.trim(), { signal: controller.signal })
        if (!res.ok) {
          throw new Error(`拉取订阅失败: HTTP ${res.status}`)
        }
        rawContent = await res.text()
      } finally {
        clearTimeout(timer)
      }
    }

    const subId = `sub_${randomUUID().slice(0, 8)}`
    const parsed = parseProxyImport(rawContent, subId)
    const subscription: ProxySubscription = {
      id: subId,
      name: input.name.trim() || '未命名订阅',
      url: input.url?.trim() || undefined,
      format: parsed.format,
      updatedAt: Date.now(),
      nodeCount: parsed.nodes.length,
    }

    this.subscriptions.push(subscription)
    this.nodes.push(...parsed.nodes)
    await this.storage.saveProxyData(this.subscriptions, this.nodes)
    this.emitUpdated()
    return { subscription: structuredClone(subscription), nodes: parsed.nodes.map((n) => structuredClone(n)) }
  }

  async deleteSubscription(subscriptionId: string): Promise<void> {
    this.subscriptions = this.subscriptions.filter((s) => s.id !== subscriptionId)
    this.nodes = this.nodes.filter((n) => n.subscriptionId !== subscriptionId)
    await this.storage.saveProxyData(this.subscriptions, this.nodes)
    await this.reconcileAllWorkspaces()
  }

  async testNodeLatency(nodeId: string): Promise<number | null> {
    const node = this.nodes.find((n) => n.id === nodeId)
    if (!node) return null

    let latency = await this.core.testNodeDelay(getCoreProxyName(node))
    if (latency === null) {
      latency = await measureTcpConnectLatency(node.server, node.port)
    }

    node.latencyMs = latency
    await this.storage.saveProxyData(this.subscriptions, this.nodes)
    for (const status of this.workspaceStatuses.values()) {
      if (status.nodeId === nodeId) {
        status.latencyMs = latency
      }
    }
    this.emitUpdated()
    return latency
  }

  async setWorkspaceProxy(workspaceId: WorkspaceId, binding: WorkspaceProxyBinding): Promise<ProxyEngineStatus> {
    await this.options.updateWorkspaceProxy(workspaceId, binding)
    await this.reconcileAllWorkspaces()
    return this.getStatus()
  }

  isSuspended(): boolean {
    return this.suspended
  }

  async setSuspended(suspended: boolean): Promise<void> {
    if (this.suspended === suspended) return
    this.suspended = suspended
    if (suspended) {
      await this.core.stop()
      const workspaces = this.options.getWorkspaces()
      await Promise.all(
        workspaces.map(async (ws) => {
          this.portAllocator.releaseWorkspace(ws.id)
          this.workspaceStatuses.set(ws.id, {
            workspaceId: ws.id,
            mode: 'system',
            localProxyUrl: null,
            blocked: false,
          })
          await this.options.applier.applySessionProxy(ws, { mode: 'system' })
        }),
      )
      this.emitUpdated()
      return
    }
    await this.reconcileAllWorkspaces()
  }

  private async handleCoreStatusChange(ev: MihomoCoreStatusEvent): Promise<void> {
    if (this.suspended) return
    if (!ev.running) {
      const baseReason = ev.error || 'mihomo 代理内核已停止运行'
      const blockReason = ev.restarting ? `${baseReason}（正在自动重启…）` : baseReason
      const workspaces = this.options.getWorkspaces()
      await Promise.all(
        workspaces
          .filter((ws) => ws.proxy.mode === 'managed-node')
          .map(async (ws) => {
            const prev = this.workspaceStatuses.get(ws.id)
            this.workspaceStatuses.set(ws.id, {
              workspaceId: ws.id,
              mode: 'managed-node',
              localProxyUrl: prev?.localProxyUrl ?? null,
              nodeId: prev?.nodeId ?? ws.proxy.nodeId,
              nodeName: prev?.nodeName,
              latencyMs: prev?.latencyMs,
              blocked: true,
              error: blockReason,
            })
            await this.options.applier.applySessionProxy(ws, {
              mode: 'blocked',
              blockReason,
            })
          }),
      )
      this.emitUpdated()
      return
    }

    await this.reconcileAllWorkspaces()
  }

  async reconcileAllWorkspaces(extraWorkspaces: Workspace[] = []): Promise<void> {
    if (this.suspended) {
      const byId = new Map<WorkspaceId, Workspace>()
      for (const ws of this.options.getWorkspaces()) byId.set(ws.id, ws)
      for (const ws of extraWorkspaces) byId.set(ws.id, ws)
      await Promise.all(
        [...byId.values()].map(async (ws) => {
          this.portAllocator.releaseWorkspace(ws.id)
          this.workspaceStatuses.set(ws.id, {
            workspaceId: ws.id,
            mode: 'system',
            localProxyUrl: null,
            blocked: false,
          })
          await this.options.applier.applySessionProxy(ws, { mode: 'system' })
        }),
      )
      this.emitUpdated()
      return
    }
    const byId = new Map<WorkspaceId, Workspace>()
    for (const ws of this.options.getWorkspaces()) byId.set(ws.id, ws)
    for (const ws of extraWorkspaces) byId.set(ws.id, ws)

    const managedMappings: WorkspaceListenerMapping[] = []
    const pendingSessionApplies: Array<{ ws: Workspace; cfg: SessionProxyConfig }> = []

    for (const ws of byId.values()) {
      const binding = ws.proxy
      if (binding.mode === 'direct') {
        this.portAllocator.releaseWorkspace(ws.id)
        this.workspaceStatuses.set(ws.id, {
          workspaceId: ws.id,
          mode: 'direct',
          localProxyUrl: null,
          blocked: false,
        })
        pendingSessionApplies.push({ ws, cfg: { mode: 'direct' } })
      } else if (binding.mode === 'system') {
        this.portAllocator.releaseWorkspace(ws.id)
        this.workspaceStatuses.set(ws.id, {
          workspaceId: ws.id,
          mode: 'system',
          localProxyUrl: null,
          blocked: false,
        })
        pendingSessionApplies.push({ ws, cfg: { mode: 'system' } })
      } else if (binding.mode === 'custom') {
        this.portAllocator.releaseWorkspace(ws.id)
        if (!binding.customUrl?.trim()) {
          const reason = '未填写自定义代理地址，已阻断该工作区网络以防直连泄露'
          this.workspaceStatuses.set(ws.id, {
            workspaceId: ws.id,
            mode: 'custom',
            localProxyUrl: null,
            blocked: true,
            error: reason,
          })
          pendingSessionApplies.push({ ws, cfg: { mode: 'blocked', blockReason: reason } })
        } else {
          try {
            const parsed = parseCustomProxyUrl(binding.customUrl)
            this.workspaceStatuses.set(ws.id, {
              workspaceId: ws.id,
              mode: 'custom',
              localProxyUrl: parsed.proxyRules,
              blocked: false,
            })
            pendingSessionApplies.push({
              ws,
              cfg: {
                mode: 'fixed_servers',
                proxyRules: parsed.proxyRules,
                proxyBypassRules: 'localhost,127.0.0.1,::1',
                auth:
                  parsed.username !== undefined
                    ? { username: parsed.username, password: parsed.password ?? '' }
                    : undefined,
              },
            })
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err)
            this.workspaceStatuses.set(ws.id, {
              workspaceId: ws.id,
              mode: 'custom',
              localProxyUrl: null,
              blocked: true,
              error: reason,
            })
            pendingSessionApplies.push({ ws, cfg: { mode: 'blocked', blockReason: reason } })
          }
        }
      } else if (binding.mode === 'managed-node' && binding.nodeId) {
        const node = this.nodes.find((n) => n.id === binding.nodeId)
        if (!node) {
          this.portAllocator.releaseWorkspace(ws.id)
          const reason = '绑定的节点已不存在，已阻断该工作区网络以防直连泄露，请重新选择节点或切换代理模式'
          this.workspaceStatuses.set(ws.id, {
            workspaceId: ws.id,
            mode: 'managed-node',
            localProxyUrl: null,
            blocked: true,
            error: reason,
          })
          pendingSessionApplies.push({ ws, cfg: { mode: 'blocked', blockReason: reason } })
        } else {
          const port = await this.portAllocator.allocateForWorkspace(ws.id)
          const localProxyUrl = `http://127.0.0.1:${port}`
          managedMappings.push({ workspaceId: ws.id, port, node })
          this.workspaceStatuses.set(ws.id, {
            workspaceId: ws.id,
            mode: 'managed-node',
            localProxyUrl,
            nodeId: node.id,
            nodeName: node.name,
            latencyMs: node.latencyMs ?? null,
            blocked: false,
          })
          pendingSessionApplies.push({
            ws,
            cfg: {
              mode: 'fixed_servers',
              proxyRules: localProxyUrl,
              proxyBypassRules: 'localhost,127.0.0.1,::1',
            },
          })
        }
      } else {
        this.portAllocator.releaseWorkspace(ws.id)
        const reason = '代理配置不完整，已阻断该工作区网络以防直连泄露'
        this.workspaceStatuses.set(ws.id, {
          workspaceId: ws.id,
          mode: binding.mode,
          localProxyUrl: null,
          blocked: true,
          error: reason,
        })
        pendingSessionApplies.push({ ws, cfg: { mode: 'blocked', blockReason: reason } })
      }
    }

    await this.core.applyConfig(
      this.nodes,
      managedMappings,
      this.options.getProxyBinaryPath(),
      this.options.resourcesPath,
    )

    const coreSnap = this.core.getStatusSnapshot()
    if (managedMappings.length > 0 && (!coreSnap.binaryFound || !coreSnap.running)) {
      const reason =
        coreSnap.lastError ||
        'mihomo 代理内核不可用或未运行，已阻断该工作区网络以防直连泄露'
      for (const m of managedMappings) {
        const prev = this.workspaceStatuses.get(m.workspaceId)
        if (prev) {
          prev.blocked = true
          prev.error = reason
        }
      }
    }

    await Promise.all(
      pendingSessionApplies.map((item) => {
        // Fail-closed: if a managed-node workspace lacks a running core, block egress instead of falling back to direct
        if (item.ws.proxy.mode === 'managed-node' && (!coreSnap.binaryFound || !coreSnap.running)) {
          const blockReason =
            this.workspaceStatuses.get(item.ws.id)?.error ??
            coreSnap.lastError ??
            'mihomo 代理内核不可用，已阻断该工作区网络以防直连泄露'
          return this.options.applier.applySessionProxy(item.ws, {
            mode: 'blocked',
            blockReason,
          })
        }
        return this.options.applier.applySessionProxy(item.ws, item.cfg)
      }),
    )

    this.emitUpdated()
  }

  private emitUpdated(): void {
    this.ctx?.events.emit('proxy:updated', { status: this.getStatus() })
  }
}
