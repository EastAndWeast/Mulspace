import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserKernel } from '@wb/kernel'
import { JsonStorageRepository } from '@wb/storage'
import { WorkspaceService } from '../workspace-service.js'

const fixtures: Array<{ dir: string; storage: JsonStorageRepository }> = []

async function createService() {
  const dir = await mkdtemp(join(tmpdir(), 'wb-ws-test-'))
  const storage = new JsonStorageRepository(dir)
  fixtures.push({ dir, storage })
  const kernel = new BrowserKernel()
  const service = new WorkspaceService(storage)
  kernel.use(service)
  await kernel.start()
  return { service, kernel }
}

afterEach(async () => {
  for (const { dir, storage } of fixtures.splice(0)) {
    await storage.flushNow()
    await rm(dir, { recursive: true, force: true })
  }
})

describe('WorkspaceService', () => {
  it('creates isolated partitions with safe WebRTC defaults and prevents deleting last workspace', async () => {
    const { service } = await createService()
    const initial = service.list()
    expect(initial).toHaveLength(1)

    const wsA = await service.create({ name: 'Twitter 运营号 A', icon: '🐦', seedColor: '#1DA1F2' })
    const wsB = await service.create({ name: 'Twitter 运营号 B', icon: '🦉', seedColor: '#10B981' })
    const wsProxied = await service.create({
      name: '代理隔离空间',
      proxy: { mode: 'custom', customUrl: 'http://127.0.0.1:7890' },
    })

    expect(wsA.partition).toBe(`persist:ws-${wsA.id}`)
    expect(wsB.partition).toBe(`persist:ws-${wsB.id}`)
    expect(wsA.partition).not.toBe(wsB.partition)
    expect(wsA.isolation.webrtcPolicy).toBe('default')
    expect(wsProxied.isolation.webrtcPolicy).toBe('disable_non_proxied_udp')
    expect(wsA.proxy.mode).toBe('system')
    expect(wsA.agentPolicy.allowCrossWorkspaceRead).toBe(false)

    // Reorder workspaces and verify order updates
    const reordered = await service.reorder([wsB.id, wsA.id, initial[0]!.id, wsProxied.id])
    expect(reordered.map((w) => w.id)).toEqual([wsB.id, wsA.id, initial[0]!.id, wsProxied.id])

    // Delete down to 1 workspace, then deleting the last one must throw
    for (const ws of service.list().slice(1)) {
      await service.delete(ws.id)
    }
    expect(service.list()).toHaveLength(1)
    await expect(service.delete(service.list()[0]!.id)).rejects.toThrow(/至少需要保留一个工作区/)
  })

  it('tracks independent active workspaces per window', async () => {
    const { service } = await createService()
    const first = service.list()[0]!
    const second = await service.create({ name: '独立空间 2', icon: '🔐', seedColor: '#147A6B' })

    await service.bindWindowToWorkspace('win_1', first.id)
    await service.bindWindowToWorkspace('win_2', second.id)

    expect(service.getActiveWorkspaceForWindow('win_1')).toBe(first.id)
    expect(service.getActiveWorkspaceForWindow('win_2')).toBe(second.id)
  })

  it('validates isolation and proxy before persisting and rolls back if listener throws', async () => {
    const { service, kernel } = await createService()
    const ws = service.list()[0]!

    await expect(
      service.update(ws.id, { isolation: { webrtcPolicy: 'bogus-policy' as never } }),
    ).rejects.toThrow(/webrtcPolicy/)
    await expect(
      service.update(ws.id, { isolation: { userAgent: { toString: 1 } as never } }),
    ).rejects.toThrow(/userAgent/)
    expect(service.get(ws.id)?.isolation.webrtcPolicy).toBe('default')
    expect(service.get(ws.id)?.isolation.userAgent).toBeUndefined()

    const off = kernel.events.on('workspace:updated', () => {
      throw new Error('listener boom')
    })
    await expect(service.update(ws.id, { name: 'Should Rollback' })).rejects.toThrow('listener boom')
    off()
    expect(service.get(ws.id)?.name).toBe(ws.name)
  })
})
