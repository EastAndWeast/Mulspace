import { useState } from 'react'
import { ChevronUp, FileText, Languages, Play, Plug } from 'lucide-react'
import { AI_CAPABILITIES, type AiCapabilityItem } from '../data/content'

const AI_ICONS: Record<AiCapabilityItem['id'], typeof FileText> = {
  summarize: FileText,
  tools: Plug,
  meeting: Languages,
}

export function AiSection() {
  const [expandedId, setExpandedId] = useState<AiCapabilityItem['id'] | null>(null)

  const toggleItem = (id: AiCapabilityItem['id']) => {
    setExpandedId((prev) => (prev === id ? null : id))
  }

  return (
    <section className="ai-section" id="ai" aria-labelledby="ai-heading">
      <div className="container">
        <div className="ai-layout">
          <div>
            <h2 className="ai-heading" id="ai-heading">
              AI 能力，
              <br />
              跟上你的工作节奏。
            </h2>
            <p className="ai-subtitle">
              连接 AI 模型，在每个空间里直接使用常用工具。
            </p>
          </div>

          <div className="ai-panel">
            {AI_CAPABILITIES.map((item) => {
              const Icon = AI_ICONS[item.id]
              const isOpen = expandedId === item.id
              const panelId = `ai-demo-${item.id}`

              return (
                <div key={item.id} className="ai-row">
                  <div className="ai-row__main">
                    <div className="ai-row__left">
                      <span className="ai-row__icon-box" aria-hidden="true">
                        <Icon size={20} strokeWidth={1.9} />
                      </span>
                      <div>
                        <h3 className="ai-row__title">{item.title}</h3>
                        <p className="ai-row__summary">{item.summary}</p>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="ai-play-btn"
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      aria-label={isOpen ? `收起${item.title}示例说明` : `查看${item.title}示例说明`}
                      onClick={() => toggleItem(item.id)}
                    >
                      {isOpen ? (
                        <ChevronUp size={18} strokeWidth={2.2} aria-hidden="true" />
                      ) : (
                        <Play size={16} fill="currentColor" strokeWidth={1.8} aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  {isOpen && (
                    <div id={panelId} className="ai-demo-box">
                      <span className="ai-demo-badge">{item.demoLabel}</span>
                      <ol className="ai-demo-steps">
                        {item.demoSteps.map((step) => (
                          <li key={step}>{step}</li>
                        ))}
                      </ol>
                      <p className="ai-demo-footnote">{item.demoFootnote}</p>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </section>
  )
}
