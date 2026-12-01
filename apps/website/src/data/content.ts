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
    stageNote: '独立工作区并行保持各自 Cookie 与存储分区，多账号日常运营无需反复重登。',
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
      '在当前工作区侧边栏触发内置「网页内容精炼总结」技能。',
      '仅读取当前激活标签页的可访问性结构与文本摘要，禁止跨工作区读取其他账号数据。',
      '输出结构化中文要点与关键链接，方便快速整理到工作区速记或项目文档。',
    ],
    demoFootnote:
      '此卡片为官网能力示例，不调用真实模型；桌面端支持用户自主配置 OpenAI 兼容接口、Anthropic、Gemini 或本地 Ollama。',
  },
  {
    id: 'tools',
    title: '调用工作区工具',
    summary: '通过 Skills 与 MCP，连接你常用的工具与服务。',
    demoLabel: '静态演示 · 能力说明',
    demoSteps: [
      '支持加载全局或工作区专属 SKILL.md 技能模板，按工作区边界管理可用工具。',
      '可挂载外部 HTTP MCP Server，也可通过本地 Bearer Token 鉴权的双向 MCP 接口协同调用。',
      '网络请求与模型连接均遵循所属工作区隔离会话与代理策略。',
    ],
    demoFootnote:
      '此卡片为官网能力示例，无需填写 API Key；所有外部模型与 MCP 服务均需在客户端由用户主动启用。',
  },
]
