import { Fragment, useState } from 'react'
import { Folder, Layers, Sparkles } from 'lucide-react'
import productDark from '../assets/product-dark.png'
import productLight from '../assets/product-light.png'
import { HERO_HIGHLIGHTS, LINKS, SCENARIOS, type ScenarioId } from '../data/content'
import type { PlatformDownloadLink, PrimaryDownloadState } from '../hooks/useReleaseDownload'
import type { VisitorOs } from '../lib/downloads'
import { DownloadButtons } from './DownloadButtons'

const SCENARIO_ICONS: Record<ScenarioId, typeof Sparkles> = {
  personal: Sparkles,
  client: Folder,
  operations: Layers,
}

interface HeroSectionProps {
  detectedOs: VisitorOs
  primaryDownload: PrimaryDownloadState
  macDownloads: {
    arm64: PlatformDownloadLink
    x64: PlatformDownloadLink
  }
  winDownload: PlatformDownloadLink
  platformLinks: PlatformDownloadLink[]
}

export function HeroSection({
  detectedOs,
  primaryDownload,
  macDownloads,
  winDownload,
  platformLinks,
}: HeroSectionProps) {
  const [activeScenario, setActiveScenario] = useState<ScenarioId>('personal')
  const currentScenario = SCENARIOS.find((item) => item.id === activeScenario) ?? SCENARIOS[0]!

  return (
    <section className="hero-section" id="product" aria-labelledby="hero-title">
      <div className="container">
        <div className="hero-copy">
          <p className="hero-eyebrow">
            <span className="hero-eyebrow__bar" aria-hidden="true" />
            给每一种工作，一个专属空间
          </p>

          <h1 className="hero-title" id="hero-title">
            不止一个账号，
            <br />
            更是一整个工作世界。
          </h1>

          <p className="hero-subtitle">
            在独立工作区之间自由切换，把工具、账号与灵感放回各自的位置。
          </p>

          <ul className="hero-highlights" aria-label="核心亮点">
            {HERO_HIGHLIGHTS.map((item) => (
              <li key={item} className="hero-highlights__item">
                {item}
              </li>
            ))}
          </ul>

          <div className="hero-actions">
            <DownloadButtons
              detectedOs={detectedOs}
              macDownloads={macDownloads}
              winDownload={winDownload}
            />

            <span className="hero-actions__divider" aria-hidden="true" />
            <span className="hero-meta">
              macOS / Windows · GPL v3 开源
              {primaryDownload.version ? ` · v${primaryDownload.version}` : ''}
            </span>
          </div>

          <p className="hero-download-links" aria-label="各平台安装包直链">
            <span className="download-links__prefix">全部版本：</span>
            {platformLinks.map((item, idx) => (
              <Fragment key={item.id}>
                {idx > 0 && (
                  <span className="download-links__sep" aria-hidden="true">
                    ·
                  </span>
                )}
                <a
                  href={item.href}
                  download={item.isDirect ? item.filename : undefined}
                  target={item.isDirect ? undefined : '_blank'}
                  rel={item.isDirect ? undefined : 'noopener noreferrer'}
                  className="download-links__item"
                >
                  {item.label}
                </a>
              </Fragment>
            ))}
            <span className="download-links__sep" aria-hidden="true">
              ·
            </span>
            <a
              href={LINKS.releases}
              target="_blank"
              rel="noopener noreferrer"
              className="download-links__item"
            >
              GitHub Releases ↗
            </a>
          </p>
        </div>
      </div>

      <div className="hero-stage">
        <div className="hero-backdrop" aria-hidden="true">
          <svg
            className="hero-backdrop__svg"
            viewBox="0 0 1440 760"
            preserveAspectRatio="none"
          >
            {/* Pistachio green organic sweep rising high on right */}
            <path
              d="M 690 190 C 930 20, 1240 -10, 1440 40 L 1440 620 C 1200 725, 890 750, 580 680 C 440 645, 510 315, 690 190 Z"
              fill="#DDE8C4"
            />
            {/* Soft lavender organic sweep cradling the dark window on left */}
            <path
              d="M 0 175 C 270 100, 580 150, 810 320 C 960 430, 890 660, 610 695 C 350 725, 150 670, 0 585 Z"
              fill="#E5E0F4"
            />
          </svg>
        </div>

        <div className="container">
          <div className={`hero-frames hero-frames--${activeScenario}`}>
            <figure className="hero-frame hero-frame--light">
              <img
                src={productLight}
                alt="Mulspace 浅色网站工作台界面，按客户分组与书签展示项目资源"
                width={2880}
                height={1920}
              />
            </figure>

            <figure className="hero-frame hero-frame--dark">
              <img
                src={productDark}
                alt="Mulspace 深色新标签工作台界面，显示独立左侧工作区栏、客户分组、最近收藏与速记"
                width={2880}
                height={1800}
              />
            </figure>
          </div>

          <div className="switcher-wrap">
            <div className="switcher-pills" role="tablist" aria-label="使用场景预览">
              {SCENARIOS.map((item) => {
                const Icon = SCENARIO_ICONS[item.id]
                const isSelected = activeScenario === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    id={`tab-${item.id}`}
                    aria-selected={isSelected}
                    className={`switcher-tab ${isSelected ? 'is-active' : ''}`}
                    onClick={() => setActiveScenario(item.id)}
                  >
                    <Icon size={17} strokeWidth={2} aria-hidden="true" />
                    <span>{item.name}</span>
                  </button>
                )
              })}
            </div>

            <p className="switcher-caption" aria-live="polite">
              {currentScenario.stageNote}
            </p>
          </div>
        </div>
      </div>
    </section>
  )
}
