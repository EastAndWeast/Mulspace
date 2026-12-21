import { ArrowRight } from 'lucide-react'
import { LINKS } from '../data/content'
import { GUIDES } from '../data/guides'

export function GuidesIndexPage() {
  return (
    <section className="guide-page" aria-labelledby="guides-title">
      <div className="container">
        <nav className="guide-breadcrumb" aria-label="面包屑导航">
          <a href="/">首页</a>
          <span aria-hidden="true">/</span>
          <span>使用指南</span>
        </nav>

        <header className="guide-header">
          <p className="features-eyebrow">
            <span className="hero-eyebrow__bar" aria-hidden="true" />
            使用指南与常见问题
          </p>
          <h1 className="guide-title" id="guides-title">
            Mulspace 使用指南
          </h1>
          <p className="guide-intro">
            用直白的话讲清楚多账号登录、避免串号、按空间设置代理和空间隔离 AI 助手。所有内容都基于 Mulspace 已实现的真实功能，不放虚构数字。
          </p>
        </header>

        <ol className="guides-index-list">
          {GUIDES.map((guide, index) => (
            <li key={guide.slug} className="guides-index-item">
              <a href={guide.path} className="guides-index-link">
                <span className="guides-index-num" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <div className="guides-index-body">
                  <h2 className="guides-index-title">{guide.title}</h2>
                  <p className="guides-index-answer">{guide.directAnswer}</p>
                  <span className="guides-index-cta">
                    <span>阅读指南</span>
                    <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />
                  </span>
                </div>
              </a>
            </li>
          ))}
        </ol>

        <aside className="guide-verify-box" aria-labelledby="verify-heading">
          <h2 className="guide-verify-box__title" id="verify-heading">
            公开可核验信息
          </h2>
          <p className="guide-verify-box__desc">
            Mulspace 是开源免费的桌面浏览器（支持 macOS 与 Windows），不收集遥测或使用统计。你可以直接查看以下原始文件：
          </p>
          <ul className="guide-verify-box__links">
            <li>
              <a href={LINKS.repo} target="_blank" rel="noopener noreferrer" className="download-links__item">
                GitHub 源码仓库 (EastAndWeast/Mulspace) ↗
              </a>
            </li>
            <li>
              <a href={LINKS.releases} target="_blank" rel="noopener noreferrer" className="download-links__item">
                GitHub Releases 版本发布与下载 ↗
              </a>
            </li>
            <li>
              <a href={LINKS.privacy} target="_blank" rel="noopener noreferrer" className="download-links__item">
                隐私政策 (PRIVACY.md) ↗
              </a>
            </li>
            <li>
              <a href={LINKS.license} target="_blank" rel="noopener noreferrer" className="download-links__item">
                开源许可证 (GNU GPL-3.0) ↗
              </a>
            </li>
          </ul>
        </aside>
      </div>
    </section>
  )
}
