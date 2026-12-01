import type { WorkspaceId } from '@wb/contracts'

export class WorkspaceBoundaryViolationError extends Error {
  constructor(agentWorkspaceId: WorkspaceId, targetWorkspaceId: WorkspaceId) {
    super(
      `安全护栏拦截：工作区 "${agentWorkspaceId}" 的 Agent 禁止跨区访问工作区 "${targetWorkspaceId}" 的页面或凭证。`,
    )
    this.name = 'WorkspaceBoundaryViolationError'
  }
}

function isPrivateOrReservedIpv4(a: number, b: number): boolean {
  if ([a, b].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a >= 224) return true
  return false
}

export function isBlockedPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase()
  if (!host) return true

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'ip6-localhost' ||
    host === 'ip6-loopback'
  ) {
    return true
  }

  const ipv4Match = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (ipv4Match) {
    return isPrivateOrReservedIpv4(Number(ipv4Match[1]), Number(ipv4Match[2]))
  }

  // Integer / hex single-token hosts normalized by URL parser into IPv4 above,
  // but reject any bare decimal integer hostname just in case.
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true
  }

  if (
    host === '::' ||
    host === '::0' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:0' ||
    host === '0:0:0:0:0:0:0:1'
  ) {
    return true
  }

  const mappedDotMatch = host.match(/^::ffff:(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (mappedDotMatch) {
    return isPrivateOrReservedIpv4(Number(mappedDotMatch[1]), Number(mappedDotMatch[2]))
  }

  const mappedHexMatch = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (mappedHexMatch) {
    const hi = Number.parseInt(mappedHexMatch[1]!, 16)
    const lo = Number.parseInt(mappedHexMatch[2]!, 16)
    void lo
    return isPrivateOrReservedIpv4((hi >> 8) & 0xff, hi & 0xff)
  }

  if (
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^f[cd]:/.test(host) ||
    /^fe[89ab][0-9a-f]:/.test(host) ||
    /^ff[0-9a-f]{2}:/.test(host)
  ) {
    return true
  }

  return false
}

export function assertSafeAiNavigationUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    throw new Error('安全护栏拦截：导航 URL 不能为空')
  }

  let normalized = trimmed
  if (
    /^localhost(:\d+)?([/?#].*)?$/i.test(trimmed) ||
    /^(\d{1,3}\.){3}\d{1,3}(:\d+)?([/?#].*)?$/.test(trimmed)
  ) {
    normalized = `http://${trimmed}`
  } else if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    if (trimmed.includes(' ')) {
      throw new Error('安全护栏拦截：无效的导航 URL')
    }
    if (trimmed.includes('.')) {
      normalized = `https://${trimmed}`
    } else {
      throw new Error('安全护栏拦截：无效的导航 URL')
    }
  }

  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch {
    throw new Error('安全护栏拦截：无效的导航 URL')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `安全护栏拦截：AI / MCP 仅允许导航至 http:// 或 https:// 网址，已拒绝协议 "${parsed.protocol}"`,
    )
  }

  if (isBlockedPrivateOrLocalHost(parsed.hostname)) {
    throw new Error(
      `安全护栏拦截：禁止 AI / MCP 导航至回环、私网或链路本地地址 "${parsed.hostname}"`,
    )
  }

  return parsed.toString()
}

export class WorkspaceBoundaryGuard {
  assertSameWorkspace(agentWorkspaceId: WorkspaceId, targetWorkspaceId: WorkspaceId): void {
    if (agentWorkspaceId !== targetWorkspaceId) {
      throw new WorkspaceBoundaryViolationError(agentWorkspaceId, targetWorkspaceId)
    }
  }

  assertSafeNavigationUrl(rawUrl: string): string {
    return assertSafeAiNavigationUrl(rawUrl)
  }
}
