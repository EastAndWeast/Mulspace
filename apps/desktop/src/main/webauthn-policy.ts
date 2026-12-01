const DISABLED_WEBAUTHN_DIRECTIVES = [
  'publickey-credentials-get=()',
  'publickey-credentials-create=()',
] as const

const DISABLED_DIRECTIVE_NAMES = new Set<string>([
  'publickey-credentials-get',
  'publickey-credentials-create',
])

/**
 * Returns true on platforms where Electron lacks a native WebAuthn UI prompt
 * (macOS / Linux), which otherwise causes `navigator.credentials` calls to hang
 * indefinitely on Microsoft/Outlook login flows. Windows uses native Windows Hello.
 */
export function shouldDisableWebAuthnForPlatform(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== 'win32'
}

/**
 * Limits Permissions-Policy injection to top-level and sub-frame HTTP(S) documents.
 */
export function isWebAuthnPolicyTarget(resourceType: string, url: string): boolean {
  return (resourceType === 'mainFrame' || resourceType === 'subFrame') && /^https?:\/\//i.test(url)
}

function splitPermissionsPolicyDirectives(raw: string): string[] {
  const directives: string[] = []
  let current = ''
  let inQuotes = false
  let parenDepth = 0

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (inQuotes) {
      current += ch
      if (ch === '\\' && i + 1 < raw.length) {
        current += raw[i + 1]!
        i += 1
      } else if (ch === '"') {
        inQuotes = false
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
      current += ch
      continue
    }
    if (ch === '(') {
      parenDepth += 1
      current += ch
      continue
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1
      current += ch
      continue
    }
    if (ch === ',' && parenDepth === 0) {
      const trimmed = current.trim()
      if (trimmed) directives.push(trimmed)
      current = ''
      continue
    }
    current += ch
  }

  const tail = current.trim()
  if (tail) directives.push(tail)
  return directives
}

function getDirectiveName(directive: string): string {
  const match = /^([^=;]+?)(?:[=;]|$)/.exec(directive)
  return match ? match[1]!.trim().toLowerCase() : directive.trim().toLowerCase()
}

/**
 * Merges `publickey-credentials-get=()` and `publickey-credentials-create=()`
 * into HTTP response headers while preserving all unrelated Permissions-Policy
 * directives.
 */
export function applyDisabledWebAuthnPermissionsPolicy(
  responseHeaders: Record<string, string[]> | undefined,
): Record<string, string[]> {
  const headers: Record<string, string[]> = { ...(responseHeaders ?? {}) }
  const existingDirectives: string[] = []

  for (const key of Object.keys(headers)) {
    if (/^permissions-policy$/i.test(key)) {
      const rawValues = headers[key]
      const list = Array.isArray(rawValues) ? rawValues : [String(rawValues)]
      for (const item of list) {
        for (const directive of splitPermissionsPolicyDirectives(item)) {
          if (!DISABLED_DIRECTIVE_NAMES.has(getDirectiveName(directive))) {
            existingDirectives.push(directive)
          }
        }
      }
      delete headers[key]
    }
  }

  headers['Permissions-Policy'] = [
    [...existingDirectives, ...DISABLED_WEBAUTHN_DIRECTIVES].join(', '),
  ]
  return headers
}
