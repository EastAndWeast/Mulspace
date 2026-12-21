import type { UpdateInstallResult } from '@wb/contracts'
import { computeFileSha512, isSha512Equal, normalizeSha512Hex } from '@wb/updater'
import { shell } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, chmod, mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const nodeRequire = createRequire(import.meta.url)
type RmFn = (path: string, options?: { recursive?: boolean; force?: boolean }) => Promise<void>
let cachedRemoveNoAsar: RmFn | null = null

async function removePathNoAsar(targetPath: string): Promise<void> {
  if (!cachedRemoveNoAsar) {
    try {
      const origFs = nodeRequire('original-fs') as { promises?: { rm?: RmFn } }
      if (typeof origFs?.promises?.rm === 'function') {
        cachedRemoveNoAsar = (p, opts) => origFs.promises!.rm!(p, opts)
      }
    } catch {
      // Plain Node/Vitest environment without Electron's original-fs
    }
    if (!cachedRemoveNoAsar) {
      const fsPromises = await import('node:fs/promises')
      cachedRemoveNoAsar = (p, opts) => fsPromises.rm(p, opts)
    }
  }
  await cachedRemoveNoAsar(targetPath, { recursive: true, force: true })
}

const execFileAsync = promisify(execFile)
const EXPECTED_MAC_BUNDLE_ID = 'com.eastandweast.mulspace'
export const EXPECTED_MAC_TEAM_ID = 'WU36744G2A'

const DEFAULT_WIN_SIGNER_PATTERNS: readonly RegExp[] = [
  /\bCN\s*=\s*SignPath Foundation\b/i,
  /\bSignPath Foundation\b/i,
  /\bEastAndWeast\b/i,
]

export type UnsignedWindowsInstallAction = 'silent' | 'reveal' | 'cancel'

/** Raised when a Windows `.exe` installer passes SHA-512 verification but carries no Authenticode signature. */
export class WindowsUnsignedInstallerError extends Error {
  readonly code = 'WIN_NOT_SIGNED'

  constructor(message = 'Windows 安装包未包含有效 Authenticode 签名 (NotSigned)，已拒绝静默安装') {
    super(message)
    this.name = 'WindowsUnsignedInstallerError'
  }
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options?: { env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr: string }>

const execFileText: ExecFileLike = async (file, args, options) => {
  const res = await execFileAsync(file, [...args], {
    encoding: 'utf8',
    env: options?.env,
  })
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  }
}

export function resolveMacAppBundlePath(execPath: string): string | null {
  const match = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)
  return match?.[1] ?? null
}

function isMacBundleWritableAndEligible(
  appBundle: string | null,
  filePath: string,
  isPackaged: boolean,
): appBundle is string {
  if (!isPackaged || !appBundle) return false
  if (appBundle.startsWith('/Volumes/') || appBundle.includes('/AppTranslocation/')) {
    return false
  }
  return filePath.toLowerCase().endsWith('.zip')
}

/** Extracts the TeamIdentifier field from `codesign -dvv` output. */
export function parseCodesignTeamId(output: string): string | null {
  const match = /^TeamIdentifier=(.+)$/m.exec(output)
  if (!match) return null
  const value = match[1]!.trim()
  if (!value || value.toLowerCase() === 'not set') return null
  return value
}

/**
 * Verifies a macOS `.app` bundle signature, Developer Team ID (`WU36744G2A`),
 * Gatekeeper acceptance, and Apple notarization ticket.
 */
export async function verifyMacBundleSignature(
  bundlePath: string,
  execFn: ExecFileLike = execFileText,
): Promise<void> {
  try {
    await execFn('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundlePath])
  } catch {
    throw new Error('更新包 macOS 代码签名验证未通过，已中止安装')
  }

  let codesignInfo = ''
  try {
    const info = await execFn('/usr/bin/codesign', ['-dvv', bundlePath])
    codesignInfo = `${info.stdout}\n${info.stderr}`
  } catch {
    throw new Error('无法读取更新包代码签名信息，已中止安装')
  }

  const teamId = parseCodesignTeamId(codesignInfo)
  if (teamId !== EXPECTED_MAC_TEAM_ID) {
    throw new Error(`更新包开发者 TeamIdentifier 不匹配（实际 ${teamId ?? '未知'}），已中止安装`)
  }

  let spctlOutput = ''
  try {
    const res = await execFn('/usr/sbin/spctl', [
      '--assess',
      '--type',
      'execute',
      '--verbose=4',
      bundlePath,
    ])
    spctlOutput = `${res.stdout}\n${res.stderr}`
  } catch {
    throw new Error('更新包未通过 macOS Gatekeeper / 公证校验，已中止安装')
  }

  if (!/accepted/i.test(spctlOutput) || !/notarized\s+developer\s+id/i.test(spctlOutput)) {
    throw new Error('更新包缺少有效的 Notarized Developer ID 公证状态，已中止安装')
  }

  try {
    await execFn('/usr/bin/xcrun', ['stapler', 'validate', bundlePath])
  } catch (err) {
    // Notarization staple may lag or xcrun may be unavailable offline; keep as optional log.
    console.info(
      '[update-installer] optional xcrun stapler validate skipped/unverified:',
      err instanceof Error ? err.message : String(err),
    )
  }
}

/**
 * Verifies a standalone macOS installer artifact (such as `.dmg`) carries a valid signature
 * and matches the expected Developer Team ID (`WU36744G2A`).
 */
export async function verifyMacArtifactTeamId(
  artifactPath: string,
  execFn: ExecFileLike = execFileText,
): Promise<void> {
  try {
    await execFn('/usr/bin/codesign', ['--verify', '--verbose=2', artifactPath])
  } catch {
    throw new Error('更新安装包 macOS 代码签名校验未通过，已拒绝打开或定位')
  }

  let codesignInfo = ''
  try {
    const info = await execFn('/usr/bin/codesign', ['-dvv', artifactPath])
    codesignInfo = `${info.stdout}\n${info.stderr}`
  } catch {
    throw new Error('无法读取更新安装包 Team ID 信息，已拒绝打开或定位')
  }

  const teamId = parseCodesignTeamId(codesignInfo)
  if (teamId !== EXPECTED_MAC_TEAM_ID) {
    throw new Error(`更新安装包开发者 TeamIdentifier 不匹配（实际 ${teamId ?? '未知'}），已拒绝打开或定位`)
  }
}

/**
 * Verifies Windows Authenticode signature status (`Valid`) and trusted signer subject.
 */
export async function verifyWindowsAuthenticode(
  exePath: string,
  options?: {
    execFn?: ExecFileLike
    allowedSignerPatterns?: readonly RegExp[]
  },
): Promise<void> {
  const execFn = options?.execFn ?? execFileText
  const allowedPatterns = options?.allowedSignerPatterns ?? DEFAULT_WIN_SIGNER_PATTERNS

  const script = [
    '$sig = Get-AuthenticodeSignature -LiteralPath $env:WB_INSTALLER_PATH',
    'if (-not $sig) { exit 2 }',
    'Write-Output $sig.Status.ToString()',
    'if ($sig.SignerCertificate) { Write-Output $sig.SignerCertificate.Subject }',
  ].join('; ')

  let output = ''
  try {
    const res = await execFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        env: {
          ...process.env,
          WB_INSTALLER_PATH: exePath,
        },
      },
    )
    output = `${res.stdout}\n${res.stderr}`
  } catch {
    throw new Error('Windows 安装包 Authenticode 签名校验执行失败，已拒绝安装')
  }

  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const status = lines[0] ?? ''
  const signerSubject = lines.slice(1).join(' ')

  if (!/^(valid|0)$/i.test(status)) {
    if (/^NotSigned$/i.test(status)) {
      throw new WindowsUnsignedInstallerError()
    }
    throw new Error(`Windows 安装包未包含有效 Authenticode 签名 (${status || 'Unknown'})，已拒绝安装`)
  }
  if (!allowedPatterns.some((pattern) => pattern.test(signerSubject))) {
    throw new Error('Windows 安装包签名者不在受信任发布者列表中，已拒绝安装')
  }
}

async function verifyMacZipBundle(
  zipPath: string,
  updatesDir: string,
  verifyMacBundle: (bundlePath: string) => Promise<void>,
): Promise<void> {
  const stagingDir = join(updatesDir, `verify-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`)
  await mkdir(stagingDir, { recursive: true })
  try {
    await execFileAsync('/usr/bin/ditto', ['-xk', zipPath, stagingDir])
    const entries = await readdir(stagingDir, { withFileTypes: true })
    const appDir =
      entries.find((e) => e.isDirectory() && e.name === 'Mulspace.app') ??
      entries.find((e) => e.isDirectory() && e.name.endsWith('.app'))
    if (!appDir) {
      throw new Error('更新压缩包中未找到 Mulspace.app')
    }
    const stagedApp = join(stagingDir, appDir.name)
    const infoPlist = join(stagedApp, 'Contents', 'Info.plist')
    await stat(infoPlist)
    const { stdout: bundleId } = await execFileAsync('/usr/bin/plutil', [
      '-extract',
      'CFBundleIdentifier',
      'raw',
      infoPlist,
    ])
    if (bundleId.trim() !== EXPECTED_MAC_BUNDLE_ID) {
      throw new Error('更新包 Bundle Identifier 校验不匹配')
    }
    await verifyMacBundle(stagedApp)
  } finally {
    await removePathNoAsar(stagingDir).catch(() => undefined)
  }
}

async function applyMacZipInPlace(
  zipPath: string,
  updatesDir: string,
  appBundle: string,
  requestQuit: () => void,
  verifyMacBundle: (bundlePath: string) => Promise<void>,
): Promise<UpdateInstallResult> {
  try {
    await access(appBundle, constants.W_OK)
    await access(join(appBundle, 'Contents'), constants.W_OK)
  } catch {
    await verifyMacZipBundle(zipPath, updatesDir, verifyMacBundle)
    shell.showItemInFolder(zipPath)
    return {
      ok: true,
      mode: 'revealed',
      message: '当前应用目录没有写入权限，已校验签名与 Team ID 并定位更新包，请手动替换应用程序文件夹中的 Mulspace.app',
    }
  }

  const stagingDir = join(updatesDir, `staging-${Date.now()}`)
  await mkdir(stagingDir, { recursive: true })

  let stagedApp = ''
  try {
    await execFileAsync('/usr/bin/ditto', ['-xk', zipPath, stagingDir])
    const entries = await readdir(stagingDir, { withFileTypes: true })
    const appDir =
      entries.find((e) => e.isDirectory() && e.name === 'Mulspace.app') ??
      entries.find((e) => e.isDirectory() && e.name.endsWith('.app'))
    if (!appDir) {
      throw new Error('更新压缩包中未找到 Mulspace.app')
    }
    stagedApp = join(stagingDir, appDir.name)

    const infoPlist = join(stagedApp, 'Contents', 'Info.plist')
    await stat(infoPlist)
    const { stdout: bundleId } = await execFileAsync('/usr/bin/plutil', [
      '-extract',
      'CFBundleIdentifier',
      'raw',
      infoPlist,
    ])
    if (bundleId.trim() !== EXPECTED_MAC_BUNDLE_ID) {
      throw new Error('更新包 Bundle Identifier 校验不匹配')
    }

    await verifyMacBundle(stagedApp)
  } catch (err) {
    await removePathNoAsar(stagingDir).catch(() => undefined)
    throw err
  }

  const scriptPath = join(updatesDir, 'apply-update.sh')
  const scriptContent = [
    '#!/bin/sh',
    'set -u',
    'PID="$1"',
    'APP_BUNDLE="$2"',
    'STAGED_APP="$3"',
    'STAGING_DIR="$4"',
    'ZIP_PATH="$5"',
    'UPDATES_DIR="$(dirname "$0")"',
    'LOG_FILE="$UPDATES_DIR/apply-update.log"',
    'BACKUP="$APP_BUNDLE/.Contents.bak.$$"',
    '',
    'log() {',
    '  printf "[%s] %s\\n" "$(date "+%Y-%m-%d %H:%M:%S")" "$1" >> "$LOG_FILE" 2>/dev/null || true',
    '}',
    '',
    'fail_and_recover() {',
    '  log "ERROR: $1"',
    '  if [ ! -d "$APP_BUNDLE/Contents" ] && [ -d "$BACKUP" ]; then',
    '    mv "$BACKUP" "$APP_BUNDLE/Contents" 2>/dev/null || true',
    '    log "Restored backup Contents directory."',
    '  fi',
    '  if [ -e "$ZIP_PATH" ]; then',
    '    /usr/bin/open -R "$ZIP_PATH" 2>/dev/null || true',
    '  fi',
    '  /usr/bin/open -n "$APP_BUNDLE" 2>/dev/null || true',
    '  exit 1',
    '}',
    '',
    'i=0',
    'while kill -0 "$PID" 2>/dev/null; do',
    '  i=$((i + 1))',
    '  if [ "$i" -ge 150 ]; then',
    '    fail_and_recover "Timed out waiting for PID $PID to exit"',
    '  fi',
    '  sleep 0.2',
    'done',
    '',
    'rm -rf "$BACKUP" 2>/dev/null || true',
    'if ! mv "$APP_BUNDLE/Contents" "$BACKUP" 2>>"$LOG_FILE"; then',
    '  fail_and_recover "Failed to move existing Contents to backup"',
    'fi',
    'if mv "$STAGED_APP/Contents" "$APP_BUNDLE/Contents" 2>>"$LOG_FILE" || /usr/bin/ditto "$STAGED_APP/Contents" "$APP_BUNDLE/Contents" 2>>"$LOG_FILE"; then',
    '  /usr/bin/xattr -dr com.apple.quarantine "$APP_BUNDLE" 2>/dev/null || true',
    '  rm -rf "$BACKUP" "$STAGING_DIR" "$ZIP_PATH" 2>/dev/null || true',
    '  touch "$APP_BUNDLE" 2>/dev/null || true',
    '  log "Update applied successfully."',
    '  /usr/bin/open -n "$APP_BUNDLE" 2>/dev/null || true',
    '  rm -f "$0" 2>/dev/null || true',
    'else',
    '  rm -rf "$APP_BUNDLE/Contents" 2>/dev/null || true',
    '  fail_and_recover "Failed to move or ditto staged Contents into app bundle"',
    'fi',
    '',
  ].join('\n')

  await writeFile(scriptPath, scriptContent, 'utf8')
  await chmod(scriptPath, 0o700)

  const child = spawn(
    '/bin/sh',
    [scriptPath, String(process.pid), appBundle, stagedApp, stagingDir, zipPath],
    {
      detached: true,
      stdio: 'ignore',
    },
  )
  child.unref()

  setTimeout(requestQuit, 250)
  return {
    ok: true,
    mode: 'silent-relaunch',
    message: '正在原位替换更新并自动重启，程序坞与桌面固定将保持不变…',
  }
}

export async function installDownloadedUpdate(options: {
  filePath: string
  expectedSha512: string
  updatesDir: string
  isPackaged: boolean
  execPath?: string
  platform?: NodeJS.Platform
  requestQuit: () => void
  verifyMacBundle?: (bundlePath: string) => Promise<void>
  verifyMacArtifact?: (artifactPath: string) => Promise<void>
  verifyWinAuthenticode?: (exePath: string) => Promise<void>
  confirmUnsignedWindowsInstall?: (filePath: string) => Promise<UnsignedWindowsInstallAction>
  spawnInstaller?: typeof spawn
}): Promise<UpdateInstallResult> {
  const resolvedUpdatesDir = resolve(options.updatesDir)
  const resolvedFile = resolve(options.filePath)
  if (!resolvedFile.startsWith(resolvedUpdatesDir + sep)) {
    throw new Error('更新包路径不在受信任的更新目录内')
  }

  const fileStat = await stat(resolvedFile)
  if (!fileStat.isFile() || fileStat.size <= 0) {
    throw new Error('已下载的更新包不存在或已损坏')
  }

  const expectedSha512 = normalizeSha512Hex(options.expectedSha512)
  if (!expectedSha512) {
    throw new Error('缺少安装包 SHA-512 校验摘要，已拒绝安装')
  }
  const actualSha512 = await computeFileSha512(resolvedFile)
  if (!isSha512Equal(expectedSha512, actualSha512)) {
    throw new Error('安装包安装前 SHA-512 校验未通过，文件可能已被篡改')
  }

  const platform = options.platform ?? process.platform
  const lower = resolvedFile.toLowerCase()
  const verifyMac = options.verifyMacBundle ?? verifyMacBundleSignature
  const verifyMacArtifact = options.verifyMacArtifact ?? verifyMacArtifactTeamId
  const verifyWin = options.verifyWinAuthenticode ?? verifyWindowsAuthenticode
  const spawnFn = options.spawnInstaller ?? spawn

  if (platform === 'win32') {
    if (lower.endsWith('.exe')) {
      try {
        await verifyWin(resolvedFile)
      } catch (err) {
        if (err instanceof WindowsUnsignedInstallerError) {
          if (!options.confirmUnsignedWindowsInstall) {
            return {
              ok: false,
              mode: 'cancelled',
              message: 'Windows 安装包未签名，已默认取消安装',
            }
          }
          const action = await options.confirmUnsignedWindowsInstall(resolvedFile)
          if (action === 'reveal') {
            shell.showItemInFolder(resolvedFile)
            return {
              ok: true,
              mode: 'revealed',
              message: '已在文件夹中定位更新包，可随时双击安装',
            }
          }
          if (action !== 'silent') {
            return {
              ok: false,
              mode: 'cancelled',
              message: '已取消本次更新安装',
            }
          }
          // Fall through to spawn NSIS installer after explicit user confirmation
        } else {
          throw err
        }
      }
      const child = spawnFn(resolvedFile, ['/S', '--updated', '--force-run'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      if (typeof child.on === 'function') {
        child.on('error', () => {
          shell.showItemInFolder(resolvedFile)
        })
      }
      child.unref()
      setTimeout(options.requestQuit, 150)
      return {
        ok: true,
        mode: 'silent-relaunch',
        message: '正在后台静默升级并自动重启，桌面与任务栏固定将保持不变…',
      }
    }

    shell.showItemInFolder(resolvedFile)
    return {
      ok: true,
      mode: 'revealed',
      message: '已在文件夹中定位更新包',
    }
  }

  if (platform === 'darwin') {
    const appBundle = resolveMacAppBundlePath(options.execPath ?? process.execPath)
    if (isMacBundleWritableAndEligible(appBundle, resolvedFile, options.isPackaged)) {
      return applyMacZipInPlace(
        resolvedFile,
        resolvedUpdatesDir,
        appBundle,
        options.requestQuit,
        verifyMac,
      )
    }

    if (lower.endsWith('.dmg')) {
      await verifyMacArtifact(resolvedFile)
      const openErr = await shell.openPath(resolvedFile)
      if (openErr) {
        throw new Error(`无法打开安装包：${openErr}`)
      }
      return {
        ok: true,
        mode: 'opened-installer',
        message: '已校验签名并打开安装包，请将 Mulspace 拖入“应用程序”文件夹完成更新',
      }
    }

    if (lower.endsWith('.zip')) {
      await verifyMacZipBundle(resolvedFile, resolvedUpdatesDir, verifyMac)
    } else {
      await verifyMacArtifact(resolvedFile)
    }
    shell.showItemInFolder(resolvedFile)
    return {
      ok: true,
      mode: 'revealed',
      message: '已校验 Team ID 并定位更新包，请手动替换应用程序文件夹中的 Mulspace.app',
    }
  }

  shell.showItemInFolder(resolvedFile)
  return {
    ok: true,
    mode: 'revealed',
    message: '已在文件夹中定位更新包',
  }
}
