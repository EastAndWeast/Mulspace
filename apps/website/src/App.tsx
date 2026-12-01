import { Navbar } from './components/Navbar'
import { HeroSection } from './components/HeroSection'
import { ScenariosSection } from './components/ScenariosSection'
import { AiSection } from './components/AiSection'
import { FooterSection } from './components/FooterSection'
import { useReleaseDownload } from './hooks/useReleaseDownload'

export function App() {
  const { primaryDownload, platformLinks } = useReleaseDownload()

  return (
    <>
      <Navbar primaryDownload={primaryDownload} />
      <main>
        <HeroSection primaryDownload={primaryDownload} platformLinks={platformLinks} />
        <ScenariosSection />
        <AiSection />
      </main>
      <FooterSection primaryDownload={primaryDownload} platformLinks={platformLinks} />
    </>
  )
}
