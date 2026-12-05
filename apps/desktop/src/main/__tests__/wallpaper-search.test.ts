import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildSearchQueryUrl, DEFAULT_SEARCH_ENGINE_ID } from '@wb/contracts'
import { BrowserKernel } from '@wb/kernel'
import { JsonStorageRepository } from '@wb/storage'
import { MultabService } from '../multab/multab-service.js'
import {
  listBingWallpapers,
  readCustomWallpaperDataUrl,
  sanitizeBingImageUrl,
  saveCustomWallpaperFromFile,
} from '../multab/wallpaper-service.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('search engine defaults and wallpaper service', () => {
  it('defaults to Baidu search URLs and supports switching to other search engines', () => {
    expect(DEFAULT_SEARCH_ENGINE_ID).toBe('baidu')
    expect(buildSearchQueryUrl('多账号浏览器')).toBe(
      'https://www.baidu.com/s?wd=%E5%A4%9A%E8%B4%A6%E5%8F%B7%E6%B5%8F%E8%A7%88%E5%99%A8',
    )
    expect(buildSearchQueryUrl('test', 'bing')).toBe('https://www.bing.com/search?q=test')
    expect(buildSearchQueryUrl('test', 'google')).toBe('https://www.google.com/search?q=test')
    expect(buildSearchQueryUrl('test', 'sogou')).toBe('https://www.sogou.com/web?query=test')
    expect(buildSearchQueryUrl('test', 'so360')).toBe('https://www.so.com/s?q=test')
    expect(buildSearchQueryUrl('test', 'duckduckgo')).toBe('https://duckduckgo.com/?q=test')
  })

  it('fetches Bing daily wallpapers with strict host validation and handles failures gracefully', async () => {
    expect(sanitizeBingImageUrl('/th?id=OHR.Test_1920x1080.jpg')).toBe(
      'https://cn.bing.com/th?id=OHR.Test_1920x1080.jpg',
    )
    expect(sanitizeBingImageUrl('https://evil.example.com/a.jpg')).toBeNull()
    expect(sanitizeBingImageUrl('http://cn.bing.com/a.jpg')).toBeNull()

    const list = await listBingWallpapers({
      fetchFn: (async () =>
        new Response(
          JSON.stringify({
            images: [
              { url: '/th?id=OHR.Alpine_1920x1080.jpg', title: '雪山晨曦', copyright: 'Snow Peak (© Bing)' },
              { url: 'https://untrusted.example.org/bad.jpg', title: 'Evil' },
            ],
          }),
          { status: 200 },
        )) as typeof fetch,
    })

    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({
      id: 'bing:0',
      name: '雪山晨曦',
      source: 'bing',
      imageUrl: 'https://cn.bing.com/th?id=OHR.Alpine_1920x1080.jpg',
    })

    const offlineList = await listBingWallpapers({
      fetchFn: (async () => {
        throw new Error('offline')
      }) as typeof fetch,
    })
    expect(offlineList).toEqual([])
  })

  it('saves and reads custom wallpaper files safely and defaults Multab to baidu + daily rotation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-wallpaper-test-'))
    tempDirs.push(dir)

    const srcImage = join(dir, 'sample.png')
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    await writeFile(srcImage, pngBytes)

    const wallDir = join(dir, 'wallpapers')
    const saved = await saveCustomWallpaperFromFile(srcImage, wallDir)
    expect(saved.fileName).toBe('custom.png')
    expect(saved.dataUrl.startsWith('data:image/png;base64,')).toBe(true)

    const diskBytes = await readFile(join(wallDir, 'custom.png'))
    expect(diskBytes).toEqual(pngBytes)

    const dataUrl = await readCustomWallpaperDataUrl(wallDir, saved.fileName)
    expect(dataUrl).toBe(saved.dataUrl)
    expect(await readCustomWallpaperDataUrl(wallDir, '../escape.png')).toBeNull()

    const kernel = new BrowserKernel()
    const storage = new JsonStorageRepository(dir)
    const multab = new MultabService(storage)
    kernel.use(multab)
    await kernel.start()

    const initial = multab.getState()
    expect(initial.searchEngine).toBe('baidu')
    expect(initial.wallpaperAutoRotate).toBe('daily')
    expect(initial.wallpaperId).toBe('bing:0')
    expect(initial.bingWallpaperEnabled).toBe(true)

    // Disabling Bing resets to built-in local wallpaper and re-enabling + selecting bing:0 works
    await multab.updatePrefs({ bingWallpaperEnabled: false })
    expect(multab.getState().bingWallpaperEnabled).toBe(false)
    expect(multab.getState().wallpaperId).toBe('builtin:night-harbor')
    await multab.updatePrefs({ bingWallpaperEnabled: true, wallpaperId: 'bing:0' })
    expect(multab.getState().bingWallpaperEnabled).toBe(true)
    expect(multab.getState().wallpaperId).toBe('bing:0')
    await multab.updatePrefs({ bingWallpaperEnabled: false })
    expect(multab.getState().bingWallpaperEnabled).toBe(false)
    expect(multab.getState().wallpaperId).toBe('builtin:night-harbor')

    await multab.updatePrefs({
      searchEngine: 'sogou',
      wallpaperId: 'custom',
      wallpaperAutoRotate: 'hourly',
      wallpaperCustomFile: saved.fileName,
    })
    await storage.flushNow()
    await kernel.stop()

    const kernel2 = new BrowserKernel()
    const multab2 = new MultabService(new JsonStorageRepository(dir))
    kernel2.use(multab2)
    await kernel2.start()

    const reloaded = multab2.getState()
    expect(reloaded.searchEngine).toBe('sogou')
    expect(reloaded.wallpaperId).toBe('custom')
    expect(reloaded.wallpaperAutoRotate).toBe('hourly')
    expect(reloaded.wallpaperCustomFile).toBe('custom.png')
    await kernel2.stop()
  })
})
