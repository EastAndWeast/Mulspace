import { ArrowRight } from 'lucide-react'
import { LINKS } from '../data/content'
import { GUIDES, HOMEPAGE_FAQS } from '../data/guides'

export function FaqSection() {
  return (
    <section className="faq-section" id="faq" aria-labelledby="faq-heading">
      <div className="container">
        <div className="faq-layout">
          <div>
            <p className="features-eyebrow">
              <span className="hero-eyebrow__bar" aria-hidden="true" />
              常见问题
            </p>
            <h2 className="section-heading" id="faq-heading">
              先把关心的
              <br />
              问题说清楚。
            </h2>
          </div>

          <dl className="faq-list">
            {HOMEPAGE_FAQS.map((item) => (
              <div key={item.question} className="faq-item">
                <dt className="faq-item__q">{item.question}</dt>
                <dd className="faq-item__a">{item.answer}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="home-guides" aria-labelledby="home-guides-heading">
          <div className="home-guides__head">
            <h3 className="home-guides__title" id="home-guides-heading">
              实用指南
            </h3>
            <a href="/guides" className="home-guides__more">
              <span>查看全部指南</span>
              <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
            </a>
          </div>

          <ul className="home-guides__grid">
            {GUIDES.map((guide) => (
              <li key={guide.slug} className="home-guides__item">
                <a href={guide.path} className="home-guides__link">
                  <span className="home-guides__name">{guide.title}</span>
                  <span className="home-guides__desc">{guide.shortTitle}</span>
                </a>
              </li>
            ))}
          </ul>

          <div className="guide-verify-strip" aria-label="公开可核验信息">
            <span className="guide-verify-strip__label">公开可核验：</span>
            <a href={LINKS.repo} target="_blank" rel="noopener noreferrer" className="download-links__item">
              GitHub 源码仓库 ↗
            </a>
            <span className="download-links__sep" aria-hidden="true">·</span>
            <a href={LINKS.releases} target="_blank" rel="noopener noreferrer" className="download-links__item">
              版本发布记录 ↗
            </a>
            <span className="download-links__sep" aria-hidden="true">·</span>
            <a href={LINKS.privacy} target="_blank" rel="noopener noreferrer" className="download-links__item">
              隐私政策 ↗
            </a>
            <span className="download-links__sep" aria-hidden="true">·</span>
            <a href={LINKS.license} target="_blank" rel="noopener noreferrer" className="download-links__item">
              GPL-3.0 开源协议 ↗
            </a>
          </div>
        </div>
      </div>
    </section>
  )
}
