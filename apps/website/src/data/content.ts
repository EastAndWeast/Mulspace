export const LINKS = {
  repo: 'https://github.com/EastAndWeast/Mulspace',
  releases: 'https://github.com/EastAndWeast/Mulspace/releases',
  privacy: 'https://github.com/EastAndWeast/Mulspace/blob/main/PRIVACY.md',
  license: 'https://github.com/EastAndWeast/Mulspace/blob/main/LICENSE',
} as const

export type ScenarioId = 'operations' | 'client' | 'workspace'

export interface ScenarioItem {
  id: ScenarioId
  name: string
  subtitle: string
  description: string
  examples: string
  stageNote: string
}

export const SCENARIOS: ScenarioItem[] = [
  {
    id: 'operations',
    name: '多账号运营',
    subtitle: '社媒与店铺',
    description:
      '同一个平台同时登好几个账号，每个号一个独立空间，各自保持登录，还能配各自的网络线路，不用反复退出重登。',
    examples: '自媒体矩阵 · 电商多店 · 广告后台',
    stageNote: '深色新标签工作台汇总各个运营空间，同一网站登录多个账号各自在线、互不踢下线。',
  },
  {
    id: 'client',
    name: '外贸与客户',
    subtitle: '翻译与开会',
    description:
      '一边用独立空间管多个 WhatsApp、Telegram、Slack 客户账号防串号，一边自动双向翻译聊天，开 Google Meet 时实时看双语字幕与英文提词。',
    examples: '外贸业务 · 跨境客服 · 海外客户沟通',
    stageNote: '按客户分组管理工作台与账号，在独立空间里聊海外客户、看双语译文与项目资料互不干扰。',
  },
  {
    id: 'workspace',
    name: '工作与测试',
    subtitle: '多身份并行',
    description:
      '公司号、个人号和多个测试账号各自放进不同空间，可以同时登录管理员号和普通用户号对照操作，互不踢下线。',
    examples: '产品与开发联调 · 个人与公司号分离',
    stageNote: '深浅工作区并行切换，公司号、个人号与测试号各自独立，随时对照调试。',
  },
]

export type FeatureIconId = 'isolation' | 'trade' | 'proxy' | 'ai' | 'local'

export interface FeatureItem {
  id: FeatureIconId
  index: string
  title: string
  lead: string
  description: string
  points: string[]
}

export const HERO_HIGHLIGHTS = [
  '多个空间',
  '同一网站多账号',
  '聊天双向翻译',
  '跨国会议同传',
  '数据存在本地',
] as const

export const FEATURES: FeatureItem[] = [
  {
    id: 'isolation',
    index: '01',
    title: '一个网站，同时登录多个账号',
    lead: '每个空间就像一个独立的浏览器。',
    description:
      '在不同空间里登录同一个网站的不同账号，登录状态各自保存、互不影响，不用再反复退出、重新登录。',
    points: ['想建几个空间都可以，点一下就能切换', '每个空间可以设置不同颜色，一眼分清当前是哪个账号'],
  },
  {
    id: 'trade',
    index: '02',
    title: '外贸聊天双向翻译，跨国开会实时同传',
    lead: '聊海外客户、开英文视频会，不用来回切翻译软件。',
    description:
      '在 WhatsApp、Telegram、Slack 网页版里自动给收到的消息配上中文译文，打中文按回车就能转成地道英文、日文或韩文发出；开 Google Meet 跨国会议时提供置顶中英双语字幕、中文转英文提词，以及 AI 英文替你说（Beta）。',
    points: [
      'WhatsApp / Telegram / Slack 网页版收发双向翻译，可选商务、简洁、友好语气',
      'Google Meet 置顶中英双语字幕与英文提词，共享屏幕时可隐藏字幕悬浮窗',
      '内置网页整页双语对照与划词翻译，不配付费接口也能先用免费通道',
    ],
  },
  {
    id: 'proxy',
    index: '03',
    title: '每个空间，用各自的网络',
    lead: '不同账号可以走不同的网络线路。',
    description:
      '可以为每个空间单独设置代理，导入常见的代理订阅或节点链接即可使用，不会改动电脑本身的网络设置。',
    points: ['可选直连、跟随系统或自定义代理', '代理失效时该空间会直接断网，不会悄悄改用本机网络'],
  },
  {
    id: 'ai',
    index: '04',
    title: '每个空间，各有各的 AI 助手',
    lead: '对话和授权只在当前空间内有效。',
    description:
      'AI 助手只能看到当前空间里的内容，不会读取其他账号的页面或登录信息。',
    points: ['可接入常见的 AI 模型服务，也支持在自己电脑上运行的模型', '可连接外部工具，让 AI 能帮你做更多事'],
  },
  {
    id: 'local',
    index: '05',
    title: '数据存在本地，代码公开',
    lead: '不收集你的使用情况。',
    description:
      '书签、速记和保存的登录信息都存在你自己的电脑里；项目开源，代码和隐私政策随时可以查看。',
    points: ['不做使用统计，也不上传崩溃信息', '自带书签与速记起始页，也支持安装 Chrome 扩展'],
  },
]

export interface AiCapabilityItem {
  id: 'summarize' | 'tools' | 'meeting'
  title: string
  summary: string
  demoLabel: string
  demoSteps: string[]
  demoFootnote: string
}

export const AI_CAPABILITIES: AiCapabilityItem[] = [
  {
    id: 'summarize',
    title: '总结当前页面',
    summary: '提炼网页内容，快速获取重点。',
    demoLabel: '静态演示 · 能力说明',
    demoSteps: [
      '在当前空间里，让 AI 阅读你正在看的网页。',
      '只读取当前这个网页的内容，不会碰其他空间或其他账号的数据。',
      '整理成几条中文要点和关键链接，方便你记到速记里。',
    ],
    demoFootnote:
      '这是官网上的功能说明，不会真的调用 AI。使用时需要在 Mulspace 里自行设置要用的 AI 服务。',
  },
  {
    id: 'tools',
    title: '调用工作区工具',
    summary: '连接你常用的工具与服务，让 AI 帮你做更多事。',
    demoLabel: '静态演示 · 能力说明',
    demoSteps: [
      '可以给每个空间添加不同的常用操作，比如固定的提问模板。',
      '也可以连接外部工具，让 AI 直接使用它们。',
      '所有工具只在当前空间内使用，用哪些由你自己决定。',
    ],
    demoFootnote:
      '这是官网上的功能说明，不会真的调用任何工具，也不需要你填写任何密钥。',
  },
  {
    id: 'meeting',
    title: '会议同传与聊天润色',
    summary: '开会双语字幕提词、外贸回复按语气自动润色。',
    demoLabel: '静态演示 · 能力说明',
    demoSteps: [
      '在 Google Meet 里开启置顶中英双语字幕，把你要说的中文转成英文提词，或用 AI 英文替你说（Beta）。',
      '在 WhatsApp、Telegram、Slack 输入中文时，按回车、连按 3 次空格或快捷键即可原地转成英文、日文或韩文。',
      '默认提供免费通道，接入自己的 AI 服务后还能结合聊天上下文润色商务语气。',
    ],
    demoFootnote:
      '这是官网上的功能说明，不会真的调用翻译或 AI 接口；具体开关可在客户端功能市场里按需启用或关闭。',
  },
]
