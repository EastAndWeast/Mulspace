# Code Signing Policy / 代码签名政策

## Current Signing Status

- **macOS Releases (`.dmg`, `.zip`)**: Official macOS release artifacts are signed in GitHub Actions with an Apple Developer ID certificate (`TeamIdentifier: WU36744G2A`) and notarized with Apple. The in-app updater verifies SHA-512 checksums (`SHA512SUMS.txt`), `codesign` Team ID, Gatekeeper assessment, and Apple notarization tickets before applying updates.
- **Windows Releases (`.exe`, `.zip`, `.appx`)**: Official Windows builds in [.github/workflows/release.yml](./.github/workflows/release.yml) are **currently unsigned** (`CSC_IDENTITY_AUTO_DISCOVERY: false`). SignPath.io / Authenticode signing is not yet integrated into the GitHub Actions workflow because SignPath account onboarding and signing secrets have not yet been provisioned. Until Windows signing is enabled, the in-app silent updater will refuse automatic `.exe` execution on Windows if a valid Authenticode signature is absent.

## Scope of Policy

- Repository: `https://github.com/EastAndWeast/Mulspace`
- License: `GNU General Public License v3.0` (`GPL-3.0-only`, see [LICENSE](./LICENSE))

## Planned Windows Signing Process (SignPath.io)

1. Once SignPath.io onboarding and repository secrets are configured, all official Windows release binaries will be built in **GitHub Actions** ([.github/workflows/release.yml](./.github/workflows/release.yml)) and submitted directly for signing via SignPath's managed Hardware Security Module (HSM).
2. Local developer builds are never signed with release certificates.

## Team Roles

- **Committers & Reviewers**: `EastAndWeast` (repository maintainer)
- **Signing Approvers**: `EastAndWeast` (repository maintainer)

## Privacy Policy

Please see [PRIVACY.md](./PRIVACY.md).

## Key Security & Incident Response

Release signing private keys and notarization credentials are stored strictly in CI secrets / HSM infrastructure and are never stored in source control. If a vulnerability, compromised build, or suspicious release binary is discovered, please report it immediately via [GitHub Issues](https://github.com/EastAndWeast/Mulspace/issues) or GitHub Security Advisories so the affected release can be revoked and replaced.

---

## 中文说明

- **macOS 发布包（`.dmg`、`.zip`）**：由 GitHub Actions 自动使用 Apple Developer ID 证书（`TeamIdentifier: WU36744G2A`）进行签名并完成 Apple 公证；应用内自动更新器会在安装前校验 `SHA512SUMS.txt`、开发者 Team ID 与公证票据。
- **Windows 发布包（`.exe`、`.zip`、`.appx`）**：当前 `.github/workflows/release.yml` 中的 Windows 构建**尚未启用代码签名**（`CSC_IDENTITY_AUTO_DISCOVERY: false`），尚待完成 **SignPath.io** 账号与 Secrets 配置后再接入工作流；在正式启用签名之前，应用内静默更新器会在执行 `.exe` 前校验 Authenticode 签名并拒绝无有效签名的静默安装。
