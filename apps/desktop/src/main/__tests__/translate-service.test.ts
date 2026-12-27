import { beforeEach, describe, expect, it } from 'vitest'
import {
  EXTRACT_PAGE_TEXTS_SCRIPT,
  RESTORE_PAGE_TRANSLATIONS_SCRIPT,
  resetTranslateProviderHealth,
  translateSingleText,
  translateTexts,
} from '../translate-service.js'

describe('translate-service', () => {
  beforeEach(() => {
    resetTranslateProviderHealth()
  })

  it('uses translate.google.com first and falls back through bing, youdao, clients5, googleapis, and MyMemory', async () => {
    const primaryRes = await translateSingleText('Hello world', 'zh-CN', async (url) => {
      expect(url).toContain('translate.google.com')
      return {
        ok: true,
        status: 200,
        json: async () => [[['你好世界', 'Hello world']]],
      }
    })
    expect(primaryRes).toBe('你好世界')

    const seenHosts: string[] = []
    const fallbackRes = await translateSingleText('Good morning', 'zh-CN', async (url) => {
      seenHosts.push(new URL(url).hostname)
      if (!url.includes('api.mymemory.translated.net')) {
        throw new Error('network error')
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ responseData: { translatedText: '早上好' } }),
      }
    })
    expect(seenHosts).toEqual([
      'translate.google.com',
      'cn.bing.com',
      'www.bing.com',
      'm.youdao.com',
      'clients5.google.com',
      'translate.googleapis.com',
      'api.mymemory.translated.net',
    ])
    expect(fallbackRes).toBe('早上好')
  })

  it('falls back to Bing on Google HTTP 429, caches token, and skips all Google endpoints while rate-limited', async () => {
    let bingPageFetches = 0
    const firstHosts: string[] = []
    const bingRes1 = await translateSingleText('Are there any fees?', 'zh-CN', async (url, init) => {
      const host = new URL(url).hostname
      firstHosts.push(host)
      if (host === 'translate.google.com') {
        return { ok: false, status: 429, json: async () => ({}) }
      }
      if (url === 'https://cn.bing.com/translator') {
        bingPageFetches++
        expect(init?.headers).toBeDefined()
        return {
          ok: true,
          status: 200,
          url: 'https://cn.bing.com/translator',
          json: async () => ({}),
          text: async () =>
            '<div data-iid="translator.5023"></div><script>var a={IG:"ABC123"};params_AbusePreventionHelper = [1234567,"tok_xyz",3600000];</script>',
        }
      }
      if (url.includes('cn.bing.com/ttranslatev3')) {
        expect(String(init?.body ?? '')).toContain('token=tok_xyz')
        return {
          ok: true,
          status: 200,
          json: async () => [{ translations: [{ text: '有任何费用吗？', to: 'zh-Hans' }] }],
        }
      }
      throw new Error(`unexpected url: ${url}`)
    })
    expect(bingRes1).toBe('有任何费用吗？')
    expect(bingPageFetches).toBe(1)
    expect(firstHosts).toEqual([
      'translate.google.com',
      'cn.bing.com',
      'cn.bing.com',
    ])

    // Second call skips google/clients5/googleapis (429 cooldown) and reuses cached Bing token
    const secondHosts: string[] = []
    const bingRes2 = await translateSingleText('Good morning', 'zh-CN', async (url) => {
      secondHosts.push(new URL(url).hostname)
      return {
        ok: true,
        status: 200,
        json: async () => [{ translations: [{ text: '早上好', to: 'zh-Hans' }] }],
      }
    })
    expect(bingRes2).toBe('早上好')
    expect(bingPageFetches).toBe(1)
    expect(secondHosts).toEqual(['cn.bing.com'])
  })

  it('refreshes Bing token once on HTTP 401 and falls back to Youdao with HTML entity decoding', async () => {
    let bingPageFetches = 0
    let bingPostCount = 0
    const refreshed = await translateSingleText('Hello', 'zh-CN', async (url, init) => {
      if (url.includes('translate.google.com')) {
        return { ok: false, status: 429, json: async () => ({}) }
      }
      if (url === 'https://cn.bing.com/translator') {
        bingPageFetches++
        return {
          ok: true,
          status: 200,
          url: 'https://cn.bing.com/translator',
          json: async () => ({}),
          text: async () =>
            `data-iid="translator.5023" IG:"IG${bingPageFetches}" params_AbusePreventionHelper = [1,"tok_${bingPageFetches}",3600000]`,
        }
      }
      if (url.includes('ttranslatev3')) {
        bingPostCount++
        if (bingPostCount === 1) {
          return { ok: false, status: 401, json: async () => ({}) }
        }
        expect(String(init?.body ?? '')).toContain('token=tok_2')
        return {
          ok: true,
          status: 200,
          json: async () => [{ translations: [{ text: '你好', to: 'zh-Hans' }] }],
        }
      }
      throw new Error(`unexpected url: ${url}`)
    })
    expect(refreshed).toBe('你好')
    expect(bingPageFetches).toBe(2)
    expect(bingPostCount).toBe(2)

    resetTranslateProviderHealth()
    const youdaoRes = await translateTexts(['Hello & <world>', 'Good morning'], 'zh-CN', async (url) => {
      if (url.includes('translate.google.com')) {
        return { ok: false, status: 429, json: async () => ({}) }
      }
      if (url.includes('bing.com')) {
        return { ok: false, status: 503, json: async () => ({}) }
      }
      expect(url).toBe('https://m.youdao.com/translate')
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () =>
          '<ul id="translateResult"><li>你好 &amp; &lt;世界&gt;\n[[WB_SEG_9482]]\n早上好</li></ul>',
      }
    })
    expect(youdaoRes).toEqual(['你好 & <world>'.replace('world', '世界'), '早上好'])
  })

  it('parses clients5 array formats and deprioritizes recently failed providers', async () => {
    const firstHosts: string[] = []
    const nestedRes = await translateSingleText('Hello', 'zh-CN', async (url) => {
      const host = new URL(url).hostname
      firstHosts.push(host)
      if (host === 'translate.google.com') {
        throw new Error('ERR_CONNECTION_TIMED_OUT')
      }
      if (host === 'cn.bing.com' || host === 'www.bing.com' || host === 'm.youdao.com') {
        return { ok: true, status: 200, json: async () => ({}) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => [['你好', 'en']],
      }
    })
    expect(firstHosts).toEqual([
      'translate.google.com',
      'cn.bing.com',
      'm.youdao.com',
      'clients5.google.com',
    ])
    expect(nestedRes).toBe('你好')

    const secondHosts: string[] = []
    const flatRes = await translateSingleText('World', 'zh-CN', async (url) => {
      secondHosts.push(new URL(url).hostname)
      return {
        ok: true,
        status: 200,
        json: async () => ['世界'],
      }
    })
    // google, bing, and youdao are on cooldown so clients5 is tried first
    expect(secondHosts).toEqual(['clients5.google.com'])
    expect(flatRes).toBe('世界')
  })

  it('batches and deduplicates page text arrays while preserving blank entries', async () => {
    let requestCount = 0
    const outputs = await translateTexts(
      ['Hello', '   ', 'World', 'Hello'],
      'zh-CN',
      async (url) => {
        requestCount++
        expect(url).toContain('translate.google.com')
        return {
          ok: true,
          status: 200,
          json: async () => [[['你好\n[[WB_SEG_9482]]\n世界']]],
        }
      },
    )

    expect(requestCount).toBe(1)
    expect(outputs).toEqual(['你好', '   ', '世界', '你好'])
  })

  it('rejects HTTP 200 MyMemory error strings, includes diagnostics, and handles fullwidth batch brackets', async () => {
    await expect(
      translateSingleText('Hello team', 'zh-CN', async (url) => {
        if (!url.includes('api.mymemory.translated.net')) {
          if (url.includes('translate.googleapis.com')) {
            return {
              ok: false,
              status: 502,
              json: async () => ({}),
            }
          }
          throw new Error('net::ERR_CONNECTION_RESET')
        }
        expect(url).not.toContain('autodetect')
        return {
          ok: true,
          status: 200,
          json: async () => ({
            responseStatus: 403,
            responseData: {
              translatedText: "'AUTODETECT' IS AN INVALID SOURCE LANGUAGE",
            },
          }),
        }
      }),
    ).rejects.toThrow(
      '翻译服务连接失败，请检查网络或当前工作区代理配置（google: ERR_CONNECTION_RESET；bing: ERR_CONNECTION_RESET；youdao: ERR_CONNECTION_RESET；clients5: ERR_CONNECTION_RESET；googleapis: HTTP 502；mymemory: invalid）',
    )

    resetTranslateProviderHealth()
    let calls = 0
    const batchOut = await translateTexts(['First line', 'Second line'], 'zh-CN', async () => {
      calls++
      return {
        ok: true,
        status: 200,
        json: async () => [[['第一行 【【 WB_SEG_9482 】】 第二行']]],
      }
    })
    expect(calls).toBe(1)
    expect(batchOut).toEqual(['第一行', '第二行'])
  })

  it('isolates provider cooldown state by workspace scopeKey', async () => {
    const wsAHosts: string[] = []
    const wsARes = await translateSingleText(
      'Hello',
      'zh-CN',
      async (url) => {
        const host = new URL(url).hostname
        wsAHosts.push(host)
        if (host === 'translate.google.com') {
          return { ok: false, status: 429, json: async () => ({}) }
        }
        if (url === 'https://cn.bing.com/translator') {
          return {
            ok: true,
            status: 200,
            url: 'https://cn.bing.com/translator',
            json: async () => ({}),
            text: async () =>
              'data-iid="translator.5023" IG:"IG1" params_AbusePreventionHelper = [1,"tok_a",3600000]',
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => [{ translations: [{ text: '你好', to: 'zh-Hans' }] }],
        }
      },
      'ws_a',
    )
    expect(wsARes).toBe('你好')
    expect(wsAHosts[0]).toBe('translate.google.com')

    // ws_b should still try translate.google.com first despite ws_a being rate-limited
    const wsBHosts: string[] = []
    const wsBRes = await translateSingleText(
      'World',
      'zh-CN',
      async (url) => {
        wsBHosts.push(new URL(url).hostname)
        return {
          ok: true,
          status: 200,
          json: async () => [[['世界']]],
        }
      },
      'ws_b',
    )
    expect(wsBRes).toBe('世界')
    expect(wsBHosts).toEqual(['translate.google.com'])
  })

  it('deduplicates concurrent Bing session fetches within the same scope', async () => {
    let bingHtmlFetches = 0
    const mockFetch = async (url: string) => {
      if (url.includes('translate.google.com')) {
        return { ok: false, status: 429, json: async () => ({}) }
      }
      if (url === 'https://cn.bing.com/translator') {
        bingHtmlFetches++
        await new Promise((r) => setTimeout(r, 20))
        return {
          ok: true,
          status: 200,
          url: 'https://cn.bing.com/translator',
          json: async () => ({}),
          text: async () =>
            'data-iid="translator.5023" IG:"IGC" params_AbusePreventionHelper = [1,"tok_conc",3600000]',
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => [{ translations: [{ text: '译文', to: 'zh-Hans' }] }],
      }
    }
    const [r1, r2] = await Promise.all([
      translateSingleText('One', 'zh-CN', mockFetch, 'ws_conc'),
      translateSingleText('Two', 'zh-CN', mockFetch, 'ws_conc'),
    ])
    expect(r1).toBe('译文')
    expect(r2).toBe('译文')
    expect(bingHtmlFetches).toBe(1)
  })

  it('skips MyMemory when text exceeds 480 chars or source matches target language', async () => {
    let myMemoryCalled = false
    await expect(
      translateSingleText('a'.repeat(500), 'zh-CN', async (url) => {
        if (url.includes('api.mymemory.translated.net')) myMemoryCalled = true
        return { ok: false, status: 503, json: async () => ({}) }
      }),
    ).rejects.toThrow('翻译服务连接失败')
    expect(myMemoryCalled).toBe(false)

    resetTranslateProviderHealth()
    await expect(
      translateSingleText('Hello world', 'en', async (url) => {
        if (url.includes('api.mymemory.translated.net')) myMemoryCalled = true
        return { ok: false, status: 503, json: async () => ({}) }
      }),
    ).rejects.toThrow('翻译服务连接失败')
    expect(myMemoryCalled).toBe(false)
  })

  it('extracts page texts using ancestor exclusion and WeakMap and clears caches on restore', () => {
    expect(EXTRACT_PAGE_TEXTS_SCRIPT).toContain('script, style, noscript, code, pre')
    expect(EXTRACT_PAGE_TEXTS_SCRIPT).toContain('option, kbd, samp')
    expect(EXTRACT_PAGE_TEXTS_SCRIPT).toContain('WeakMap')
    expect(EXTRACT_PAGE_TEXTS_SCRIPT).toContain('__mulspaceTranslateAllNodes')
    expect(RESTORE_PAGE_TRANSLATIONS_SCRIPT).toContain('__mulspaceTranslateAllNodes')
    expect(RESTORE_PAGE_TRANSLATIONS_SCRIPT).toContain('window.__mulspaceTranslateAllNodes = new Set()')
    expect(RESTORE_PAGE_TRANSLATIONS_SCRIPT).toContain('window.__mulspaceTranslateNodes = []')
    expect(RESTORE_PAGE_TRANSLATIONS_SCRIPT).toContain('window.__mulspaceTranslateOrig = []')
    expect(RESTORE_PAGE_TRANSLATIONS_SCRIPT).toContain('window.__mulspaceTranslateOrigMap = new WeakMap()')
  })
})
