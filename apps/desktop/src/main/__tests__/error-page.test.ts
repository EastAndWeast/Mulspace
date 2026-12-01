import { describe, expect, it } from 'vitest'
import { buildLoadErrorHtml } from '../error-page.js'

describe('error-page', () => {
  it('renders an actionable fail-closed proxy blocked page with escaped fields and no HTTP downgrade', () => {
    const html = buildLoadErrorHtml({
      url: 'https://example.com/"><img src=x onerror=alert(1)>',
      errorCode: -20,
      errorDescription: 'ERR_PROXY_FAIL_CLOSED',
      workspaceName: '测试<工作区>',
      proxyMode: 'managed-node',
      proxyBlockedReason: '未找到 <mihomo> 内核',
      openProxySettingsUrl: 'http://mulspace.internal/open-proxy-settings?token=tok123',
    })

    expect(html).toContain('已阻断网络访问（工作区代理未就绪）')
    expect(html).toContain('wb-open-proxy-settings')
    expect(html).toContain('open-proxy-settings?token=tok123')
    expect(html).toContain('测试&lt;工作区&gt;')
    expect(html).toContain('未找到 &lt;mihomo&gt; 内核')
    expect(html).not.toContain('<img src=x onerror=alert(1)>')
    expect(html).not.toContain('改用 HTTP 访问')
  })

  it('renders cert error interstitial without HTTP downgrade button and scoped per-tab', () => {
    const html = buildLoadErrorHtml({
      url: 'https://selfsigned.example.com/',
      errorCode: -202,
      errorDescription: 'ERR_CERT_AUTHORITY_INVALID',
      workspaceName: '测试空间',
      proxyMode: 'system',
      proceedUnsafeUrl: 'http://mulspace.internal/proceed-unsafe?token=tok',
      hostname: 'selfsigned.example.com',
    })
    expect(html).toContain('wb-proceed-unsafe')
    expect(html).toContain('仅本次导航')
    expect(html).not.toContain('改用 HTTP')
  })
})
