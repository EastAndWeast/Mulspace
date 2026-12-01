import { describe, expect, it } from 'vitest'
import {
  fetchImageAsDataUrl,
  isSafeImageDataUrl,
  sniffImageMime,
  WorkspaceIconCache,
} from '../workspace-icon-fetcher.js'

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

describe('workspace-icon-fetcher', () => {
  it('sniffs image magic bytes and rejects non-image content', () => {
    expect(sniffImageMime(PNG_1X1)).toBe('image/png')
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]))).toBe('image/jpeg')
    expect(sniffImageMime(Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01]))).toBe('image/x-icon')
    expect(
      sniffImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/svg+xml'),
    ).toBe('image/svg+xml')
    expect(sniffImageMime(Buffer.from('<html><body>not an icon</body></html>'), 'text/html')).toBeNull()
    expect(
      sniffImageMime(Buffer.from('<svg></svg>'), 'text/html'),
    ).toBeNull()
  })

  it('fetches images via injected workspace fetch and enforces byte limits', async () => {
    const calls: string[] = []
    const okFetch = (async (url: string) => {
      calls.push(url)
      return new Response(PNG_1X1, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    }) as unknown as typeof fetch

    const dataUrl = await fetchImageAsDataUrl('https://example.com/favicon.png', okFetch)
    expect(calls).toEqual(['https://example.com/favicon.png'])
    expect(dataUrl).toBe(`data:image/png;base64,${PNG_1X1.toString('base64')}`)
    expect(isSafeImageDataUrl(dataUrl!)).toBe(true)

    // Non-http(s) URLs rejected without calling fetch
    expect(await fetchImageAsDataUrl('file:///etc/passwd', okFetch)).toBeNull()
    expect(calls).toHaveLength(1)

    // Official 32 KB ICO/PNG icon passes default 96 KB cap; >96 KB is rejected
    const official32KbIco = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]),
      Buffer.alloc(32 * 1024, 0x11),
    ])
    const officialFetch = (async () =>
      new Response(official32KbIco, {
        status: 200,
        headers: { 'content-type': 'image/vnd.microsoft.icon' },
      })) as unknown as typeof fetch
    const officialDataUrl = await fetchImageAsDataUrl('https://notion.so/images/favicon.ico', officialFetch)
    expect(officialDataUrl).toMatch(/^data:image\/x-icon;base64,/)
    expect(isSafeImageDataUrl(officialDataUrl!)).toBe(true)

    const tooLargeFetch = (async () =>
      new Response(Buffer.concat([PNG_1X1, Buffer.alloc(100 * 1024, 0x22)]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })) as unknown as typeof fetch
    expect(await fetchImageAsDataUrl('https://example.com/100kb.png', tooLargeFetch)).toBeNull()

    // Oversized image rejected
    const oversizedFetch = (async () =>
      new Response(Buffer.alloc(200, 0x89), {
        status: 200,
        headers: { 'content-length': '200', 'content-type': 'image/png' },
      })) as unknown as typeof fetch
    expect(
      await fetchImageAsDataUrl('https://example.com/huge.png', oversizedFetch, { maxBytes: 100 }),
    ).toBeNull()

    // Workspace-isolated cache
    const cache = new WorkspaceIconCache()
    let hits = 0
    const trackedFetch = (async () => {
      hits += 1
      return new Response(PNG_1X1, { status: 200, headers: { 'content-type': 'image/png' } })
    }) as unknown as typeof fetch

    await cache.resolve('ws_1', 'https://example.com/icon.png', trackedFetch)
    await cache.resolve('ws_1', 'https://example.com/icon.png', trackedFetch)
    expect(hits).toBe(1)
    await cache.resolve('ws_2', 'https://example.com/icon.png', trackedFetch)
    expect(hits).toBe(2)
  })
})
