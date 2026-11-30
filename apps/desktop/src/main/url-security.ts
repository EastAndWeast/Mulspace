import { NEW_TAB_URL } from '@wb/contracts'

const ALLOWED_EXTERNAL_RELEASE_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

export function isSafeWebNavigationUrl(
  rawUrl: string,
  options?: { allowAboutBlank?: boolean; allowViewSource?: boolean },
): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  if (trimmed === NEW_TAB_URL) return true
  if (options?.allowAboutBlank && trimmed.toLowerCase() === 'about:blank') return true

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }

  const proto = parsed.protocol.toLowerCase()
  if (proto === 'http:' || proto === 'https:') {
    return Boolean(parsed.hostname)
  }

  if (options?.allowViewSource && proto === 'view-source:') {
    const inner = trimmed.slice('view-source:'.length)
    return isSafeWebNavigationUrl(inner, { allowAboutBlank: false, allowViewSource: false })
  }

  return false
}

export function isSafeExternalReleaseUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (parsed.protocol.toLowerCase() !== 'https:') return false
  const host = parsed.hostname.toLowerCase()
  return (
    ALLOWED_EXTERNAL_RELEASE_HOSTS.has(host) ||
    host.endsWith('.githubusercontent.com')
  )
}

export function isSafeExtensionRelativePath(relPath: string): boolean {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) return false
  const cleaned = relPath.replace(/^\/+/, '')
  if (!cleaned || cleaned.includes(':')) return false
  const segments = cleaned.split('/')
  return !segments.some((seg) => seg === '..' || seg === '.')
}
