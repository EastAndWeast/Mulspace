import type { WorkspaceId } from '@wb/contracts'
import { useEffect, useState } from 'react'

const MAX_RENDERER_ICON_CACHE = 512
const resolvedIconCache = new Map<string, string | null>()
const inflightRequests = new Map<string, Promise<string | null>>()

const CONCURRENCY_LIMIT = 4
let activeWorkers = 0
const taskQueue: Array<() => void> = []

function enqueueFetch<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = (): void => {
      activeWorkers += 1
      fn()
        .then(resolve, reject)
        .finally(() => {
          activeWorkers -= 1
          const next = taskQueue.shift()
          if (next) next()
        })
    }
    if (activeWorkers < CONCURRENCY_LIMIT) {
      run()
    } else {
      taskQueue.push(run)
    }
  })
}

function getCacheKey(workspaceId: WorkspaceId, rawUrl: string): string {
  return `${workspaceId}|${rawUrl}`
}

function setCachedIcon(key: string, value: string | null): void {
  if (resolvedIconCache.size >= MAX_RENDERER_ICON_CACHE) {
    const oldest = resolvedIconCache.keys().next().value
    if (oldest !== undefined) resolvedIconCache.delete(oldest)
  }
  resolvedIconCache.set(key, value)
}

function fetchIconViaIpc(workspaceId: WorkspaceId, rawUrl: string): Promise<string | null> {
  const key = getCacheKey(workspaceId, rawUrl)
  const existing = inflightRequests.get(key)
  if (existing) return existing

  const promise = enqueueFetch(() => window.browserApi.resolveWorkspaceIcon(workspaceId, rawUrl))
    .then((dataUrl) => {
      const safe = dataUrl && dataUrl.startsWith('data:image/') ? dataUrl : null
      setCachedIcon(key, safe)
      return safe
    })
    .catch(() => {
      setCachedIcon(key, null)
      return null
    })
    .finally(() => {
      inflightRequests.delete(key)
    })

  inflightRequests.set(key, promise)
  return promise
}

export function useWorkspaceIconUrl(
  workspaceId: WorkspaceId | undefined,
  rawIconUrl: string | undefined,
): string | null {
  const trimmed = rawIconUrl?.trim() ?? ''
  const isData = trimmed.startsWith('data:image/')
  const isRemote = /^https?:\/\//i.test(trimmed)

  const [resolved, setResolved] = useState<string | null>(() => {
    if (!trimmed) return null
    if (isData) return trimmed
    if (isRemote && workspaceId) {
      return resolvedIconCache.get(getCacheKey(workspaceId, trimmed)) ?? null
    }
    return null
  })

  useEffect(() => {
    if (!trimmed) {
      setResolved(null)
      return
    }
    if (trimmed.startsWith('data:image/')) {
      setResolved(trimmed)
      return
    }
    if (!/^https?:\/\//i.test(trimmed) || !workspaceId) {
      setResolved(null)
      return
    }

    const key = getCacheKey(workspaceId, trimmed)
    if (resolvedIconCache.has(key)) {
      setResolved(resolvedIconCache.get(key) ?? null)
      return
    }

    setResolved(null)
    let cancelled = false
    void fetchIconViaIpc(workspaceId, trimmed).then((dataUrl) => {
      if (!cancelled) {
        setResolved(dataUrl)
      }
    })
    return () => {
      cancelled = true
    }
  }, [workspaceId, trimmed])

  if (isData) return trimmed
  return resolved
}
