import { mkdir, open, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path'
import { createInflateRaw } from 'node:zlib'

const MAX_CRX_BYTES = 50 * 1024 * 1024
const MAX_ARCHIVE_ENTRIES = 2000
const MAX_ENTRY_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
const INFLATE_CHUNK_BYTES = 64 * 1024

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50
const CD_SIGNATURE = 0x02014b50
const LFH_SIGNATURE = 0x04034b50
const UNIX_SYMLINK_MODE = 0o120000

interface ZipCentralEntry {
  name: string
  compressionMethod: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

export function extractZipOffsetFromCrx(buf: Buffer): number {
  if (buf.length < 16 || buf.subarray(0, 4).toString('ascii') !== 'Cr24') {
    throw new Error('无效的 CRX 文件：缺少 Cr24 文件头')
  }

  const version = buf.readUInt32LE(4)
  if (version === 3) {
    const headerLength = buf.readUInt32LE(8)
    const zipOffset = 12 + headerLength
    if (zipOffset >= buf.length) {
      throw new Error('无效的 CRX3 文件：头部长度越界')
    }
    return zipOffset
  }

  if (version === 2) {
    const pubKeyLen = buf.readUInt32LE(8)
    const sigLen = buf.readUInt32LE(12)
    const zipOffset = 16 + pubKeyLen + sigLen
    if (zipOffset >= buf.length) {
      throw new Error('无效的 CRX2 文件：签名长度越界')
    }
    return zipOffset
  }

  throw new Error(`不支持的 CRX 版本: v${version}`)
}

export function assertSafeArchiveRelativePath(entryPath: string): string {
  if (!entryPath || entryPath.includes('\0') || /^[a-zA-Z]:/.test(entryPath)) {
    throw new Error(`检测到不安全的压缩包路径: ${entryPath}`)
  }
  const cleaned = entryPath.replace(/\\/g, '/')
  if (!cleaned || isAbsolute(cleaned) || cleaned.startsWith('/')) {
    throw new Error(`检测到不安全的压缩包路径: ${entryPath}`)
  }
  const normalized = normalize(cleaned)
  if (normalized === '..' || normalized.startsWith('../') || normalized.startsWith('..\\')) {
    throw new Error(`检测到路径穿越 (Zip Slip): ${entryPath}`)
  }
  return normalized
}

function findEndOfCentralDirectory(zipBuf: Buffer): number {
  const minOffset = Math.max(0, zipBuf.length - 22 - 65_535)
  for (let i = zipBuf.length - 22; i >= minOffset; i -= 1) {
    if (zipBuf.readUInt32LE(i) !== EOCD_SIGNATURE) continue
    const commentLen = zipBuf.readUInt16LE(i + 20)
    if (i + 22 + commentLen === zipBuf.length) {
      return i
    }
  }
  throw new Error('无效的 CRX ZIP 数据：未找到中央目录结束标记')
}

function parseCentralDirectoryHeaders(zipBuf: Buffer): ZipCentralEntry[] {
  const eocdOffset = findEndOfCentralDirectory(zipBuf)
  if (eocdOffset >= 20 && zipBuf.readUInt32LE(eocdOffset - 20) === ZIP64_EOCD_LOCATOR_SIGNATURE) {
    throw new Error('不支持 ZIP64 格式的 CRX 扩展包')
  }

  const diskNumber = zipBuf.readUInt16LE(eocdOffset + 4)
  const cdDisk = zipBuf.readUInt16LE(eocdOffset + 6)
  const diskEntries = zipBuf.readUInt16LE(eocdOffset + 8)
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10)
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12)
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16)

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw new Error('不支持分卷 CRX 压缩包')
  }
  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new Error('不支持 ZIP64 格式的 CRX 扩展包')
  }
  if (totalEntries > MAX_ARCHIVE_ENTRIES) {
    throw new Error('CRX 扩展包内文件数量超过安全限制')
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('无效的 CRX 中央目录偏移')
  }

  const entries: ZipCentralEntry[] = []
  let cursor = cdOffset
  let declaredTotalBytes = 0

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > eocdOffset || zipBuf.readUInt32LE(cursor) !== CD_SIGNATURE) {
      throw new Error('无效的 CRX 中央目录条目')
    }
    const flags = zipBuf.readUInt16LE(cursor + 8)
    if ((flags & 0x01) !== 0) {
      throw new Error('不支持加密的 CRX 扩展包')
    }
    const compressionMethod = zipBuf.readUInt16LE(cursor + 10)
    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new Error(`不支持的 CRX 压缩方式: ${compressionMethod}`)
    }
    const compressedSize = zipBuf.readUInt32LE(cursor + 20)
    const uncompressedSize = zipBuf.readUInt32LE(cursor + 24)
    const fileNameLen = zipBuf.readUInt16LE(cursor + 28)
    const extraLen = zipBuf.readUInt16LE(cursor + 30)
    const commentLen = zipBuf.readUInt16LE(cursor + 32)
    const externalAttr = zipBuf.readUInt32LE(cursor + 38)
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42)

    const nextCursor = cursor + 46 + fileNameLen + extraLen + commentLen
    if (nextCursor > cdOffset + cdSize) {
      throw new Error('CRX 中央目录条目长度越界')
    }

    const unixMode = (externalAttr >>> 16) & 0o170000
    if (unixMode === UNIX_SYMLINK_MODE) {
      throw new Error('CRX 扩展包禁止包含符号链接')
    }

    const name = zipBuf.subarray(cursor + 46, cursor + 46 + fileNameLen).toString('utf8')
    cursor = nextCursor

    if (!name.endsWith('/')) {
      assertSafeArchiveRelativePath(name)
      if (uncompressedSize > MAX_ENTRY_BYTES) {
        throw new Error('CRX 扩展包单文件体积超过 20 MB 安全限制')
      }
      declaredTotalBytes += uncompressedSize
      if (declaredTotalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('CRX 扩展包解压总大小超过 50 MB 安全限制 (Zip Bomb)')
      }
    }

    entries.push({
      name,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    })
  }

  return entries
}

function sliceCompressedPayload(zipBuf: Buffer, entry: ZipCentralEntry): Buffer {
  const off = entry.localHeaderOffset
  if (off < 0 || off + 30 > zipBuf.length || zipBuf.readUInt32LE(off) !== LFH_SIGNATURE) {
    throw new Error(`CRX 本地文件头损坏: ${entry.name}`)
  }
  const lfNameLen = zipBuf.readUInt16LE(off + 26)
  const lfExtraLen = zipBuf.readUInt16LE(off + 28)
  const dataStart = off + 30 + lfNameLen + lfExtraLen
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > zipBuf.length) {
    throw new Error(`CRX 条目压缩数据越界: ${entry.name}`)
  }
  return zipBuf.subarray(dataStart, dataEnd)
}

async function streamDeflateToFile(
  compressed: Buffer,
  outPath: string,
  currentTotalBytes: number,
): Promise<number> {
  const fh = await open(outPath, 'w', 0o644)
  let entryBytes = 0
  let settled = false
  const inflater = createInflateRaw({ chunkSize: INFLATE_CHUNK_BYTES })

  try {
    await new Promise<void>((resolveWrite, rejectWrite) => {
      let writeChain = Promise.resolve()

      const fail = (err: Error): void => {
        if (settled) return
        settled = true
        inflater.destroy()
        rejectWrite(err)
      }

      inflater.on('data', (chunk: Buffer) => {
        if (settled) return
        entryBytes += chunk.byteLength
        if (entryBytes > MAX_ENTRY_BYTES) {
          fail(new Error('CRX 扩展包单文件实际解压体积超过 20 MB 安全限制 (Zip Bomb)'))
          return
        }
        if (currentTotalBytes + entryBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          fail(new Error('CRX 扩展包实际解压总大小超过 50 MB 安全限制 (Zip Bomb)'))
          return
        }
        writeChain = writeChain.then(async () => {
          if (!settled) {
            await fh.write(chunk)
          }
        }, rejectWrite)
      })

      inflater.once('error', (err) => {
        fail(err instanceof Error ? err : new Error(String(err)))
      })

      inflater.once('end', () => {
        void writeChain.then(() => {
          if (!settled) {
            settled = true
            resolveWrite()
          }
        }, rejectWrite)
      })

      let offset = 0
      const pump = (): void => {
        while (!settled && offset < compressed.byteLength) {
          const end = Math.min(offset + INFLATE_CHUNK_BYTES, compressed.byteLength)
          const ok = inflater.write(compressed.subarray(offset, end))
          offset = end
          if (!ok) {
            inflater.once('drain', pump)
            return
          }
        }
        if (!settled && offset >= compressed.byteLength) {
          inflater.end()
        }
      }

      pump()
    })
    return entryBytes
  } finally {
    await fh.close().catch(() => undefined)
  }
}

export async function unpackCrxBuffer(crxBuffer: Buffer, targetDir: string): Promise<string[]> {
  if (crxBuffer.length > MAX_CRX_BYTES) {
    throw new Error('CRX 扩展包体积超过 50 MB 安全限制')
  }
  const zipOffset = extractZipOffsetFromCrx(crxBuffer)
  const zipBuf = crxBuffer.subarray(zipOffset)

  // Phase 1: Central directory validation before any decompression
  const entries = parseCentralDirectoryHeaders(zipBuf)

  const rootResolved = resolve(targetDir)
  const rootPrefix = rootResolved.endsWith(sep) ? rootResolved : `${rootResolved}${sep}`
  await mkdir(rootResolved, { recursive: true })

  // Phase 2: Streaming decompression with cumulative live byte enforcement
  const written: string[] = []
  let actualTotalBytes = 0

  try {
    for (const entry of entries) {
      if (entry.name.endsWith('/')) continue
      const safeRel = assertSafeArchiveRelativePath(entry.name)
      const outPath = resolve(join(rootResolved, safeRel))
      if (!outPath.startsWith(rootPrefix)) {
        throw new Error(`路径越界拒绝写入: ${entry.name}`)
      }
      await mkdir(dirname(outPath), { recursive: true })

      const compressed = sliceCompressedPayload(zipBuf, entry)
      if (entry.compressionMethod === 0) {
        if (compressed.byteLength > MAX_ENTRY_BYTES) {
          throw new Error('CRX 扩展包单文件体积超过 20 MB 安全限制')
        }
        if (actualTotalBytes + compressed.byteLength > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          throw new Error('CRX 扩展包解压总大小超过 50 MB 安全限制 (Zip Bomb)')
        }
        const fh = await open(outPath, 'w', 0o644)
        try {
          await fh.writeFile(compressed)
        } finally {
          await fh.close().catch(() => undefined)
        }
        actualTotalBytes += compressed.byteLength
      } else {
        const entryBytes = await streamDeflateToFile(compressed, outPath, actualTotalBytes)
        actualTotalBytes += entryBytes
      }

      written.push(outPath)
    }
  } catch (err) {
    await rm(rootResolved, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }

  return written
}
