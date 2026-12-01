import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  pbkdf2Sync,
  randomBytes,
  randomInt,
} from 'node:crypto'
import type { MultabState } from '@wb/contracts'

export interface EncryptedSyncEnvelope {
  version: 1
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

const PBKDF2_ITERATIONS = 120_000
const KEY_BYTES = 32
const AUTH_TAG_BYTES = 16

export function normalizeSixDigitCode(raw: string): string {
  return raw.replace(/\s+/g, '').trim()
}

export function assertValidSixDigitCode(raw: string): string {
  const normalized = normalizeSixDigitCode(raw)
  if (!/^\d{6}$/.test(normalized)) {
    throw new Error('请输入有效的 6 位数字同步码')
  }
  return normalized
}

export function generateSixDigitCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0')
}

export function deriveSyncSlotId(rawCode: string): string {
  const code = assertValidSixDigitCode(rawCode)
  return createHash('sha256').update(`multab-slot-v1:${code}`).digest('hex')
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

function validateSnapshot(raw: unknown): DecryptedMultabSnapshot {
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
  return {
    schemaVersion: 1,
    searchEngine: parsed.searchEngine ?? 'baidu',
    viewMode: parsed.viewMode,
    widgetsHidden: typeof parsed.widgetsHidden === 'boolean' ? parsed.widgetsHidden : undefined,
    notes: typeof parsed.notes === 'string' ? parsed.notes : undefined,
    categories: parsed.categories,
    items: parsed.items,
  }
}

function deriveCodeKey(code: string, salt: Buffer): Buffer {
  return pbkdf2Sync(code, salt, PBKDF2_ITERATIONS, KEY_BYTES, 'sha256')
}

export function encryptMultabPayload(rawCode: string, state: MultabState): EncryptedSyncEnvelope {
  const code = assertValidSixDigitCode(rawCode)
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = deriveCodeKey(code, salt)

  const plaintext = Buffer.from(JSON.stringify(buildSyncSnapshot(state)), 'utf8')
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES })
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    version: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

export function encryptPairingPayload(
  rawCode: string,
  vault: { vaultId: string; vaultKey: string },
  state: MultabState,
): EncryptedSyncEnvelope {
  const code = assertValidSixDigitCode(rawCode)
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = deriveCodeKey(code, salt)

  const plaintext = Buffer.from(
    JSON.stringify({
      kind: 'vault-pair-v2',
      vaultId: vault.vaultId,
      vaultKey: vault.vaultKey,
      snapshot: buildSyncSnapshot(state),
    }),
    'utf8',
  )
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES })
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()

  return {
    version: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

function decryptCodeEnvelopeJson(rawCode: string, envelope: unknown): unknown {
  const code = assertValidSixDigitCode(rawCode)
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('同步数据格式无效')
  }
  const env = envelope as Partial<EncryptedSyncEnvelope>
  if (
    env.version !== 1 ||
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
    const key = deriveCodeKey(code, salt)

    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES })
    decipher.setAuthTag(tag)
    const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return JSON.parse(plainBuf.toString('utf8')) as unknown
  } catch {
    throw new Error('同步码错误或云端数据已失效')
  }
}

export function decryptMultabPayload(rawCode: string, envelope: unknown): DecryptedMultabSnapshot {
  const parsed = decryptCodeEnvelopeJson(rawCode, envelope) as {
    kind?: string
    snapshot?: unknown
  }
  if (parsed && typeof parsed === 'object' && parsed.kind === 'vault-pair-v2') {
    return validateSnapshot(parsed.snapshot)
  }
  return validateSnapshot(parsed)
}

export function decryptPairingOrLegacyPayload(
  rawCode: string,
  envelope: unknown,
):
  | {
      kind: 'vault-pair-v2'
      vaultId: string
      vaultKey: string
      snapshot: DecryptedMultabSnapshot
    }
  | {
      kind: 'legacy-v1'
      snapshot: DecryptedMultabSnapshot
    } {
  const parsed = decryptCodeEnvelopeJson(rawCode, envelope) as {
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

  try {
    return {
      kind: 'legacy-v1',
      snapshot: validateSnapshot(parsed),
    }
  } catch {
    throw new Error('同步码错误或云端数据已失效')
  }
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

  try {
    const iv = Buffer.from(env.iv, 'base64')
    const tag = Buffer.from(env.tag, 'base64')
    const ciphertext = Buffer.from(env.ciphertext, 'base64')

    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: AUTH_TAG_BYTES })
    decipher.setAuthTag(tag)
    const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return validateSnapshot(JSON.parse(plainBuf.toString('utf8')))
  } catch {
    throw new Error('云端同步数据解密失败或已损坏')
  }
}
