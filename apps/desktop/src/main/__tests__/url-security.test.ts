import { describe, expect, it } from 'vitest'
import { NEW_TAB_URL } from '@wb/contracts'
import {
  isSafeExtensionRelativePath,
  isSafeExternalReleaseUrl,
  isSafeWebNavigationUrl,
} from '../url-security.js'

describe('url-security', () => {
  it('allows only safe web schemes and blocks file/javascript/data/chrome-extension', () => {
    expect(isSafeWebNavigationUrl('https://example.com/login')).toBe(true)
    expect(isSafeWebNavigationUrl('http://localhost:3000/app')).toBe(true)
    expect(isSafeWebNavigationUrl(NEW_TAB_URL)).toBe(true)

    expect(isSafeWebNavigationUrl('about:blank')).toBe(false)
    expect(isSafeWebNavigationUrl('about:blank', { allowAboutBlank: true })).toBe(true)
    expect(isSafeWebNavigationUrl('view-source:https://example.com', { allowViewSource: true })).toBe(
      true,
    )

    expect(isSafeWebNavigationUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeWebNavigationUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeWebNavigationUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafeWebNavigationUrl('chrome-extension://abcdef/popup.html')).toBe(false)
    expect(isSafeWebNavigationUrl('view-source:file:///etc/passwd', { allowViewSource: true })).toBe(
      false,
    )
  })

  it('restricts external release downloads to GitHub HTTPS origins', () => {
    expect(
      isSafeExternalReleaseUrl('https://github.com/EastAndWeast/Mulspace/releases/tag/v1.0.3'),
    ).toBe(true)
    expect(
      isSafeExternalReleaseUrl('https://objects.githubusercontent.com/github-production-release-asset/1.dmg'),
    ).toBe(true)

    expect(isSafeExternalReleaseUrl('http://github.com/EastAndWeast/Mulspace')).toBe(false)
    expect(isSafeExternalReleaseUrl('https://evil.example.com/payload.dmg')).toBe(false)
    expect(isSafeExternalReleaseUrl('file:///Applications/Evil.app')).toBe(false)
  })

  it('validates extension popup relative paths against traversal and schemes', () => {
    expect(isSafeExtensionRelativePath('popup.html')).toBe(true)
    expect(isSafeExtensionRelativePath('/ui/popup.html')).toBe(true)

    expect(isSafeExtensionRelativePath('../secret.html')).toBe(false)
    expect(isSafeExtensionRelativePath('dir/../secret.html')).toBe(false)
    expect(isSafeExtensionRelativePath('https://evil.com/popup.html')).toBe(false)
    expect(isSafeExtensionRelativePath('popup\0.html')).toBe(false)
    expect(isSafeExtensionRelativePath('..\\evil.html')).toBe(false)
  })
})
