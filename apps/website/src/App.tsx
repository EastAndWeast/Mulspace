import { Navbar } from './components/Navbar'
import { HeroSection } from './components/HeroSection'
import { FeaturesSection } from './components/FeaturesSection'
import { ScenariosSection } from './components/ScenariosSection'
import { AiSection } from './components/AiSection'
import { FooterSection } from './components/FooterSection'
import { useReleaseDownload } from './hooks/useReleaseDownload'

export function App() {
  const { detectedOs, primaryDownload, macDownloads, winDownload, platformLinks } =
    useReleaseDownload()

  return (
    <>
      <Navbar detectedOs={detectedOs} primaryDownload={primaryDownload} />
      <main>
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
      </main>
      <FooterSection
        detectedOs={detectedOs}
        macDownloads={macDownloads}
        winDownload={winDownload}
        platformLinks={platformLinks}
      />
    </>
  )
}
