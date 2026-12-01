import { describe, expect, it } from 'vitest'
import {
  applyClientHintHeaders,
  buildCleanChromeUserAgent,
  parseAuthPopupOptions,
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
