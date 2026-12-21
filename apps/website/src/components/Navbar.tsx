import { useState } from 'react'
import { Menu, X } from 'lucide-react'
import brandIcon from '../assets/icon.svg'
import { LINKS } from '../data/content'
import type { PrimaryDownloadState } from '../hooks/useReleaseDownload'
import type { VisitorOs } from '../lib/downloads'

interface NavbarProps {
  detectedOs: VisitorOs
  primaryDownload: PrimaryDownloadState
  isHome?: boolean
}

export function Navbar({ detectedOs, primaryDownload, isHome = true }: NavbarProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const useDirectNavDownload = detectedOs === 'windows' && primaryDownload.isDirect
  const homePrefix = isHome ? '' : '/'

  return (
    <header className="site-header" id="top">
      <div className="container">
        <nav className="site-nav" aria-label="主导航">
          <a href={isHome ? '#top' : '/'} className="brand-link">
            <img src={brandIcon} alt="Mulspace 标志" className="brand-icon" width={38} height={38} />
            <span className="brand-name">Mulspace</span>
          </a>

          <div className="nav-actions">
            <div className="nav-links">
              <a href={`${homePrefix}#product`} className="nav-link">
                产品
              </a>
              <a href={`${homePrefix}#scenarios`} className="nav-link">
                工作场景
              </a>
              <a href="/guides" className="nav-link">
                指南
              </a>
              <a
                href={LINKS.repo}
                target="_blank"
                rel="noopener noreferrer"
                className="nav-link"
              >
                开源
              </a>
            </div>

            <a
              href={useDirectNavDownload ? primaryDownload.href : `${homePrefix}#product`}
              download={useDirectNavDownload ? primaryDownload.filename : undefined}
              className="btn-dark btn-dark--nav"
            >
              下载浏览器
            </a>

            <button
              type="button"
              className="mobile-menu-toggle"
              aria-expanded={menuOpen}
              aria-controls="mobile-nav-drawer"
              aria-label={menuOpen ? '关闭导航菜单' : '打开导航菜单'}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {menuOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
            </button>
          </div>
        </nav>

        {menuOpen && (
          <div id="mobile-nav-drawer" className="mobile-drawer">
            <div className="mobile-drawer__list">
              <a
                href={`${homePrefix}#product`}
                className="mobile-drawer__link"
                onClick={() => setMenuOpen(false)}
              >
                产品
              </a>
              <a
                href={`${homePrefix}#scenarios`}
                className="mobile-drawer__link"
                onClick={() => setMenuOpen(false)}
              >
                工作场景
              </a>
              <a
                href="/guides"
                className="mobile-drawer__link"
                onClick={() => setMenuOpen(false)}
              >
                使用指南
              </a>
              <a
                href={LINKS.repo}
                target="_blank"
                rel="noopener noreferrer"
                className="mobile-drawer__link"
                onClick={() => setMenuOpen(false)}
              >
                开源（GitHub）
              </a>
            </div>
          </div>
        )}
      </div>
    </header>
  )
}
