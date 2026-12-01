import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scryptSync,
} from 'node:crypto'
import {
  isValidSearchEngineId,
  type MultabCategory,
  type MultabItem,
  type MultabState,
  type MultabViewMode,
} from '@wb/contracts'

export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const PAIRING_CODE_LENGTH = 12
export const SLOT_ID_BYTES = 32

/**
 * Memory-hard KDF parameters aligned with OWASP interactive scrypt baseline (N=2^15, r=8, p=1)
 * requiring ~32 MiB RAM per derivation, combined with a 100-bit Base32 pairing code.
 */
export const SCRYPT_PARAMS = {
  N: 32_768,
  r: 8,
  p: 1,
} as const

const SCRYPT_MAXMEM_BYTES = 64 * 1024 * 1024
const KEY_BYTES = 32
const AUTH_TAG_BYTES = 16

const MAX_CATEGORIES = 200
const MAX_ITEMS = 5_000
const MAX_NOTES_LENGTH = 50_000
const VALID_VIEW_MODES = new Set<MultabViewMode>(['icons', 'cards'])

export interface EncryptedSyncEnvelope {
  version: 2
  kdf: 'scrypt'
  kdfParams: {
    N: number
    r: number
    p: number
  }
  salt: string
  iv: string
  tag: string
  ciphertext: string
}

export interface EncryptedVaultEnvelope {
  version: 2
  iv: string
  tag: string
  ciphertext: string
}

export type DecryptedMultabSnapshot = Pick<
  MultabState,
  'schemaVersion' | 'searchEngine' | 'viewMode' | 'widgetsHidden' | 'notes' | 'categories' | 'items'
>

export function normalizePairingCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').trim().toUpperCase()
}

export function formatPairingCode(raw: string): string {
  const normalized = assertValidPairingCode(raw)
  return normalized.match(/.{1,4}/g)!.join('-')
}

export function assertValidPairingCode(raw: string): string {
  const normalized = normalizePairingCode(raw)
  if (normalized.length !== PAIRING_CODE_LENGTH) {
    throw new Error('请输入有效的 12 位配对码（格式：XXXX-XXXX-XXXX）')
  }
  for (let i = 0; i < normalized.length; i++) {
    if (!PAIRING_CODE_ALPHABET.includes(normalized[i]!)) {
      throw new Error('配对码包含无效字符，请确认后重试')
    }
  }
  return normalized
}

export function generatePairingCode(): string {
  const entropy = randomBytes(PAIRING_CODE_LENGTH)
  let raw = ''
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    // 256 is an exact multiple of 32, so byte & 31 is uniform without modulo bias.
    raw += PAIRING_CODE_ALPHABET[entropy[i]! & 31]!
  }
  return formatPairingCode(raw)
}

export function deriveSyncSlotId(code: string): string {
  const normalized = assertValidPairingCode(code)
  return scryptSync(
    normalized,
    Buffer.from('mulspace-sync-slot-v2', 'utf8'),
    SLOT_ID_BYTES,
    {
      ...SCRYPT_PARAMS,
      maxmem: SCRYPT_MAXMEM_BYTES,
    },
  ).toString('hex')
}

export function generateSyncSlotId(): string {
  return randomBytes(SLOT_ID_BYTES).toString('hex')
}

export function assertValidSlotId(raw: string): string {
  const clean = raw.trim().toLowerCase()
  if (!/^[a-f0-9]{32,64}$/.test(clean)) {
    throw new Error('配对槽位 ID 格式无效，请重新生成配对口令')
  }
  return clean
}

export function formatPairingToken(_slotId: string, code: string): string {
  return formatPairingCode(code)
}

export function parsePairingToken(raw: string): { slotId: string; code: string } {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('请输入完整的 12 位配对码（例如 XXXX-XXXX-XXXX）')
  }
  const code = assertValidPairingCode(trimmed)
  return {
    slotId: deriveSyncSlotId(code),
    code,
  }
}

export function generateVaultCredentials(): { vaultId: string; vaultKey: string } {
  return {
    vaultId: randomBytes(16).toString('hex'),
    vaultKey: randomBytes(KEY_BYTES).toString('base64'),
  }
}

export function deriveVaultAuthToken(vaultKey: string): string {
  const keyBuf = Buffer.from(vaultKey, 'base64')
  if (keyBuf.length !== KEY_BYTES) {
    throw new Error('同步密钥格式无效')
  }
  return createHmac('sha256', keyBuf).update('mulspace-vault-auth-v1').digest('base64url')
}

function buildSyncSnapshot(state: MultabState): DecryptedMultabSnapshot {
  return {
    schemaVersion: state.schemaVersion,
    searchEngine: state.searchEngine,
    viewMode: state.viewMode,
    widgetsHidden: state.widgetsHidden,
    notes: state.notes,
    categories: state.categories,
    items: state.items,
  }
}

function validateCategory(raw: unknown): MultabCategory {
  if (!raw || typeof raw !== 'object') {
    throw new Error('同步数据包含无效分组对象')
  }
  const c = raw as Partial<MultabCategory>
  if (typeof c.id !== 'string' || c.id.length === 0 || c.id.length > 64) {
    throw new Error('同步分组 id 无效')
  }
  if (typeof c.name !== 'string' || c.name.trim().length === 0 || c.name.length > 120) {
    throw new Error('同步分组名称无效')
  }
  if (c.icon !== undefined && (typeof c.icon !== 'string' || c.icon.length > 32)) {
    throw new Error('同步分组图标无效')
  }
  if (
    typeof c.order !== 'number' ||
    !Number.isFinite(c.order) ||
    typeof c.createdAt !== 'number' ||
    !Number.isFinite(c.createdAt) ||
    typeof c.updatedAt !== 'number' ||
    !Number.isFinite(c.updatedAt)
  ) {
    throw new Error('同步分组时间戳或排序字段无效')
  }
  if (c.deletedAt !== undefined && (typeof c.deletedAt !== 'number' || !Number.isFinite(c.deletedAt))) {
    throw new Error('同步分组删除标记无效')
  }
  return {
    id: c.id,
    name: c.name,
    icon: c.icon ?? 'folder',
    order: c.order,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    ...(c.deletedAt !== undefined ? { deletedAt: c.deletedAt } : {}),
  }
}

function validateItem(raw: unknown): MultabItem {
  if (!raw || typeof raw !== 'object') {
    throw new Error('同步数据包含无效书签对象')
  }
  const item = raw as Partial<MultabItem>
  if (typeof item.id !== 'string' || item.id.length === 0 || item.id.length > 64) {
    throw new Error('同步书签 id 无效')
  }
  if (typeof item.categoryId !== 'string' || item.categoryId.length === 0 || item.categoryId.length > 64) {
    throw new Error('同步书签分组引用无效')
  }
  if (typeof item.title !== 'string' || item.title.length > 200) {
    throw new Error('同步书签标题无效')
  }
  if (typeof item.url !== 'string' || item.url.length === 0 || item.url.length > 2048) {
    throw new Error('同步书签网址长度无效')
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(item.url)
  } catch {
    throw new Error('同步书签网址格式无效')
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('同步书签仅支持 http/https 协议')
  }
  if (item.iconUrl !== undefined && (typeof item.iconUrl !== 'string' || item.iconUrl.length > 131_072)) {
    throw new Error('同步书签图标超出限制')
  }
  if (item.iconBg !== undefined && (typeof item.iconBg !== 'string' || item.iconBg.length > 16)) {
    throw new Error('同步书签背景色无效')
  }
  if (item.pinned !== undefined && typeof item.pinned !== 'boolean') {
    throw new Error('同步书签置顶标志无效')
  }
  if (
    item.pinnedOrder !== undefined &&
    (typeof item.pinnedOrder !== 'number' || !Number.isFinite(item.pinnedOrder))
  ) {
    throw new Error('同步书签置顶排序无效')
  }
  if (
    typeof item.order !== 'number' ||
    !Number.isFinite(item.order) ||
    typeof item.createdAt !== 'number' ||
    !Number.isFinite(item.createdAt) ||
    typeof item.updatedAt !== 'number' ||
    !Number.isFinite(item.updatedAt)
  ) {
    throw new Error('同步书签排序或时间戳字段无效')
  }
  if (
    item.deletedAt !== undefined &&
    (typeof item.deletedAt !== 'number' || !Number.isFinite(item.deletedAt))
  ) {
    throw new Error('同步书签删除标记无效')
  }

  return {
    id: item.id,
    categoryId: item.categoryId,
    title: item.title,
    url: item.url,
    ...(item.iconUrl !== undefined ? { iconUrl: item.iconUrl } : {}),
    ...(item.iconBg !== undefined ? { iconBg: item.iconBg } : {}),
    ...(item.pinned !== undefined ? { pinned: item.pinned } : {}),
    ...(item.pinnedOrder !== undefined ? { pinnedOrder: item.pinnedOrder } : {}),
    order: item.order,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(item.deletedAt !== undefined ? { deletedAt: item.deletedAt } : {}),
  }
}

export function validateSnapshot(raw: unknown): DecryptedMultabSnapshot {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid decrypted state')
  }
  const parsed = raw as Partial<MultabState>
  if (
    parsed.schemaVersion !== 1 ||
    !Array.isArray(parsed.categories) ||
    !Array.isArray(parsed.items)
  ) {
    throw new Error('Invalid decrypted state')
  }
  if (parsed.categories.length > MAX_CATEGORIES) {
    throw new Error(`同步分组数量超出限制（最多 ${MAX_CATEGORIES} 个）`)
  }
  if (parsed.items.length > MAX_ITEMS) {
    throw new Error(`同步书签数量超出限制（最多 ${MAX_ITEMS} 个）`)
  }
  if (parsed.notes !== undefined && (typeof parsed.notes !== 'string' || parsed.notes.length > MAX_NOTES_LENGTH)) {
    throw new Error('同步速记长度或格式无效')
  }
  if (parsed.widgetsHidden !== undefined && typeof parsed.widgetsHidden !== 'boolean') {
    throw new Error('同步组件显示配置无效')
  }

  const categories = parsed.categories.map((c) => validateCategory(c))
  const items = parsed.items.map((item) => validateItem(item))

  return {
    schemaVersion: 1,
    searchEngine: isValidSearchEngineId(parsed.searchEngine) ? parsed.searchEngine : 'baidu',
    viewMode: parsed.viewMode && VALID_VIEW_MODES.has(parsed.viewMode) ? parsed.viewMode : undefined,
    widgetsHidden: typeof parsed.widgetsHidden === 'boolean' ? parsed.widgetsHidden : undefined,
    notes: typeof parsed.notes === 'string' ? parsed.notes : undefined,
    categories,
    items,
  }
}

function deriveCodeKey(code: string, salt: Buffer): Buffer {
  return scryptSync(code, salt, KEY_BYTES, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_MAXMEM_BYTES,
  })
}

function sealWithCode(
  rawCode: string,
  payload: unknown,
  slotId?: string,
): EncryptedSyncEnvelope {
  const code = assertValidPairingCode(rawCode)
  const cleanSlot = slotId ? assertValidSlotId(slotId) : undefined
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = deriveCodeKey(code, salt)

  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8')
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES })
  if (cleanSlot) {
    cipher.setAAD(Buffer.from(cleanSlot, 'utf8'))
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    version: 2,
    kdf: 'scrypt',
    kdfParams: { ...SCRYPT_PARAMS },
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

export function encryptMultabPayload(
  rawCode: string,
  state: MultabState,
  slotId?: string,
): EncryptedSyncEnvelope {
  return sealWithCode(rawCode, buildSyncSnapshot(state), slotId)
}

export function encryptPairingPayload(
  rawCode: string,
  vault: { vaultId: string; vaultKey: string },
  state: MultabState,
  slotId?: string,
): EncryptedSyncEnvelope {
  return sealWithCode(
    rawCode,
    {
      kind: 'vault-pair-v2',
      vaultId: vault.vaultId,
      vaultKey: vault.vaultKey,
      snapshot: buildSyncSnapshot(state),
    },
    slotId,
  )
}

function decryptCodeEnvelopeJson(rawCode: string, envelope: unknown, slotId?: string): unknown {
  const code = assertValidPairingCode(rawCode)
  const cleanSlot = slotId ? assertValidSlotId(slotId) : undefined
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('同步数据格式无效')
  }
  const env = envelope as Partial<EncryptedSyncEnvelope>
  if (
    env.version !== 2 ||
    env.kdf !== 'scrypt' ||
    !env.kdfParams ||
    env.kdfParams.N !== SCRYPT_PARAMS.N ||
    env.kdfParams.r !== SCRYPT_PARAMS.r ||
    env.kdfParams.p !== SCRYPT_PARAMS.p ||
    typeof env.salt !== 'string' ||
    typeof env.iv !== 'string' ||
    typeof env.tag !== 'string' ||
    typeof env.ciphertext !== 'string'
  ) {
    throw new Error('同步加密信封版本不受支持或字段缺失')
  }

  try {
    const salt = Buffer.from(env.salt, 'base64')
    const iv = Buffer.from(env.iv, 'base64')
    const tag = Buffer.from(env.tag, 'base64')
    const ciphertext = Buffer.from(env.ciphertext, 'base64')
    if (salt.length < 16 || iv.length !== 12 || tag.length !== AUTH_TAG_BYTES) {
      throw new Error('Invalid cipher parameters')
    }
    const key = deriveCodeKey(code, salt)

    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES })
    if (cleanSlot) {
      decipher.setAAD(Buffer.from(cleanSlot, 'utf8'))
    }
    decipher.setAuthTag(tag)
    const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return JSON.parse(plainBuf.toString('utf8')) as unknown
  } catch {
    throw new Error('同步码错误或云端数据已失效')
  }
}

export function decryptMultabPayload(
  rawCode: string,
  envelope: unknown,
  slotId?: string,
): DecryptedMultabSnapshot {
  const parsed = decryptCodeEnvelopeJson(rawCode, envelope, slotId) as {
    kind?: string
    snapshot?: unknown
  }
  if (parsed && typeof parsed === 'object' && parsed.kind === 'vault-pair-v2') {
    return validateSnapshot(parsed.snapshot)
  }
  return validateSnapshot(parsed)
}

export function decryptPairingPayload(
  rawCode: string,
  envelope: unknown,
  slotId?: string,
): {
  kind: 'vault-pair-v2'
  vaultId: string
  vaultKey: string
  snapshot: DecryptedMultabSnapshot
} {
  const parsed = decryptCodeEnvelopeJson(rawCode, envelope, slotId) as {
    kind?: unknown
    vaultId?: unknown
    vaultKey?: unknown
    snapshot?: unknown
  }

  if (
    parsed &&
    typeof parsed === 'object' &&
    parsed.kind === 'vault-pair-v2' &&
    typeof parsed.vaultId === 'string' &&
    /^[a-f0-9]{32,64}$/.test(parsed.vaultId) &&
    typeof parsed.vaultKey === 'string'
  ) {
    return {
      kind: 'vault-pair-v2',
      vaultId: parsed.vaultId,
      vaultKey: parsed.vaultKey,
      snapshot: validateSnapshot(parsed.snapshot),
    }
  }

  throw new Error('同步配对信封内容无效')
}

export function encryptVaultPayload(vaultKey: string, state: MultabState): EncryptedVaultEnvelope {
  const key = Buffer.from(vaultKey, 'base64')
  if (key.length !== KEY_BYTES) {
    throw new Error('同步密钥格式无效')
  }
  const iv = randomBytes(12)
  const plaintext = Buffer.from(JSON.stringify(buildSyncSnapshot(state)), 'utf8')
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES })
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    version: 2,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

export function decryptVaultPayload(vaultKey: string, envelope: unknown): DecryptedMultabSnapshot {
  const key = Buffer.from(vaultKey, 'base64')
  if (key.length !== KEY_BYTES) {
    throw new Error('同步密钥格式无效')
  }
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('云端同步数据包格式无效')
  }
  const env = envelope as Partial<EncryptedVaultEnvelope>
  if (
    env.version !== 2 ||
    typeof env.iv !== 'string' ||
    typeof env.tag !== 'string' ||
    typeof env.ciphertext !== 'string'
  ) {
    throw new Error('云端同步数据包版本不受支持')
  }

  let parsed: unknown
  try {
    const iv = Buffer.from(env.iv, 'base64')
    const tag = Buffer.from(env.tag, 'base64')
    const ciphertext = Buffer.from(env.ciphertext, 'base64')

    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES })
    decipher.setAuthTag(tag)
    const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    parsed = JSON.parse(plainBuf.toString('utf8')) as unknown
  } catch {
    throw new Error('云端同步数据解密失败或已损坏')
  }
  return validateSnapshot(parsed)
}
