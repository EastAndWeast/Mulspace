import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BrowserKernel } from '@wb/kernel'
import {
  isAllowedUpdateDownloadUrl,
  isNewerVersion,
  matchReleaseAsset,
  sanitizeUpdateAssetName,
  UpdateService,
} from '../index.js'

describe('updater', () => {
  it('compares semantic versions accurately', () => {
    expect(isNewerVersion('0.1.0', 'v0.1.1')).toBe(true)
    expect(isNewerVersion('0.1.0', '0.2.0')).toBe(true)
    expect(isNewerVersion('0.1.0', '1.0.0')).toBe(true)
    expect(isNewerVersion('0.2.0', '0.1.9')).toBe(false)
    expect(isNewerVersion('0.1.0', 'v0.1.0')).toBe(false)
    expect(isNewerVersion('0.1.0-beta.1', '0.1.0')).toBe(true)
  })

  it('matches platform and architecture installer assets cleanly (preferring zip on macOS)', () => {
    const dmgOnly = [
      { name: 'Mulspace-0.2.0-mac-arm64.dmg', downloadUrl: 'https://example.com/mac-arm64.dmg', sizeBytes: 100 },
      { name: 'Mulspace-0.2.0-mac-x64.dmg', downloadUrl: 'https://example.com/mac-x64.dmg', sizeBytes: 100 },
      { name: 'Mulspace-0.2.0-win-x64.exe', downloadUrl: 'https://example.com/win.exe', sizeBytes: 100 },
    ]
    expect(matchReleaseAsset(dmgOnly, 'darwin', 'arm64')?.name).toBe('Mulspace-0.2.0-mac-arm64.dmg')
    expect(matchReleaseAsset(dmgOnly, 'darwin', 'x64')?.name).toBe('Mulspace-0.2.0-mac-x64.dmg')
    expect(matchReleaseAsset(dmgOnly, 'win32', 'x64')?.name).toBe('Mulspace-0.2.0-win-x64.exe')

    const withZip = [
      ...dmgOnly,
      { name: 'Mulspace-0.2.0-mac-arm64.zip', downloadUrl: 'https://example.com/mac-arm64.zip', sizeBytes: 100 },
      { name: 'Mulspace-0.2.0-mac-x64.zip', downloadUrl: 'https://example.com/mac-x64.zip', sizeBytes: 100 },
    ]
    expect(matchReleaseAsset(withZip, 'darwin', 'arm64')?.name).toBe('Mulspace-0.2.0-mac-arm64.zip')
    expect(matchReleaseAsset(withZip, 'darwin', 'x64')?.name).toBe('Mulspace-0.2.0-mac-x64.zip')
  })

  it('validates update download URLs and asset filenames strictly', () => {
    expect(isAllowedUpdateDownloadUrl('https://github.com/EastAndWeast/Mulspace/releases/download/v1.0.5/Mulspace.exe')).toBe(true)
    expect(isAllowedUpdateDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/123')).toBe(true)
    expect(isAllowedUpdateDownloadUrl('http://github.com/EastAndWeast/Mulspace/a.exe')).toBe(false)
    expect(isAllowedUpdateDownloadUrl('https://evil.example.com/Mulspace.exe')).toBe(false)

    expect(sanitizeUpdateAssetName('Mulspace-1.0.5-mac-arm64.zip')).toBe('Mulspace-1.0.5-mac-arm64.zip')
    expect(sanitizeUpdateAssetName('../evil.exe')).toBe('evil.exe')
    expect(sanitizeUpdateAssetName('bad file name.exe')).toBeNull()
    expect(sanitizeUpdateAssetName('payload.sh')).toBeNull()
  })

  it('detects new GitHub releases, 404 empty releases, and errors gracefully', async () => {
    const kernel = new BrowserKernel()
    let mode: 'available' | '404' | 'fail' = 'available'

    const service = new UpdateService({
      currentVersion: '0.1.0',
      repoSlug: 'EastAndWeast/Mulspace',
      disableScheduler: true,
      platform: 'darwin',
      arch: 'arm64',
      fetchFn: (async () => {
        if (mode === 'fail') throw new Error('network down')
        if (mode === '404') return new Response('{}', { status: 404 })
        return new Response(
          JSON.stringify({
            tag_name: 'v0.2.0',
            name: 'Mulspace v0.2.0',
            body: '新增更多功能',
            html_url: 'https://github.com/EastAndWeast/Mulspace/releases/tag/v0.2.0',
            assets: [
              {
                name: 'Mulspace-0.2.0-mac-arm64.dmg',
                browser_download_url: 'https://github.com/EastAndWeast/Mulspace/releases/download/v0.2.0/Mulspace-0.2.0-mac-arm64.dmg',
                size: 123456,
              },
            ],
          }),
          { status: 200 },
        )
      }) as typeof fetch,
    })

    kernel.use(service)
    await kernel.start()

    const available = await service.checkForUpdates()
    expect(available.status).toBe('available')
    expect(available.latestVersion).toBe('0.2.0')
    expect(available.matchedAsset?.name).toBe('Mulspace-0.2.0-mac-arm64.dmg')

    mode = '404'
    const none = await service.checkForUpdates()
    expect(none.status).toBe('up-to-date')

    mode = 'fail'
    const err = await service.checkForUpdates()
    expect(err.status).toBe('error')
    expect(err.error).toContain('network down')

    await kernel.stop()
  })

  it('silently downloads across validated redirects and reuses cached installer', async () => {
    const downloadDir = await mkdtemp(join(tmpdir(), 'wb-update-dl-'))
    try {
      const payloadBytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4, 5, 6])
      let downloadCalls = 0
      const observedStatuses: string[] = []

      const kernel = new BrowserKernel()
      kernel.events.on('update:state-changed', ({ state }) => {
        observedStatuses.push(state.status)
      })

      const assetUrl =
        'https://github.com/EastAndWeast/Mulspace/releases/download/v1.0.5/Mulspace-1.0.5-mac-arm64.zip'
      const cdnUrl = 'https://objects.githubusercontent.com/github-production-release-asset/test.zip'

      const service = new UpdateService({
        currentVersion: '1.0.4',
        repoSlug: 'EastAndWeast/Mulspace',
        disableScheduler: true,
        downloadDir,
        getAutoDownloadEnabled: () => false,
        platform: 'darwin',
        arch: 'arm64',
        fetchFn: (async (input: string | URL) => {
          const url = String(input)
          if (url.startsWith('https://api.github.com/')) {
            return new Response(
              JSON.stringify({
                tag_name: 'v1.0.5',
                name: 'Mulspace v1.0.5',
                assets: [
                  {
                    name: 'Mulspace-1.0.5-mac-arm64.zip',
                    browser_download_url: assetUrl,
                    size: payloadBytes.byteLength,
                  },
                ],
              }),
              { status: 200 },
            )
          }
          if (url === assetUrl) {
            return new Response(null, {
              status: 302,
              headers: { Location: cdnUrl },
            })
          }
          if (url === cdnUrl) {
            downloadCalls++
            return new Response(payloadBytes, {
              status: 200,
              headers: { 'content-length': String(payloadBytes.byteLength) },
            })
          }
          throw new Error(`Unexpected URL: ${url}`)
        }) as typeof fetch,
      })

      kernel.use(service)
      await kernel.start()

      const checked = await service.checkForUpdates()
      expect(checked.status).toBe('available')

      const downloaded = await service.downloadUpdate()
      expect(downloaded.status).toBe('downloaded')
      expect(downloaded.downloadProgress).toBe(100)
      expect(downloaded.downloadedVersion).toBe('1.0.5')
      expect(downloaded.downloadedFilePath).toBe(join(downloadDir, 'Mulspace-1.0.5-mac-arm64.zip'))
      expect(downloadCalls).toBe(1)
      expect(observedStatuses).toContain('downloading')

      const written = await readFile(downloaded.downloadedFilePath!)
      expect(new Uint8Array(written)).toEqual(payloadBytes)

      // Subsequent update check should reuse cached file instead of downloading again
      const rechecked = await service.checkForUpdates()
      expect(rechecked.status).toBe('downloaded')
      expect(rechecked.downloadedFilePath).toBe(downloaded.downloadedFilePath)
      expect(downloadCalls).toBe(1)

      await kernel.stop()
    } finally {
      await rm(downloadDir, { recursive: true, force: true })
    }
  })

  it('rejects untrusted redirects, size mismatches, and skips checks on store-managed builds', async () => {
    const downloadDir = await mkdtemp(join(tmpdir(), 'wb-update-sec-'))
    try {
      await writeFile(join(downloadDir, 'stale-old-file.exe'), 'old')

      let redirectTarget = 'https://evil.example.com/payload.exe'
      let serveSizeMismatch = false

      const service = new UpdateService({
        currentVersion: '1.0.4',
        disableScheduler: true,
        downloadDir,
        getAutoDownloadEnabled: () => false,
        platform: 'win32',
        arch: 'x64',
        fetchFn: (async (input: string | URL) => {
          const url = String(input)
          if (url.startsWith('https://api.github.com/')) {
            return new Response(
              JSON.stringify({
                tag_name: 'v1.0.5',
                assets: [
                  {
                    name: 'Mulspace-1.0.5-win-x64.exe',
                    browser_download_url:
                      'https://github.com/EastAndWeast/Mulspace/releases/download/v1.0.5/Mulspace-1.0.5-win-x64.exe',
                    size: 100,
                  },
                ],
              }),
              { status: 200 },
            )
          }
          if (url.includes('github.com/EastAndWeast/Mulspace/releases/download')) {
            if (serveSizeMismatch) {
              return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
            }
            return new Response(null, { status: 302, headers: { Location: redirectTarget } })
          }
          throw new Error(`Unexpected URL: ${url}`)
        }) as typeof fetch,
      })

      await service.checkForUpdates()
      const badRedirect = await service.downloadUpdate()
      expect(badRedirect.status).toBe('error')
      expect(badRedirect.error).toContain('白名单')

      serveSizeMismatch = true
      const badSize = await service.downloadUpdate()
      expect(badSize.status).toBe('error')
      expect(badSize.error).toContain('完整性校验失败')

      // Partial/stale files must not remain
      const filesLeft = await readdir(downloadDir)
      expect(filesLeft).toEqual([])

      // Store-managed mode skips remote checks completely
      let storeFetched = false
      const storeService = new UpdateService({
        currentVersion: '1.0.4',
        isStoreManaged: true,
        disableScheduler: true,
        fetchFn: (async () => {
          storeFetched = true
          return new Response('{}', { status: 200 })
        }) as typeof fetch,
      })
      const storeState = await storeService.checkForUpdates()
      expect(storeFetched).toBe(false)
      expect(storeState.managedByStore).toBe(true)
      expect(storeState.status).toBe('up-to-date')
    } finally {
      await rm(downloadDir, { recursive: true, force: true })
    }
  })
})
