import { LINKS } from '../data/content'
import { GUIDES, HOMEPAGE_FAQS, SITE_URL, getGuideBySlug, normalizeRoutePath } from '../data/guides'

export interface RouteSeoMeta {
  path: string
  canonicalUrl: string
  title: string
  description: string
  ogType: 'website' | 'article'
  ogImage: string
  jsonLd: Record<string, unknown>[]
}

export const ALL_PRERENDER_ROUTES: string[] = ['/', '/guides', ...GUIDES.map((g) => g.path)]

export function getRouteSeoMeta(pathname: string, appVersion = '1.0.11'): RouteSeoMeta {
  const normalized = normalizeRoutePath(pathname)
  const ogImage = `${SITE_URL}/og-preview.png`

  if (normalized === '/') {
    return {
      path: '/',
      canonicalUrl: `${SITE_URL}/`,
      title: 'Mulspace — 多账号工作区 AI 浏览器（多账号隔离 · 外贸翻译 · 跨国会议同传）',
      description:
        'Mulspace 是开源免费的多账号 AI 浏览器（支持 macOS 与 Windows）：每个空间独立保存登录状态，同一网站可同时登录多个账号，内置 WhatsApp / Telegram / Slack 聊天双向翻译、Google Meet 双语字幕同传与独立代理，数据保存在本地。',
      ogType: 'website',
      ogImage,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'SoftwareApplication',
          '@id': `${SITE_URL}/#software`,
          name: 'Mulspace',
          applicationCategory: 'BrowserApplication',
          operatingSystem: 'macOS, Windows',
          url: `${SITE_URL}/`,
          downloadUrl: LINKS.releases,
          codeRepository: LINKS.repo,
          license: LINKS.license,
          softwareVersion: appVersion,
          isAccessibleForFree: true,
          inLanguage: 'zh-CN',
          image: ogImage,
          description:
            '多账号工作区 AI 浏览器：每个空间独立保存登录状态，同一网站可同时登录多个账号，支持按空间独立代理、空间隔离 AI 助手与本地优先存储。',
          offers: {
            '@type': 'Offer',
            price: '0',
            priceCurrency: 'USD',
          },
          featureList: [
            '无限多账号工作区隔离，同一网站可同时登录多个账号',
            'WhatsApp / Telegram / Slack 网页版 IM 聊天双向翻译（收消息译中文，发消息中译英/日/韩）',
            'Google Meet 会议同传助手（Beta）：置顶中英双语字幕、中文转英文提词与免驱动 AI 英文替你说',
            '网页整页双语对照与划词翻译',
            '每个空间独立设置网络代理，不改动电脑系统全局代理',
            '代理不可用时自动阻断该空间联网，避免回落直连',
            '按空间隔离的 AI 助手、技能与工具授权',
            '本地优先存储，不收集遥测、使用统计或崩溃上报',
            '支持安装 Chrome 扩展与自带书签速记起始页',
          ],
        },
        {
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          '@id': `${SITE_URL}/#website`,
          url: `${SITE_URL}/`,
          name: 'Mulspace',
          inLanguage: 'zh-CN',
        },
        {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          mainEntity: HOMEPAGE_FAQS.map((item) => ({
            '@type': 'Question',
            name: item.question,
            acceptedAnswer: {
              '@type': 'Answer',
              text: item.answer,
            },
          })),
        },
      ],
    }
  }

  if (normalized.startsWith('/guides/')) {
    const slug = normalized.slice('/guides/'.length)
    const guide = getGuideBySlug(slug)
    if (guide) {
      const canonicalUrl = `${SITE_URL}${guide.path}`
      return {
        path: guide.path,
        canonicalUrl,
        title: `${guide.title} | Mulspace 使用指南`,
        description: guide.description,
        ogType: 'article',
        ogImage,
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'Article',
            headline: guide.title,
            description: guide.description,
            datePublished: guide.updatedAt,
            dateModified: guide.updatedAt,
            inLanguage: 'zh-CN',
            mainEntityOfPage: {
              '@type': 'WebPage',
              '@id': canonicalUrl,
            },
            image: ogImage,
            author: {
              '@type': 'Organization',
              name: 'Mulspace',
              url: `${SITE_URL}/`,
            },
            publisher: {
              '@type': 'Organization',
              name: 'Mulspace',
              url: `${SITE_URL}/`,
            },
          },
          {
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: guide.faqs.map((item) => ({
              '@type': 'Question',
              name: item.question,
              acceptedAnswer: {
                '@type': 'Answer',
                text: item.answer,
              },
            })),
          },
          {
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: '首页', item: `${SITE_URL}/` },
              { '@type': 'ListItem', position: 2, name: '使用指南', item: `${SITE_URL}/guides` },
              { '@type': 'ListItem', position: 3, name: guide.shortTitle, item: canonicalUrl },
            ],
          },
        ],
      }
    }
  }

  // /guides hub (and fallback for unknown /guides/<slug>)
  return {
    path: '/guides',
    canonicalUrl: `${SITE_URL}/guides`,
    title: '使用指南与常见问题 | Mulspace',
    description:
      '围绕多账号登录、避免串号、按空间设置代理与空间隔离 AI 助手的通俗说明，全部基于 Mulspace 已实现的真实功能。',
    ogType: 'website',
    ogImage,
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: 'Mulspace 使用指南与常见问题',
        description:
          '围绕多账号登录、避免串号、按空间设置代理与空间隔离 AI 助手的通俗说明。',
        url: `${SITE_URL}/guides`,
        inLanguage: 'zh-CN',
        hasPart: GUIDES.map((guide) => ({
          '@type': 'Article',
          headline: guide.title,
          url: `${SITE_URL}${guide.path}`,
          description: guide.description,
        })),
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '首页', item: `${SITE_URL}/` },
          { '@type': 'ListItem', position: 2, name: '使用指南', item: `${SITE_URL}/guides` },
        ],
      },
    ],
  }
}

export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}
