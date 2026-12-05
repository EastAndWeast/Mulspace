import {
  HOME_CATEGORY_ID,
  type MultabCategory,
  type MultabItem,
  type MultabRolePackId,
  type MultabRolePackInfo,
} from '@wb/contracts'

export interface RolePackSeedItem {
  id?: string
  title: string
  url: string
  iconUrl?: string
  iconBg: string
}

export interface RolePackSeedCategory {
  id: string
  name: string
  icon: string
  items: RolePackSeedItem[]
}

export interface RolePackDefinition {
  id: MultabRolePackId
  name: string
  subtitle: string
  icon: string
  badge: string
  categories: RolePackSeedCategory[]
}

const DEFAULT_HOME_ITEMS: RolePackSeedItem[] = [
  {
    id: 'item_ai_info',
    title: 'AI 资讯',
    url: 'https://www.tianao1128.top/',
    iconUrl: 'https://www.tianao1128.top/favicon.ico',
    iconBg: '#2563EB',
  },
  {
    id: 'item_deepseek',
    title: 'DeepSeek',
    url: 'https://chat.deepseek.com/',
    iconUrl: 'https://cdn.deepseek.com/chat/icon.png',
    iconBg: '#1F5AE0',
  },
  {
    id: 'item_chatgpt',
    title: 'ChatGPT',
    url: 'https://chatgpt.com/',
    iconUrl: 'https://openai.com/favicon.ico',
    iconBg: '#147A6B',
  },
  {
    id: 'item_claude',
    title: 'Claude',
    url: 'https://claude.ai/',
    iconUrl: 'https://claude.ai/favicon.ico',
    iconBg: '#B45D12',
  },
  {
    id: 'item_google',
    title: 'Google',
    url: 'https://www.google.com/',
    iconUrl: 'https://www.google.com/favicon.ico',
    iconBg: '#2563EB',
  },
  {
    id: 'item_github',
    title: 'GitHub',
    url: 'https://github.com/',
    iconUrl: 'https://github.githubassets.com/favicons/favicon.png',
    iconBg: '#1F2937',
  },
  {
    id: 'item_youtube',
    title: 'YouTube',
    url: 'https://www.youtube.com/',
    iconUrl: 'https://www.youtube.com/favicon.ico',
    iconBg: '#DC2626',
  },
  {
    id: 'item_feishu',
    title: '飞书',
    url: 'https://www.feishu.cn/',
    iconUrl: 'https://www.feishu.cn/favicon.ico',
    iconBg: '#147A6B',
  },
  {
    id: 'item_notion',
    title: 'Notion',
    url: 'https://www.notion.so/',
    iconUrl: 'https://www.notion.so/images/favicon.ico',
    iconBg: '#3C6E8F',
  },
]

const GENERAL_PACK_CATEGORIES: RolePackSeedCategory[] = [
  {
    id: 'cat_ai_eff',
    name: 'AI 与效率',
    icon: 'sparkles',
    items: [
      {
        id: 'item_openrouter',
        title: 'OpenRouter',
        url: 'https://openrouter.ai/',
        iconUrl: 'https://openrouter.ai/favicon.ico',
        iconBg: '#4F46E5',
      },
      {
        id: 'item_perplexity',
        title: 'Perplexity',
        url: 'https://www.perplexity.ai/',
        iconUrl: 'https://www.perplexity.ai/favicon.ico',
        iconBg: '#0F766E',
      },
      {
        id: 'item_gemini',
        title: 'Gemini',
        url: 'https://gemini.google.com/',
        iconUrl: 'https://www.gstatic.com/lamda/images/gemini_favicon_f069958c85030456e93de685481c559f160ea06b.png',
        iconBg: '#2563EB',
      },
      {
        id: 'item_kimi',
        title: 'Kimi',
        url: 'https://kimi.moonshot.cn/',
        iconUrl: 'https://kimi.moonshot.cn/favicon.ico',
        iconBg: '#1F2937',
      },
      {
        id: 'item_doubao',
        title: '豆包',
        url: 'https://www.doubao.com/',
        iconUrl: 'https://www.doubao.com/favicon.ico',
        iconBg: '#2563EB',
      },
      {
        id: 'item_notebooklm',
        title: 'NotebookLM',
        url: 'https://notebooklm.google.com/',
        iconUrl: 'https://notebooklm.google.com/favicon.ico',
        iconBg: '#0F766E',
      },
      {
        id: 'item_huggingface',
        title: 'Hugging Face',
        url: 'https://huggingface.co/',
        iconUrl: 'https://huggingface.co/favicon.ico',
        iconBg: '#B45D12',
      },
      {
        id: 'item_v0',
        title: 'v0',
        url: 'https://v0.dev/',
        iconUrl: 'https://v0.dev/favicon.ico',
        iconBg: '#18181B',
      },
    ],
  },
  {
    id: 'cat_global',
    name: '全球经典',
    icon: 'globe',
    items: [
      {
        id: 'item_x',
        title: 'X',
        url: 'https://x.com/',
        iconUrl: 'https://abs.twimg.com/favicons/twitter.3.ico',
        iconBg: '#18181B',
      },
      {
        id: 'item_reddit',
        title: 'Reddit',
        url: 'https://www.reddit.com/',
        iconUrl: 'https://www.reddit.com/favicon.ico',
        iconBg: '#EA580C',
      },
      {
        id: 'item_wikipedia',
        title: 'Wikipedia',
        url: 'https://www.wikipedia.org/',
        iconUrl: 'https://www.wikipedia.org/static/favicon/wikipedia.ico',
        iconBg: '#374151',
      },
      {
        id: 'item_hn',
        title: 'Hacker News',
        url: 'https://news.ycombinator.com/',
        iconUrl: 'https://news.ycombinator.com/favicon.ico',
        iconBg: '#EA580C',
      },
      {
        id: 'item_ph',
        title: 'Product Hunt',
        url: 'https://www.producthunt.com/',
        iconUrl: 'https://www.producthunt.com/favicon.ico',
        iconBg: '#DC2626',
      },
      {
        id: 'item_so',
        title: 'Stack Overflow',
        url: 'https://stackoverflow.com/',
        iconUrl: 'https://cdn.sstatic.net/Sites/stackoverflow/Img/favicon.ico',
        iconBg: '#EA580C',
      },
      {
        id: 'item_mdn',
        title: 'MDN Docs',
        url: 'https://developer.mozilla.org/',
        iconUrl: 'https://developer.mozilla.org/favicon.ico',
        iconBg: '#1F2937',
      },
      {
        id: 'item_deepl',
        title: 'DeepL 翻译',
        url: 'https://www.deepl.com/translator',
        iconUrl: 'https://www.deepl.com/favicon.ico',
        iconBg: '#0F4C81',
      },
    ],
  },
  {
    id: 'cat_daily',
    name: '国内常用',
    icon: 'compass',
    items: [
      {
        id: 'item_baidu',
        title: '百度',
        url: 'https://www.baidu.com/',
        iconUrl: 'https://www.baidu.com/favicon.ico',
        iconBg: '#2563EB',
      },
      {
        id: 'item_bili',
        title: '哔哩哔哩',
        url: 'https://www.bilibili.com/',
        iconUrl: 'https://www.bilibili.com/favicon.ico',
        iconBg: '#BE3B62',
      },
      {
        id: 'item_xhs',
        title: '小红书',
        url: 'https://www.xiaohongshu.com/',
        iconUrl: 'https://www.xiaohongshu.com/favicon.ico',
        iconBg: '#DC2626',
      },
      {
        id: 'item_zhihu',
        title: '知乎',
        url: 'https://www.zhihu.com/',
        iconUrl: 'https://static.zhihu.com/heifetz/favicon.ico',
        iconBg: '#1F5AE0',
      },
      {
        id: 'item_weread',
        title: '微信读书',
        url: 'https://weread.qq.com/',
        iconUrl: 'https://weread.qq.com/favicon.ico',
        iconBg: '#1F5AE0',
      },
      {
        id: 'item_yuque',
        title: '语雀',
        url: 'https://www.yuque.com/',
        iconUrl: 'https://www.yuque.com/favicon.ico',
        iconBg: '#147A6B',
      },
      {
        id: 'item_jike',
        title: '即刻',
        url: 'https://web.okjike.com/',
        iconUrl: 'https://web.okjike.com/favicon.ico',
        iconBg: '#D97706',
      },
      {
        id: 'item_amap',
        title: '高德地图',
        url: 'https://ditu.amap.com/',
        iconUrl: 'https://ditu.amap.com/favicon.ico',
        iconBg: '#1F5AE0',
      },
    ],
  },
]

export const ROLE_PACK_DEFINITIONS: RolePackDefinition[] = [
  {
    id: 'trade',
    name: '外贸跨境',
    subtitle: 'B2B / 独立站 / 社媒获客与物流汇率工具',
    icon: 'globe',
    badge: '外贸',
    categories: [
      {
        id: 'cat_trade_platform',
        name: '外贸选品与平台',
        icon: 'shopping-bag',
        items: [
          { title: 'Alibaba 国际站', url: 'https://www.alibaba.com/', iconBg: '#EA580C' },
          { title: 'Amazon Seller', url: 'https://sellercentral.amazon.com/', iconBg: '#1F2937' },
          { title: 'Shopify', url: 'https://admin.shopify.com/', iconBg: '#147A6B' },
          { title: 'TikTok Shop', url: 'https://seller.tiktokglobalshop.com/', iconBg: '#18181B' },
          { title: 'Made-in-China', url: 'https://www.made-in-china.com/', iconBg: '#DC2626' },
          { title: '1688 采购', url: 'https://www.1688.com/', iconBg: '#EA580C' },
          { title: 'AliExpress', url: 'https://www.aliexpress.com/', iconBg: '#DC2626' },
          { title: 'Etsy', url: 'https://www.etsy.com/', iconBg: '#C2410C' },
        ],
      },
      {
        id: 'cat_trade_tools',
        name: '外贸获客与工具',
        icon: 'briefcase',
        items: [
          { title: 'LinkedIn', url: 'https://www.linkedin.com/', iconBg: '#1D4ED8' },
          { title: 'Google Trends', url: 'https://trends.google.com/', iconBg: '#2563EB' },
          { title: 'Similarweb', url: 'https://www.similarweb.com/', iconBg: '#1E40AF' },
          { title: 'DeepL 翻译', url: 'https://www.deepl.com/translator', iconBg: '#0F4C81' },
          { title: '17TRACK 物流', url: 'https://www.17track.net/', iconBg: '#D97706' },
          { title: 'XE 实时汇率', url: 'https://www.xe.com/', iconBg: '#1F5AE0' },
          { title: 'HS 海关编码', url: 'https://www.hsbianma.com/', iconBg: '#0F766E' },
          { title: 'Canva 设计', url: 'https://www.canva.com/', iconBg: '#6366F1' },
        ],
      },
    ],
  },
  {
    id: 'hotel',
    name: '酒店民宿',
    subtitle: '国内 OTA 商家后台、本地生活与海外房东运营',
    icon: 'hotel',
    badge: '酒店',
    categories: [
      {
        id: 'cat_hotel_ota',
        name: '酒店 OTA 后台',
        icon: 'hotel',
        items: [
          {
            title: '携程 eBooking',
            url: 'https://ebooking.ctrip.com/',
            iconUrl: 'https://ebooking.ctrip.com/favicon.ico',
            iconBg: '#1F5AE0',
          },
          {
            title: '美团酒店商家',
            url: 'https://eb.meituan.com/',
            iconUrl: 'https://eb.meituan.com/favicon.ico',
            iconBg: '#B45D12',
          },
          {
            title: '飞猪酒店商家',
            url: 'https://hotel.fliggy.com/',
            iconUrl: 'https://ebooking.fliggy.com/favicon.ico',
            iconBg: '#C76A15',
          },
          {
            title: '抖音来客',
            url: 'https://life.douyin.com/',
            iconUrl: 'https://life.douyin.com/favicon.ico',
            iconBg: '#BE3B62',
          },
          { title: '同程艺龙商家', url: 'https://ebooking.elong.com/', iconBg: '#147A6B' },
          { title: '华住会', url: 'https://www.hworld.com/', iconBg: '#3C6E8F' },
        ],
      },
      {
        id: 'cat_hotel_global',
        name: '海外民宿与运营',
        icon: 'compass',
        items: [
          { title: 'Booking 后台', url: 'https://admin.booking.com/', iconBg: '#1D4ED8' },
          { title: 'Airbnb 房东', url: 'https://www.airbnb.com/hosting', iconBg: '#BE3B62' },
          { title: 'Agoda YCS', url: 'https://ycs.agoda.com/', iconBg: '#0F766E' },
          { title: 'Expedia 后台', url: 'https://apps.expediapartnercentral.com/', iconBg: '#1F5AE0' },
          { title: 'TripAdvisor', url: 'https://www.tripadvisor.com/', iconBg: '#15803D' },
          { title: '小红书聚光', url: 'https://ad.xiaohongshu.com/', iconBg: '#DC2626' },
        ],
      },
    ],
  },
  {
    id: 'qa',
    name: '软件测试',
    subtitle: '接口联调、自动化文档、排障与缺陷跟踪协作',
    icon: 'terminal',
    badge: '测试',
    categories: [
      {
        id: 'cat_qa_api',
        name: '测试与接口调试',
        icon: 'code',
        items: [
          { title: 'Postman', url: 'https://web.postman.co/', iconBg: '#EA580C' },
          { title: 'Apifox', url: 'https://app.apifox.com/', iconBg: '#E11D48' },
          { title: 'Swagger Editor', url: 'https://editor.swagger.io/', iconBg: '#15803D' },
          { title: 'Playwright', url: 'https://playwright.dev/', iconBg: '#147A6B' },
          { title: 'Sentry 监控', url: 'https://sentry.io/', iconBg: '#4F46E5' },
          { title: 'BrowserStack', url: 'https://www.browserstack.com/', iconBg: '#B45D12' },
          { title: 'JSON Crack', url: 'https://jsoncrack.com/', iconBg: '#2563EB' },
          { title: 'Regex101', url: 'https://regex101.com/', iconBg: '#1D4ED8' },
        ],
      },
      {
        id: 'cat_qa_collab',
        name: '缺陷与协作',
        icon: 'layers',
        items: [
          { title: 'Jira', url: 'https://www.atlassian.com/software/jira', iconBg: '#1D4ED8' },
          { title: 'Linear', url: 'https://linear.app/', iconBg: '#4338CA' },
          { title: 'GitHub Actions', url: 'https://github.com/features/actions', iconBg: '#1F2937' },
          { title: 'TAPD', url: 'https://www.tapd.cn/', iconBg: '#2563EB' },
          { title: '禅道', url: 'https://www.zentao.net/', iconBg: '#0F766E' },
          { title: 'DevTools 文档', url: 'https://developer.chrome.com/docs/devtools', iconBg: '#2563EB' },
        ],
      },
    ],
  },
  {
    id: 'product',
    name: '产品经理',
    subtitle: '原型设计灵感、需求规划与产品数据分析',
    icon: 'layout',
    badge: '产品',
    categories: [
      {
        id: 'cat_product_design',
        name: '原型与设计协作',
        icon: 'sparkles',
        items: [
          { title: 'Figma', url: 'https://www.figma.com/', iconBg: '#4F46E5' },
          { title: '即时设计', url: 'https://js.design/', iconBg: '#2563EB' },
          { title: 'MasterGo', url: 'https://mastergo.com/', iconBg: '#0284C7' },
          { title: 'Miro 白板', url: 'https://miro.com/', iconBg: '#D97706' },
          { title: 'Excalidraw', url: 'https://excalidraw.com/', iconBg: '#4338CA' },
          { title: 'ProcessOn', url: 'https://www.processon.com/', iconBg: '#1D4ED8' },
          { title: 'Mobbin', url: 'https://mobbin.com/', iconBg: '#18181B' },
          { title: 'Dribbble', url: 'https://dribbble.com/', iconBg: '#BE3B62' },
        ],
      },
      {
        id: 'cat_product_insight',
        name: '需求与洞察',
        icon: 'compass',
        items: [
          { title: 'Notion', url: 'https://www.notion.so/', iconBg: '#1F2937' },
          { title: 'Linear', url: 'https://linear.app/', iconBg: '#4338CA' },
          { title: 'Product Hunt', url: 'https://www.producthunt.com/', iconBg: '#DC2626' },
          { title: '人人都是产品经理', url: 'https://www.woshipm.com/', iconBg: '#1F5AE0' },
          { title: '36氪', url: 'https://36kr.com/', iconBg: '#2563EB' },
          { title: 'Google Analytics', url: 'https://analytics.google.com/', iconBg: '#D97706' },
          { title: '七麦数据', url: 'https://www.qimai.cn/', iconBg: '#0F766E' },
          { title: 'Mixpanel', url: 'https://mixpanel.com/', iconBg: '#6366F1' },
        ],
      },
    ],
  },
  {
    id: 'general',
    name: '通用精选',
    subtitle: 'AI 资讯、国际经典工具与国内高频效率导航',
    icon: 'compass',
    badge: '精选',
    categories: GENERAL_PACK_CATEGORIES,
  },
]

export function createDefaultMultabSeed(now = Date.now()): {
  categories: MultabCategory[]
  items: MultabItem[]
} {
  const seedCategories: RolePackSeedCategory[] = [
    {
      id: HOME_CATEGORY_ID,
      name: '主页',
      icon: 'home',
      items: DEFAULT_HOME_ITEMS,
    },
    ...GENERAL_PACK_CATEGORIES,
  ]

  const categories: MultabCategory[] = []
  const items: MultabItem[] = []

  seedCategories.forEach((cat, catOrder) => {
    categories.push({
      id: cat.id,
      name: cat.name,
      icon: cat.icon,
      order: catOrder,
      createdAt: now,
      updatedAt: now,
    })

    cat.items.forEach((item, itemOrder) => {
      const origin = new URL(item.url).origin
      items.push({
        id: item.id ?? `item_${cat.id}_${itemOrder}`,
        categoryId: cat.id,
        title: item.title,
        url: item.url,
        iconUrl: item.iconUrl ?? `${origin}/favicon.ico`,
        iconBg: item.iconBg,
        pinned: false,
        order: itemOrder,
        createdAt: now,
        updatedAt: now,
      })
    })
  })

  return { categories, items }
}

export function getRolePackInfos(): MultabRolePackInfo[] {
  return ROLE_PACK_DEFINITIONS.map((pack) => ({
    id: pack.id,
    name: pack.name,
    subtitle: pack.subtitle,
    icon: pack.icon,
    badge: pack.badge,
    categories: pack.categories.map((cat) => ({
      name: cat.name,
      icon: cat.icon,
      sampleTitles: cat.items.slice(0, 4).map((i) => i.title),
      itemCount: cat.items.length,
    })),
  }))
}

export function getRolePackDefinition(id: MultabRolePackId): RolePackDefinition | undefined {
  return ROLE_PACK_DEFINITIONS.find((p) => p.id === id)
}

export function normalizeUrlForDedup(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim())
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    const port = u.port ? `:${u.port}` : ''
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '')
    return `${host}${port}${path}${u.search}`.toLowerCase()
  } catch {
    return rawUrl.trim().toLowerCase().replace(/\/+$/, '')
  }
}
