const path = require('node:path')
const { flipFuses, FuseV1Options, FuseVersion } = require('@electron/fuses')

/**
 * Configures production Electron fuses inside electron-builder's afterPack hook
 * before macOS/Windows code signing runs.
 * @param {import('electron-builder').AfterPackContext} context
 */
exports.default = async function applyElectronFuses(context) {
  const { appOutDir, electronPlatformName, packager } = context
  const appInfo = packager.appInfo
  const productFilename = appInfo.productFilename

  let electronBinaryPath
  if (electronPlatformName === 'darwin') {
    electronBinaryPath = path.join(appOutDir, `${productFilename}.app`)
  } else if (electronPlatformName === 'win32') {
    electronBinaryPath = path.join(appOutDir, `${productFilename}.exe`)
  } else {
    const executableName = packager.executableName || productFilename.toLowerCase()
    electronBinaryPath = path.join(appOutDir, executableName)
  }

  await flipFuses(electronBinaryPath, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: electronPlatformName === 'darwin',
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  })
}
