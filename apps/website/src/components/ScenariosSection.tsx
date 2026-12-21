import { AppWindow, Globe, Layers, ShieldCheck } from 'lucide-react'
import { SCENARIOS, type ScenarioId } from '../data/content'

const SCENARIO_ICONS: Record<ScenarioId, typeof Layers> = {
  operations: Layers,
  client: Globe,
  workspace: AppWindow,
}

export function ScenariosSection() {
  return (
    <section className="scenarios-section" id="scenarios" aria-labelledby="scenarios-heading">
      <div className="container">
        <div className="scenarios-layout">
          <div>
            <h2 className="section-heading" id="scenarios-heading">
              切换空间，
              <br />
              即刻进入状态。
            </h2>
          </div>

          <div className="scenarios-right">
            <div className="scenarios-columns">
              {SCENARIOS.map((item) => {
                const Icon = SCENARIO_ICONS[item.id]
                return (
                  <article key={item.id} className="scenario-col">
                    <div className="scenario-col__header">
                      <Icon
                        size={22}
                        strokeWidth={1.85}
                        className="scenario-col__icon"
                        aria-hidden="true"
                      />
                      <div>
                        <h3 className="scenario-col__title">{item.name}</h3>
                        <p className="scenario-col__subtitle">{item.subtitle}</p>
                      </div>
                    </div>
                    <p className="scenario-col__desc">{item.description}</p>
                    <p className="scenario-col__examples">适合：{item.examples}</p>
                  </article>
                )
              })}
            </div>

            <div className="scenarios-footnote">
              <ShieldCheck
                size={19}
                strokeWidth={1.9}
                className="scenarios-footnote__icon"
                aria-hidden="true"
              />
              <span>每个空间各自保存登录状态，不同工作账号互不影响。</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
