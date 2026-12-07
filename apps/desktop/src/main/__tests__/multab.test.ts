import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BrowserKernel } from '@wb/kernel'
import { JsonStorageRepository } from '@wb/storage'
import {
  decryptMultabPayload,
  deriveSyncSlotId,
  encryptMultabPayload,
  formatPairingToken,
  generatePairingCode,
} from '../multab/multab-crypto.js'
import { parseChromeBookmarksHtml } from '../multab/multab-import.js'
import { MultabService } from '../multab/multab-service.js'
import { createSyncServer } from '../../../../../servers/mulspace-sync/server.mjs'

const tempDirs: string[] = []
const closeCallbacks: Array<() => Promise<void>> = []

afterEach(async () => {
  while (closeCallbacks.length > 0) {
    await closeCallbacks.pop()!()
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Multab workbench, bookmarks & 6-digit E2E sync', () => {
  it('seeds categories/items, supports CRUD + reordering, and persists across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-multab-crud-'))
    tempDirs.push(dir)

    const kernel1 = new BrowserKernel()
    const storage1 = new JsonStorageRepository(dir)
    const service1 = new MultabService(storage1)
    kernel1.use(service1)
    await kernel1.start()

    const initial = service1.getState()
    expect(initial.categories.length).toBeGreaterThanOrEqual(4)
    expect(initial.items.length).toBeGreaterThan(0)
    expect(initial.bingWallpaperEnabled).toBe(true)
    expect(initial.wallpaperId).toBe('bing:0')

    const homeCat = initial.categories.find((c) => c.id === 'cat_home')
    expect(homeCat?.name).toBe('主页')
    const homeItemsInitial = initial.items.filter((i) => i.categoryId === 'cat_home')
    expect(homeItemsInitial[0]?.title).toBe('AI 资讯')
    expect(homeItemsInitial[0]?.url).toBe('https://www.tianao1128.top/')
    await expect(service1.deleteCategory('cat_home')).rejects.toThrow(/主页分组不可删除/)

    // Role packs append without duplicating or overwriting user bookmarks
    const applied = await service1.applyRolePacks(['hotel', 'trade'])
    expect(applied.addedCategories).toBe(4)
    expect(applied.addedItems).toBeGreaterThanOrEqual(20)
    expect(applied.state.appliedRolePacks).toEqual(['hotel', 'trade'])
    expect(applied.state.roleOnboardingDismissed).toBe(true)
    expect(applied.state.items.some((i) => i.url === 'https://life.douyin.com/')).toBe(true)
    expect(applied.state.items.some((i) => i.url === 'https://www.alibaba.com/')).toBe(true)

    const duplicateApply = await service1.applyRolePacks(['hotel'])
    expect(duplicateApply.addedCategories).toBe(0)
    expect(duplicateApply.addedItems).toBe(0)
    expect(duplicateApply.skippedDuplicates).toBeGreaterThanOrEqual(12)

    const afterCat = await service1.saveCategory({ name: '客户工作台', icon: 'briefcase' })
    const customCat = afterCat.categories.find((c) => c.name === '客户工作台')!
    expect(customCat).toBeDefined()

    const afterItem = await service1.saveItem({
      categoryId: customCat.id,
      title: 'Aurellix Console',
      url: 'wallet.dev.aurellix.com',
      iconBg: '#147A6B',
    })
    const addedItem = afterItem.items.find((i) => i.categoryId === customCat.id)!
    expect(addedItem.url).toBe('https://wallet.dev.aurellix.com/')

    await service1.saveItem({
      categoryId: customCat.id,
      title: 'GitHub',
      url: 'https://github.com/EastAndWeast',
    })
    const savedIcoDataUrl =
      'data:image/x-icon;base64,AAABAAEAEBAAAAEAIABoBAAAFgAAACgAAAAQAAAAIAAAAAEAIAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
    const afterIco = await service1.saveItem({
      categoryId: customCat.id,
      title: 'ICO Icon Site',
      url: 'https://ico.example.com',
      iconUrl: savedIcoDataUrl,
    })
    expect(afterIco.items.find((i) => i.title === 'ICO Icon Site')?.iconUrl).toBe(savedIcoDataUrl)
    await service1.deleteItem(afterIco.items.find((i) => i.title === 'ICO Icon Site')!.id)
    const twoItems = service1.getState().items.filter((i) => i.categoryId === customCat.id)
    const reordered = await service1.reorderItems(customCat.id, [twoItems[1]!.id, twoItems[0]!.id])
    const reorderedIds = reordered.items.filter((i) => i.categoryId === customCat.id).map((i) => i.id)
    expect(reorderedIds).toEqual([twoItems[1]!.id, twoItems[0]!.id])
    expect(reordered.viewMode).toBe('icons')

    await service1.updatePrefs({
      viewMode: 'cards',
      widgetsHidden: true,
      notes: '- [ ] 北岸品牌周报跟进',
      widgetLayouts: { notes: { colSpan: 2, heightPx: 360 } },
      todoColumns: [
        {
          id: 'col_todo',
          title: '待处理',
          color: '#4d86ff',
          createdAt: 1000,
          updatedAt: 1000,
          items: [
            {
              id: 'card_1',
              text: '北岸品牌周报跟进',
              done: false,
              createdAt: 1000,
              updatedAt: 1000,
            },
          ],
        },
      ],
    })

    await storage1.flushNow()
    await kernel1.stop()

    // Reload from disk
    const kernel2 = new BrowserKernel()
    const service2 = new MultabService(new JsonStorageRepository(dir))
    kernel2.use(service2)
    await kernel2.start()

    const reloaded = service2.getState()
    expect(reloaded.viewMode).toBe('cards')
    expect(reloaded.widgetsHidden).toBe(true)
    expect(reloaded.notes).toBe('- [ ] 北岸品牌周报跟进')
    expect(reloaded.widgetLayouts?.notes).toEqual({ colSpan: 2, heightPx: 360 })
    expect(reloaded.todoColumns).toHaveLength(1)
    expect(reloaded.todoColumns?.[0]?.items[0]?.text).toBe('北岸品牌周报跟进')
    expect(reloaded.categories.some((c) => c.name === '客户工作台')).toBe(true)
    expect(reloaded.items.filter((i) => i.categoryId === customCat.id).map((i) => i.id)).toEqual(reorderedIds)

    // Verify standalone home category items reorder persists independently (including legacy 'home' alias)
    const homeBefore = reloaded.items.filter((i) => i.categoryId === 'cat_home')
    expect(homeBefore.length).toBeGreaterThanOrEqual(4)
    const reversedHomeIds = [...homeBefore].reverse().map((i) => i.id)
    const afterHomeReorder = await service2.reorderItems('home', reversedHomeIds)
    const homeAfter = afterHomeReorder.items
      .filter((i) => i.categoryId === 'cat_home')
      .map((i) => i.id)
    expect(homeAfter).toEqual(reversedHomeIds)
    await kernel2.stop()
  })

  it('migrates legacy persisted state without cat_home and defaults Bing wallpaper safely', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-multab-migrate-'))
    tempDirs.push(dir)

    const storage = new JsonStorageRepository(dir)
    const now = Date.now()
    await storage.saveMultab({
      schemaVersion: 1,
      searchEngine: 'baidu',
      viewMode: 'icons',
      widgetsHidden: false,
      wallpaperEnabled: true,
      bingWallpaperEnabled: false,
      wallpaperId: 'builtin:night-harbor',
      categories: [
        { id: 'cat_legacy', name: '常用', icon: 'compass', order: 0, createdAt: now, updatedAt: now },
      ],
      items: [
        {
          id: 'item_legacy_1',
          categoryId: 'cat_legacy',
          title: 'Legacy Pinned',
          url: 'https://legacy.example.com/',
          pinned: true,
          order: 0,
          createdAt: now,
          updatedAt: now,
        },
      ],
    })
    await storage.flushNow()

    const kernel = new BrowserKernel()
    const svc = new MultabService(new JsonStorageRepository(dir), { disableAutoSync: true })
    kernel.use(svc)
    await kernel.start()

    const migrated = svc.getState()
    expect(migrated.bingWallpaperEnabled).toBe(true)
    expect(migrated.wallpaperId).toBe('bing:0')
    expect(migrated.categories[0]?.id).toBe('cat_home')
    expect(migrated.categories[1]?.id).toBe('cat_legacy')
    expect(migrated.items.some((i) => i.categoryId === 'cat_home' && i.title === 'Legacy Pinned')).toBe(true)
    expect(migrated.items.some((i) => i.categoryId === 'cat_legacy' && i.title === 'Legacy Pinned')).toBe(true)
    await kernel.stop()
  })

  it('fetches website title and best favicon URL cleanly while blocking loopback/private SSRF targets', async () => {
    const { fetchSiteMetadata } = await import('../multab/multab-metadata.js')
    const publicBaseUrl = 'https://ops.example.com'
    let serverHits = 0
    const mockFetch = (async (url: string) => {
      serverHits += 1
      if (url === `${publicBaseUrl}/`) {
        return new Response(
          `<!doctype html><html><head>
          <title>Aurellix &amp; Ops Console</title>
          <link rel="shortcut icon" href="/old.ico">
          <link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
        </head><body>ok</body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
        )
      }
      return new Response(null, { status: 404 })
    }) as unknown as typeof fetch

    const publicLookup = async () => [{ address: '93.184.216.34' }]
    const meta = await fetchSiteMetadata(publicBaseUrl, mockFetch, publicLookup)
    expect(meta.url).toBe(`${publicBaseUrl}/`)
    expect(meta.title).toBe('Aurellix & Ops Console')
    expect(meta.iconUrl).toBe(`${publicBaseUrl}/assets/apple-touch-icon.png`)
    expect(serverHits).toBe(1)

    // Block loopback, private LAN, IPv4-mapped IPv6, link-local metadata, and private DNS resolution without hitting network
    const blockedUrls = [
      'http://127.0.0.1:8080/admin',
      'http://[::ffff:127.0.0.1]:8080/admin',
      'http://192.168.1.1/',
      'http://10.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
    ]
    for (const url of blockedUrls) {
      const blockedMeta = await fetchSiteMetadata(url, mockFetch, publicLookup)
      expect(blockedMeta.title).toBeUndefined()
      expect(blockedMeta.iconUrl).toBeUndefined()
    }
    const rebindMeta = await fetchSiteMetadata('https://rebind.example.com/', mockFetch, async () => [
      { address: '127.0.0.1' },
    ])
    expect(rebindMeta.title).toBeUndefined()
    expect(rebindMeta.iconUrl).toBeUndefined()
    expect(serverHits).toBe(1)
  })

  it('parses Chrome bookmarks.html folders cleanly and ignores non-http links', () => {
    const sampleHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
      <DL><p>
        <DT><H3>书签栏</H3>
        <DL><p>
          <DT><H3>跨境电商</H3>
          <DL><p>
            <DT><A HREF="https://seller.amazon.com">Amazon Seller &amp; Ops</A>
            <DT><A HREF="javascript:alert(1)">Unsafe JS</A>
          </DL><p>
          <DT><A HREF="https://example.org">Top Link</A>
        </DL><p>
      </DL><p>`

    const entries = parseChromeBookmarksHtml(sampleHtml)
    expect(entries).toEqual([
      { folder: '跨境电商', title: 'Amazon Seller & Ops', url: 'https://seller.amazon.com' },
      { folder: '导入书签', title: 'Top Link', url: 'https://example.org' },
    ])
  })

  it('encrypts/decrypts E2E with 6-digit code and syncs tombstones cleanly via relay', async () => {
    const kv = new Map<string, unknown>()
    const server = createServer((req, res) => {
      const url = req.url || '/'
      if (req.method === 'GET' && url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, service: 'multab-sync', version: 1 }))
        return
      }
      let raw = ''
      req.on('data', (d) => {
        raw += String(d)
      })
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as { slotId?: string; envelope?: unknown }
        if (req.method === 'POST' && url === '/v1/sync/push') {
          kv.set(body.slotId!, body.envelope)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, expiresInSeconds: 300 }))
          return
        }
        if (req.method === 'POST' && url === '/v1/sync/pull') {
          if (!kv.has(body.slotId!)) {
            res.writeHead(404, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: '同步码不存在或已过期' }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, envelope: kv.get(body.slotId!) }))
          return
        }
        res.writeHead(404)
        res.end()
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    closeCallbacks.push(() => new Promise((r) => server.close(() => r())))
    const relayUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    const dirA = await mkdtemp(join(tmpdir(), 'wb-multab-a-'))
    const dirB = await mkdtemp(join(tmpdir(), 'wb-multab-b-'))
    tempDirs.push(dirA, dirB)

    const kA = new BrowserKernel()
    const svcA = new MultabService(new JsonStorageRepository(dirA), { disableAutoSync: true })
    kA.use(svcA)
    await kA.start()

    const kB = new BrowserKernel()
    const svcB = new MultabService(new JsonStorageRepository(dirB), { disableAutoSync: true })
    kB.use(svcB)
    await kB.start()

    const health = await svcB.testSyncRelay(relayUrl)
    expect(health.ok).toBe(true)

    // Crypto negative check & rejection of legacy 6-digit codes
    const testCode = generatePairingCode()
    const testSlotId = deriveSyncSlotId(testCode)
    const env = encryptMultabPayload(testCode, svcA.getState(), testSlotId)
    expect(() => decryptMultabPayload(generatePairingCode(), env, testSlotId)).toThrow(/同步码错误/)
    expect(() => decryptMultabPayload('123456', env, testSlotId)).toThrow(/12 位配对码/)
    expect(testSlotId).toMatch(/^[a-f0-9]{64}$/)

    // Device A creates a category + item and pushes 12-char Base32 pairing code
    await svcA.saveCategory({ name: 'Synced Space', icon: 'globe' })
    const catA = svcA.getState().categories.find((c) => c.name === 'Synced Space')!
    await svcA.saveItem({ categoryId: catA.id, title: 'Sync Target', url: 'https://sync.example.com' })

    // Device A also deletes one starter item to verify tombstone sync
    await svcA.deleteItem('item_x')

    const pushed = await svcA.pushSyncCode(relayUrl)
    expect(pushed.code).toMatch(
      /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}(?:-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}){2}$/,
    )
    expect(pushed.slotId).toBe(deriveSyncSlotId(pushed.code))
    expect(pushed.slotId).toMatch(/^[a-f0-9]{64}$/)
    expect(pushed.pairingToken).toBe(pushed.code)
    expect(pushed.pairingToken).toBe(formatPairingToken(pushed.slotId, pushed.code))

    // Device B rejects legacy 6-digit codes and nonexistent pairing tokens cleanly
    await expect(svcB.pullSyncCode('000001', relayUrl)).rejects.toThrow(/12 位配对码/)
    const wrongCode = generatePairingCode()
    await expect(svcB.pullSyncCode(wrongCode, relayUrl)).rejects.toThrow(/不存在或已过期/)

    const pulled = await svcB.pullSyncCode(pushed.code, relayUrl)
    expect(pulled.addedCategories).toBeGreaterThanOrEqual(1)
    expect(pulled.addedItems).toBeGreaterThanOrEqual(1)

    const stateB = svcB.getState()
    expect(stateB.categories.some((c) => c.name === 'Synced Space')).toBe(true)
    expect(stateB.items.some((i) => i.title === 'Sync Target' && i.url === 'https://sync.example.com/')).toBe(true)
    expect(stateB.items.some((i) => i.id === 'item_x')).toBe(false)

    await kA.stop()
    await kB.stop()
  })

  it('supports Scheme B 6-digit pairing, burn-after-read, auto vault sync, conflict merge & primary->backup failover', async () => {
    const primaryDataDir = await mkdtemp(join(tmpdir(), 'wb-sync-primary-'))
    const backupDataDir = await mkdtemp(join(tmpdir(), 'wb-sync-backup-'))
    const dirA = await mkdtemp(join(tmpdir(), 'wb-multab-b-a-'))
    const dirB = await mkdtemp(join(tmpdir(), 'wb-multab-b-b-'))
    tempDirs.push(primaryDataDir, backupDataDir, dirA, dirB)

    const primaryServer = createSyncServer({ dataDir: primaryDataDir, nodeName: 'aliyun-test' })
    const backupServer = createSyncServer({ dataDir: backupDataDir, nodeName: 'cf-test' })
    let primaryClosed = false
    await new Promise<void>((r) => primaryServer.listen(0, '127.0.0.1', () => r()))
    await new Promise<void>((r) => backupServer.listen(0, '127.0.0.1', () => r()))
    closeCallbacks.push(async () => {
      if (!primaryClosed) {
        await new Promise<void>((r) => primaryServer.close(() => r()))
      }
      await new Promise<void>((r) => backupServer.close(() => r()))
    })

    const primaryUrl = `http://127.0.0.1:${(primaryServer.address() as { port: number }).port}`
    const backupUrl = `http://127.0.0.1:${(backupServer.address() as { port: number }).port}`
    const syncEndpoints = [primaryUrl, backupUrl]

    const kA = new BrowserKernel()
    const storageA = new JsonStorageRepository(dirA)
    const svcA = new MultabService(storageA, { syncEndpoints, disableAutoSync: true })
    kA.use(svcA)
    await kA.start()

    const kB = new BrowserKernel()
    const storageB = new JsonStorageRepository(dirB)
    const svcB = new MultabService(storageB, { syncEndpoints, disableAutoSync: true })
    kB.use(svcB)
    await kB.start()

    // Device A pairs via 12-char Base32 code + scrypt-derived slot ID
    const afterCat = await svcA.saveCategory({ name: '阿里云客户', icon: 'briefcase' })
    const catA = afterCat.categories.find((c) => c.name === '阿里云客户')!
    await svcA.saveItem({ categoryId: catA.id, title: '主节点控制台', url: 'https://aliyun.example.com' })

    const pushed = await svcA.pushSyncCode()
    expect(pushed.code).toMatch(
      /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}(?:-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}){2}$/,
    )
    expect(pushed.slotId).toMatch(/^[a-f0-9]{64}$/)

    // Device B pairs once with the pairing token
    const pulled = await svcB.pullSyncCode(pushed.pairingToken)
    expect(pulled.paired).toBe(true)
    expect(pulled.state.syncPaired).toBe(true)
    expect(pulled.state.syncVault).toBeUndefined()
    expect(svcA.getState().syncPaired).toBe(true)
    expect(svcA.getState().syncVault).toBeUndefined()
    expect(svcB.exportJson()).not.toContain('vaultKey')
    expect(pulled.state.items.some((i) => i.title === '主节点控制台')).toBe(true)

    // Burn-after-read: a second pull with the same pairing token must fail
    await expect(svcB.pullSyncCode(pushed.pairingToken)).rejects.toThrow(/不存在或已过期/)

    // Wrong auth token on vault must be rejected with 403
    const persistedA = await storageA.loadState()
    const vaultId = persistedA.multab!.syncVault!.vaultId
    const badRes = await fetch(`${primaryUrl}/v1/vault/${vaultId}`, {
      headers: { Authorization: 'Bearer wrong-token-0000000000000000' },
    })
    expect(badRes.status).toBe(403)

    // Subsequent edits on Device A & Device B resolve 409 conflicts and auto-merge WITHOUT a 6-digit code
    await svcA.saveItem({ categoryId: catA.id, title: '新增网站 A', url: 'https://a.example.com' })
    await svcA.syncVaultNow()

    await svcB.saveItem({ categoryId: catA.id, title: '新增网站 B', url: 'https://b.example.com' })
    const syncB = await svcB.syncVaultNow()
    expect(syncB.synced).toBe(true)
    expect(syncB.state.items.some((i) => i.title === '新增网站 A')).toBe(true)
    expect(syncB.state.items.some((i) => i.title === '新增网站 B')).toBe(true)

    // Device A pulls B's changes without any 6-digit code
    const syncA = await svcA.syncVaultNow()
    expect(syncA.state.items.some((i) => i.title === '新增网站 B')).toBe(true)

    // Shut down primary (Aliyun) -> automatic failover to backup (Cloudflare) must still work seamlessly
    await new Promise<void>((r) => primaryServer.close(() => r()))
    primaryClosed = true

    await svcA.saveItem({ categoryId: catA.id, title: '容灾切换网站 C', url: 'https://c.example.com' })
    await svcA.syncVaultNow()

    const failoverPull = await svcB.syncVaultNow()
    expect(failoverPull.state.items.some((i) => i.title === '容灾切换网站 C')).toBe(true)

    // Unpair keeps local bookmarks intact
    const unpairedB = await svcB.unpairSyncVault()
    expect(unpairedB.syncPaired).toBe(false)
    expect(unpairedB.items.some((i) => i.title === '容灾切换网站 C')).toBe(true)

    await kA.stop()
    await kB.stop()
  })

  it('routes fetchSiteMeta through an injected workspace-scoped fetch function when provided', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-multab-meta-ws-'))
    tempDirs.push(dir)
    const storage = new JsonStorageRepository(dir)
    const kernel = new BrowserKernel()
    const calls: string[] = []
    const defaultFetch = (async () => {
      throw new Error('default global fetch must not be called when override is supplied')
    }) as unknown as typeof fetch

    const service = new MultabService(storage, {
      fetchFn: defaultFetch,
      disableAutoSync: true,
    })
    kernel.use(service)
    await kernel.start()

    const workspaceFetch = (async (url: string) => {
      calls.push(url)
      return new Response(
        '<html><head><title>Workspace Proxied Page</title><link rel="icon" href="/ws-icon.png"></head></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      )
    }) as unknown as typeof fetch

    const meta = await service.fetchSiteMeta('https://proxied.example.com/', workspaceFetch)
    expect(calls).toEqual(['https://proxied.example.com/'])
    expect(meta.title).toBe('Workspace Proxied Page')
    expect(meta.iconUrl).toBe('https://proxied.example.com/ws-icon.png')

    await kernel.stop()
  })

  it('exports selected categories as a custom pack, imports cleanly without overwrite, and subscribes/refreshes from HTTP URLs', async () => {
    const publisherDir = await mkdtemp(join(tmpdir(), 'wb-multab-pub-'))
    const consumerDir = await mkdtemp(join(tmpdir(), 'wb-multab-sub-'))
    tempDirs.push(publisherDir, consumerDir)

    const kPub = new BrowserKernel()
    const svcPub = new MultabService(new JsonStorageRepository(publisherDir), { disableAutoSync: true })
    kPub.use(svcPub)
    await kPub.start()

    const devState = await svcPub.saveCategory({ name: '测试服环境', icon: 'code' })
    const devCat = devState.categories.find((c) => c.name === '测试服环境')!
    await svcPub.saveItem({ categoryId: devCat.id, title: 'Dev API', url: 'http://192.168.10.20:8080/docs' })
    await svcPub.saveItem({ categoryId: devCat.id, title: 'Staging Admin', url: 'https://staging.example.com/admin' })

    const privateState = await svcPub.saveCategory({ name: '个人隐私分组', icon: 'folder' })
    const privCat = privateState.categories.find((c) => c.name === '个人隐私分组')!
    await svcPub.saveItem({ categoryId: privCat.id, title: 'Private Bank', url: 'https://private.example.com' })
    await svcPub.updatePrefs({ notes: '机密个人笔记' })

    const exportedJson = svcPub.exportCustomPackJson({
      name: '研发测试服合集',
      subtitle: '内部联调与环境后台',
      author: '后端组',
      categoryIds: [devCat.id],
    })
    const exportedParsed = JSON.parse(exportedJson) as {
      format: string
      schemaVersion: number
      name: string
      notes?: string
      categories: Array<{ name: string; items: Array<{ url: string }> }>
    }
    expect(exportedParsed.format).toBe('mulspace-pack')
    expect(exportedParsed.schemaVersion).toBe(1)
    expect(exportedParsed.name).toBe('研发测试服合集')
    expect(exportedParsed.notes).toBeUndefined()
    expect(exportedParsed.categories).toHaveLength(1)
    expect(exportedParsed.categories[0]!.items.map((i) => i.url)).toEqual([
      'http://192.168.10.20:8080/docs',
      'https://staging.example.com/admin',
    ])

    await kPub.stop()

    // Host exported pack over local HTTP server (v1 -> v2) to verify URL subscription & refresh
    let currentManifestJson = exportedJson
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(currentManifestJson)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    closeCallbacks.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const addr = server.address() as { port: number }
    const packUrl = `http://127.0.0.1:${addr.port}/dev-pack.json`

    const kSub = new BrowserKernel()
    const storageSub = new JsonStorageRepository(consumerDir)
    const svcSub = new MultabService(storageSub, { disableAutoSync: true })
    kSub.use(svcSub)
    await kSub.start()

    // Direct JSON import also rejects unsafe URLs cleanly while preserving valid ones
    const dangerousImport = await svcSub.importCustomPackJson(
      JSON.stringify({
        name: '手工分享包',
        categories: [
          {
            name: '手工环境',
            items: [
              { title: 'Bad JS', url: 'javascript:alert(1)' },
              { title: 'Good QA', url: 'http://10.0.0.5:3000/' },
            ],
          },
        ],
      }),
    )
    expect(dangerousImport.addedItems).toBe(1)
    expect(dangerousImport.state.items.some((i) => i.url.startsWith('javascript:'))).toBe(false)

    // Subscribe to URL (v1)
    const subRes1 = await svcSub.subscribePackUrl(packUrl)
    expect(subRes1.packName).toBe('研发测试服合集')
    expect(subRes1.addedCategories).toBe(1)
    expect(subRes1.addedItems).toBe(2)
    expect(subRes1.subscription?.url).toBe(packUrl)
    expect(subRes1.state.packSubscriptions).toHaveLength(1)

    // Update server payload (v2 adds 1 new URL + repeats 2 existing URLs)
    const updatedManifest = JSON.parse(exportedJson) as {
      categories: Array<{ name: string; items: Array<{ title: string; url: string }> }>
    }
    updatedManifest.categories[0]!.items.push({
      title: 'Pre Grafana',
      url: 'http://192.168.10.21:3000/',
    })
    currentManifestJson = JSON.stringify(updatedManifest)

    const refreshRes = await svcSub.refreshPackSubscription(subRes1.subscription!.id)
    expect(refreshRes.addedCategories).toBe(0)
    expect(refreshRes.addedItems).toBe(1)
    expect(refreshRes.skippedDuplicates).toBe(2)
    expect(refreshRes.state.items.some((i) => i.url === 'http://192.168.10.21:3000/')).toBe(true)

    await storageSub.flushNow()
    await kSub.stop()

    // Subscription persists across restart, and unsubscribe leaves bookmarks intact
    const kSub2 = new BrowserKernel()
    const svcSub2 = new MultabService(new JsonStorageRepository(consumerDir), { disableAutoSync: true })
    kSub2.use(svcSub2)
    await kSub2.start()

    expect(svcSub2.getState().packSubscriptions).toHaveLength(1)
    const afterUnsub = await svcSub2.removePackSubscription(subRes1.subscription!.id)
    expect(afterUnsub.packSubscriptions).toHaveLength(0)
    expect(afterUnsub.items.some((i) => i.url === 'http://192.168.10.21:3000/')).toBe(true)

    await kSub2.stop()
  })
})
