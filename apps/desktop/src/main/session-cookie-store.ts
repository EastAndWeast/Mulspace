import type { Cookie, CookiesSetDetails, Session } from 'electron'
import type { WorkspaceId } from '@wb/contracts'
import { createHash } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

export class SessionCookieVaultLockedError extends Error {
  constructor(message = '会话 Cookie 库当前无法解密，已拒绝覆盖原数据') {
    super(message)
    this.name = 'SessionCookieVaultLockedError'
  }
}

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
  private readonly lockedWorkspaces = new Set<WorkspaceId>()

  constructor(
    private readonly vaultDir: string,
    private readonly cipher?: VaultCipher,
  ) {}

  private getFilePath(workspaceId: WorkspaceId): string {
    const safeId = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_')
    return join(this.vaultDir, `session-cookies-${safeId}.enc`)
  }

  private async ensureExistingFileDecryptable(workspaceId: WorkspaceId, filePath: string): Promise<void> {
    if (this.lockedWorkspaces.has(workspaceId)) {
      throw new SessionCookieVaultLockedError()
    }
    if (this.lastCapturedHashByWorkspace.has(workspaceId)) {
      return
    }
    let encrypted: string
    try {
      encrypted = await readFile(filePath, 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') return
      this.lockedWorkspaces.add(workspaceId)
      throw new SessionCookieVaultLockedError(
        `读取会话 Cookie 库失败（${(err as Error)?.message ?? 'unknown'}），已拒绝覆盖原数据`,
      )
    }
    if (!this.cipher) {
      this.lockedWorkspaces.add(workspaceId)
      throw new SessionCookieVaultLockedError('系统密钥链不可用，无法覆盖已有会话 Cookie 库')
    }
    try {
      const plain = this.cipher.decrypt(encrypted)
      JSON.parse(plain)
    } catch (err) {
      this.lockedWorkspaces.add(workspaceId)
      throw new SessionCookieVaultLockedError(
        `会话 Cookie 库解密或解析失败（${(err as Error)?.message ?? 'unknown'}），已拒绝覆盖原数据`,
      )
    }
  }

  async captureFromSession(workspaceId: WorkspaceId, ses: Session): Promise<number> {
    if (!this.cipher) return 0

    const filePath = this.getFilePath(workspaceId)
    await this.ensureExistingFileDecryptable(workspaceId, filePath)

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
    const fh = await open(tmpPath, 'w', 0o600)
    try {
      await fh.writeFile(encrypted, 'utf8')
      await fh.sync()
    } finally {
      await fh.close().catch(() => undefined)
    }
    try {
      await chmod(tmpPath, 0o600).catch(() => undefined)
      await rename(tmpPath, filePath)
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => undefined)
      throw err
    }
    this.lockedWorkspaces.delete(workspaceId)
    this.lastCapturedHashByWorkspace.set(workspaceId, contentHash)
    return sessionCookies.length
  }

  async restoreToSession(workspaceId: WorkspaceId, ses: Session): Promise<number> {
    if (!this.cipher) return 0

    const filePath = this.getFilePath(workspaceId)
    let encrypted: string
    try {
      encrypted = await readFile(filePath, 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') {
        this.lockedWorkspaces.delete(workspaceId)
        return 0
      }
      this.lockedWorkspaces.add(workspaceId)
      throw new SessionCookieVaultLockedError(
        `读取会话 Cookie 库失败（${(err as Error)?.message ?? 'unknown'}）`,
      )
    }

    let parsed: Partial<PersistedSessionCookieFile>
    try {
      const plain = this.cipher.decrypt(encrypted)
      parsed = JSON.parse(plain) as Partial<PersistedSessionCookieFile>
    } catch (err) {
      this.lockedWorkspaces.add(workspaceId)
      throw new SessionCookieVaultLockedError(
        `会话 Cookie 库解密或解析失败（${(err as Error)?.message ?? 'unknown'}）`,
      )
    }
    this.lockedWorkspaces.delete(workspaceId)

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
    this.lockedWorkspaces.delete(workspaceId)
    await rm(this.getFilePath(workspaceId), { force: true }).catch(() => undefined)
  }
}
