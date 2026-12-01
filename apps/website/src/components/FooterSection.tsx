import { Fragment } from 'react'
import { ArrowUpRight, Download } from 'lucide-react'
import { LINKS } from '../data/content'
import type { PlatformDownloadLink, PrimaryDownloadState } from '../hooks/useReleaseDownload'

interface FooterSectionProps {
  primaryDownload: PrimaryDownloadState
  platformLinks: PlatformDownloadLink[]
}

export function FooterSection({ primaryDownload, platformLinks }: FooterSectionProps) {
  return (
    <section className="footer-section" aria-labelledby="cta-heading">
      <div className="container">
        <h2 className="footer-cta-title" id="cta-heading">
          为你的下一个工作空间，留个位置。
        </h2>

        <div className="footer-cta-action">
          <a
            href={primaryDownload.href}
            download={primaryDownload.isDirect ? primaryDownload.filename : undefined}
            target={primaryDownload.isDirect ? undefined : '_blank'}
            rel={primaryDownload.isDirect ? undefined : 'noopener noreferrer'}
            className="btn-dark btn-dark--hero"
          >
            <span>{primaryDownload.label}</span>
            {primaryDownload.isDirect ? (
              <Download size={18} strokeWidth={2.2} aria-hidden="true" />
            ) : (
              <ArrowUpRight size={18} strokeWidth={2.2} aria-hidden="true" />
            )}
          </a>
        </div>

        <p className="footer-download-links" aria-label="其他平台下载">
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

        <footer className="site-footer">
          <a href="#top" className="site-footer__link">
            Mulspace
          </a>
          <span className="site-footer__sep" aria-hidden="true">
            |
          </span>
          <a
            href={LINKS.repo}
            target="_blank"
            rel="noopener noreferrer"
            className="site-footer__link"
          >
            GitHub
          </a>
          <span className="site-footer__sep" aria-hidden="true">
            |
          </span>
          <a
            href={LINKS.privacy}
            target="_blank"
            rel="noopener noreferrer"
            className="site-footer__link"
          >
            隐私政策
          </a>
          <span className="site-footer__sep" aria-hidden="true">
            |
          </span>
          <a
            href={LINKS.license}
            target="_blank"
            rel="noopener noreferrer"
            className="site-footer__link"
          >
            GPL-3.0
          </a>
        </footer>
      </div>
    </section>
  )
}
