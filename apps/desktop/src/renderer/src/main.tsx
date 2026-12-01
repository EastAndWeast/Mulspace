import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@wb/ui-kit/styles.css'
import './styles/shell.css'
import './styles/new-tab.css'
import { App } from './App.js'
import { ErrorBoundary } from './components/ErrorBoundary.js'
import { OmniboxPopupApp } from './components/OmniboxPopupApp.js'

const isOmniboxSurface =
  new URLSearchParams(window.location.search).get('surface') === 'omnibox'

if (isOmniboxSurface) {
  document.documentElement.classList.add('wb-omnibox-surface')
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>{isOmniboxSurface ? <OmniboxPopupApp /> : <App />}</ErrorBoundary>
  </StrictMode>,
)
