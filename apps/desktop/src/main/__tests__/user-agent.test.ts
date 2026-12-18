import { describe, expect, it } from 'vitest'
import {
  applyClientHintHeaders,
  applyRequestUserAgentAndClientHints,
  buildCleanChromeUserAgent,
  isGoogleSignInCompatUrl,
  parseAuthPopupOptions,
  precomputeClientHints,
  resolveEffectiveUserAgentForUrl,
  resolveWindowOpenDecision,
} from '../user-agent.js'

describe('buildCleanChromeUserAgent', () => {
  it('strips Electron, package, and Mulspace app tokens and reduces Chrome build numbers', () => {
    const raw =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Mulspace/1.0.2 Chrome/134.0.6998.179 Electron/35.2.0 Safari/537.36 @wb/desktop/1.0.2'
    expect(buildCleanChromeUserAgent(raw, 'Mulspace')).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    )
  })

  it('strips custom appName token when app.getName() differs', () => {
    const raw =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 MyCustomBrowser/2.1.0 Chrome/134.0.6998.179 Electron/35.2.0 Safari/537.36'
    expect(buildCleanChromeUserAgent(raw, 'MyCustomBrowser')).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36',
    )
  })
})

describe('applyClientHintHeaders', () => {
  it('aligns Sec-CH-UA, full-version-list, and platform for Chrome and Edge UAs', () => {
    const winChromeUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
    const updatedChrome = applyClientHintHeaders(
      {
        'Sec-CH-UA': '"Chromium";v="134", "Not:A-Brand";v="24"',
        'Sec-CH-UA-Full-Version-List': '"Chromium";v="134.0.6998.179", "Not:A-Brand";v="24.0.0.0"',
        'Sec-CH-UA-Platform': '"macOS"',
        Accept: 'text/html',
      },
      winChromeUa,
    )
    expect(updatedChrome['Sec-CH-UA']).toBe(
      '"Chromium";v="134", "Google Chrome";v="134", "Not:A-Brand";v="24"',
    )
    expect(updatedChrome['Sec-CH-UA-Full-Version-List']).toBe(
      '"Chromium";v="134.0.0.0", "Google Chrome";v="134.0.0.0", "Not:A-Brand";v="24.0.0.0"',
    )
    expect(updatedChrome['Sec-CH-UA-Platform']).toBe('"Windows"')
    expect(updatedChrome.Accept).toBe('text/html')

    const edgeWinUa = `${winChromeUa} Edg/134.0.0.0`
    const updatedEdge = applyClientHintHeaders(
      {
        'sec-ch-ua': '"Chromium";v="134"',
        'sec-ch-ua-platform': '"Linux"',
      },
      edgeWinUa,
    )
    expect(updatedEdge['sec-ch-ua']).toBe(
      '"Chromium";v="134", "Microsoft Edge";v="134", "Not:A-Brand";v="24"',
    )
    expect(updatedEdge['sec-ch-ua-platform']).toBe('"Windows"')
  })

  it('strips all Sec-CH-UA headers when effective UA is Firefox', () => {
    const ffUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0'
    const updated = applyClientHintHeaders(
      {
        'Sec-CH-UA': '"Chromium";v="134"',
        'Sec-CH-UA-Mobile': '?0',
        'sec-ch-ua-platform': '"macOS"',
        Referer: 'https://accounts.google.com/',
      },
      ffUa,
    )
    expect(updated).toEqual({ Referer: 'https://accounts.google.com/' })
  })
})

describe('parseAuthPopupOptions', () => {
  it('allows only strict HTTPS OAuth allowlist popups and forces all other window.open links into tabs', () => {
    expect(
      parseAuthPopupOptions(
        'https://accounts.google.com/o/oauth2/v2/auth',
        'new-window',
        'width=500,height=650',
      ),
    ).toEqual({ isPopup: true, width: 500, height: 650 })

    expect(
      parseAuthPopupOptions('https://github.com/login/oauth/authorize', 'new-window', ''),
    ).toEqual({ isPopup: true, width: 520, height: 680 })

    // Strict allowlist: non-OAuth URLs, http://, about:blank, and arbitrary sized popups open as tabs
    expect(parseAuthPopupOptions('about:blank', 'new-window', 'popup=yes,width=600,height=700')).toEqual({
      isPopup: false,
      width: 520,
      height: 680,
    })

    expect(parseAuthPopupOptions('http://accounts.google.com/v3/signin', 'new-window', 'width=500,height=600')).toEqual({
      isPopup: false,
      width: 520,
      height: 680,
    })

    expect(parseAuthPopupOptions('https://evil.example/sub/path/signin', 'new-window', 'width=500,height=600')).toEqual({
      isPopup: false,
      width: 520,
      height: 680,
    })

    expect(parseAuthPopupOptions('https://example.com/article', 'foreground-tab', 'width=500,height=400')).toEqual({
      isPopup: false,
      width: 520,
      height: 680,
    })

    expect(parseAuthPopupOptions('javascript:alert(1)', 'new-window', 'width=500,height=600')).toEqual({
      isPopup: false,
      width: 520,
      height: 680,
    })
  })
})

describe('resolveWindowOpenDecision', () => {
  it('opens Douyin Laike modal/sized popups, async about:blank, blob previews, POST forms, and named targets in managed popups', () => {
    expect(
      resolveWindowOpenDecision({
        url: 'https://life.douyin.com/p/contract-preview',
        disposition: 'new-window',
        features: 'width=900,height=700',
      }),
    ).toEqual({
      action: 'popup',
      url: 'https://life.douyin.com/p/contract-preview',
      width: 900,
      height: 700,
      isOAuth: false,
    })

    expect(
      resolveWindowOpenDecision({
        url: '',
        disposition: 'foreground-tab',
        features: '',
      }),
    ).toEqual({
      action: 'popup',
      url: 'about:blank',
      width: 960,
      height: 720,
      isOAuth: false,
    })

    expect(
      resolveWindowOpenDecision({
        url: 'about:blank',
        disposition: 'foreground-tab',
        features: '',
      }),
    ).toEqual({
      action: 'popup',
      url: 'about:blank',
      width: 960,
      height: 720,
      isOAuth: false,
    })

    expect(
      resolveWindowOpenDecision({
        url: 'blob:https://life.douyin.com/1234',
        disposition: 'foreground-tab',
        features: '',
      }),
    ).toEqual({
      action: 'popup',
      url: 'blob:https://life.douyin.com/1234',
      width: 1040,
      height: 760,
      isOAuth: false,
    })

    expect(
      resolveWindowOpenDecision({
        url: 'https://life.douyin.com/export',
        disposition: 'foreground-tab',
        hasPostBody: true,
      }),
    ).toEqual({
      action: 'popup',
      url: 'https://life.douyin.com/export',
      width: 1040,
      height: 760,
      isOAuth: false,
    })

    expect(
      resolveWindowOpenDecision({
        url: 'https://life.douyin.com/im',
        disposition: 'foreground-tab',
        frameName: 'douyin_im',
      }),
    ).toEqual({
      action: 'popup',
      url: 'https://life.douyin.com/im',
      width: 960,
      height: 720,
      isOAuth: false,
    })
  })

  it('opens standard links in tabs and denies dangerous schemes', () => {
    expect(
      resolveWindowOpenDecision({
        url: 'https://life.douyin.com/detail',
        disposition: 'foreground-tab',
        features: '',
        frameName: '_blank',
      }),
    ).toEqual({
      action: 'tab',
      url: 'https://life.douyin.com/detail',
      activate: true,
    })

    expect(
      resolveWindowOpenDecision({
        url: 'https://life.douyin.com/detail',
        disposition: 'background-tab',
        features: '',
      }),
    ).toEqual({
      action: 'tab',
      url: 'https://life.douyin.com/detail',
      activate: false,
    })

    expect(resolveWindowOpenDecision({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' })
    expect(resolveWindowOpenDecision({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' })
    expect(resolveWindowOpenDecision({ url: 'data:text/html,<script>1</script>' })).toEqual({
      action: 'deny',
    })
    expect(resolveWindowOpenDecision({ url: 'blob:file:///etc/passwd' })).toEqual({
      action: 'deny',
    })
    expect(resolveWindowOpenDecision({ url: 'blob:null/1234' })).toEqual({
      action: 'deny',
    })
    expect(resolveWindowOpenDecision({ url: 'intent://scan/#Intent;scheme=zxing;end' })).toEqual({
      action: 'deny',
    })
    expect(resolveWindowOpenDecision({ url: 'ms-msdt:/id PCWDiagnostic' })).toEqual({
      action: 'deny',
    })
    expect(resolveWindowOpenDecision({ url: 'smb://fileserver/share' })).toEqual({
      action: 'deny',
    })
    expect(resolveWindowOpenDecision({ url: 'weixin://dl/chat' })).toEqual({
      action: 'external',
      url: 'weixin://dl/chat',
    })
    expect(resolveWindowOpenDecision({ url: 'mailto:support@example.com' })).toEqual({
      action: 'external',
      url: 'mailto:support@example.com',
    })
  })
})

describe('Google Sign-In UA compatibility helpers', () => {
  const winChromeUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36'
  const macChromeUa =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36'
  const linuxChromeUa =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36'

  it('matches only HTTPS Google Sign-In hosts', () => {
    expect(isGoogleSignInCompatUrl('https://accounts.google.com/v3/signin/identifier')).toBe(true)
    expect(isGoogleSignInCompatUrl('https://accounts.youtube.com/accounts/SetSID')).toBe(true)
    expect(isGoogleSignInCompatUrl('https://gds.google.com/web/chip')).toBe(true)
    expect(isGoogleSignInCompatUrl('https://consent.google.com/m')).toBe(true)
    expect(isGoogleSignInCompatUrl('http://accounts.google.com/v3/signin/identifier')).toBe(false)
    expect(isGoogleSignInCompatUrl('https://www.google.com/search?q=mulspace')).toBe(false)
    expect(isGoogleSignInCompatUrl('https://accounts.google.com.evil.example/')).toBe(false)
  })

  it('switches to platform-matched Firefox UA on Google Sign-In and restores Chrome UA elsewhere', () => {
    expect(
      resolveEffectiveUserAgentForUrl(winChromeUa, 'https://accounts.google.com/v3/signin/identifier'),
    ).toContain('Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0')
    expect(
      resolveEffectiveUserAgentForUrl(macChromeUa, 'https://accounts.google.com/o/oauth2/v2/auth'),
    ).toContain('Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0')
    expect(
      resolveEffectiveUserAgentForUrl(linuxChromeUa, 'https://accounts.google.com/'),
    ).toContain('X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0')
    expect(resolveEffectiveUserAgentForUrl(winChromeUa, 'https://www.google.com/')).toBe(winChromeUa)
  })

  it('overrides User-Agent and strips Sec-CH-UA headers on Google Sign-In requests/subresources', () => {
    const hints = precomputeClientHints(winChromeUa)

    const onGoogle = applyRequestUserAgentAndClientHints(
      {
        'user-agent': winChromeUa,
        'Sec-CH-UA': '"Chromium";v="146"',
        'Sec-CH-UA-Platform': '"Windows"',
        'Sec-CH-UA-Mobile': '?0',
        Accept: 'text/html',
      },
      winChromeUa,
      hints,
      { requestUrl: 'https://accounts.google.com/v3/signin/_/lookup' },
    )
    expect(onGoogle['user-agent']).toContain('Firefox/136.0')
    expect(onGoogle['Sec-CH-UA']).toBeUndefined()
    expect(onGoogle['Sec-CH-UA-Platform']).toBeUndefined()
    expect(onGoogle['Sec-CH-UA-Mobile']).toBeUndefined()
    expect(onGoogle.Accept).toBe('text/html')

    const onNormal = applyRequestUserAgentAndClientHints(
      {
        'User-Agent': winChromeUa,
        'Sec-CH-UA': '"Chromium";v="146", "Not:A-Brand";v="24"',
        'Sec-CH-UA-Platform': '"Linux"',
      },
      winChromeUa,
      hints,
      { requestUrl: 'https://www.google.com/search?q=test' },
    )
    expect(onNormal['User-Agent']).toBe(winChromeUa)
    expect(onNormal['Sec-CH-UA']).toBe(
      '"Chromium";v="146", "Google Chrome";v="146", "Not:A-Brand";v="24"',
    )
    expect(onNormal['Sec-CH-UA-Platform']).toBe('"Windows"')

    // Redirecting mainFrame from accounts.google.com to meet.google.com must restore Chrome UA immediately
    const onRedirectMain = applyRequestUserAgentAndClientHints(
      {
        'User-Agent': winChromeUa,
        'Sec-CH-UA': '"Chromium";v="146"',
        'Sec-CH-UA-Platform': '"Windows"',
      },
      winChromeUa,
      hints,
      {
        requestUrl: 'https://meet.google.com/landing',
        webContentsUrl: 'https://accounts.google.com/v3/signin/challenge',
        referrer: 'https://accounts.google.com/',
        resourceType: 'mainFrame',
      },
    )
    expect(onRedirectMain['User-Agent']).toBe(winChromeUa)
    expect(onRedirectMain['Sec-CH-UA']).toContain('Google Chrome')

    // Subresources (e.g. gstatic/BotGuard) loaded inside accounts.google.com keep Firefox UA
    const onGoogleSub = applyRequestUserAgentAndClientHints(
      {
        'User-Agent': winChromeUa,
        'Sec-CH-UA': '"Chromium";v="146"',
      },
      winChromeUa,
      hints,
      {
        requestUrl: 'https://www.gstatic.com/bg/script.js',
        webContentsUrl: 'https://accounts.google.com/v3/signin/identifier',
        resourceType: 'script',
      },
    )
    expect(onGoogleSub['User-Agent']).toContain('Firefox/136.0')
    expect(onGoogleSub['Sec-CH-UA']).toBeUndefined()

    // In-flight 302 redirect from accounts.google.com carrying Firefox UA must restore Chrome UA
    const onRedirectRestoreUa = applyRequestUserAgentAndClientHints(
      {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0',
        'Sec-CH-UA': '"Chromium";v="146"',
      },
      winChromeUa,
      hints,
      {
        requestUrl: 'https://meet.google.com/new',
        referrer: 'https://accounts.google.com/',
        resourceType: 'mainFrame',
      },
    )
    expect(onRedirectRestoreUa['User-Agent']).toBe(winChromeUa)
    expect(onRedirectRestoreUa['Sec-CH-UA']).toContain('Google Chrome')
  })
})
