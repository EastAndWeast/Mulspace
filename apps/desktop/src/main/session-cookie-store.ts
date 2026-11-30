import type { Cookie, CookiesSetDetails, Session } from 'electron'
import type { WorkspaceId } from '@wb/contracts'
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface VaultCipher {
  encrypt(plain: string): string
  decrypt(ciphertext: string): string
}

export interface StoredSessionCookie {
  name: string
  value: string
  domain: string
  hostOnly: boolean
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite?: Cookie['sameSite']
}

interface PersistedSessionCookieFile {
  schemaVersion: 1
  workspaceId: WorkspaceId
  updatedAt: number
  cookies: StoredSessionCookie[]
}

export function buildCookieSetDetails(cookie: StoredSessionCookie): CookiesSetDetails {
  const host = cookie.domain.replace(/^\./, '')
  const scheme = cookie.secure ? 'https' : 'http'
  const normPath = cookie.path && cookie.path.startsWith('/') ? cookie.path : `/${cookie.path ?? ''}`
  const details: CookiesSetDetails = {
    url: `${scheme}://${host}${normPath}`,
    name: cookie.name,
    value: cookie.value,
    path: normPath,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
  }
  if (!cookie.hostOnly && !cookie.name.startsWith('__Host-')) {
    details.domain = cookie.domain
  }
  if (cookie.sameSite) {
    details.sameSite = cookie.sameSite
  }
  return details
}

export class SessionCookieStore {
  private readonly lastCapturedHashByWorkspace = new Map<WorkspaceId, string>()

  constructor(
    private readonly vaultDir: string,
    private readonly cipher?: VaultCipher,
  ) {}

  private getFilePath(workspaceId: WorkspaceId): string {
    const safeId = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_')
    return join(this.vaultDir, `session-cookies-${safeId}.enc`)
  }

  async captureFromSession(workspaceId: WorkspaceId, ses: Session): Promise<number> {
    if (!this.cipher) return 0

    const allCookies = await ses.cookies.get({})
    const sessionCookies: StoredSessionCookie[] = []
    for (const c of allCookies) {
      const isSession = c.session === true || c.expirationDate === undefined
      if (!isSession || !c.name || !c.domain) continue
      sessionCookies.push({
        name: c.name,
        value: c.value,
        domain: c.domain,
        hostOnly: Boolean(c.hostOnly),
        path: c.path && c.path.startsWith('/') ? c.path : `/${c.path ?? ''}`,
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      })
    }

    const filePath = this.getFilePath(workspaceId)
    if (sessionCookies.length === 0) {
      this.lastCapturedHashByWorkspace.delete(workspaceId)
      await rm(filePath, { force: true }).catch(() => undefined)
      return 0
    }

    const cookiesJson = JSON.stringify(sessionCookies)
    const contentHash = createHash('sha256').update(cookiesJson).digest('hex')
    if (this.lastCapturedHashByWorkspace.get(workspaceId) === contentHash) {
      return sessionCookies.length
    }

    const payload: PersistedSessionCookieFile = {
      schemaVersion: 1,
      workspaceId,
      updatedAt: Date.now(),
      cookies: sessionCookies,
    }
    const encrypted = this.cipher.encrypt(JSON.stringify(payload))

    await mkdir(this.vaultDir, { recursive: true, mode: 0o700 })
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmpPath, encrypted, { encoding: 'utf8', mode: 0o600 })
    await chmod(tmpPath, 0o600).catch(() => undefined)
    await rename(tmpPath, filePath)
    this.lastCapturedHashByWorkspace.set(workspaceId, contentHash)
    return sessionCookies.length
  }

  async restoreToSession(workspaceId: WorkspaceId, ses: Session): Promise<number> {
    if (!this.cipher) return 0

    const filePath = this.getFilePath(workspaceId)
    let parsed: Partial<PersistedSessionCookieFile>
    try {
      const encrypted = await readFile(filePath, 'utf8')
      const plain = this.cipher.decrypt(encrypted)
      parsed = JSON.parse(plain) as Partial<PersistedSessionCookieFile>
    } catch {
      return 0
    }

    if (
      parsed.schemaVersion !== 1 ||
      parsed.workspaceId !== workspaceId ||
      !Array.isArray(parsed.cookies) ||
      parsed.cookies.length === 0
    ) {
      return 0
    }

    const existing = await ses.cookies.get({})
    const existingKeys = new Set<string>()
    for (const c of existing) {
      const normPath = c.path && c.path.startsWith('/') ? c.path : `/${c.path ?? ''}`
      existingKeys.add(`${c.domain ?? ''}|${normPath}|${c.name}`)
    }

    const toRestore: StoredSessionCookie[] = []
    for (const cookie of parsed.cookies) {
      if (!cookie?.name || !cookie?.domain) continue
      const normPath = cookie.path && cookie.path.startsWith('/') ? cookie.path : `/${cookie.path ?? ''}`
      const key = `${cookie.domain}|${normPath}|${cookie.name}`
      if (existingKeys.has(key)) continue
      existingKeys.add(key)
      toRestore.push(cookie)
    }

    let restored = 0
    const outcomes = await Promise.allSettled(
      toRestore.map((cookie) => ses.cookies.set(buildCookieSetDetails(cookie))),
    )
    for (const o of outcomes) {
      if (o.status === 'fulfilled') restored += 1
    }
    return restored
  }

  async clearWorkspace(workspaceId: WorkspaceId): Promise<void> {
    this.lastCapturedHashByWorkspace.delete(workspaceId)
    await rm(this.getFilePath(workspaceId), { force: true }).catch(() => undefined)
  }
}
