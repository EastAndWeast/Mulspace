import { ArrowLeft, ArrowRight } from 'lucide-react'
import { getGuideBySlug, type GuideArticle } from '../data/guides'
import type { PlatformDownloadLink } from '../hooks/useReleaseDownload'
import type { VisitorOs } from '../lib/downloads'
import { DownloadButtons } from './DownloadButtons'
import { ScenarioVisual, type ScenarioVisualVariant } from './ScenarioVisuals'

const GUIDE_VISUAL_MAP: Record<string, ScenarioVisualVariant> = {
  'multi-account-same-site': 'operations',
  'avoid-account-mixup': 'workspace',
  'foreign-trade-chat-translation': 'client',
  'google-meet-bilingual-captions': 'meeting',
}

interface GuideDetailPageProps {
  guide: GuideArticle
  detectedOs: VisitorOs
  macDownloads: {
    arm64: PlatformDownloadLink
    x64: PlatformDownloadLink
  }
  winDownload: PlatformDownloadLink
}

export function GuideDetailPage({
  guide,
  detectedOs,
  macDownloads,
  winDownload,
}: GuideDetailPageProps) {
  const related = guide.relatedSlugs
    .map((slug) => getGuideBySlug(slug))
    .filter((item): item is GuideArticle => Boolean(item))
  const visualVariant = GUIDE_VISUAL_MAP[guide.slug]

  return (
    <article className="guide-page" aria-labelledby="guide-article-title">
      <div className="container">
        <div className="guide-article-wrap">
          <nav className="guide-breadcrumb" aria-label="面包屑导航">
            <a href="/">首页</a>
            <span aria-hidden="true">/</span>
            <a href="/guides">使用指南</a>
            <span aria-hidden="true">/</span>
            <span>{guide.shortTitle}</span>
          </nav>

          <header className="guide-header">
            <p className="guide-meta">更新于 {guide.updatedAt} · 基于 Mulspace 实际功能整理</p>
            <h1 className="guide-title" id="guide-article-title">
              {guide.title}
            </h1>
          </header>

          <div className="guide-answer-box" role="note" aria-label="直接结论">
            <span className="guide-answer-box__label">直接结论</span>
            <p className="guide-answer-box__text">{guide.directAnswer}</p>
          </div>

          {visualVariant && (
            <div className="guide-visual-wrap">
              <ScenarioVisual variant={visualVariant} />
            </div>
          )}

          <div className="guide-prose">
            {guide.sections.map((section) => (
              <section key={section.heading} className="guide-prose__section">
                <h2>{section.heading}</h2>
                {section.paragraphs.map((p) => (
                  <p key={p}>{p}</p>
                ))}
                {section.bullets && (
                  <ul>
                    {section.bullets.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                )}
              </section>
            ))}

            <section className="guide-prose__section" aria-labelledby="guide-faq-heading">
              <h2 id="guide-faq-heading">常见问题</h2>
              <dl className="guide-faq-list">
                {guide.faqs.map((item) => (
                  <div key={item.question} className="faq-item">
                    <dt className="faq-item__q">{item.question}</dt>
                    <dd className="faq-item__a">{item.answer}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>

          <div className="guide-download-bar">
            <div>
              <p className="guide-download-bar__title">免费下载体验 Mulspace</p>
              <p className="guide-download-bar__sub">支持 macOS（Apple 芯片 / Intel）与 Windows（x64），开源免费。</p>
            </div>
            <div className="guide-download-bar__actions">
              <DownloadButtons
                detectedOs={detectedOs}
                macDownloads={macDownloads}
                winDownload={winDownload}
              />
            </div>
          </div>

          {related.length > 0 && (
            <aside className="guide-related" aria-labelledby="related-guides-heading">
              <h2 className="guide-related__title" id="related-guides-heading">
                相关指南
              </h2>
              <ul className="guide-related__list">
                {related.map((item) => (
                  <li key={item.slug}>
                    <a href={item.path} className="guide-related__link">
                      <span>{item.title}</span>
                      <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ul>
            </aside>
          )}

          <div className="guide-back-row">
            <a href="/guides" className="home-guides__more">
              <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" />
              <span>返回使用指南列表</span>
            </a>
            <a href="/" className="home-guides__more">
              <span>返回官网首页</span>
            </a>
          </div>
        </div>
      </div>
    </article>
  )
}
