import { StrictMode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/global.css'
import { App } from './App'

const rootEl = document.getElementById('root')!
const app = (
  <StrictMode>
    <App pathname={window.location.pathname} />
  </StrictMode>
)

// Hydrate when HTML was statically prerendered (skip if only placeholder comment exists in dev).
const hasPrerenderedElement = Array.from(rootEl.childNodes).some(
  (node) => node.nodeType === Node.ELEMENT_NODE,
)

if (hasPrerenderedElement) {
  hydrateRoot(rootEl, app)
} else {
  createRoot(rootEl).render(app)
}
