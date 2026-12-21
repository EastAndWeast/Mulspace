import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const websiteDir = resolve(__dirname, '..')
const distDir = join(websiteDir, 'dist')
const ssrDir = join(websiteDir, 'dist-ssr')
const rootPkgPath = resolve(websiteDir, '../../package.json')
const SITE_URL = 'https://mulspace.tianao1128.top'
const LAST_MOD = '2026-12-21'

function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeHtmlText(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function buildHeadTags(seo) {
  const jsonLdScripts = seo.jsonLd.map((schema) => {
    const serialized = JSON.stringify(schema).replace(/</g, '\\u003c')
    return `    <script type="application/ld+json">${serialized}</script>`
  })

  return [
    `    <link rel="canonical" href="${escapeHtmlAttr(seo.canonicalUrl)}" />`,
    `    <meta name="robots" content="index, follow" />`,
    `    <meta property="og:title" content="${escapeHtmlAttr(seo.title)}" />`,
    `    <meta property="og:description" content="${escapeHtmlAttr(seo.description)}" />`,
    `    <meta property="og:url" content="${escapeHtmlAttr(seo.canonicalUrl)}" />`,
    `    <meta property="og:type" content="${escapeHtmlAttr(seo.ogType)}" />`,
    `    <meta property="og:site_name" content="Mulspace" />`,
    `    <meta property="og:locale" content="zh_CN" />`,
    `    <meta property="og:image" content="${escapeHtmlAttr(seo.ogImage)}" />`,
    `    <meta name="twitter:card" content="summary_large_image" />`,
    `    <meta name="twitter:title" content="${escapeHtmlAttr(seo.title)}" />`,
    `    <meta name="twitter:description" content="${escapeHtmlAttr(seo.description)}" />`,
    `    <meta name="twitter:image" content="${escapeHtmlAttr(seo.ogImage)}" />`,
    ...jsonLdScripts,
  ].join('\n')
}

function buildSitemapXml(routes) {
  const urls = routes.map((route) => {
    const loc = route === '/' ? `${SITE_URL}/` : `${SITE_URL}${route}`
    const priority = route === '/' ? '1.0' : route === '/guides' ? '0.8' : '0.7'
    const changefreq = route === '/' ? 'weekly' : 'monthly'
    return [
      '  <url>',
      `    <loc>${escapeHtmlText(loc)}</loc>`,
      `    <lastmod>${LAST_MOD}</lastmod>`,
      `    <changefreq>${changefreq}</changefreq>`,
      `    <priority>${priority}</priority>`,
      '  </url>',
    ].join('\n')
  })

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n')
}

async function verifyAssetPathsExist(html, route) {
  const matches = html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)
  for (const match of matches) {
    const assetPath = match[1]
    const absPath = join(distDir, assetPath.slice(1))
    try {
      await access(absPath)
    } catch {
      throw new Error(`Prerender verification failed for ${route}: missing asset ${assetPath}`)
    }
  }
}

async function main() {
  let appVersion = '1.0.11'
  try {
    const rootPkg = JSON.parse(await readFile(rootPkgPath, 'utf8'))
    if (typeof rootPkg.version === 'string' && rootPkg.version.trim()) {
      appVersion = rootPkg.version.trim()
    }
  } catch {
    // Use fallback version when root package.json cannot be read
  }

  const template = await readFile(join(distDir, 'index.html'), 'utf8')
  const ssrEntryUrl = pathToFileURL(join(ssrDir, 'entry-server.js')).href
  const { ALL_PRERENDER_ROUTES, renderRoute } = await import(ssrEntryUrl)

  for (const route of ALL_PRERENDER_ROUTES) {
    const { html: appHtml, seo } = renderRoute(route, appVersion)
    let pageHtml = template
    pageHtml = pageHtml.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtmlText(seo.title)}</title>`)
    pageHtml = pageHtml.replace(
      /<meta\s+name="description"\s+content="[\s\S]*?"\s*\/>/,
      `<meta name="description" content="${escapeHtmlAttr(seo.description)}" />`,
    )
    pageHtml = pageHtml.replace('<!--head-tags-->', buildHeadTags(seo))
    pageHtml = pageHtml.replace('<!--app-html-->', appHtml)

    await verifyAssetPathsExist(pageHtml, route)

    const outPath =
      route === '/' ? join(distDir, 'index.html') : join(distDir, route.slice(1), 'index.html')
    await mkdir(dirname(outPath), { recursive: true })
    await writeFile(outPath, pageHtml, 'utf8')
    console.log(`[prerender] wrote ${outPath.replace(websiteDir + '/', '')} (${pageHtml.length} bytes)`)
  }

  const sitemapXml = buildSitemapXml(ALL_PRERENDER_ROUTES)
  await writeFile(join(distDir, 'sitemap.xml'), sitemapXml, 'utf8')
  console.log(`[prerender] wrote dist/sitemap.xml (${ALL_PRERENDER_ROUTES.length} URLs)`)

  await rm(ssrDir, { recursive: true, force: true })
}

main().catch((error) => {
  console.error('[prerender] failed:', error)
  process.exit(1)
})
