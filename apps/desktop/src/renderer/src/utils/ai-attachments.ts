import type { AgentAttachment } from '@wb/contracts'

export const MAX_AI_ATTACHMENTS = 6
export const MAX_AI_IMAGE_BYTES = 4 * 1024 * 1024
export const MAX_AI_IMAGE_DATA_URL_LEN = 5_800_000
export const MAX_AI_OPTIMIZED_IMAGE_BYTES = 450 * 1024
export const MAX_AI_OPTIMIZED_DATA_URL_LEN = 900_000
export const MAX_AI_TEXT_FILE_BYTES = 2 * 1024 * 1024
export const MAX_AI_TEXT_CHARS = 60_000

export const AI_ATTACHMENT_ACCEPT = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.jsonl',
  '.csv',
  '.tsv',
  '.log',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.conf',
  '.env',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.php',
  '.rb',
  '.swift',
  '.sql',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.bat',
  '.svg',
].join(',')

const SUPPORTED_IMAGE_MIME_SET = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const IMAGE_EXT_TO_MIME: Record<string, 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
}

const TEXT_MIMES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/xhtml+xml',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
  'application/csv',
  'application/toml',
  'application/sql',
  'application/x-sh',
  'image/svg+xml',
])

const TEXT_EXT_TO_MIME: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  log: 'text/plain',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  toml: 'application/toml',
  ini: 'text/plain',
  conf: 'text/plain',
  cfg: 'text/plain',
  env: 'text/plain',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  scss: 'text/x-scss',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/tsx',
  jsx: 'text/jsx',
  py: 'text/x-python',
  go: 'text/x-go',
  rs: 'text/x-rust',
  java: 'text/x-java-source',
  kt: 'text/x-kotlin',
  c: 'text/x-c',
  cpp: 'text/x-c++',
  h: 'text/x-c',
  hpp: 'text/x-c++',
  cs: 'text/x-csharp',
  php: 'text/x-php',
  rb: 'text/x-ruby',
  swift: 'text/x-swift',
  sql: 'application/sql',
  sh: 'application/x-sh',
  bash: 'application/x-sh',
  zsh: 'application/x-sh',
  ps1: 'text/plain',
  bat: 'text/plain',
  svg: 'image/svg+xml',
}

export type MinimalFileMeta = {
  name: string
  type: string
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf('.')
  if (idx < 0 || idx === name.length - 1) return ''
  return name.slice(idx + 1).toLowerCase()
}

export function normalizeImageMime(
  file: MinimalFileMeta,
): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | null {
  const rawType = file.type.trim().toLowerCase()
  const ext = getFileExtension(file.name)
  if (rawType === 'image/svg+xml' || ext === 'svg') return null
  if (rawType === 'image/jpg') return 'image/jpeg'
  if (SUPPORTED_IMAGE_MIME_SET.has(rawType)) {
    return rawType as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  }
  if (!rawType && ext && IMAGE_EXT_TO_MIME[ext]) {
    return IMAGE_EXT_TO_MIME[ext]
  }
  return null
}

export function classifyAttachmentKind(
  file: MinimalFileMeta,
): { kind: 'image'; mimeType: string } | { kind: 'text'; mimeType: string } | null {
  const imageMime = normalizeImageMime(file)
  if (imageMime) {
    return { kind: 'image', mimeType: imageMime }
  }
  const rawType = file.type.trim().toLowerCase()
  const ext = getFileExtension(file.name)
  if (rawType.startsWith('text/') || TEXT_MIMES.has(rawType)) {
    return { kind: 'text', mimeType: rawType || 'text/plain' }
  }
  if (ext && TEXT_EXT_TO_MIME[ext]) {
    return { kind: 'text', mimeType: TEXT_EXT_TO_MIME[ext] }
  }
  // Common dotfiles like .gitignore / .envrc without standard extension mapping
  if (file.name.startsWith('.') && file.name.length > 1 && !rawType) {
    return { kind: 'text', mimeType: 'text/plain' }
  }
  return null
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function truncateTextAttachment(
  text: string,
  maxChars = MAX_AI_TEXT_CHARS,
): { textContent: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { textContent: text, truncated: false }
  }
  return {
    textContent: text.slice(0, maxChars),
    truncated: true,
  }
}

function createAttachmentId(): string {
  return `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('无法读取文件数据'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败'))
    reader.readAsDataURL(blob)
  })
}

function estimateDataUrlBytes(dataUrl: string, fallback: number): number {
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx < 0) return fallback
  const b64Len = dataUrl.length - commaIdx - 1
  return Math.max(1, Math.round((b64Len * 3) / 4))
}

async function compressImageDataUrlIfNeeded(
  dataUrl: string,
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
  rawSizeBytes: number,
): Promise<{
  dataUrl: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  sizeBytes: number
} | null> {
  if (
    rawSizeBytes <= MAX_AI_OPTIMIZED_IMAGE_BYTES &&
    dataUrl.length <= MAX_AI_OPTIMIZED_DATA_URL_LEN
  ) {
    return { dataUrl, mimeType, sizeBytes: rawSizeBytes }
  }
  if (mimeType === 'image/gif' && rawSizeBytes <= 2 * 1024 * 1024 && dataUrl.length <= MAX_AI_IMAGE_DATA_URL_LEN) {
    return { dataUrl, mimeType, sizeBytes: rawSizeBytes }
  }
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    if (rawSizeBytes <= MAX_AI_IMAGE_BYTES && dataUrl.length <= MAX_AI_IMAGE_DATA_URL_LEN) {
      return { dataUrl, mimeType, sizeBytes: rawSizeBytes }
    }
    return null
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('图片解码失败'))
    el.src = dataUrl
  }).catch(() => null)
  if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    if (rawSizeBytes <= MAX_AI_IMAGE_BYTES && dataUrl.length <= MAX_AI_IMAGE_DATA_URL_LEN) {
      return { dataUrl, mimeType, sizeBytes: rawSizeBytes }
    }
    return null
  }

  const maxDim = 1600
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight))
  const width = Math.max(1, Math.round(img.naturalWidth * scale))
  const height = Math.max(1, Math.round(img.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    if (rawSizeBytes <= MAX_AI_IMAGE_BYTES && dataUrl.length <= MAX_AI_IMAGE_DATA_URL_LEN) {
      return { dataUrl, mimeType, sizeBytes: rawSizeBytes }
    }
    return null
  }
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(img, 0, 0, width, height)

  for (const quality of [0.82, 0.72, 0.6]) {
    const nextUrl = canvas.toDataURL('image/jpeg', quality)
    if (nextUrl.length <= MAX_AI_OPTIMIZED_DATA_URL_LEN) {
      return {
        dataUrl: nextUrl,
        mimeType: 'image/jpeg',
        sizeBytes: estimateDataUrlBytes(nextUrl, rawSizeBytes),
      }
    }
  }

  const fallbackUrl = canvas.toDataURL('image/jpeg', 0.6)
  if (fallbackUrl.length <= MAX_AI_IMAGE_DATA_URL_LEN) {
    return {
      dataUrl: fallbackUrl,
      mimeType: 'image/jpeg',
      sizeBytes: estimateDataUrlBytes(fallbackUrl, rawSizeBytes),
    }
  }
  return null
}

function normalizeImageDataUrlPrefix(
  dataUrl: string,
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
): string {
  if (dataUrl.startsWith('data:image/jpg;base64,')) {
    return `data:image/jpeg;base64,${dataUrl.slice('data:image/jpg;base64,'.length)}`
  }
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx > 0 && !dataUrl.startsWith(`data:${mimeType};base64,`)) {
    return `data:${mimeType};base64,${dataUrl.slice(commaIdx + 1)}`
  }
  return dataUrl
}

export async function readFilesAsAgentAttachments(
  files: File[],
  existingCount: number,
): Promise<{ attachments: AgentAttachment[]; errors: string[] }> {
  const attachments: AgentAttachment[] = []
  const errors: string[] = []
  let currentCount = existingCount

  for (const file of files) {
    if (currentCount >= MAX_AI_ATTACHMENTS) {
      errors.push(`单次最多只能附加 ${MAX_AI_ATTACHMENTS} 个文件`)
      break
    }

    const fileName = file.name?.trim() || 'pasted-file'
    const classified = classifyAttachmentKind({ name: fileName, type: file.type || '' })
    if (!classified) {
      errors.push(`暂不支持「${fileName}」格式（支持 PNG/JPG/WebP/GIF 图片及 TXT/MD/JSON/CSV/代码等文本文件）`)
      continue
    }

    if (classified.kind === 'image') {
      try {
        const rawDataUrl = await readBlobAsDataUrl(file)
        const targetMime = classified.mimeType as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
        const normalizedUrl = normalizeImageDataUrlPrefix(rawDataUrl, targetMime)
        const processed = await compressImageDataUrlIfNeeded(normalizedUrl, targetMime, file.size)
        if (!processed) {
          errors.push(`图片「${fileName}」超过 4 MB 限制，请压缩后重试`)
          continue
        }
        attachments.push({
          id: createAttachmentId(),
          kind: 'image',
          name: fileName.slice(0, 256),
          mimeType: processed.mimeType,
          sizeBytes: processed.sizeBytes,
          dataUrl: processed.dataUrl,
        })
        currentCount += 1
      } catch {
        errors.push(`读取图片「${fileName}」失败`)
      }
      continue
    }

    if (file.size > MAX_AI_TEXT_FILE_BYTES) {
      errors.push(`文本文件「${fileName}」超过 2 MB 限制`)
      continue
    }

    try {
      const rawText = await file.text()
      if (rawText.includes('\u0000')) {
        errors.push(`文件「${fileName}」包含二进制内容，暂不支持直接作为文本附件`)
        continue
      }
      const { textContent, truncated } = truncateTextAttachment(rawText)
      attachments.push({
        id: createAttachmentId(),
        kind: 'text',
        name: fileName.slice(0, 256),
        mimeType: classified.mimeType,
        sizeBytes: file.size,
        textContent,
        ...(truncated ? { truncated: true } : {}),
      })
      currentCount += 1
    } catch {
      errors.push(`读取文本文件「${fileName}」失败`)
    }
  }

  return { attachments, errors }
}
