import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { McpTunnelManager, parseTryCloudflareUrl } from '../mcp-tunnel-manager.js'

const tempDirs: string[] = []
const origPath = process.env.PATH

afterEach(async () => {
  process.env.PATH = origPath
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('mcp-tunnel-manager helpers', () => {
  it('extracts valid trycloudflare HTTPS URLs from cloudflared output', () => {
    const sample =
      '2026-12-30T11:55:00Z INF |  https://gentle-river-12ab.trycloudflare.com  |'
    expect(parseTryCloudflareUrl(sample)).toBe('https://gentle-river-12ab.trycloudflare.com')
    expect(parseTryCloudflareUrl('INF visiting https://example.com/path')).toBeNull()
    expect(parseTryCloudflareUrl('http://insecure-test.trycloudflare.com')).toBeNull()
  })

  it('reports initial tunnel status and returns actionable error when cloudflared is missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-tunnel-test-'))
    tempDirs.push(dir)
    process.env.PATH = dir

    const manager = new McpTunnelManager({
      userDataDir: dir,
      onPublicOriginChange: () => ({ pairingPin: null }),
    })

    const initial = manager.getStatus()
    expect(initial.running).toBe(false)
    expect(initial.starting).toBe(false)
    expect(initial.publicUrl).toBeNull()
    expect(initial.mcpEndpointUrl).toBeNull()
    expect(initial.pairingPin).toBeNull()
    expect(typeof initial.binaryFound).toBe('boolean')

    if (!initial.binaryFound) {
      await expect(manager.start(19388)).rejects.toThrow('cloudflared')
    }
    await expect(manager.start(0)).rejects.toThrow('端口无效')
    const stopped = await manager.stop()
    expect(stopped.running).toBe(false)
  })
})
