import type {
  PasswordEntrySummary,
  PasswordVaultStatus,
  SavePasswordCredentialInput,
  WorkspaceId,
} from '@wb/contracts'
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { VaultCipher } from './session-cookie-store.js'

export class PasswordVaultLockedError extends Error {
  constructor(message = '密码库文件存在但当前无法解密（系统密钥链可能被锁定），已拒绝覆盖原凭据') {
    super(message)
    this.name = 'PasswordVaultLockedError'
  }
}

interface StoredPasswordEntry extends PasswordEntrySummary {
  password: string
}

interface WorkspaceVaultData {
  schemaVersion: 1
  workspaceId: WorkspaceId
  entries: StoredPasswordEntry[]
  neverSaveOrigins: string[]
}

export function normalizeCredentialOrigin(rawUrl: string): {
  origin: string
  host: string
  isInsecureHttp: boolean
} | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null
    }
    if (!parsed.hostname) {
      return null
    }
    return {
      origin: parsed.origin,
      host: parsed.host,
      isInsecureHttp: parsed.protocol === 'http:',
    }
  } catch {
    return null
  }
}

function toSummary(entry: StoredPasswordEntry): PasswordEntrySummary {
  return {
    id: entry.id,
    workspaceId: entry.workspaceId,
    origin: entry.origin,
    host: entry.host,
    username: entry.username,
    ...(entry.title ? { title: entry.title } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    ...(entry.lastUsedAt !== undefined ? { lastUsedAt: entry.lastUsedAt } : {}),
  }
}

function sortByRecency(entries: StoredPasswordEntry[]): StoredPasswordEntry[] {
  return [...entries].sort((a, b) => (b.lastUsedAt ?? b.updatedAt) - (a.lastUsedAt ?? a.updatedAt))
}

export class PasswordVault {
  private readonly cache = new Map<WorkspaceId, WorkspaceVaultData>()

  constructor(
    private readonly vaultDir: string,
    private readonly cipher?: VaultCipher,
  ) {}

  isAvailable(): boolean {
    return Boolean(this.cipher)
  }

  private getFilePath(workspaceId: WorkspaceId): string {
    const safeId = workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_')
    return join(this.vaultDir, `passwords-${safeId}.enc`)
  }

  private createEmpty(workspaceId: WorkspaceId): WorkspaceVaultData {
    return {
      schemaVersion: 1,
      workspaceId,
      entries: [],
      neverSaveOrigins: [],
    }
  }

  private async loadWorkspace(workspaceId: WorkspaceId): Promise<WorkspaceVaultData> {
    const cached = this.cache.get(workspaceId)
    if (cached) return cached

    const filePath = this.getFilePath(workspaceId)
    let encrypted: string
    try {
      encrypted = await readFile(filePath, 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') {
        const empty = this.createEmpty(workspaceId)
        this.cache.set(workspaceId, empty)
        return empty
      }
      throw new PasswordVaultLockedError(
        `读取工作区密码库失败（${(err as Error)?.message ?? 'unknown'}），已拒绝覆盖原凭据`,
      )
    }

    if (!this.cipher) {
      throw new PasswordVaultLockedError('系统密钥链加密不可用，无法解密已有密码库文件')
    }

    let parsed: Partial<WorkspaceVaultData>
    try {
      const plain = this.cipher.decrypt(encrypted)
      parsed = JSON.parse(plain) as Partial<WorkspaceVaultData>
    } catch (err) {
      throw new PasswordVaultLockedError(
        `密码库解密或解析失败（${(err as Error)?.message ?? 'unknown'}），已拒绝覆盖原凭据`,
      )
    }

    if (
      parsed.schemaVersion !== 1 ||
      parsed.workspaceId !== workspaceId ||
      !Array.isArray(parsed.entries)
    ) {
      throw new PasswordVaultLockedError('密码库数据结构无效，已拒绝覆盖原凭据')
    }

    const loaded: WorkspaceVaultData = {
      schemaVersion: 1,
      workspaceId,
      entries: parsed.entries.filter(
        (e): e is StoredPasswordEntry =>
          Boolean(
            e &&
              e.workspaceId === workspaceId &&
              typeof e.id === 'string' &&
              typeof e.origin === 'string' &&
              typeof e.host === 'string' &&
              typeof e.username === 'string' &&
              typeof e.password === 'string',
          ),
      ),
      neverSaveOrigins: Array.isArray(parsed.neverSaveOrigins)
        ? parsed.neverSaveOrigins.filter((o): o is string => typeof o === 'string')
        : [],
    }
    this.cache.set(workspaceId, loaded)
    return loaded
  }

  private async persistWorkspace(workspaceId: WorkspaceId, data: WorkspaceVaultData): Promise<void> {
    if (!this.cipher) {
      throw new Error('系统密钥链加密不可用，已禁止明文保存密码')
    }
    const filePath = this.getFilePath(workspaceId)
    const encrypted = this.cipher.encrypt(JSON.stringify(data))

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
    this.cache.set(workspaceId, data)
  }

  async listStatus(workspaceId: WorkspaceId): Promise<PasswordVaultStatus> {
    try {
      const data = await this.loadWorkspace(workspaceId)
      return {
        available: this.isAvailable(),
        entries: sortByRecency(data.entries).map(toSummary),
        neverSaveOrigins: [...data.neverSaveOrigins],
      }
    } catch (err) {
      if (err instanceof PasswordVaultLockedError) {
        return {
          available: false,
          error: err.message,
          entries: [],
          neverSaveOrigins: [],
        }
      }
      throw err
    }
  }

  async listForOrigin(workspaceId: WorkspaceId, rawUrl: string): Promise<PasswordEntrySummary[]> {
    const norm = normalizeCredentialOrigin(rawUrl)
    if (!norm) return []
    try {
      const data = await this.loadWorkspace(workspaceId)
      return sortByRecency(data.entries.filter((e) => e.origin === norm.origin)).map(toSummary)
    } catch (err) {
      if (err instanceof PasswordVaultLockedError) return []
      throw err
    }
  }

  async evaluateCandidate(
    workspaceId: WorkspaceId,
    rawUrl: string,
    username: string,
    password: string,
  ): Promise<'ignored' | 'exact-match' | 'update' | 'save'> {
    if (!this.cipher || password.length < 1 || password.length > 1024) {
      return 'ignored'
    }
    const norm = normalizeCredentialOrigin(rawUrl)
    if (!norm) return 'ignored'

    let data: WorkspaceVaultData
    try {
      data = await this.loadWorkspace(workspaceId)
    } catch (err) {
      if (err instanceof PasswordVaultLockedError) return 'ignored'
      throw err
    }
    if (data.neverSaveOrigins.includes(norm.origin)) {
      return 'ignored'
    }

    const normalizedUser = username.trim()
    const existing = data.entries.find(
      (e) => e.origin === norm.origin && e.username === normalizedUser,
    )
    if (!existing) {
      return 'save'
    }
    if (existing.password === password) {
      existing.lastUsedAt = Date.now()
      await this.persistWorkspace(workspaceId, data).catch(() => undefined)
      return 'exact-match'
    }
    return 'update'
  }

  async saveCredential(input: SavePasswordCredentialInput): Promise<PasswordEntrySummary> {
    if (!this.cipher) {
      throw new Error('系统密钥链加密不可用，已禁止明文保存密码')
    }
    const norm = normalizeCredentialOrigin(input.origin)
    if (!norm) {
      throw new Error('仅支持为 http 或 https 网站保存密码')
    }
    const username = input.username.trim()
    if (username.length > 256) {
      throw new Error('账号长度不能超过 256 个字符')
    }
    if (input.password.length < 1 || input.password.length > 1024) {
      throw new Error('密码长度须在 1 到 1024 个字符之间')
    }

    const data = await this.loadWorkspace(input.workspaceId)
    data.neverSaveOrigins = data.neverSaveOrigins.filter((o) => o !== norm.origin)

    const now = Date.now()
    const cleanTitle = input.title?.trim() || undefined
    const existing = data.entries.find(
      (e) => e.origin === norm.origin && e.username === username,
    )

    let saved: StoredPasswordEntry
    if (existing) {
      existing.password = input.password
      if (cleanTitle) existing.title = cleanTitle
      existing.updatedAt = now
      saved = existing
    } else {
      saved = {
        id: `pw_${randomUUID()}`,
        workspaceId: input.workspaceId,
        origin: norm.origin,
        host: norm.host,
        username,
        password: input.password,
        ...(cleanTitle ? { title: cleanTitle } : {}),
        createdAt: now,
        updatedAt: now,
      }
      data.entries.push(saved)
    }

    await this.persistWorkspace(input.workspaceId, data)
    return toSummary(saved)
  }

  async deleteCredential(workspaceId: WorkspaceId, entryId: string): Promise<PasswordVaultStatus> {
    const data = await this.loadWorkspace(workspaceId)
    const nextEntries = data.entries.filter((e) => e.id !== entryId)
    if (nextEntries.length !== data.entries.length) {
      data.entries = nextEntries
      await this.persistWorkspace(workspaceId, data)
    }
    return {
      available: this.isAvailable(),
      entries: sortByRecency(data.entries).map(toSummary),
      neverSaveOrigins: [...data.neverSaveOrigins],
    }
  }

  async addNeverSaveOrigin(workspaceId: WorkspaceId, rawUrl: string): Promise<void> {
    if (!this.cipher) return
    const norm = normalizeCredentialOrigin(rawUrl)
    if (!norm) return
    const data = await this.loadWorkspace(workspaceId)
    if (!data.neverSaveOrigins.includes(norm.origin)) {
      data.neverSaveOrigins.push(norm.origin)
      await this.persistWorkspace(workspaceId, data)
    }
  }

  async removeNeverSaveOrigin(
    workspaceId: WorkspaceId,
    origin: string,
  ): Promise<PasswordVaultStatus> {
    const data = await this.loadWorkspace(workspaceId)
    const next = data.neverSaveOrigins.filter((o) => o !== origin)
    if (next.length !== data.neverSaveOrigins.length) {
      data.neverSaveOrigins = next
      await this.persistWorkspace(workspaceId, data)
    }
    return {
      available: this.isAvailable(),
      entries: sortByRecency(data.entries).map(toSummary),
      neverSaveOrigins: [...data.neverSaveOrigins],
    }
  }

  async getDecryptedCredential(
    workspaceId: WorkspaceId,
    entryId: string,
  ): Promise<{ entry: PasswordEntrySummary; password: string } | null> {
    if (!this.cipher) return null
    const data = await this.loadWorkspace(workspaceId)
    const found = data.entries.find((e) => e.id === entryId && e.workspaceId === workspaceId)
    if (!found) return null
    return {
      entry: toSummary(found),
      password: found.password,
    }
  }

  async touchLastUsed(workspaceId: WorkspaceId, entryId: string): Promise<void> {
    if (!this.cipher) return
    let data: WorkspaceVaultData
    try {
      data = await this.loadWorkspace(workspaceId)
    } catch (err) {
      if (err instanceof PasswordVaultLockedError) return
      throw err
    }
    const found = data.entries.find((e) => e.id === entryId && e.workspaceId === workspaceId)
    if (!found) return
    found.lastUsedAt = Date.now()
    await this.persistWorkspace(workspaceId, data).catch(() => undefined)
  }

  async clearWorkspace(workspaceId: WorkspaceId): Promise<void> {
    this.cache.delete(workspaceId)
    await rm(this.getFilePath(workspaceId), { force: true }).catch(() => undefined)
  }
}
