import { StrictMode } from 'react'
import { renderToString } from 'react-dom/server'
import { App } from './App'
import { ALL_PRERENDER_ROUTES, getRouteSeoMeta, type RouteSeoMeta } from './lib/seo'

export { ALL_PRERENDER_ROUTES }

export function renderRoute(
  pathname: string,
  appVersion = '1.0.11',
): { html: string; seo: RouteSeoMeta } {
  const seo = getRouteSeoMeta(pathname, appVersion)
  const html = renderToString(
    <StrictMode>
      <App pathname={seo.path} />
    </StrictMode>,
  )
  return { html, seo }
}
