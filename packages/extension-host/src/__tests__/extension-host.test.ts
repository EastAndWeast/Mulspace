import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { BrowserKernel } from '@wb/kernel'
import { JsonStorageRepository } from '@wb/storage'
import { WorkspaceService } from '@wb/workspace-core'
import {
  assertSafeArchiveRelativePath,
  ExtensionService,
  extractChromeExtensionId,
  readExtensionManifest,
  unpackCrxBuffer,
} from '../index.js'

const tempDirs: string[] = []

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'wb-ext-test-'))
  tempDirs.push(dir)
  return dir
}

function buildSyntheticCrx3(files: Record<string, string>): Buffer {
  const zipData = zipSync(
    Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])),
  )
  const fakeHeader = Buffer.from('mock-crx3-proto-header')
  const prefix = Buffer.alloc(12)
  prefix.write('Cr24', 0, 'ascii')
  prefix.writeUInt32LE(3, 4)
  prefix.writeUInt32LE(fakeHeader.length, 8)
  return Buffer.concat([prefix, fakeHeader, Buffer.from(zipData)])
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('extension-host', () => {
  it('unpacks CRX3 archives safely and rejects Zip Slip traversal paths', async () => {
    expect(() => assertSafeArchiveRelativePath('../../etc/passwd')).toThrow(/Zip Slip/)
    expect(() => assertSafeArchiveRelativePath('/abs/path')).toThrow(/不安全/)
    expect(() => assertSafeArchiveRelativePath('foo\0bar.js')).toThrow(/不安全/)
    expect(() => assertSafeArchiveRelativePath('C:evil.js')).toThrow(/不安全/)

    const dir = await makeTempDir()
    const crx = buildSyntheticCrx3({
      'manifest.json': JSON.stringify({
        manifest_version: 3,
        name: 'Cookie Helper',
        version: '1.2.0',
        description: 'MV3 test extension',
        action: { default_popup: 'popup.html' },
      }),
      'popup.html': '<h1>Popup</h1>',
    })

    await unpackCrxBuffer(crx, dir)
    const manifest = await readExtensionManifest(dir)
    expect(manifest).toMatchObject({
      name: 'Cookie Helper',
      version: '1.2.0',
      manifestVersion: 3,
      popupPath: 'popup.html',
    })
    await expect(readExtensionManifest(join(dir, 'nonexistent-ext-dir'))).rejects.toThrow(
      '安装包内缺少 manifest.json',
    )
    expect(await readFile(join(dir, 'popup.html'), 'utf8')).toBe('<h1>Popup</h1>')
  })

  it('installs extensions and isolates enable/disable per workspace partition', async () => {
    const dir = await makeTempDir()
    const sampleExtDir = join(dir, 'sample-ext')
    await mkdir(sampleExtDir, { recursive: true })
    await writeFile(
      join(sampleExtDir, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'Workspace Ext',
        version: '0.1.0',
        action: { default_popup: 'index.html' },
      }),
    )

    const storage = new JsonStorageRepository(join(dir, 'data'))
    const kernel = new BrowserKernel()
    const wsService = new WorkspaceService(storage)

    const loadedByPartition = new Map<string, Set<string>>()
    let seq = 0
    const extService = new ExtensionService(storage, {
      extensionsDir: join(dir, 'extensions'),
      getWorkspaces: () => wsService.list(),
      adapter: {
        loadIntoSession(partition) {
          const id = `chrome_ext_${++seq}`
          const set = loadedByPartition.get(partition) ?? new Set<string>()
          set.add(id)
          loadedByPartition.set(partition, set)
          return id
        },
        removeFromSession(partition, runtimeId) {
          loadedByPartition.get(partition)?.delete(runtimeId)
        },
      },
    })

    kernel.use(wsService).use(extService)
    await kernel.start()

    const ws1 = wsService.list()[0]!
    const ws2 = await wsService.create({ name: '账号空间 2', icon: '🔐', seedColor: '#147A6B' })
    const installed = await extService.installFromFolder(sampleExtDir)

    // Newly installed extensions default to disabled everywhere until explicitly enabled per workspace
    expect(installed.enabledGlobally).toBe(false)
    expect(loadedByPartition.get(ws1.partition)?.size ?? 0).toBe(0)
    expect(loadedByPartition.get(ws2.partition)?.size ?? 0).toBe(0)

    // Enable in workspace 1, keep workspace 2 isolated
    await extService.toggleForWorkspace(installed.id, ws1.id, true)
    expect(loadedByPartition.get(ws1.partition)?.size).toBe(1)
    expect(loadedByPartition.get(ws2.partition)?.size ?? 0).toBe(0)

    // Disable again in workspace 1
    await extService.toggleForWorkspace(installed.id, ws1.id, false)
    expect(loadedByPartition.get(ws1.partition)?.size).toBe(0)
    expect(loadedByPartition.get(ws2.partition)?.size ?? 0).toBe(0)

    // Suspend unloads active runtime extensions cleanly and resume restores them
    await extService.toggleForWorkspace(installed.id, ws1.id, true)
    expect(loadedByPartition.get(ws1.partition)?.size).toBe(1)
    await extService.setSuspended(true)
    expect(extService.isSuspended()).toBe(true)
    expect(loadedByPartition.get(ws1.partition)?.size).toBe(0)
    await extService.setSuspended(false)
    expect(extService.isSuspended()).toBe(false)
    expect(loadedByPartition.get(ws1.partition)?.size).toBe(1)

    await kernel.stop()
  })

  it('extracts Chrome Web Store extension IDs and installs from synthetic CRX buffer', async () => {
    expect(extractChromeExtensionId('cjpalhdlnbpafiamejdnhcphjbkeiagm')).toBe(
      'cjpalhdlnbpafiamejdnhcphjbkeiagm',
    )
    expect(
      extractChromeExtensionId(
        'https://chromewebstore.google.com/detail/ublock-origin/cjpalhdlnbpafiamejdnhcphjbkeiagm?hl=zh-CN',
      ),
    ).toBe('cjpalhdlnbpafiamejdnhcphjbkeiagm')
    expect(
      extractChromeExtensionId(
        'https://chrome.google.com/webstore/detail/cjpalhdlnbpafiamejdnhcphjbkeiagm',
      ),
    ).toBe('cjpalhdlnbpafiamejdnhcphjbkeiagm')
    expect(extractChromeExtensionId('https://example.com/not-an-extension')).toBeNull()

    const dir = await makeTempDir()
    const storage = new JsonStorageRepository(join(dir, 'data'))
    const kernel = new BrowserKernel()
    const wsService = new WorkspaceService(storage)
    const extService = new ExtensionService(storage, {
      extensionsDir: join(dir, 'extensions'),
      getWorkspaces: () => wsService.list(),
      adapter: {
        loadIntoSession: () => 'runtime_store_ext',
        removeFromSession: () => undefined,
      },
    })
    kernel.use(wsService).use(extService)
    await kernel.start()

    const crx = buildSyntheticCrx3({
      'manifest.json': JSON.stringify({
        manifest_version: 3,
        name: 'Store Installed Ext',
        version: '2.0.1',
        action: { default_popup: 'popup.html' },
      }),
      'popup.html': '<div>Store Popup</div>',
    })
    const installed = await extService.installFromCrxBuffer(crx)
    expect(installed.name).toBe('Store Installed Ext')
    expect(installed.version).toBe('2.0.1')
    expect(extService.list().some((e) => e.id === installed.id)).toBe(true)

    await kernel.stop()
  })

  it('rejects CRX zip bombs in central directory pre-check and during streaming inflate even with forged headers', async () => {
    // 1. 25 MB compressed payload declared honestly in Central Directory (> 20 MB per-file limit)
    const { deflateRawSync } = await import('node:zlib')
    const bigRaw = Buffer.alloc(25 * 1024 * 1024, 0x41)
    const bigZip = zipSync({ 'bomb.bin': bigRaw }, { level: 9 })
    const crxHeader = Buffer.alloc(12)
    crxHeader.write('Cr24', 0, 'ascii')
    crxHeader.writeUInt32LE(3, 4)
    crxHeader.writeUInt32LE(0, 8)
    const honestBombCrx = Buffer.concat([crxHeader, Buffer.from(bigZip)])

    const outDir1 = join(await makeTempDir(), 'out1')
    const t0 = Date.now()
    await expect(unpackCrxBuffer(honestBombCrx, outDir1)).rejects.toThrow(/安全限制/)
    expect(Date.now() - t0).toBeLessThan(1500)

    // 2. Forged ZIP header: Central Directory claims uncompressedSize = 100 bytes, while stream inflates to 22 MB
    const compressed22Mb = deflateRawSync(Buffer.alloc(22 * 1024 * 1024, 0x42))
    const fileName = Buffer.from('forged.bin', 'utf8')
    const lfh = Buffer.alloc(30 + fileName.length)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(8, 8) // DEFLATE
    lfh.writeUInt32LE(compressed22Mb.length, 18)
    lfh.writeUInt32LE(100, 22) // forged uncompressed size
    lfh.writeUInt16LE(fileName.length, 26)
    fileName.copy(lfh, 30)

    const cdOffset = lfh.length + compressed22Mb.length
    const cdfh = Buffer.alloc(46 + fileName.length)
    cdfh.writeUInt32LE(0x02014b50, 0)
    cdfh.writeUInt16LE(20, 4)
    cdfh.writeUInt16LE(20, 6)
    cdfh.writeUInt16LE(8, 10) // DEFLATE
    cdfh.writeUInt32LE(compressed22Mb.length, 20)
    cdfh.writeUInt32LE(100, 24) // forged uncompressed size
    cdfh.writeUInt16LE(fileName.length, 28)
    cdfh.writeUInt32LE(0, 42)
    fileName.copy(cdfh, 46)

    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(1, 8)
    eocd.writeUInt16LE(1, 10)
    eocd.writeUInt32LE(cdfh.length, 12)
    eocd.writeUInt32LE(cdOffset, 16)

    const forgedCrx = Buffer.concat([crxHeader, lfh, compressed22Mb, cdfh, eocd])
    const outDir2 = join(await makeTempDir(), 'out2')
    await expect(unpackCrxBuffer(forgedCrx, outDir2)).rejects.toThrow(/Zip Bomb/)
  })
})
