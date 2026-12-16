import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@wb/ui-kit/styles.css'
import './styles/shell.css'
import './styles/new-tab.css'
import { App } from './App.js'
import { ErrorBoundary } from './components/ErrorBoundary.js'
import { MeetingOverlayApp } from './components/MeetingOverlayApp.js'
import { OmniboxPopupApp } from './components/OmniboxPopupApp.js'

const surface = new URLSearchParams(window.location.search).get('surface')
const isOmniboxSurface = surface === 'omnibox'
const isMeetingOverlaySurface = surface === 'meeting-overlay'

if (isOmniboxSurface) {
  document.documentElement.classList.add('wb-omnibox-surface')
}
if (isMeetingOverlaySurface) {
  document.documentElement.classList.add('wb-meeting-overlay-surface')
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {isOmniboxSurface ? (
        <OmniboxPopupApp />
      ) : isMeetingOverlaySurface ? (
        <MeetingOverlayApp />
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </StrictMode>,
)
