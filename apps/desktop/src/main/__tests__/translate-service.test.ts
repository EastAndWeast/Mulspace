import { beforeEach, describe, expect, it } from 'vitest'
import {
  resetTranslateProviderHealth,
  translateSingleText,
  translateTexts,
} from '../translate-service.js'

describe('translate-service', () => {
  beforeEach(() => {
    resetTranslateProviderHealth()
  })

  it('uses translate.google.com first and falls back through clients5, googleapis, and MyMemory', async () => {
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
      'clients5.google.com',
      'translate.googleapis.com',
      'api.mymemory.translated.net',
    ])
    expect(fallbackRes).toBe('早上好')
  })

  it('parses clients5 array formats and deprioritizes recently failed providers', async () => {
    const firstHosts: string[] = []
    const nestedRes = await translateSingleText('Hello', 'zh-CN', async (url) => {
      const host = new URL(url).hostname
      firstHosts.push(host)
      if (host === 'translate.google.com') {
        throw new Error('ERR_CONNECTION_TIMED_OUT')
      }
      return {
        ok: true,
        status: 200,
        json: async () => [['你好', 'en']],
      }
    })
    expect(firstHosts).toEqual(['translate.google.com', 'clients5.google.com'])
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
    // translate.google.com is on cooldown so clients5 is tried first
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
      '翻译服务连接失败，请检查网络或当前工作区代理配置（google: ERR_CONNECTION_RESET；clients5: ERR_CONNECTION_RESET；googleapis: HTTP 502；mymemory: invalid）',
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
})
