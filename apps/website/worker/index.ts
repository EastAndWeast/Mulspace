import {
  buildManifestFromGitHubRelease,
  FALLBACK_MANIFEST,
  GITHUB_LATEST_API_URL,
  GITHUB_RELEASES_URL,
  isDownloadPlatformId,
  isSafeReleaseFilename,
  normalizeManifest,
  type LatestReleaseManifest,
} from '../src/lib/release-schema'

export interface R2RangeOption {
  offset?: number
  length?: number
  suffix?: number
}

export interface R2GetOptions {
  range?: R2RangeOption
}

export interface R2ObjectLike {
  size: number
  httpEtag?: string
  range?: { offset: number; length: number }
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream<Uint8Array> | null
  text(): Promise<string>
  json<T = unknown>(): Promise<T>
}

export interface R2BucketLike {
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBodyLike | null>
  head(key: string): Promise<R2ObjectLike | null>
}

export interface AssetsFetcher {
  fetch(request: Request): Promise<Response>
}

export interface WorkerEnv {
  ASSETS: AssetsFetcher
  RELEASES_BUCKET?: R2BucketLike
}

function getContentType(filename: string): string {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.dmg')) return 'application/x-apple-diskimage'
  if (lower.endsWith('.exe')) return 'application/vnd.microsoft.portable-executable'
  if (lower.endsWith('.zip')) return 'application/zip'
  if (lower.endsWith('.appx')) return 'application/appx'
  if (lower.endsWith('.txt')) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

function parseByteRangeHeader(header: string | null): R2RangeOption | undefined {
  if (!header) return undefined
  const match = header.trim().match(/^bytes=(\d*)-(\d*)$/i)
  if (!match) return undefined
  const startRaw = match[1] ?? ''
  const endRaw = match[2] ?? ''

  if (startRaw && endRaw) {
    const start = Number(startRaw)
    const end = Number(endRaw)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined
    return { offset: start, length: end - start + 1 }
  }
  if (startRaw) {
    const start = Number(startRaw)
    if (!Number.isFinite(start)) return undefined
    return { offset: start }
  }
  if (endRaw) {
    const suffix = Number(endRaw)
    if (!Number.isFinite(suffix) || suffix <= 0) return undefined
    return { suffix }
  }
  return undefined
}

async function resolveLatestManifest(env: WorkerEnv): Promise<LatestReleaseManifest> {
  if (env.RELEASES_BUCKET) {
    try {
      const r2ManifestObj = await env.RELEASES_BUCKET.get('releases/latest.json')
      if (r2ManifestObj) {
        const parsed = normalizeManifest(await r2ManifestObj.json())
        if (parsed && Object.keys(parsed.platforms).length > 0) {
          return parsed
        }
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'r2_manifest_read_failed',
          message: error instanceof Error ? error.message : String(error),
        }),
      )
    }
  }

  try {
    const ghResponse = await fetch(GITHUB_LATEST_API_URL, {
      headers: {
        'User-Agent': 'Mulspace-Website-Worker',
        Accept: 'application/vnd.github+json',
      },
    })
    if (ghResponse.ok) {
      const payload = await ghResponse.json()
      const manifest = buildManifestFromGitHubRelease(payload)
      if (Object.keys(manifest.platforms).length > 0) {
        return manifest
      }
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'github_manifest_fetch_failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }

  return { ...FALLBACK_MANIFEST, platforms: {} }
}

async function handleReleaseFile(
  request: Request,
  env: WorkerEnv,
  rawFilename: string,
): Promise<Response> {
  let filename = ''
  try {
    filename = decodeURIComponent(rawFilename)
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid filename encoding' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }

  if (!isSafeReleaseFilename(filename)) {
    return new Response(JSON.stringify({ error: 'Invalid release filename' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }

  if (!env.RELEASES_BUCKET) {
    return new Response(JSON.stringify({ error: 'Release storage bucket is not configured' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }

  const candidateKeys = [`releases/latest/${filename}`, `releases/${filename}`]

  if (request.method === 'HEAD') {
    for (const key of candidateKeys) {
      const obj = await env.RELEASES_BUCKET.head(key)
      if (!obj) continue
      const headers = new Headers({
        'Content-Type': getContentType(filename),
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(obj.size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=86400',
      })
      if (obj.httpEtag) headers.set('ETag', obj.httpEtag)
      return new Response(null, { status: 200, headers })
    }
    return new Response(null, { status: 404 })
  }

  const rangeOption = parseByteRangeHeader(request.headers.get('Range'))
  for (const key of candidateKeys) {
    const obj = await env.RELEASES_BUCKET.get(
      key,
      rangeOption ? { range: rangeOption } : undefined,
    )
    if (!obj) continue

    const headers = new Headers({
      'Content-Type': getContentType(filename),
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=86400',
    })
    if (obj.httpEtag) headers.set('ETag', obj.httpEtag)

    if (rangeOption && obj.range) {
      const start = obj.range.offset
      const end = start + obj.range.length - 1
      headers.set('Content-Range', `bytes ${start}-${end}/${obj.size}`)
      headers.set('Content-Length', String(obj.range.length))
      return new Response(obj.body, { status: 206, headers })
    }

    headers.set('Content-Length', String(obj.size))
    return new Response(obj.body, { status: 200, headers })
  }

  return new Response(JSON.stringify({ error: 'Release file not found' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/downloads/latest.json' && (request.method === 'GET' || request.method === 'HEAD')) {
      const manifest = await resolveLatestManifest(env)
      return new Response(request.method === 'HEAD' ? null : JSON.stringify(manifest), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300, s-maxage=300',
        },
      })
    }

    if (
      url.pathname.startsWith('/downloads/files/') &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const rawFilename = url.pathname.slice('/downloads/files/'.length)
      return handleReleaseFile(request, env, rawFilename)
    }

    if (url.pathname.startsWith('/downloads/') && request.method === 'GET') {
      const platform = url.pathname.slice('/downloads/'.length)
      if (isDownloadPlatformId(platform)) {
        const manifest = await resolveLatestManifest(env)
        const target = manifest.platforms[platform]?.url
        if (target) {
          const resolved = target.startsWith('/') ? `${url.origin}${target}` : target
          return Response.redirect(resolved, 302)
        }
        return Response.redirect(GITHUB_RELEASES_URL, 302)
      }
    }

    return env.ASSETS.fetch(request)
  },
}
