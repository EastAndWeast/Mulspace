import { randomUUID } from 'node:crypto'
import {
  createServiceToken,
  type CreateWorkspaceInput,
  type IKernelContext,
  type IKernelModule,
  type IStorageRepository,
  type UpdateWorkspaceInput,
  type WindowId,
  type Workspace,
  type WorkspaceId,
} from '@wb/contracts'

export const WorkspaceServiceToken = createServiceToken<WorkspaceService>('WorkspaceService')

const DEFAULT_SEED_COLORS = ['#3B82F6', '#8B5CF6', '#10B981', '#F59E0B', '#EC4899', '#06B6D4']
const VALID_WEBRTC_POLICIES = new Set(['default', 'disable_non_proxied_udp'])
const VALID_PROXY_MODES = new Set(['direct', 'system', 'custom', 'managed-node'])

function assertOptionalStringField(value: unknown, fieldName: string, maxLen = 512): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new Error(`工作区字段 ${fieldName} 必须为字符串`)
  }
  const trimmed = value.trim()
  if (trimmed.length > maxLen) {
    throw new Error(`工作区字段 ${fieldName} 长度不能超过 ${maxLen} 个字符`)
  }
  return trimmed || undefined
}

function validateIsolationInput(
  input: Partial<Workspace['isolation']> | undefined,
  base: Workspace['isolation'],
): Workspace['isolation'] {
  if (!input) return base
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('workspace.isolation 必须为对象')
  }
  const webrtcPolicy = input.webrtcPolicy !== undefined ? input.webrtcPolicy : base.webrtcPolicy
  if (typeof webrtcPolicy !== 'string' || !VALID_WEBRTC_POLICIES.has(webrtcPolicy)) {
    throw new Error(`无效的 webrtcPolicy: ${String(webrtcPolicy)}`)
  }
  const persistSessionCookies =
    input.persistSessionCookies !== undefined ? input.persistSessionCookies : base.persistSessionCookies
  if (persistSessionCookies !== undefined && typeof persistSessionCookies !== 'boolean') {
    throw new Error('workspace.isolation.persistSessionCookies 必须为布尔值')
  }
  return {
    userAgent:
      'userAgent' in input
        ? assertOptionalStringField(input.userAgent, 'isolation.userAgent', 512)
        : base.userAgent,
    acceptLanguage:
      'acceptLanguage' in input
        ? assertOptionalStringField(input.acceptLanguage, 'isolation.acceptLanguage', 128)
        : base.acceptLanguage,
    timezone:
      'timezone' in input
        ? assertOptionalStringField(input.timezone, 'isolation.timezone', 64)
        : base.timezone,
    webrtcPolicy: webrtcPolicy as Workspace['isolation']['webrtcPolicy'],
    persistSessionCookies: persistSessionCookies ?? true,
  }
}

function validateProxyBinding(
  input: Partial<Workspace['proxy']> | undefined,
  base: Workspace['proxy'],
): Workspace['proxy'] {
  if (!input) return base
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('workspace.proxy 必须为对象')
  }
  const mode = input.mode !== undefined ? input.mode : base.mode
  if (typeof mode !== 'string' || !VALID_PROXY_MODES.has(mode)) {
    throw new Error(`无效的代理模式: ${String(mode)}`)
  }
  return {
    mode: mode as Workspace['proxy']['mode'],
    customUrl:
      'customUrl' in input ? assertOptionalStringField(input.customUrl, 'proxy.customUrl', 1024) : base.customUrl,
    nodeId: 'nodeId' in input ? assertOptionalStringField(input.nodeId, 'proxy.nodeId', 128) : base.nodeId,
    groupName:
      'groupName' in input ? assertOptionalStringField(input.groupName, 'proxy.groupName', 128) : base.groupName,
  }
}

function sanitizeHexColor(input?: string): string {
  if (input && /^#[0-9a-fA-F]{6}$/.test(input)) {
    return input
  }
  return DEFAULT_SEED_COLORS[Math.floor(Math.random() * DEFAULT_SEED_COLORS.length)]!
}

export class WorkspaceService implements IKernelModule {
  readonly id = 'workspace-core'

  private ctx!: IKernelContext
  private workspaces: Workspace[] = []
  private readonly windowActiveWorkspace = new Map<WindowId, WorkspaceId>()
  private lastActiveWorkspaceId: WorkspaceId | null = null

  constructor(private readonly storage: IStorageRepository) {}

  async init(ctx: IKernelContext): Promise<void> {
    this.ctx = ctx
    const state = await this.storage.loadState()
    this.workspaces = state.workspaces
    this.lastActiveWorkspaceId = state.lastActiveWorkspaceId ?? this.workspaces[0]?.id ?? null
    ctx.services.register(WorkspaceServiceToken, this)
  }

  list(): Workspace[] {
    return this.workspaces.map((w) => structuredClone(w))
  }

  get(workspaceId: WorkspaceId): Workspace | undefined {
    const ws = this.workspaces.find((w) => w.id === workspaceId)
    return ws ? structuredClone(ws) : undefined
  }

  getDefaultWorkspaceId(): WorkspaceId {
    if (this.lastActiveWorkspaceId && this.workspaces.some((w) => w.id === this.lastActiveWorkspaceId)) {
      return this.lastActiveWorkspaceId
    }
    if (!this.workspaces[0]) {
      throw new Error('No workspaces available')
    }
    return this.workspaces[0].id
  }

  getActiveWorkspaceForWindow(windowId: WindowId): WorkspaceId {
    const active = this.windowActiveWorkspace.get(windowId)
    if (active && this.workspaces.some((w) => w.id === active)) {
      return active
    }
    const fallback = this.getDefaultWorkspaceId()
    this.windowActiveWorkspace.set(windowId, fallback)
    return fallback
  }

  async bindWindowToWorkspace(windowId: WindowId, workspaceId: WorkspaceId): Promise<Workspace> {
    const ws = this.workspaces.find((w) => w.id === workspaceId)
    if (!ws) {
      throw new Error(`Workspace not found: ${workspaceId}`)
    }
    this.windowActiveWorkspace.set(windowId, workspaceId)
    const changed = this.lastActiveWorkspaceId !== workspaceId
    this.lastActiveWorkspaceId = workspaceId
    this.ctx.events.emit('workspace:switched', { windowId, workspaceId })
    if (changed) {
      void this.storage.saveLastActiveWorkspaceId(workspaceId).catch(() => undefined)
    }
    return structuredClone(ws)
  }

  unbindWindow(windowId: WindowId): void {
    this.windowActiveWorkspace.delete(windowId)
  }

  getWindowsForWorkspace(workspaceId: WorkspaceId): WindowId[] {
    const result: WindowId[] = []
    for (const [winId, wsId] of this.windowActiveWorkspace.entries()) {
      if (wsId === workspaceId) result.push(winId)
    }
    return result
  }

  async create(input: CreateWorkspaceInput): Promise<Workspace> {
    if (!input || typeof input !== 'object' || typeof input.name !== 'string') {
      throw new Error('Workspace name cannot be empty')
    }
    const trimmedName = input.name.trim()
    if (!trimmedName || trimmedName.length > 64) {
      throw new Error('Workspace name cannot be empty')
    }
    if (input.icon !== undefined && typeof input.icon !== 'string') {
      throw new Error('Workspace icon must be a string')
    }

    const now = Date.now()
    const id = `ws_${randomUUID().slice(0, 8)}`
    const proxy = validateProxyBinding(input.proxy, { mode: 'system' })
    const defaultWebRtcPolicy =
      proxy.mode === 'custom' || proxy.mode === 'managed-node'
        ? 'disable_non_proxied_udp'
        : 'default'
    const isolation = validateIsolationInput(input.isolation, {
      webrtcPolicy: defaultWebRtcPolicy,
      persistSessionCookies: true,
    })

    const workspace: Workspace = {
      id,
      name: trimmedName,
      icon: input.icon?.trim() || '🌐',
      seedColor: sanitizeHexColor(input.seedColor),
      partition: `persist:ws-${id}`,
      isolation,
      proxy,
      agentPolicy: {
        enabled: true,
        isolatedMemory: true,
        allowCrossWorkspaceRead: false,
        enabledSkillIds: [],
        enabledMcpServerIds: [],
      },
      pinnedTabIds: [],
      activeTabId: null,
      createdAt: now,
      updatedAt: now,
    }

    this.workspaces.push(workspace)
    await this.storage.saveWorkspace(workspace)
    this.ctx.events.emit('workspace:created', { workspace: structuredClone(workspace) })
    return structuredClone(workspace)
  }

  async update(workspaceId: WorkspaceId, patch: UpdateWorkspaceInput): Promise<Workspace> {
    const idx = this.workspaces.findIndex((w) => w.id === workspaceId)
    if (idx < 0) {
      throw new Error(`Workspace not found: ${workspaceId}`)
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('Invalid workspace update patch')
    }

    const current = this.workspaces[idx]!
    if (patch.name !== undefined && typeof patch.name !== 'string') {
      throw new Error('Workspace name must be a string')
    }
    if (patch.icon !== undefined && typeof patch.icon !== 'string') {
      throw new Error('Workspace icon must be a string')
    }
    const nextName = patch.name !== undefined ? patch.name.trim() : current.name
    if (!nextName || nextName.length > 64) {
      throw new Error('Workspace name cannot be empty')
    }

    const nextIsolation = validateIsolationInput(patch.isolation, current.isolation)
    const nextProxy = validateProxyBinding(patch.proxy, current.proxy)

    const updated: Workspace = {
      ...current,
      name: nextName,
      icon: patch.icon !== undefined ? patch.icon.trim() || current.icon : current.icon,
      seedColor: patch.seedColor !== undefined ? sanitizeHexColor(patch.seedColor) : current.seedColor,
      isolation: nextIsolation,
      proxy: nextProxy,
      agentPolicy: patch.agentPolicy
        ? {
            ...current.agentPolicy,
            ...patch.agentPolicy,
            allowCrossWorkspaceRead: false,
          }
        : current.agentPolicy,
      pinnedTabIds: patch.pinnedTabIds ?? current.pinnedTabIds,
      activeTabId: patch.activeTabId !== undefined ? patch.activeTabId : current.activeTabId,
      updatedAt: Date.now(),
    }

    this.workspaces[idx] = updated
    await this.storage.saveWorkspace(updated)
    try {
      this.ctx.events.emit('workspace:updated', { workspace: structuredClone(updated) })
    } catch (err) {
      this.workspaces[idx] = current
      await this.storage.saveWorkspace(current).catch(() => undefined)
      throw err
    }
    return structuredClone(updated)
  }

  async reorder(orderedIds: WorkspaceId[]): Promise<Workspace[]> {
    const byId = new Map(this.workspaces.map((w) => [w.id, w]))
    const next: Workspace[] = []
    const seen = new Set<WorkspaceId>()
    for (const id of orderedIds) {
      if (seen.has(id)) continue
      const match = byId.get(id)
      if (!match) continue
      seen.add(id)
      next.push(match)
    }
    for (const ws of this.workspaces) {
      if (!seen.has(ws.id)) {
        next.push(ws)
      }
    }
    this.workspaces = next
    const ids = this.workspaces.map((w) => w.id)
    await this.storage.reorderWorkspaces(ids)
    this.ctx.events.emit('workspace:reordered', { workspaceIds: ids })
    return this.list()
  }

  async delete(workspaceId: WorkspaceId): Promise<void> {
    if (this.workspaces.length <= 1) {
      throw new Error('至少需要保留一个工作区，无法删除最后一个工作区')
    }
    const target = this.workspaces.find((w) => w.id === workspaceId)
    if (!target) {
      throw new Error(`Workspace not found: ${workspaceId}`)
    }

    this.workspaces = this.workspaces.filter((w) => w.id !== workspaceId)
    const fallbackId = this.workspaces[0]!.id
    if (this.lastActiveWorkspaceId === workspaceId) {
      this.lastActiveWorkspaceId = fallbackId
    }

    for (const [winId, activeWsId] of this.windowActiveWorkspace.entries()) {
      if (activeWsId === workspaceId) {
        this.windowActiveWorkspace.set(winId, fallbackId)
        this.ctx.events.emit('workspace:switched', { windowId: winId, workspaceId: fallbackId })
      }
    }

    await this.storage.deleteWorkspace(workspaceId)
    this.ctx.events.emit('workspace:deleted', { workspaceId, partition: target.partition })
  }
}
