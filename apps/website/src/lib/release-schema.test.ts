import { describe, expect, it } from 'vitest'
import {
  buildManifestFromGitHubRelease,
  GITHUB_RELEASES_URL,
  isSafeReleaseFilename,
} from './release-schema'

describe('release-schema', () => {
  it('maps real Mulspace GitHub release assets to macOS and Windows entries', () => {
    const manifest = buildManifestFromGitHubRelease({
      tag_name: 'v1.0.10',
      published_at: '2026-12-01T10:00:00Z',
      html_url: 'https://github.com/EastAndWeast/Mulspace/releases/tag/v1.0.10',
      assets: [
        {
          name: 'Mulspace-1.0.10-mac-arm64.dmg',
          browser_download_url:
            'https://github.com/EastAndWeast/Mulspace/releases/download/v1.0.10/Mulspace-1.0.10-mac-arm64.dmg',
          size: 120_000_000,
        },
        {
          name: 'Mulspace-1.0.10-mac-arm64.zip',
          browser_download_url:
            'https://github.com/EastAndWeast/Mulspace/releases/download/v1.0.10/Mulspace-1.0.10-mac-arm64.zip',
          size: 118_000_000,
        },
        {
          name: 'Mulspace-1.0.10-mac-x64.dmg',
          browser_download_url:
            'https://github.com/EastAndWeast/Mulspace/releases/download/v1.0.10/Mulspace-1.0.10-mac-x64.dmg',
          size: 125_000_000,
        },
        {
          name: 'Mulspace-1.0.10-win-x64.exe',
          browser_download_url:
            'https://github.com/EastAndWeast/Mulspace/releases/download/v1.0.10/Mulspace-1.0.10-win-x64.exe',
          size: 98_000_000,
        },
        {
          name: 'SHA512SUMS.txt',
          browser_download_url:
            'https://github.com/EastAndWeast/Mulspace/releases/download/v1.0.10/SHA512SUMS.txt',
          size: 512,
        },
      ],
    })

    expect(manifest.version).toBe('1.0.10')
    expect(manifest.source).toBe('github')
    expect(manifest.platforms['mac-arm64']?.filename).toBe('Mulspace-1.0.10-mac-arm64.dmg')
    expect(manifest.platforms['mac-x64']?.filename).toBe('Mulspace-1.0.10-mac-x64.dmg')
    expect(manifest.platforms['win-x64']?.filename).toBe('Mulspace-1.0.10-win-x64.exe')
    expect(manifest.checksumsUrl).toContain('SHA512SUMS.txt')
  })

  it('returns fallback manifest for empty or invalid payloads', () => {
    const manifest = buildManifestFromGitHubRelease(null)
    expect(manifest.source).toBe('fallback')
    expect(manifest.releaseUrl).toBe(GITHUB_RELEASES_URL)
    expect(manifest.platforms).toEqual({})
  })

  it('validates release filenames safely', () => {
    expect(isSafeReleaseFilename('Mulspace-1.0.10-mac-arm64.dmg')).toBe(true)
    expect(isSafeReleaseFilename('Mulspace-1.0.10-win-x64.exe')).toBe(true)
    expect(isSafeReleaseFilename('SHA512SUMS.txt')).toBe(true)

    expect(isSafeReleaseFilename('../secret.dmg')).toBe(false)
    expect(isSafeReleaseFilename('nested/Mulspace.dmg')).toBe(false)
    expect(isSafeReleaseFilename('evil.sh')).toBe(false)
    expect(isSafeReleaseFilename('')).toBe(false)
  })
})
