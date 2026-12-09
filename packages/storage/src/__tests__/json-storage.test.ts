import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JsonStorageRepository, type StorageSecretCipher } from '../json-storage.js'

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wb-storage-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('JsonStorageRepository', () => {
  it('seeds one starter workspace with navigation new tab and baidu search, and persists changes atomically', async () => {
    const dir = await createTempDir()
    const repo1 = new JsonStorageRepository(dir)
    const initial = await repo1.loadState()

    expect(initial.workspaces).toHaveLength(1)
    expect(initial.settings.defaultSearchEngine).toBe('baidu')
    expect(initial.tabsByWorkspace[initial.workspaces[0]!.id]?.[0]?.url).toContain('mulspace-new-tab')

    const customWs = {
      ...initial.workspaces[0]!,
      id: 'ws_custom',
      name: '跨境店铺 A',
      partition: 'persist:ws-ws_custom',
    }
    await repo1.saveWorkspace(customWs)
    await repo1.reorderWorkspaces(['ws_custom', initial.workspaces[0]!.id])
    const reordered = await new JsonStorageRepository(dir).loadState()
    expect(reordered.workspaces.map((w) => w.id)).toEqual(['ws_custom', initial.workspaces[0]!.id])

    await repo1.saveTabsForWorkspace('ws_custom', [
      {
        id: 't_1',
        workspaceId: 'ws_custom',
        url: 'https://example.com',
        title: 'Example',
        state: 'discarded',
        pinned: false,
        muted: false,
        audible: false,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        aiBusy: false,
        lockedFromDiscard: false,
        lastActiveAt: Date.now(),
      },
    ])

    const repo2 = new JsonStorageRepository(dir)
    const reloaded = await repo2.loadState()
    expect(reloaded.workspaces.map((w) => w.id)).toContain('ws_custom')
    expect(reloaded.tabsByWorkspace['ws_custom']).toHaveLength(1)

    await repo2.deleteWorkspace('ws_custom')
    const afterDelete = await new JsonStorageRepository(dir).loadState()
    expect(afterDelete.workspaces.map((w) => w.id)).not.toContain('ws_custom')
    expect(afterDelete.tabsByWorkspace['ws_custom']).toBeUndefined()
  })

  it('encrypts sensitive credentials on disk with 0600 permissions when cipher is provided', async () => {
    const dir = await createTempDir()
    const mockCipher: StorageSecretCipher = {
      encrypt: (plain) => Buffer.from(plain, 'utf8').toString('base64'),
      decrypt: (ct) => Buffer.from(ct, 'base64').toString('utf8'),
    }
    const repo = new JsonStorageRepository(dir, 'browser-state.json', mockCipher)
    const state = await repo.loadState()
    const ws = state.workspaces[0]!
    await repo.saveWorkspace({
      ...ws,
      proxy: { mode: 'custom', customUrl: 'http://user_a:secret_pw@127.0.0.1:8888' },
    })
    const initialLoaded = await repo.loadState()
    await repo.saveMultab({
      schemaVersion: 1,
      searchEngine: 'baidu',
      categories: initialLoaded.multab?.categories ?? [],
      items: initialLoaded.multab?.items ?? [],
      syncVault: {
        vaultId: '0123456789abcdef0123456789abcdef',
        vaultKey: 'super-secret-vault-key-base64',
        revision: 3,
        pairedAt: Date.now(),
      },
    })

    const diskRaw = await readFile(join(dir, 'browser-state.json'), 'utf8')
    expect(diskRaw).not.toContain('secret_pw')
    expect(diskRaw).not.toContain('super-secret-vault-key-base64')
    expect(diskRaw).toContain('enc:v1:')
    const st = await stat(join(dir, 'browser-state.json'))
    expect(st.mode & 0o777).toBe(0o600)

    const reloaded = await new JsonStorageRepository(dir, 'browser-state.json', mockCipher).loadState()
    expect(reloaded.workspaces[0]?.proxy.customUrl).toBe('http://user_a:secret_pw@127.0.0.1:8888')
    expect(reloaded.multab?.syncVault?.vaultKey).toBe('super-secret-vault-key-base64')
  })

  it('caches secret cipher encryption and coalesces rapid concurrent flushes', async () => {
    const dir = await createTempDir()
    let encryptCalls = 0
    const countingCipher: StorageSecretCipher = {
      encrypt: (plain) => {
        encryptCalls++
        return Buffer.from(plain, 'utf8').toString('base64')
      },
      decrypt: (ct) => Buffer.from(ct, 'base64').toString('utf8'),
    }
    const repo = new JsonStorageRepository(dir, 'browser-state.json', countingCipher)
    const state = await repo.loadState()
    const ws = state.workspaces[0]!

    // Concurrent bursts of saves with identical secrets
    await Promise.all([
      repo.saveWorkspace({
        ...ws,
        proxy: { mode: 'custom', customUrl: 'http://u:p@127.0.0.1:8080' },
      }),
      repo.saveLastActiveWorkspaceId(ws.id),
      repo.saveTabsForWorkspace(ws.id, [
        {
          id: 'tab_burst',
          workspaceId: ws.id,
          url: 'https://example.com',
          title: 'Burst',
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
        },
      ]),
    ])
    const secondWs = {
      ...ws,
      id: 'ws_second_flush',
      partition: 'persist:ws-ws_second_flush',
    }
    await repo.saveWorkspace(secondWs)
    await repo.flushNow()
    const callsAfterFirstBurst = encryptCalls

    // Trigger more flushes without changing any secret
    await repo.saveLastActiveWorkspaceId(secondWs.id)
    await repo.saveLastActiveWorkspaceId(ws.id)
    expect(encryptCalls).toBe(callsAfterFirstBurst)

    const verifyRepo = new JsonStorageRepository(dir, 'browser-state.json', countingCipher)
    const reloaded = await verifyRepo.loadState()
    expect(reloaded.tabsByWorkspace[ws.id]?.[0]?.id).toBe('tab_burst')
  })

  it('preserves corrupt state files without overwriting, recovers from rolling backups, and encrypts mcpServers url', async () => {
    // 1. Corrupt file without backups -> preserved untouched on disk + .bak + .corrupt.* created + recoveryNotice surfaced
    const corruptDir = await createTempDir()
    const stateFile = join(corruptDir, 'browser-state.json')
    await writeFile(stateFile, '{"schemaVersion":1,"workspaces":[{"id":"ws_real","name":"MY REAL WORKSPACE"', 'utf8')
    const corruptRepo = new JsonStorageRepository(corruptDir)
    const fallbackState = await corruptRepo.loadState()
    expect(corruptRepo.getRecoveryNotice()).toContain('损坏')
    expect(existsSync(join(corruptDir, 'browser-state.json.bak'))).toBe(true)
    const files = await readdir(corruptDir)
    expect(files.some((f) => f.startsWith('browser-state.json.corrupt.'))).toBe(true)
    expect(await readFile(stateFile, 'utf8')).toContain('MY REAL WORKSPACE')
    expect(fallbackState.settings.mcpHost.enabled).toBe(false)
    expect(fallbackState.settings.mcpHost.port).toBe(0)
    expect(fallbackState.settings.mcpHost.allowedWorkspaceIds).toEqual([])

    // 2. Rolling backup recovery + MCP server URL encryption + tab title/favicon sanitization
    const backupDir = await createTempDir()
    const mockCipher: StorageSecretCipher = {
      encrypt: (plain) => Buffer.from(plain, 'utf8').toString('base64'),
      decrypt: (ct) => Buffer.from(ct, 'base64').toString('utf8'),
    }
    const repo1 = new JsonStorageRepository(backupDir, 'browser-state.json', mockCipher)
    const s1 = await repo1.loadState()
    await repo1.saveWorkspace({
      ...s1.workspaces[0]!,
      id: 'ws_kept',
      name: 'Kept Workspace',
    })
    await repo1.saveMcpServers([
      {
        id: 'mcp_1',
        name: 'Private MCP',
        transport: 'http',
        url: 'https://mcp.example.com/sse?token=super_secret_mcp_tok',
        headers: { Authorization: 'Bearer hdr_secret' },
        enabled: true,
        scope: 'global',
      },
    ])
    await repo1.saveTabsForWorkspace('ws_kept', [
      {
        id: 'tab_big',
        workspaceId: 'ws_kept',
        url: 'https://example.com',
        title: 'A'.repeat(5000),
        faviconUrl: `data:image/png;base64,${'B'.repeat(40_000)}`,
        state: 'discarded',
        pinned: false,
        muted: false,
        audible: false,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        aiBusy: false,
        lockedFromDiscard: false,
        lastActiveAt: Date.now(),
      },
    ])
    await repo1.saveLastActiveWorkspaceId('ws_kept')
    await repo1.flushNow()
    const diskText = await readFile(join(backupDir, 'browser-state.json'), 'utf8')
    expect(diskText).not.toContain('super_secret_mcp_tok')
    expect(diskText).not.toContain('hdr_secret')
    expect(existsSync(join(backupDir, 'browser-state.json.bak.1'))).toBe(true)

    // Corrupt main file -> auto-recovers from .bak.1
    await writeFile(join(backupDir, 'browser-state.json'), '{broken json', 'utf8')
    const repo2 = new JsonStorageRepository(backupDir, 'browser-state.json', mockCipher)
    const recovered = await repo2.loadState()
    expect(repo2.getRecoveryNotice()).toContain('备份恢复')
    expect(recovered.workspaces.some((w) => w.id === 'ws_kept')).toBe(true)
    expect(recovered.mcpServers[0]?.url).toBe('https://mcp.example.com/sse?token=super_secret_mcp_tok')
    expect(recovered.tabsByWorkspace['ws_kept']?.[0]?.title.length).toBeLessThanOrEqual(512)
    expect(recovered.tabsByWorkspace['ws_kept']?.[0]?.faviconUrl).toBeUndefined()
  })

  it('migrates legacy default bing search engine to baidu once while preserving post-migration choices and non-bing engines', async () => {
    const legacyDir = await createTempDir()
    const seedRepo = new JsonStorageRepository(legacyDir)
    const seeded = await seedRepo.loadState()
    const legacyPayload = {
      ...seeded,
      settings: {
        ...seeded.settings,
        defaultSearchEngine: 'bing',
      },
      multab: {
        schemaVersion: 1,
        searchEngine: 'bing',
        categories: [],
        items: [],
      },
    }
    delete legacyPayload.settings.searchEngineDefaultVersion
    await writeFile(join(legacyDir, 'browser-state.json'), JSON.stringify(legacyPayload), 'utf8')

    const migratedRepo = new JsonStorageRepository(legacyDir)
    const migrated = await migratedRepo.loadState()
    expect(migrated.settings.defaultSearchEngine).toBe('baidu')
    expect(migrated.multab?.searchEngine).toBe('baidu')
    expect(migrated.settings.searchEngineDefaultVersion).toBe(2)

    // Subsequent explicit user selection of 'bing' must be preserved across restarts
    await migratedRepo.saveSettings({
      ...migrated.settings,
      defaultSearchEngine: 'bing',
    })
    await migratedRepo.saveMultab({
      schemaVersion: 1,
      searchEngine: 'bing',
      categories: [],
      items: [],
    })
    await migratedRepo.flushNow()

    const reloaded = await new JsonStorageRepository(legacyDir).loadState()
    expect(reloaded.settings.defaultSearchEngine).toBe('bing')
    expect(reloaded.multab?.searchEngine).toBe('bing')

    // Legacy non-bing engine choices (e.g., 'google') remain intact
    const googleDir = await createTempDir()
    const googleLegacyPayload = {
      ...seeded,
      settings: {
        ...seeded.settings,
        defaultSearchEngine: 'google',
      },
      multab: {
        schemaVersion: 1,
        searchEngine: 'google',
        categories: [],
        items: [],
      },
    }
    delete googleLegacyPayload.settings.searchEngineDefaultVersion
    await writeFile(join(googleDir, 'browser-state.json'), JSON.stringify(googleLegacyPayload), 'utf8')

    const googleLoaded = await new JsonStorageRepository(googleDir).loadState()
    expect(googleLoaded.settings.defaultSearchEngine).toBe('google')
    expect(googleLoaded.multab?.searchEngine).toBe('google')
  })

  it('migrates legacy disable_non_proxied_udp default only for non-proxied workspaces', async () => {
    const legacyDir = await createTempDir()
    const seedRepo = new JsonStorageRepository(legacyDir)
    const seeded = await seedRepo.loadState()
    const baseWs = seeded.workspaces[0]!

    const legacyPayload = {
      ...seeded,
      settings: {
        ...seeded.settings,
      },
      workspaces: [
        {
          ...baseWs,
          id: 'ws_system',
          proxy: { mode: 'system' },
          isolation: { webrtcPolicy: 'disable_non_proxied_udp' },
        },
        {
          ...baseWs,
          id: 'ws_direct',
          proxy: { mode: 'direct' },
          isolation: { webrtcPolicy: 'disable_non_proxied_udp' },
        },
        {
          ...baseWs,
          id: 'ws_custom',
          proxy: { mode: 'custom', customUrl: 'http://127.0.0.1:7890' },
          isolation: { webrtcPolicy: 'disable_non_proxied_udp' },
        },
        {
          ...baseWs,
          id: 'ws_managed',
          proxy: { mode: 'managed-node', nodeId: 'node_1' },
          isolation: { webrtcPolicy: 'disable_non_proxied_udp' },
        },
      ],
    }
    delete legacyPayload.settings.webrtcPolicyDefaultVersion
    await writeFile(join(legacyDir, 'browser-state.json'), JSON.stringify(legacyPayload), 'utf8')

    const migratedRepo = new JsonStorageRepository(legacyDir)
    const migrated = await migratedRepo.loadState()
    expect(migrated.settings.webrtcPolicyDefaultVersion).toBe(2)
    expect(migrated.workspaces.find((w) => w.id === 'ws_system')?.isolation.webrtcPolicy).toBe('default')
    expect(migrated.workspaces.find((w) => w.id === 'ws_direct')?.isolation.webrtcPolicy).toBe('default')
    expect(migrated.workspaces.find((w) => w.id === 'ws_custom')?.isolation.webrtcPolicy).toBe(
      'disable_non_proxied_udp',
    )
    expect(migrated.workspaces.find((w) => w.id === 'ws_managed')?.isolation.webrtcPolicy).toBe(
      'disable_non_proxied_udp',
    )

    // Subsequent explicit user opt-in back to disable_non_proxied_udp on a system workspace is preserved
    const updatedSystemWs = {
      ...migrated.workspaces.find((w) => w.id === 'ws_system')!,
      isolation: { webrtcPolicy: 'disable_non_proxied_udp' as const },
    }
    await migratedRepo.saveWorkspace(updatedSystemWs)
    await migratedRepo.flushNow()

    const reloaded = await new JsonStorageRepository(legacyDir).loadState()
    expect(reloaded.workspaces.find((w) => w.id === 'ws_system')?.isolation.webrtcPolicy).toBe(
      'disable_non_proxied_udp',
    )
  })
})
