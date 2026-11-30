import type { UpdateInstallResult } from '@wb/contracts'
import { shell } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, chmod, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const EXPECTED_MAC_BUNDLE_ID = 'com.eastandweast.mulspace'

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

async function isSignedBundle(bundlePath: string): Promise<boolean> {
  try {
    await execFileAsync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundlePath])
    return true
  } catch {
    return false
  }
}

async function applyMacZipInPlace(
  zipPath: string,
  updatesDir: string,
  appBundle: string,
  requestQuit: () => void,
): Promise<UpdateInstallResult> {
  try {
    await access(appBundle, constants.W_OK)
    await access(join(appBundle, 'Contents'), constants.W_OK)
  } catch {
    shell.showItemInFolder(zipPath)
    return {
      ok: true,
      mode: 'revealed',
      message: '当前应用目录没有写入权限，已定位更新包，请手动替换应用程序文件夹中的 Mulspace.app',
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

    const currentSigned = await isSignedBundle(appBundle)
    if (currentSigned) {
      const stagedSigned = await isSignedBundle(stagedApp)
      if (!stagedSigned) {
        throw new Error('更新包代码签名校验未通过，已中止替换')
      }
    }
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }

  const scriptPath = join(updatesDir, 'apply-update.sh')
  const scriptContent = [
    '#!/bin/sh',
    'set -eu',
    'PID="$1"',
    'APP_BUNDLE="$2"',
    'STAGED_APP="$3"',
    'STAGING_DIR="$4"',
    'ZIP_PATH="$5"',
    '',
    'i=0',
    'while kill -0 "$PID" 2>/dev/null; do',
    '  i=$((i + 1))',
    '  if [ "$i" -ge 150 ]; then',
    '    exit 1',
    '  fi',
    '  sleep 0.2',
    'done',
    '',
    '/usr/bin/xattr -dr com.apple.quarantine "$STAGED_APP" 2>/dev/null || true',
    '',
    'BACKUP="$APP_BUNDLE/.Contents.bak.$$"',
    'rm -rf "$BACKUP"',
    'mv "$APP_BUNDLE/Contents" "$BACKUP"',
    'if mv "$STAGED_APP/Contents" "$APP_BUNDLE/Contents" 2>/dev/null || /usr/bin/ditto "$STAGED_APP/Contents" "$APP_BUNDLE/Contents"; then',
    '  rm -rf "$BACKUP" "$STAGING_DIR" "$ZIP_PATH"',
    '  touch "$APP_BUNDLE" 2>/dev/null || true',
    '  /usr/bin/open -n "$APP_BUNDLE"',
    'else',
    '  rm -rf "$APP_BUNDLE/Contents" 2>/dev/null || true',
    '  mv "$BACKUP" "$APP_BUNDLE/Contents" 2>/dev/null || true',
    '  exit 1',
    'fi',
    'rm -f "$0"',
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
  updatesDir: string
  isPackaged: boolean
  execPath?: string
  platform?: NodeJS.Platform
  requestQuit: () => void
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

  const platform = options.platform ?? process.platform
  const lower = resolvedFile.toLowerCase()

  if (platform === 'win32') {
    if (lower.endsWith('.exe')) {
      const child = spawn(resolvedFile, ['/S', '--updated', '--force-run'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      child.unref()
      setTimeout(options.requestQuit, 250)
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
      return applyMacZipInPlace(resolvedFile, resolvedUpdatesDir, appBundle, options.requestQuit)
    }

    if (lower.endsWith('.dmg')) {
      const openErr = await shell.openPath(resolvedFile)
      if (openErr) {
        throw new Error(`无法打开安装包：${openErr}`)
      }
      return {
        ok: true,
        mode: 'opened-installer',
        message: '已打开安装包，请将 Mulspace 拖入“应用程序”文件夹完成更新',
      }
    }

    shell.showItemInFolder(resolvedFile)
    return {
      ok: true,
      mode: 'revealed',
      message: '已定位更新包，请手动替换应用程序文件夹中的 Mulspace.app',
    }
  }

  shell.showItemInFolder(resolvedFile)
  return {
    ok: true,
    mode: 'revealed',
    message: '已在文件夹中定位更新包',
  }
}
