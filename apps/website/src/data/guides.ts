export const SITE_URL = 'https://mulspace.tianao1128.top'

export interface FaqItem {
  question: string
  answer: string
}

export const HOMEPAGE_FAQS: FaqItem[] = [
  {
    question: '同一个网站可以同时登录几个账号？',
    answer:
      '想登几个就建几个空间。Mulspace 的每个空间都有独立的登录存储，在空间 A 和空间 B 里登录同一个网站，各自的账号会一直保持在线、互不覆盖，不用反复退出重登，也不用开一堆无痕窗口。',
  },
  {
    question: '每个空间可以单独设置代理吗？会影响电脑上其他软件吗？',
    answer:
      '可以。你可以为每个空间分别选择直连、跟随系统，或填入自己的代理地址与订阅链接。这些设置只作用于对应的空间，不会改动电脑本身的系统代理，也不会影响其他软件联网；如果某个空间绑定的代理失效，该空间会自动断网，不会悄悄改用本机直连。',
  },
  {
    question: 'Mulspace 是免费的吗？隐私和数据怎么保障？',
    answer:
      'Mulspace 是开源免费软件（GPL-3.0 协议），源代码、隐私政策和版本发布记录全部在 GitHub 公开可查。软件不收集遥测、使用统计或崩溃上报，书签、速记、登录状态与代理设置都保存在你自己的电脑上。',
  },
  {
    question: '每个空间里的 AI 助手会看到其他账号的内容吗？',
    answer:
      '不会。每个空间的 AI 对话记录、常用工具和授权彼此独立，禁止跨空间读取其他账号的网页或登录信息。AI 服务由你自己配置，你可以接入常用大模型接口或本机运行的模型。',
  },
  {
    question: '支持 WhatsApp 聊天翻译和跨国开会双语字幕吗？',
    answer:
      '支持。Mulspace 内置 IM 聊天双向翻译（覆盖 WhatsApp、Telegram、Slack 网页版），收到外文消息自动显示中文译文，打中文按回车、连按 3 次空格或快捷键就能原地译成英文、日文或韩文；同时内置 Google Meet 会议同传助手（Beta），提供置顶中英双语字幕、中文转英文提词和免驱动 AI 英文替你说。',
  },
  {
    question: '支持哪些系统？Mac 用户怎么选 Apple 芯片和 Intel 芯片版本？',
    answer:
      '目前提供 macOS 和 Windows（x64）版本。M1 / M2 / M3 / M4 等苹果自研芯片 Mac 请下载 Apple 芯片（arm64）版本；较早的 Intel 芯片 Mac 请下载 Intel（x64）版本。点击左上角苹果菜单 →「关于本机」即可查看芯片类型。',
  },
]

export interface GuideSection {
  heading: string
  paragraphs: string[]
  bullets?: string[]
}

export interface GuideArticle {
  slug: string
  path: string
  title: string
  shortTitle: string
  description: string
  directAnswer: string
  updatedAt: string
  sections: GuideSection[]
  faqs: FaqItem[]
  relatedSlugs: string[]
}

export const GUIDES: GuideArticle[] = [
  {
    slug: 'multi-account-same-site',
    path: '/guides/multi-account-same-site',
    title: '同一个网站怎么同时登录多个账号？',
    shortTitle: '同一网站多账号登录',
    description:
      '不用反复退出重登、不用开无痕窗口，说明如何用 Mulspace 的独立空间让同一个网站的多个账号同时保持登录状态。',
    directAnswer:
      '可以。在 Mulspace 里为每个账号各建一个空间，每个空间的登录状态彼此完全独立。你在不同空间打开同一个网站时，账号各自保持登录、互不覆盖，关掉重启后依然各自在线。',
    updatedAt: '2026-12-21',
    sections: [
      {
        heading: '为什么普通浏览器登多个账号很麻烦？',
        paragraphs: [
          '普通浏览器的同一个窗口里，所有标签页共享同一份登录状态。你刚在标签页 A 登了账号 1，去标签页 B 登账号 2，刷新一下 A 就会被踢掉。',
          '很多人会用「无痕窗口」临时顶一下，但无痕窗口一关，登录状态和浏览记录就没了，下次还得重新输密码、收验证码。',
        ],
      },
      {
        heading: '用 Mulspace 怎么做？',
        paragraphs: [
          'Mulspace 把多个「相互隔离的浏览空间」放进同一个窗口的左侧栏里，日常使用只需要三步：',
        ],
        bullets: [
          '在左侧栏新建空间（比如分别命名为「主号」「客服号」「测试号」）。',
          '给每个空间选一个好区分的颜色，避免点错窗口。',
          '分别切到不同空间里登录同一个网站，登录状态各自持久保存，随时一键切换。',
        ],
      },
      {
        heading: '适合哪些日常场景？',
        paragraphs: ['凡是需要同时照顾多个身份的工作，都可以把它们放进各自的空间：'],
        bullets: [
          '内容与电商运营：把不同店铺、不同社媒账号分开登录。',
          '客户与外包项目：每个客户一个独立空间，项目文档、后台和设计稿放一起。',
          '个人与工作分离：工作邮箱、日常浏览和参考资料互不混在一起。',
        ],
      },
    ],
    faqs: [
      {
        question: '可以创建多少个空间？',
        answer: 'Mulspace 不限制空间数量，按你的项目和账号需要随时新建或调整即可。',
      },
      {
        question: '重启电脑或关闭浏览器后，还要重新登录吗？',
        answer:
          '不需要。每个空间的登录状态保存在本地电脑里，只要网站自身没有让你过期，下次打开仍然保持登录。',
      },
    ],
    relatedSlugs: ['avoid-account-mixup', 'per-space-proxy', 'foreign-trade-chat-translation'],
  },
  {
    slug: 'foreign-trade-chat-translation',
    path: '/guides/foreign-trade-chat-translation',
    title: '外贸用 WhatsApp、Telegram、Slack 聊客户，怎么自动双向翻译？',
    shortTitle: '外贸聊天双向翻译',
    description:
      '在 Mulspace 里打开 WhatsApp、Telegram、Slack 网页版，自动显示收到的外文消息中文译文，输入中文原地转成英文、日文或韩文发出，不用来回复制粘贴。',
    directAnswer:
      '用 Mulspace 打开 WhatsApp、Telegram 或 Slack 网页版后，收到的外文消息下方会自动显示中文译文；你直接输入中文，按回车、连按 3 次空格或按快捷键就能原地转成英文、日文或韩文发出，不用来回复制粘贴到翻译软件。',
    updatedAt: '2026-12-21',
    sections: [
      {
        heading: '收消息与发消息怎么配合？',
        paragraphs: [
          '聊天翻译直接在网页输入框和消息气泡里完成，尽量不打断原本的沟通节奏：',
        ],
        bullets: [
          '收消息自动双语：在收到的外文消息下方显示中文译文，原文依然保留方便核对。',
          '发消息三种模式：默认开启「回车中→英」（输入中文按 Enter 先译为英文预览，再按 Enter 发送）；也可改为回车直发英文，或手动触发。',
          '多种快捷触发：除了回车，还支持连按 3 次空格、快捷键（Cmd/Ctrl + Shift + E）或点击输入框旁的悬浮按钮。',
          '三种回复语气：可在商务专业、简洁直白、友好礼貌之间切换，更贴合外贸与客户沟通场景。',
        ],
      },
      {
        heading: '没有付费 AI 密钥也能用吗？',
        paragraphs: [
          '可以。看消息默认走免费高速通道（支持多家翻译源自动切换），发消息在「智能优选」模式下，没配置 AI 密钥时会直接走免费通道；如果你在客户端配置了自己的 AI 接口，发消息时会优先结合聊天上下文进行润色。',
        ],
      },
      {
        heading: '配合多空间一起用',
        paragraphs: [
          '把不同国家或不同业务的 WhatsApp、Telegram、Slack 账号分别放进独立空间，既能避免多账号串号，也能按空间配各自的网络线路；同时浏览器还自带网页整页双语对照和划词翻译，查海外官网和产品资料也很顺手。',
        ],
      },
    ],
    faqs: [
      {
        question: '支持哪些聊天工具和回复语言？',
        answer:
          '目前支持 Slack、Telegram、WhatsApp 网页版（app.slack.com、web.telegram.org、web.whatsapp.com）；回复目标语言支持英文（English）、日文（日本語）和韩文（한국어）。',
      },
      {
        question: '需要额外安装第三方翻译插件吗？',
        answer:
          '不需要。IM 聊天双向翻译和网页翻译都是 Mulspace 内置功能，可以在客户端的功能市场里按需开关或调整设置。',
      },
    ],
    relatedSlugs: ['google-meet-bilingual-captions', 'multi-account-same-site'],
  },
  {
    slug: 'google-meet-bilingual-captions',
    path: '/guides/google-meet-bilingual-captions',
    title: '和海外客户开 Google Meet，怎么看实时中英双语字幕并英文发言？',
    shortTitle: '跨国会议双语同传',
    description:
      '介绍 Mulspace 内置的会议同传助手（Beta）：在 Google Meet 中提供置顶中英双语字幕、中文转英文提词以及免驱动 AI 英文替你说。',
    directAnswer:
      'Mulspace 内置会议同传助手（Beta），在 Google Meet 里可以自动显示置顶中英双语字幕、把你想说的中文即时转成商务或日常英文提词，并支持免驱动虚拟麦让 AI 用英文替你说；共享屏幕时还能隐藏字幕悬浮窗，不让对方看到提词。',
    updatedAt: '2026-12-21',
    sections: [
      {
        heading: '听不懂对方英文怎么办？',
        paragraphs: [
          '启动会议同传后，Mulspace 会自动尝试开启 Google Meet 的英文字幕，并把对方的英文原话实时翻译成中文，显示在置顶的双语字幕悬浮窗里，也可以按需要调节字号和透明度。',
        ],
      },
      {
        heading: '轮到自己发言怎么更从容？',
        paragraphs: ['可以根据你自己的习惯选择发言方式：'],
        bullets: [
          '中文转英文提词：输入或说出你想表达的中文，转成英文提词后自己照着读。',
          '三种英文语气：支持商务专业、技术讨论、日常口语，适配客户谈判、技术对接和日常沟通。',
          'AI 英文替你说（Beta）：通过内置免驱动虚拟麦直接播放英文语音，并可在播报期间自动静音真实麦克风。',
        ],
      },
      {
        heading: '共享屏幕和模型配置怎么处理？',
        paragraphs: [
          '会议同传默认开启「共享屏幕时隐藏悬浮窗」，防止把你的中文字幕和提词展示给客户看。你可以先用免费通道体验字幕翻译和语音合成；如果有更高速度或音质需求，也可以在设置里填入自己准备的语音或实时流式模型接口。',
        ],
      },
    ],
    faqs: [
      {
        question: '开会共享屏幕时，海外客户会看到我的双语字幕吗？',
        answer: '默认开启了共享屏幕隐藏字幕悬浮窗选项，可以在设置里按需开启或关闭。',
      },
      {
        question: '使用 AI 英文替你说需要单独安装虚拟声卡驱动吗？',
        answer:
          '在 Google Meet 网页版里支持免驱动虚拟麦方案，无需额外安装复杂的系统虚拟声卡驱动。',
      },
    ],
    relatedSlugs: ['foreign-trade-chat-translation', 'isolated-ai-browser'],
  },
  {
    slug: 'avoid-account-mixup',
    path: '/guides/avoid-account-mixup',
    title: '管理多个工作账号，怎么避免串号和误操作？',
    shortTitle: '避免多账号串号',
    description:
      '同时管几个客户或运营账号容易发错内容、登错后台。介绍用独立空间、颜色标记和分组书签减少串号的做法。',
    directAnswer:
      '把「登录状态隔离」和「视觉区分」结合起来：为每个客户或账号单独建一个空间，设置不同的强调色，再把该账号常用的书签、速记和扩展都放在对应空间内，从根本上避免混用和发错。',
    updatedAt: '2026-12-21',
    sections: [
      {
        heading: '串号通常是怎么发生的？',
        paragraphs: [
          '打开十几个外观一模一样的浏览器窗口或标签页时，后台界面几乎完全一样，很容易把发给客户 A 的消息粘到客户 B 的窗口，或者在错误的账号里点了发布。',
          '另一个常见原因是扩展插件和收藏夹混在一起，切换账号时找错入口。',
        ],
      },
      {
        heading: '降低误操作的四个简单习惯',
        paragraphs: ['在 Mulspace 里可以这样组织日常工作空间：'],
        bullets: [
          '一个身份一个空间：不要把两个客户的后台放在同一个空间里切换。',
          '用颜色和名字标记：右键空间编辑名称和强调色，一眼就能看出当前在哪个环境。',
          '书签和速记各归各处：配合自带的新标签工作台，把每个客户的网址、待办和链接分组收好。',
          '按需启用扩展：Chrome 扩展可以按空间独立开关和数据隔离，不用担心一个插件影响所有账号。',
        ],
      },
      {
        heading: '内存占用怎么办？',
        paragraphs: [
          '多开标签页时，Mulspace 会自动把长时间不用的后台标签页进入休眠和回收状态，释放闲置内存，需要时点一下即可恢复。',
        ],
      },
    ],
    faqs: [
      {
        question: '能不能同时并排看两个空间？',
        answer: '可以。除了在单窗口左侧栏快速切换，也支持多窗口同时打开并行操作。',
      },
      {
        question: '能安装自己常用的 Chrome 扩展吗？',
        answer:
          '支持安装本地未解压扩展目录和 .crx 安装包，并可按空间单独启用或禁用。',
      },
    ],
    relatedSlugs: ['multi-account-same-site', 'isolated-ai-browser'],
  },
  {
    slug: 'per-space-proxy',
    path: '/guides/per-space-proxy',
    title: '不同账号怎么走不同的网络线路，且不影响电脑其他软件？',
    shortTitle: '按空间设置代理',
    description:
      '说明如何在 Mulspace 里为不同空间单独配置直连、系统代理或自定义代理线路，不改动电脑全局网络，代理故障时自动阻断防直连泄露。',
    directAnswer:
      '在 Mulspace 里，每个空间都可以单独指定网络出口。你可以导入常见代理订阅或填写自定义 HTTP / SOCKS5 代理，设置只在对应空间内生效，不会修改电脑系统代理；一旦该空间绑定的代理不可用，联网会被直接阻断，不会悄悄改用本机网络。',
    updatedAt: '2026-12-21',
    sections: [
      {
        heading: '为什么不建议一直开全局代理？',
        paragraphs: [
          '电脑开全局代理时，所有软件和所有浏览器窗口都会走同一条线路。做多账号或跨地区项目时，既容易拖慢国内办公软件，也无法让不同账号分别使用各自的线路。',
        ],
      },
      {
        heading: 'Mulspace 的按空间网络隔离',
        paragraphs: ['你可以按每个空间的实际需要选择连接方式：'],
        bullets: [
          '直连或跟随系统：国内日常办公和普通网页不需要额外配置。',
          '自定义代理：为特定空间单独填写 HTTP 或 SOCKS5 代理（支持账号密码）。',
          '订阅与节点管理：支持导入常见的 Clash YAML、V2Ray 订阅及节点链接，由内置单核为各空间分配独立本地端口，不改动宿主机全局代理设置。',
        ],
      },
      {
        heading: '代理断线时会怎样？',
        paragraphs: [
          '如果某个空间绑定了托管节点或自定义代理，当代理服务未启动、配置异常或节点不可用时，该空间会直接阻断网络请求，而不会静默退回直连。这样能避免原本应该走代理的账号意外暴露本机网络。',
        ],
      },
    ],
    faqs: [
      {
        question: '设置空间代理后，微信或系统里其他应用会受影响吗？',
        answer: '不会。空间代理只在这个空间自己的浏览器会话里生效，不会修改系统全局代理。',
      },
      {
        question: '浏览器本身提供代理节点吗？',
        answer: '不提供。Mulspace 是客户端工具，需要你填入或导入自己已有的合法网络代理或订阅。',
      },
    ],
    relatedSlugs: ['multi-account-same-site', 'isolated-ai-browser'],
  },
  {
    slug: 'isolated-ai-browser',
    path: '/guides/isolated-ai-browser',
    title: '多账号环境下使用 AI 助手，怎么防止跨账号读取信息？',
    shortTitle: '空间隔离的 AI 助手',
    description:
      '介绍 Mulspace 如何在每个空间内独立管理 AI 对话、常用工具与网页读取权限，避免把一个账号的网页或信息带到另一个空间。',
    directAnswer:
      '在 Mulspace 里，AI 助手严格按空间隔离：每个空间拥有自己的对话记录、技能与工具授权，禁止跨空间读取其他账号的网页内容或登录信息。AI 服务也由你自己配置，不会默认上传你的浏览数据。',
    updatedAt: '2026-12-21',
    sections: [
      {
        heading: '多账号用 AI 最容易担心什么？',
        paragraphs: [
          '如果所有账号共用一个 AI 聊天窗口或插件，客户 A 的资料、草稿和背景信息很容易混进客户 B 的对话里，甚至误把不该发出去的内容引用进来。',
        ],
      },
      {
        heading: 'Mulspace 怎么把 AI 关在各自的空间里？',
        paragraphs: ['每个空间只对自己的内容负责：'],
        bullets: [
          '独立对话上下文：切换空间后，看到的是当前空间自己的对话和常用操作。',
          '限制读取范围：让 AI 总结当前页面时，只读取当前激活网页的内容，不能碰其他空间的账号数据。',
          '网络出口一致：你在客户端里配置的外部 AI 接口与工具连接，也会沿用当前空间自己的网络代理设置。',
        ],
      },
      {
        heading: '支持哪些 AI 服务和工具？',
        paragraphs: [
          'Mulspace 不绑定单一模型厂商，也不收集你的账号数据。你可以在客户端里按需接入 OpenAI 兼容接口（如 OpenAI、DeepSeek、OpenRouter）、Anthropic、Gemini 或自己电脑上运行的 Ollama 本地模型，并可通过自定义技能和外部工具服务扩展常用流程。',
        ],
      },
    ],
    faqs: [
      {
        question: '必须买付费 AI 接口才能用 Mulspace 吗？',
        answer:
          '不用。AI 功能是可选的，不配置任何 AI 服务也可以正常作为多账号工作区浏览器免费使用；如果想免费使用 AI，也可以连接自己电脑上的本地模型。',
      },
      {
        question: 'Mulspace 会记录我的 AI 对话或网页内容吗？',
        answer:
          '不会。Mulspace 不收集遥测、使用统计或崩溃上报；只有你主动开启并配置的 AI 接口，才会由客户端经当前空间会话发送对应请求。',
      },
    ],
    relatedSlugs: ['avoid-account-mixup', 'per-space-proxy'],
  },
]

export function normalizeRoutePath(pathname: string): string {
  const clean = pathname.split('?')[0]?.split('#')[0] || '/'
  if (!clean || clean === '/') return '/'
  const trimmed = clean.replace(/\/+$/, '')
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

export function getGuideBySlug(slug: string): GuideArticle | undefined {
  return GUIDES.find((guide) => guide.slug === slug)
}
