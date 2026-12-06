import { net } from 'electron'

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

function toElectronHeaders(rawHeaders: Record<string, string | string[]> | undefined): Headers {
  const headers = new Headers()
  if (!rawHeaders) return headers
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (Array.isArray(value)) {
      for (const entry of value) {
        headers.append(key, entry)
      }
    } else if (typeof value === 'string') {
      headers.set(key, value)
    }
  }
  return headers
}

/**
 * Returns a `fetch`-compatible adapter backed by Electron `net.request` so updates
 * automatically obey OS system proxy / PAC rules while still exposing manual 302
 * redirects to `UpdateService.fetchWithValidatedRedirects`.
 */
export function createElectronNetFetch(): typeof fetch {
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const requestUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const redirectMode =
      init?.redirect ?? (input instanceof Request ? input.redirect : 'follow')
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)

    return new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) {
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new DOMException('Aborted', 'AbortError'),
        )
        return
      }

      const req = net.request({
        method,
        url: requestUrl,
        redirect: redirectMode === 'follow' ? 'follow' : 'manual',
      })

      const mergedHeaders = new Headers(input instanceof Request ? input.headers : undefined)
      if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => {
          mergedHeaders.set(key, value)
        })
      }
      mergedHeaders.forEach((value, key) => {
        req.setHeader(key, value)
      })

      let settled = false
      let streamController: ReadableStreamDefaultController<Uint8Array> | null = null

      const cleanupAbort = (): void => {
        if (signal) {
          signal.removeEventListener('abort', onAbort)
        }
      }

      const abortError = (): Error =>
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException('Aborted', 'AbortError')

      const onAbort = (): void => {
        try {
          req.abort()
        } catch {
          // Ignore abort on closed request
        }
        const err = abortError()
        if (!settled) {
          settled = true
          cleanupAbort()
          reject(err)
          return
        }
        if (streamController) {
          try {
            streamController.error(err)
          } catch {
            // Stream may already be closed
          }
          streamController = null
        }
        cleanupAbort()
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      req.on('redirect', (statusCode, _method, redirectUrl, responseHeaders) => {
        if (redirectMode === 'error') {
          try {
            req.abort()
          } catch {
            // Ignore
          }
          if (!settled) {
            settled = true
            cleanupAbort()
            reject(new TypeError('Failed to fetch: redirect mode is set to error'))
          }
          return
        }
        if (redirectMode === 'manual') {
          const headers = toElectronHeaders(responseHeaders)
          if (redirectUrl && !headers.has('location')) {
            headers.set('location', redirectUrl)
          }
          try {
            req.abort()
          } catch {
            // Ignore
          }
          if (!settled) {
            settled = true
            cleanupAbort()
            resolve(new Response(null, { status: statusCode, headers }))
          }
          return
        }
        req.followRedirect()
      })

      req.on('response', (res) => {
        if (settled) return
        settled = true

        const headers = toElectronHeaders(res.headers)
        if (NULL_BODY_STATUSES.has(res.statusCode)) {
          cleanupAbort()
          resolve(
            new Response(null, {
              status: res.statusCode,
              statusText: res.statusMessage,
              headers,
            }),
          )
          return
        }

        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller
            res.on('data', (chunk: Buffer) => {
              try {
                controller.enqueue(new Uint8Array(chunk))
              } catch {
                // Controller may already be closed/errored
              }
            })
            res.on('end', () => {
              streamController = null
              cleanupAbort()
              try {
                controller.close()
              } catch {
                // Ignore double close
              }
            })
            res.on('error', (err: Error) => {
              streamController = null
              cleanupAbort()
              try {
                controller.error(err)
              } catch {
                // Ignore
              }
            })
          },
          cancel() {
            streamController = null
            cleanupAbort()
            try {
              req.abort()
            } catch {
              // Ignore
            }
          },
        })

        resolve(
          new Response(body, {
            status: res.statusCode,
            statusText: res.statusMessage,
            headers,
          }),
        )
      })

      req.on('error', (err: Error) => {
        if (!settled) {
          settled = true
          cleanupAbort()
          reject(err)
          return
        }
        if (streamController) {
          try {
            streamController.error(err)
          } catch {
            // Ignore
          }
          streamController = null
        }
        cleanupAbort()
      })

      req.end()
    })
  }
}
