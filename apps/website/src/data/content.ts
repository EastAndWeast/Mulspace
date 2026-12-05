export const LINKS = {
  repo: 'https://github.com/EastAndWeast/Mulspace',
  releases: 'https://github.com/EastAndWeast/Mulspace/releases',
  privacy: 'https://github.com/EastAndWeast/Mulspace/blob/main/PRIVACY.md',
  license: 'https://github.com/EastAndWeast/Mulspace/blob/main/LICENSE',
} as const

export type ScenarioId = 'personal' | 'client' | 'operations'

export interface ScenarioItem {
  id: ScenarioId
  name: string
  subtitle: string
  description: string
  stageNote: string
}

export const SCENARIOS: ScenarioItem[] = [
  {
    id: 'personal',
    name: '个人探索',
    subtitle: '收藏与速记',
    description: '把感兴趣的网页、参考资料和想法，整理在独立的工作空间中。',
    stageNote: '深色新标签工作台集中呈现置顶书签、最近收藏与即时速记，随时收拢灵感。',
  },
  {
    id: 'client',
    name: '客户项目',
    subtitle: '文档与设计',
    description: '为不同客户建立专属空间，集中管理项目资料、设计资源与相关账号。',
    stageNote: '网站工作台按客户分组收纳项目主页、设计文件与后台入口，切换客户互不干扰。',
  },
  {
    id: 'operations',
    name: '日常运营',
    subtitle: '多账号会话',
    description: '将运营、内容等日常工作分开管理，让多个账号各自保留登录状态。',
    stageNote: '每个空间各自保存登录状态，多个运营账号同时在线，不用反复退出重登。',
  },
]

export type FeatureIconId = 'isolation' | 'proxy' | 'ai' | 'local'

export interface FeatureItem {
  id: FeatureIconId
  index: string
  title: string
  lead: string
  description: string
  points: string[]
}

export const HERO_HIGHLIGHTS = ['多个空间', '账号互不干扰', '同一网站多账号', '数据存在本地'] as const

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
    id: 'proxy',
    index: '02',
    title: '每个空间，用各自的网络',
    lead: '不同账号可以走不同的网络线路。',
    description:
      '可以为每个空间单独设置代理，导入常见的代理订阅或节点链接即可使用，不会改动电脑本身的网络设置。',
    points: ['可选直连、跟随系统或自定义代理', '代理失效时该空间会直接断网，不会悄悄改用本机网络'],
  },
  {
    id: 'ai',
    index: '03',
    title: '每个空间，各有各的 AI 助手',
    lead: '对话和授权只在当前空间内有效。',
    description:
      'AI 助手只能看到当前空间里的内容，不会读取其他账号的页面或登录信息。',
    points: ['可接入常见的 AI 模型服务，也支持在自己电脑上运行的模型', '可连接外部工具，让 AI 能帮你做更多事'],
  },
  {
    id: 'local',
    index: '04',
    title: '数据存在本地，代码公开',
    lead: '不收集你的使用情况。',
    description:
      '书签、速记和保存的登录信息都存在你自己的电脑里；项目开源，代码和隐私政策随时可以查看。',
    points: ['不做使用统计，也不上传崩溃信息', '自带书签与速记起始页，也支持安装 Chrome 扩展'],
  },
]

export interface AiCapabilityItem {
  id: 'summarize' | 'tools'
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
      '这是官网上的功能说明，不会真的调用任何工具，也不需要你填写任何密钥。'
  },
]
