import { describe, expect, it } from 'vitest'
import worker, { type R2BucketLike, type R2GetOptions, type WorkerEnv } from './index'

function createMockBucket(files: Record<string, string>): R2BucketLike {
  return {
    async get(key: string, options?: R2GetOptions) {
      const content = files[key]
      if (content === undefined) return null
      const bytes = new TextEncoder().encode(content)
      let slice = bytes
      let rangeInfo: { offset: number; length: number } | undefined
      if (options?.range) {
        const offset = options.range.offset ?? 0
        const length = options.range.length ?? bytes.byteLength - offset
        slice = bytes.slice(offset, offset + length)
        rangeInfo = { offset, length: slice.byteLength }
      }
      return {
        size: bytes.byteLength,
        httpEtag: '"mock-etag"',
        range: rangeInfo,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(slice)
            controller.close()
          },
        }),
        async text() {
          return content
        },
        async json<T>() {
          return JSON.parse(content) as T
        },
      }
    },
    async head(key: string) {
      const content = files[key]
      if (content === undefined) return null
      return {
        size: new TextEncoder().encode(content).byteLength,
        httpEtag: '"mock-etag"',
      }
    },
  }
}

function createMockEnv(files: Record<string, string>): WorkerEnv {
  return {
    ASSETS: {
      async fetch() {
        return new Response('<html>asset</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })
      },
    },
    RELEASES_BUCKET: createMockBucket(files),
  }
}

describe('website worker downloads', () => {
  const sampleManifest = JSON.stringify({
    version: '1.0.10',
    publishedAt: '2026-12-01T10:00:00Z',
    source: 'r2',
    releaseUrl: 'https://github.com/EastAndWeast/Mulspace/releases/tag/v1.0.10',
    platforms: {
      'mac-arm64': {
        filename: 'Mulspace-1.0.10-mac-arm64.dmg',
        url: '/downloads/files/Mulspace-1.0.10-mac-arm64.dmg',
        size: 10,
      },
    },
  })

  it('serves manifest from R2 at /downloads/latest.json', async () => {
    const env = createMockEnv({ 'releases/latest.json': sampleManifest })
    const res = await worker.fetch(new Request('https://mulspace.tianao1128.top/downloads/latest.json'), env)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { source: string; version: string }
    expect(data.source).toBe('r2')
    expect(data.version).toBe('1.0.10')
  })

  it('streams R2 release file with attachment headers and range support', async () => {
    const env = createMockEnv({
      'releases/latest/Mulspace-1.0.10-mac-arm64.dmg': '0123456789',
    })

    const fullRes = await worker.fetch(
      new Request('https://mulspace.tianao1128.top/downloads/files/Mulspace-1.0.10-mac-arm64.dmg'),
      env,
    )
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get('Content-Disposition')).toContain('Mulspace-1.0.10-mac-arm64.dmg')
    expect(await fullRes.text()).toBe('0123456789')

    const rangeRes = await worker.fetch(
      new Request('https://mulspace.tianao1128.top/downloads/files/Mulspace-1.0.10-mac-arm64.dmg', {
        headers: { Range: 'bytes=2-5' },
      }),
      env,
    )
    expect(rangeRes.status).toBe(206)
    expect(rangeRes.headers.get('Content-Range')).toBe('bytes 2-5/10')
    expect(await rangeRes.text()).toBe('2345')
  })

  it('rejects unsafe filenames and redirects platform shortcut routes', async () => {
    const env = createMockEnv({ 'releases/latest.json': sampleManifest })

    const badRes = await worker.fetch(
      new Request('https://mulspace.tianao1128.top/downloads/files/..%2Fsecret.dmg'),
      env,
    )
    expect(badRes.status).toBe(400)

    const redirectRes = await worker.fetch(
      new Request('https://mulspace.tianao1128.top/downloads/mac-arm64'),
      env,
    )
    expect(redirectRes.status).toBe(302)
    expect(redirectRes.headers.get('Location')).toBe(
      'https://mulspace.tianao1128.top/downloads/files/Mulspace-1.0.10-mac-arm64.dmg',
    )
  })
})
