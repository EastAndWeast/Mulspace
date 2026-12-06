import { describe, expect, it } from 'vitest'
import { NEW_TAB_URL } from '@wb/contracts'
import {
  formatExternalAppDisplayName,
  isAllowedExternalProtocolUrl,
  isAllowedOmniboxExternalProtocolUrl,
  isSafeExtensionRelativePath,
  isSafeExternalReleaseUrl,
  isSafeWebNavigationUrl,
  normalizeCertHost,
  normalizeNavigationInput,
  parseExternalProtocolUrl,
  sanitizeFaviconUrl,
  sanitizeTabTitle,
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

    expect(isSafeWebNavigationUrl('blob:https://life.douyin.com/uuid-123')).toBe(false)
    expect(
      isSafeWebNavigationUrl('blob:https://life.douyin.com/uuid-123', { allowBlob: true }),
    ).toBe(true)
    expect(
      isSafeWebNavigationUrl('blob:http://127.0.0.1:8080/uuid-123', { allowBlob: true }),
    ).toBe(true)
    expect(
      isSafeWebNavigationUrl('blob:file:///etc/passwd', { allowBlob: true }),
    ).toBe(false)
    expect(
      isSafeWebNavigationUrl('blob:null/uuid-123', { allowBlob: true }),
    ).toBe(false)
    expect(
      isSafeWebNavigationUrl('blob:javascript:alert(1)', { allowBlob: true }),
    ).toBe(false)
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

  it('normalizes localhost:PORT before scheme check and caps tab titles & favicons', () => {
    expect(normalizeNavigationInput('localhost:3000/one.html')).toBe('http://localhost:3000/one.html')
    expect(normalizeNavigationInput('127.0.0.1:8080/health')).toBe('http://127.0.0.1:8080/health')
    expect(() => normalizeNavigationInput('javascript:alert(1)')).toThrow(/禁止直接导航/)

    expect(sanitizeTabTitle('T'.repeat(2000)).length).toBe(512)
    expect(sanitizeFaviconUrl(`data:image/png;base64,${'A'.repeat(40_000)}`)).toBeUndefined()
    expect(sanitizeFaviconUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=')
  })

  it('validates external URL schemes and blocks internal or dangerous OS schemes', () => {
    expect(parseExternalProtocolUrl('  weixin://dl/chat?id=123  ')).toEqual({
      url: 'weixin://dl/chat?id=123',
      protocol: 'weixin:',
      scheme: 'weixin',
    })
    expect(isAllowedExternalProtocolUrl('dingtalk://dingtalkclient/action/openapp')).toBe(true)
    expect(isAllowedExternalProtocolUrl('vscode://file/Users/dev/project')).toBe(true)
    expect(isAllowedExternalProtocolUrl('mailto:user@example.com')).toBe(true)
    expect(isAllowedExternalProtocolUrl('tel:+8613800138000')).toBe(true)
    expect(isAllowedExternalProtocolUrl('magnet:?xt=urn:btih:123456')).toBe(true)

    expect(isAllowedExternalProtocolUrl('intent://scan/#Intent;scheme=zxing;end')).toBe(false)
    expect(isAllowedExternalProtocolUrl('file:///etc/passwd')).toBe(false)
    expect(isAllowedExternalProtocolUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedExternalProtocolUrl('ms-msdt:/id PCWDiagnostic')).toBe(false)
    expect(isAllowedExternalProtocolUrl('smb://fileserver/share')).toBe(false)
    expect(isAllowedExternalProtocolUrl('applescript://com.apple.scripteditor')).toBe(false)
    expect(isAllowedExternalProtocolUrl('c:/Windows/System32/cmd.exe')).toBe(false)
    expect(isAllowedExternalProtocolUrl('weixin://dl/chat\n')).toBe(true)
    expect(isAllowedExternalProtocolUrl('weixin://dl/\u0007bell')).toBe(false)
    expect(isAllowedExternalProtocolUrl('weixin://dl/\u202espoof')).toBe(false)
    expect(isAllowedExternalProtocolUrl(`weixin://open/${'a'.repeat(8200)}`)).toBe(false)
  })

  it('distinguishes omnibox external schemes from search operators and formats app names', () => {
    expect(isAllowedOmniboxExternalProtocolUrl('weixin://dl/chat')).toBe(true)
    expect(isAllowedOmniboxExternalProtocolUrl('vscode://file/tmp/a.ts')).toBe(true)
    expect(isAllowedOmniboxExternalProtocolUrl('mailto:dev@example.com')).toBe(true)
    expect(isAllowedOmniboxExternalProtocolUrl('tel:10086')).toBe(true)
    expect(isAllowedOmniboxExternalProtocolUrl('magnet:?xt=urn:btih:abcdef')).toBe(true)

    expect(isAllowedOmniboxExternalProtocolUrl('site:github.com')).toBe(false)
    expect(isAllowedOmniboxExternalProtocolUrl('TODO:fix')).toBe(false)
    expect(isAllowedOmniboxExternalProtocolUrl('weixin://dl/chat extra')).toBe(false)
    expect(isAllowedOmniboxExternalProtocolUrl('intent://scan/#Intent;scheme=zxing;end')).toBe(false)
    expect(isAllowedOmniboxExternalProtocolUrl('file:///etc/passwd')).toBe(false)

    expect(formatExternalAppDisplayName('WeChat.app', 'weixin')).toBe('WeChat')
    expect(formatExternalAppDisplayName('Visual Studio Code.exe', 'vscode')).toBe('Visual Studio Code')
    expect(formatExternalAppDisplayName('slack.desktop', 'slack')).toBe('slack')
    expect(formatExternalAppDisplayName('', 'weixin')).toBe('weixin://')
    expect(formatExternalAppDisplayName(null, 'dingtalk')).toBe('dingtalk://')
  })

  it('normalizes domain, IPv4, and IPv6 certificate hostnames consistently', () => {
    expect(normalizeCertHost('EXAMPLE.COM')).toBe('example.com')
    expect(normalizeCertHost('127.0.0.1:8443')).toBe('127.0.0.1')
    expect(normalizeCertHost('[::1]')).toBe('::1')
    expect(normalizeCertHost('::1')).toBe('::1')
    expect(normalizeCertHost('[2001:db8::1]:443')).toBe('2001:db8::1')
    expect(normalizeCertHost('https://[::1]:8443/iframe')).toBe('::1')
    expect(normalizeCertHost('https://127.0.0.1:8443/path')).toBe('127.0.0.1')
    expect(normalizeCertHost('https://SELF-SIGNED.BADSSL.COM/')).toBe('self-signed.badssl.com')
    expect(normalizeCertHost('')).toBe('')
    expect(normalizeCertHost('not://valid url')).toBe('')
  })
})
