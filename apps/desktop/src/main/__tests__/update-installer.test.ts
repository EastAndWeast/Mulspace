import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  shell: {
    openPath: vi.fn(async () => ''),
    showItemInFolder: vi.fn(),
  },
}))

import {
  EXPECTED_MAC_TEAM_ID,
  installDownloadedUpdate,
  parseCodesignTeamId,
  verifyMacArtifactTeamId,
  verifyMacBundleSignature,
  verifyWindowsAuthenticode,
  WindowsUnsignedInstallerError,
  type ExecFileLike,
} from '../update-installer.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('update-installer integrity and signing verification', () => {
  it('parses codesign TeamIdentifier and rejects wrong/unnotarized macOS bundles', async () => {
    expect(parseCodesignTeamId('Authority=Developer ID\nTeamIdentifier=WU36744G2A\n')).toBe(
      EXPECTED_MAC_TEAM_ID,
    )
    expect(parseCodesignTeamId('TeamIdentifier=not set\n')).toBeNull()

    const passingExec: ExecFileLike = async (file, args) => {
      if (file === '/usr/bin/codesign' && args[0] === '--verify') {
        return { stdout: '', stderr: '' }
      }
      if (file === '/usr/bin/codesign' && args[0] === '-dvv') {
        return {
          stdout: '',
          stderr: 'Authority=Developer ID Application: EastAndWeast\nTeamIdentifier=WU36744G2A\n',
        }
      }
      if (file === '/usr/sbin/spctl') {
        return {
          stdout: '/tmp/Mulspace.app: accepted\nsource=Notarized Developer ID\n',
          stderr: '',
        }
      }
      if (file === '/usr/bin/xcrun' && args[0] === 'stapler') {
        return { stdout: 'The validate action worked!\n', stderr: '' }
      }
      throw new Error(`Unexpected command: ${file}`)
    }

    await expect(verifyMacBundleSignature('/tmp/Mulspace.app', passingExec)).resolves.toBeUndefined()

    const wrongTeamExec: ExecFileLike = async (file, args) => {
      if (file === '/usr/bin/codesign' && args[0] === '-dvv') {
        return { stdout: '', stderr: 'TeamIdentifier=EVIL999999\n' }
      }
      return passingExec(file, args)
    }
    await expect(verifyMacBundleSignature('/tmp/Mulspace.app', wrongTeamExec)).rejects.toThrow(
      'TeamIdentifier',
    )

    const unnotarizedExec: ExecFileLike = async (file, args) => {
      if (file === '/usr/sbin/spctl') {
        return { stdout: '/tmp/Mulspace.app: accepted\nsource=Developer ID\n', stderr: '' }
      }
      return passingExec(file, args)
    }
    await expect(verifyMacBundleSignature('/tmp/Mulspace.app', unnotarizedExec)).rejects.toThrow(
      'Notarized Developer ID',
    )

    const badStaplerExec: ExecFileLike = async (file, args) => {
      if (file === '/usr/bin/xcrun') {
        throw new Error('Ticket missing')
      }
      return passingExec(file, args)
    }
    await expect(verifyMacBundleSignature('/tmp/Mulspace.app', badStaplerExec)).resolves.toBeUndefined()

    await expect(verifyMacArtifactTeamId('/tmp/Mulspace.dmg', passingExec)).resolves.toBeUndefined()
    await expect(verifyMacArtifactTeamId('/tmp/Mulspace.dmg', wrongTeamExec)).rejects.toThrow(
      'TeamIdentifier',
    )
  })

  it('verifies Windows Authenticode status and trusted signer subject', async () => {
    const validExec: ExecFileLike = async () => ({
      stdout: 'Valid\nCN=SignPath Foundation, O=SignPath Foundation, L=Lewes, S=Delaware, C=US\n',
      stderr: '',
    })
    await expect(
      verifyWindowsAuthenticode('C:\\updates\\Mulspace.exe', { execFn: validExec }),
    ).resolves.toBeUndefined()

    const unsignedExec: ExecFileLike = async () => ({
      stdout: 'NotSigned\n',
      stderr: '',
    })
    await expect(
      verifyWindowsAuthenticode('C:\\updates\\Mulspace.exe', { execFn: unsignedExec }),
    ).rejects.toThrow(WindowsUnsignedInstallerError)

    const corruptedExec: ExecFileLike = async () => ({
      stdout: 'HashMismatch\n',
      stderr: '',
    })
    const corruptedErr = await verifyWindowsAuthenticode('C:\\updates\\Mulspace.exe', {
      execFn: corruptedExec,
    }).catch((e) => e)
    expect(corruptedErr).toBeInstanceOf(Error)
    expect(corruptedErr).not.toBeInstanceOf(WindowsUnsignedInstallerError)
    expect(String(corruptedErr)).toContain('Authenticode')

    const untrustedSignerExec: ExecFileLike = async () => ({
      stdout: 'Valid\nCN=Untrusted Random Signer\n',
      stderr: '',
    })
    const untrustedErr = await verifyWindowsAuthenticode('C:\\updates\\Mulspace.exe', {
      execFn: untrustedSignerExec,
    }).catch((e) => e)
    expect(untrustedErr).toBeInstanceOf(Error)
    expect(untrustedErr).not.toBeInstanceOf(WindowsUnsignedInstallerError)
    expect(String(untrustedErr)).toContain('签名者')
  })

  it('refuses installation when SHA-512 is missing/mismatched or Windows installer is unsigned', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-installer-test-'))
    tempDirs.push(dir)

    const exePath = join(dir, 'Mulspace-1.0.9-win-x64.exe')
    const payload = Buffer.from('MZ-fake-installer-payload')
    await writeFile(exePath, payload)
    const realHash = createHash('sha512').update(payload).digest('hex')
    const wrongHash = createHash('sha512').update('other-payload').digest('hex')

    await expect(
      installDownloadedUpdate({
        filePath: exePath,
        expectedSha512: '',
        updatesDir: dir,
        isPackaged: true,
        platform: 'win32',
        requestQuit: () => undefined,
      }),
    ).rejects.toThrow('SHA-512')

    await expect(
      installDownloadedUpdate({
        filePath: exePath,
        expectedSha512: wrongHash,
        updatesDir: dir,
        isPackaged: true,
        platform: 'win32',
        requestQuit: () => undefined,
      }),
    ).rejects.toThrow('SHA-512')

    const { shell } = await import('electron')
    vi.mocked(shell.showItemInFolder).mockClear()
    const defaultCancelRes = await installDownloadedUpdate({
      filePath: exePath,
      expectedSha512: realHash,
      updatesDir: dir,
      isPackaged: true,
      platform: 'win32',
      requestQuit: () => undefined,
      verifyWinAuthenticode: async () => {
        throw new WindowsUnsignedInstallerError()
      },
    })
    expect(defaultCancelRes).toMatchObject({ ok: false, mode: 'cancelled' })
    expect(shell.showItemInFolder).not.toHaveBeenCalled()

    await expect(
      installDownloadedUpdate({
        filePath: exePath,
        expectedSha512: realHash,
        updatesDir: dir,
        isPackaged: true,
        platform: 'win32',
        requestQuit: () => undefined,
        verifyWinAuthenticode: async () => {
          throw new Error('Windows 安装包未包含有效 Authenticode 签名 (HashMismatch)')
        },
      }),
    ).rejects.toThrow('Authenticode')
  })

  it('supports user-confirmed silent install for SHA-512-verified unsigned Windows installers, blocks tampered ones, and checks macOS .dmg Team ID', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-installer-confirm-test-'))
    tempDirs.push(dir)

    const exePath = join(dir, 'Mulspace-1.0.18-win-x64.exe')
    const payload = Buffer.from('MZ-valid-sha512-unsigned-payload')
    await writeFile(exePath, payload)
    const realHash = createHash('sha512').update(payload).digest('hex')

    const { shell } = await import('electron')
    vi.mocked(shell.showItemInFolder).mockClear()
    vi.mocked(shell.openPath).mockClear()

    // 1. User cancels unsigned Windows installer -> cancels and never spawns
    const spawnUnsignedSpy = vi.fn() as unknown as NonNullable<
      Parameters<typeof installDownloadedUpdate>[0]['spawnInstaller']
    >
    const unsignedCancelRes = await installDownloadedUpdate({
      filePath: exePath,
      expectedSha512: realHash,
      updatesDir: dir,
      isPackaged: true,
      platform: 'win32',
      requestQuit: () => undefined,
      verifyWinAuthenticode: async () => {
        throw new WindowsUnsignedInstallerError()
      },
      confirmUnsignedWindowsInstall: async () => 'cancel',
      spawnInstaller: spawnUnsignedSpy,
    })
    expect(unsignedCancelRes).toMatchObject({ ok: false, mode: 'cancelled' })
    expect(spawnUnsignedSpy).not.toHaveBeenCalled()

    // 2. User confirms 'reveal' on unsigned Windows installer -> reveals only, never spawns
    const revealRes = await installDownloadedUpdate({
      filePath: exePath,
      expectedSha512: realHash,
      updatesDir: dir,
      isPackaged: true,
      platform: 'win32',
      requestQuit: () => undefined,
      verifyWinAuthenticode: async () => {
        throw new WindowsUnsignedInstallerError()
      },
      confirmUnsignedWindowsInstall: async () => 'reveal',
      spawnInstaller: spawnUnsignedSpy,
    })
    expect(revealRes).toMatchObject({ ok: true, mode: 'revealed' })
    expect(shell.showItemInFolder).toHaveBeenCalledWith(exePath)
    expect(spawnUnsignedSpy).not.toHaveBeenCalled()

    // 3. SHA-512 verified unsigned Windows installer with explicit user confirmation ('silent') spawns NSIS silent updater
    const unrefUnsignedSpy = vi.fn()
    const onUnsignedSpy = vi.fn()
    const spawnConfirmedSpy = vi.fn(() => ({
      unref: unrefUnsignedSpy,
      on: onUnsignedSpy,
    })) as unknown as NonNullable<
      Parameters<typeof installDownloadedUpdate>[0]['spawnInstaller']
    >
    const quitUnsignedSpy = vi.fn()
    const confirmedRes = await installDownloadedUpdate({
      filePath: exePath,
      expectedSha512: realHash,
      updatesDir: dir,
      isPackaged: true,
      platform: 'win32',
      requestQuit: quitUnsignedSpy,
      verifyWinAuthenticode: async () => {
        throw new WindowsUnsignedInstallerError()
      },
      confirmUnsignedWindowsInstall: async () => 'silent',
      spawnInstaller: spawnConfirmedSpy,
    })
    expect(confirmedRes).toMatchObject({ ok: true, mode: 'silent-relaunch' })
    expect(spawnConfirmedSpy).toHaveBeenCalledWith(
      exePath,
      ['/S', '--updated', '--force-run'],
      expect.objectContaining({ detached: true, stdio: 'ignore', windowsHide: true }),
    )
    expect(onUnsignedSpy).toHaveBeenCalledWith('error', expect.any(Function))
    expect(unrefUnsignedSpy).toHaveBeenCalledOnce()
    await new Promise((r) => setTimeout(r, 200))
    expect(quitUnsignedSpy).toHaveBeenCalledOnce()

    // 4. Valid Authenticode-signed Windows installer spawns silent updater without confirmation prompt
    const unrefSpy = vi.fn()
    const confirmSignedSpy = vi.fn(async () => 'cancel' as const)
    const spawnSignedSpy = vi.fn(() => ({ unref: unrefSpy })) as unknown as NonNullable<
      Parameters<typeof installDownloadedUpdate>[0]['spawnInstaller']
    >
    const quitSpy = vi.fn()
    const signedRes = await installDownloadedUpdate({
      filePath: exePath,
      expectedSha512: realHash,
      updatesDir: dir,
      isPackaged: true,
      platform: 'win32',
      requestQuit: quitSpy,
      verifyWinAuthenticode: async () => undefined,
      confirmUnsignedWindowsInstall: confirmSignedSpy,
      spawnInstaller: spawnSignedSpy,
    })
    expect(signedRes).toMatchObject({ ok: true, mode: 'silent-relaunch' })
    expect(confirmSignedSpy).not.toHaveBeenCalled()
    expect(spawnSignedSpy).toHaveBeenCalledOnce()
    expect(unrefSpy).toHaveBeenCalledOnce()
    await new Promise((r) => setTimeout(r, 200))
    expect(quitSpy).toHaveBeenCalledOnce()

    // 5. macOS .dmg and reveal paths enforce Team ID verification before open/reveal
    const dmgPath = join(dir, 'Mulspace-1.0.18-mac-arm64.dmg')
    const dmgPayload = Buffer.from('DMG-payload')
    await writeFile(dmgPath, dmgPayload)
    const dmgHash = createHash('sha512').update(dmgPayload).digest('hex')

    await expect(
      installDownloadedUpdate({
        filePath: dmgPath,
        expectedSha512: dmgHash,
        updatesDir: dir,
        isPackaged: false,
        platform: 'darwin',
        requestQuit: () => undefined,
        verifyMacArtifact: async () => {
          throw new Error('更新安装包开发者 TeamIdentifier 不匹配')
        },
      }),
    ).rejects.toThrow('TeamIdentifier')
    expect(shell.openPath).not.toHaveBeenCalled()

    const dmgOk = await installDownloadedUpdate({
      filePath: dmgPath,
      expectedSha512: dmgHash,
      updatesDir: dir,
      isPackaged: false,
      platform: 'darwin',
      requestQuit: () => undefined,
      verifyMacArtifact: async () => undefined,
    })
    expect(dmgOk).toMatchObject({ ok: true, mode: 'opened-installer' })
    expect(shell.openPath).toHaveBeenCalledWith(dmgPath)

    // 6. HashMismatch / tampered signature -> never asks confirmation, always rejects
    const confirmSpy = vi.fn(async () => 'silent' as const)
    await expect(
      installDownloadedUpdate({
        filePath: exePath,
        expectedSha512: realHash,
        updatesDir: dir,
        isPackaged: true,
        platform: 'win32',
        requestQuit: () => undefined,
        verifyWinAuthenticode: async () => {
          throw new Error('Windows 安装包未包含有效 Authenticode 签名 (HashMismatch)')
        },
        confirmUnsignedWindowsInstall: confirmSpy,
        spawnInstaller: spawnUnsignedSpy,
      }),
    ).rejects.toThrow('Authenticode')
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(spawnUnsignedSpy).not.toHaveBeenCalled()
  })
})
