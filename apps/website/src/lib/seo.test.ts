import { describe, expect, it } from 'vitest'
import { GUIDES, SITE_URL, normalizeRoutePath } from '../data/guides'
import { ALL_PRERENDER_ROUTES, getRouteSeoMeta, serializeJsonLd } from './seo'

describe('website GEO & SEO metadata', () => {
  it('normalizes trailing slashes and query strings cleanly', () => {
    expect(normalizeRoutePath('/')).toBe('/')
    expect(normalizeRoutePath('/guides/')).toBe('/guides')
    expect(normalizeRoutePath('/guides/multi-account-same-site/?ref=ai#top')).toBe(
      '/guides/multi-account-same-site',
    )
    expect(normalizeRoutePath('guides')).toBe('/guides')
  })

  it('generates SoftwareApplication, WebSite, and FAQPage schemas for homepage', () => {
    const seo = getRouteSeoMeta('/', '1.0.11')
    expect(seo.canonicalUrl).toBe(`${SITE_URL}/`)
    const types = seo.jsonLd.map((entry) => entry['@type'])
    expect(types).toContain('SoftwareApplication')
    expect(types).toContain('WebSite')
    expect(types).toContain('FAQPage')

    const software = seo.jsonLd.find((entry) => entry['@type'] === 'SoftwareApplication')
    expect(software?.softwareVersion).toBe('1.0.11')
    expect(software?.isAccessibleForFree).toBe(true)
  })

  it('generates Article, FAQPage, and BreadcrumbList schemas for every guide route', () => {
    expect(ALL_PRERENDER_ROUTES).toContain('/')
    expect(ALL_PRERENDER_ROUTES).toContain('/guides')
    expect(ALL_PRERENDER_ROUTES.length).toBe(2 + GUIDES.length)

    for (const guide of GUIDES) {
      const seo = getRouteSeoMeta(guide.path, '1.0.11')
      expect(seo.canonicalUrl).toBe(`${SITE_URL}${guide.path}`)
      expect(seo.ogType).toBe('article')
      const types = seo.jsonLd.map((entry) => entry['@type'])
      expect(types).toContain('Article')
      expect(types).toContain('FAQPage')
      expect(types).toContain('BreadcrumbList')
    }
  })

  it('escapes angle brackets when serializing JSON-LD', () => {
    const serialized = serializeJsonLd({ name: '</script><script>alert(1)</script>' })
    expect(serialized).not.toContain('</script>')
    expect(serialized).toContain('\\u003c/script>')
  })
})
