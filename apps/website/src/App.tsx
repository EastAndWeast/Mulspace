import { Navbar } from './components/Navbar'
import { HeroSection } from './components/HeroSection'
import { FeaturesSection } from './components/FeaturesSection'
import { ScenariosSection } from './components/ScenariosSection'
import { AiSection } from './components/AiSection'
import { FaqSection } from './components/FaqSection'
import { FooterSection } from './components/FooterSection'
import { GuidesIndexPage } from './components/GuidesIndexPage'
import { GuideDetailPage } from './components/GuideDetailPage'
import { getGuideBySlug, normalizeRoutePath } from './data/guides'
import { useReleaseDownload } from './hooks/useReleaseDownload'

interface AppProps {
  pathname?: string
}

export function App({ pathname }: AppProps) {
  const { detectedOs, primaryDownload, macDownloads, winDownload, platformLinks } =
    useReleaseDownload()

  const currentPath = normalizeRoutePath(
    pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/'),
  )
  const isHome = currentPath === '/'
  const guideSlug = currentPath.startsWith('/guides/')
    ? currentPath.slice('/guides/'.length)
    : undefined
  const activeGuide = guideSlug ? getGuideBySlug(guideSlug) : undefined

  return (
    <>
      <Navbar detectedOs={detectedOs} primaryDownload={primaryDownload} isHome={isHome} />
      <main>
        {isHome ? (
          <>
            <HeroSection
              detectedOs={detectedOs}
              primaryDownload={primaryDownload}
              macDownloads={macDownloads}
              winDownload={winDownload}
              platformLinks={platformLinks}
            />
            <FeaturesSection />
            <ScenariosSection />
            <AiSection />
            <FaqSection />
          </>
        ) : activeGuide ? (
          <GuideDetailPage
            guide={activeGuide}
            detectedOs={detectedOs}
            macDownloads={macDownloads}
            winDownload={winDownload}
          />
        ) : (
          <GuidesIndexPage />
        )}
      </main>
      <FooterSection
        detectedOs={detectedOs}
        macDownloads={macDownloads}
        winDownload={winDownload}
        platformLinks={platformLinks}
        isHome={isHome}
      />
    </>
  )
}
