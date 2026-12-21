import { Bot, Languages, LockKeyhole, Route, ShieldCheck } from 'lucide-react'
import { FEATURES, type FeatureIconId } from '../data/content'

const FEATURE_ICONS: Record<FeatureIconId, typeof ShieldCheck> = {
  isolation: ShieldCheck,
  trade: Languages,
  proxy: Route,
  ai: Bot,
  local: LockKeyhole,
}

export function FeaturesSection() {
  return (
    <section className="features-section" id="features" aria-labelledby="features-heading">
      <div className="container">
        <div className="features-head">
          <p className="features-eyebrow">
            <span className="hero-eyebrow__bar" aria-hidden="true" />
            为什么选择 Mulspace
          </p>
          <h2 className="section-heading features-heading" id="features-heading">
            多账号，不再是
            <br />
            一件麻烦事。
          </h2>
        </div>

        <ol className="features-list">
          {FEATURES.map((item) => {
            const Icon = FEATURE_ICONS[item.id]
            return (
              <li key={item.id} className="feature-row">
                <span className="feature-row__index" aria-hidden="true">
                  {item.index}
                </span>
                <div className="feature-row__main">
                  <Icon size={24} strokeWidth={1.8} className="feature-row__icon" aria-hidden="true" />
                  <h3 className="feature-row__title">{item.title}</h3>
                  <p className="feature-row__lead">{item.lead}</p>
                </div>
                <div className="feature-row__body">
                  <p className="feature-row__desc">{item.description}</p>
                  <ul className="feature-row__points">
                    {item.points.map((point) => (
                      <li key={point}>{point}</li>
                    ))}
                  </ul>
                </div>
              </li>
            )
          })}
        </ol>
      </div>
    </section>
  )
}
