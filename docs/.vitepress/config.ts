import type { HeadConfig } from 'vitepress'

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type DefaultTheme, defineConfig } from 'vitepress'

import { HOME_PAGE, type LlmsSection, llmsFiles } from './llms.ts'
import { repositoryLinks } from './repository-links.ts'

const GITHUB_URL = 'https://github.com/znight-org/znight'
const TITLE = 'Znight'
const TAGLINE = 'Compile-time dependency injection for TypeScript'
const DESCRIPTION =
  'Znight is a TypeScript backend framework with compile-time dependency injection: a compiler resolves and validates your providers at build time, the runtime only runs generated factories.'

/** `docs/` (VitePress source directory) and the repository root. */
const docsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(docsDir, '..')

/**
 * Deployment settings, all optional:
 * - `ZNIGHT_DOCS_BASE`: public base path (e.g. `/znight/` for the GitHub Pages project site, set by docs.yml);
 * - `ZNIGHT_DOCS_URL`: origin of the site, without the base path (e.g. `https://znight-org.github.io`,
 *   set by docs.yml), used for absolute Open Graph URLs and the sitemap.
 */
const base = normalizeBase(process.env.ZNIGHT_DOCS_BASE)
const siteUrl = process.env.ZNIGHT_DOCS_URL?.replace(/\/+$/, '')

const version = readVersion()
const socialImage = absoluteUrl('social-preview.png')

export default defineConfig({
  lang: 'en-US',
  title: TITLE,
  description: DESCRIPTION,
  base,
  cleanUrls: true,
  lastUpdated: true,
  // The architecture specification lives in docs/internals (normative, edited with the code);
  // it is rendered as the "Contributing → Architecture" page.
  rewrites: {
    'internals/:page': 'contributing/:page',
  },
  sitemap: siteUrl === undefined ? undefined : { hostname: `${siteUrl}${base}` },

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }],
    ['link', { rel: 'icon', type: 'image/png', sizes: '32x32', href: `${base}favicon-32.png` }],
    ['link', { rel: 'apple-touch-icon', sizes: '512x512', href: `${base}mark-512.png` }],
    ['meta', { name: 'theme-color', content: '#3E7BFA' }],
    // Google Search Console ownership of https://znight-org.github.io/znight/ (a public token)
    ['meta', { name: 'google-site-verification', content: 'c7L3QAq2LB23ZR08l7tCM8GvxlaEIIgTdWPZO9-FUUc' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: TITLE }],
    ['meta', { property: 'og:image', content: socialImage }],
    ['meta', { property: 'og:image:width', content: '1280' }],
    ['meta', { property: 'og:image:height', content: '640' }],
    ['meta', { property: 'og:image:alt', content: `${TITLE}: ${TAGLINE}` }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:image', content: socialImage }],
  ],

  transformHead({ pageData }): HeadConfig[] {
    const title = pageData.frontmatter.layout === 'home' ? `${TITLE}: ${TAGLINE}` : `${pageData.title} | ${TITLE}`
    const description = pageData.description || DESCRIPTION
    const head: HeadConfig[] = [
      ['meta', { property: 'og:title', content: title }],
      ['meta', { property: 'og:description', content: description }],
      ['meta', { name: 'twitter:title', content: title }],
      ['meta', { name: 'twitter:description', content: description }],
    ]
    if (siteUrl !== undefined) {
      const page = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')
      const url = `${siteUrl}${base}${page}`
      // one URL per page for search engines (cleanUrls also serves `page.html`)
      head.push(['link', { rel: 'canonical', href: url }], ['meta', { property: 'og:url', content: url }])
    }
    // for AI agents (https://llmstxt.org): the index of the site and the Markdown version of the page
    head.push(['link', { rel: 'describedby', type: 'text/plain', href: absoluteUrl('llms.txt') }])
    if (pageData.relativePath !== HOME_PAGE && pageData.isNotFound !== true) {
      head.push(['link', { rel: 'alternate', type: 'text/markdown', href: absoluteUrl(pageData.relativePath) }])
    }
    return head
  },

  buildEnd({ outDir, pages, rewrites }) {
    const files = llmsFiles({
      docsDir,
      repoRoot,
      githubUrl: GITHUB_URL,
      site: absoluteUrl(''),
      title: TITLE,
      summary: DESCRIPTION,
      notes: llmsNotes(),
      sections: llmsSections(),
      pages,
      rewrites: rewrites.map,
    })
    for (const [path, content] of files) {
      const file = join(outDir, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content)
    }
  },

  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
    config(md) {
      md.use(repositoryLinks, { docsDir, repoRoot, githubUrl: GITHUB_URL })
    },
  },

  themeConfig: {
    logo: { src: '/mark.svg', alt: TITLE },
    siteTitle: TITLE,
    nav: nav(),
    sidebar: {
      '/guide/': sidebarGuide(),
      '/examples': sidebarGuide(),
      '/benchmarks': sidebarGuide(),
      '/roadmap': sidebarGuide(),
      '/contributing/': sidebarGuide(),
      '/packages/': sidebarPackages(),
      '/reference/': sidebarReference(),
    },
    editLink: {
      pattern: `${GITHUB_URL}/edit/main/docs/:path`,
      text: 'Edit this page on GitHub',
    },
    lastUpdated: {
      text: 'Last updated',
      formatOptions: { dateStyle: 'medium' },
    },
    outline: { level: [2, 3] },
    search: { provider: 'local' },
    externalLinkIcon: true,
    footer: {
      message: `Released under the <a href="${GITHUB_URL}/blob/main/LICENSE">MIT License</a>.`,
      copyright: 'Copyright © 2026-present Ugho STEPHAN and the Znight contributors',
    },
  },
})

function nav(): DefaultTheme.NavItem[] {
  return [
    { text: 'Guide', link: '/guide/introduction', activeMatch: '^/guide/' },
    { text: 'Examples', link: '/examples', activeMatch: '^/examples' },
    { text: 'Packages', link: '/packages/', activeMatch: '^/packages/' },
    {
      text: 'Reference',
      activeMatch: '^/reference/',
      items: [
        { text: 'Error codes', link: '/reference/error-codes' },
        { text: 'Decorators', link: '/reference/decorators' },
        { text: 'Architecture specification', link: '/contributing/architecture' },
      ],
    },
    {
      text: `v${version}`,
      items: [
        { text: 'Roadmap', link: '/roadmap' },
        { text: 'Contributing', link: '/contributing/' },
        { text: 'Releases', link: `${GITHUB_URL}/releases` },
        { text: 'Issues', link: `${GITHUB_URL}/issues` },
      ],
    },
    { text: 'GitHub', link: GITHUB_URL },
  ]
}

function sidebarGuide(): DefaultTheme.SidebarItem[] {
  return [
    {
      text: 'Getting started',
      items: [
        { text: 'Introduction', link: '/guide/introduction' },
        { text: 'Getting started', link: '/guide/getting-started' },
        { text: 'Project structure', link: '/guide/project-structure' },
        { text: 'Migrating from NestJS', link: '/guide/migrating-from-nestjs' },
        { text: 'Examples', link: '/examples' },
        { text: 'Benchmarks', link: '/benchmarks' },
      ],
    },
    {
      text: 'Essentials',
      items: [
        { text: 'Automatic wiring (no modules)', link: '/guide/automatic-wiring' },
        { text: 'Dependency injection', link: '/guide/dependency-injection' },
        { text: 'Scopes', link: '/guide/scopes' },
        { text: 'Lifecycle', link: '/guide/lifecycle' },
        { text: 'Configuration', link: '/guide/configuration' },
        { text: 'Validation', link: '/guide/validation' },
        { text: 'The compiler', link: '/guide/compiler' },
      ],
    },
    {
      text: 'HTTP APIs',
      items: [
        { text: 'Controllers and routes', link: '/guide/http' },
        { text: 'Files and streaming', link: '/guide/files-and-streaming' },
        { text: 'Security', link: '/guide/security' },
        { text: 'OpenAPI', link: '/guide/openapi' },
        { text: 'GraphQL', link: '/guide/graphql' },
        { text: 'WebSockets', link: '/guide/websockets' },
      ],
    },
    {
      text: 'Messaging and background work',
      items: [
        { text: 'Messaging', link: '/guide/messaging' },
        { text: 'Application events', link: '/guide/events' },
        { text: 'Scheduling', link: '/guide/scheduling' },
      ],
    },
    {
      text: 'Data and operations',
      items: [
        { text: 'Data access', link: '/guide/data-access' },
        { text: 'Caching', link: '/guide/caching' },
        { text: 'Observability', link: '/guide/observability' },
        { text: 'Testing', link: '/guide/testing' },
        { text: 'Deployment', link: '/guide/deployment' },
        { text: 'Cloudflare Workers', link: '/guide/cloudflare-workers' },
      ],
    },
    {
      text: 'Advanced',
      collapsed: true,
      items: [
        { text: 'Plugins & hooks', link: '/guide/plugins' },
        { text: 'Method interceptors (AOP)', link: '/guide/aop' },
        { text: 'Custom parameter decorators', link: '/guide/custom-parameters' },
      ],
    },
    {
      text: 'Project',
      collapsed: true,
      items: [
        { text: 'Roadmap', link: '/roadmap' },
        { text: 'Contributing guide', link: '/contributing/' },
        { text: 'Architecture', link: '/contributing/architecture' },
      ],
    },
  ]
}

function sidebarPackages(): DefaultTheme.SidebarItem[] {
  return [
    {
      text: 'Packages',
      items: [{ text: 'Overview', link: '/packages/' }],
    },
    {
      text: 'Foundation',
      items: [
        { text: '@znight/core', link: '/packages/core' },
        { text: '@znight/compiler', link: '/packages/compiler' },
      ],
    },
    {
      text: 'Features',
      items: [
        { text: '@znight/http', link: '/packages/http' },
        { text: '@znight/openapi', link: '/packages/openapi' },
        { text: '@znight/graphql', link: '/packages/graphql' },
        { text: '@znight/websocket', link: '/packages/websocket' },
        { text: '@znight/messaging', link: '/packages/messaging' },
        { text: '@znight/schedule', link: '/packages/schedule' },
        { text: '@znight/events', link: '/packages/events' },
        { text: '@znight/cache', link: '/packages/cache' },
        { text: '@znight/config', link: '/packages/config' },
        { text: '@znight/observability', link: '/packages/observability' },
        { text: '@znight/cloudflare', link: '/packages/cloudflare' },
      ],
    },
    {
      text: 'Tooling',
      items: [
        { text: '@znight/testing', link: '/packages/testing' },
        { text: '@znight/cli', link: '/packages/cli' },
      ],
    },
  ]
}

function sidebarReference(): DefaultTheme.SidebarItem[] {
  return [
    {
      text: 'Reference',
      items: [
        { text: 'Error codes', link: '/reference/error-codes' },
        { text: 'Decorators', link: '/reference/decorators' },
        { text: 'Architecture specification', link: '/contributing/architecture' },
      ],
    },
  ]
}

/** The sections of `llms.txt`: the sidebars, each page once. */
function llmsSections(): LlmsSection[] {
  const guide = sidebarGuide()
  const project = guide.find(group => group.text === 'Project')?.items ?? []
  const isProject = (link: string | undefined): boolean => project.some(page => page.link === link)
  return [
    ...guide
      .filter(group => group.text !== 'Project')
      .map(({ text = '', items = [] }) => ({ title: text, pages: items })),
    { title: 'Packages', pages: sidebarPackages().flatMap(group => group.items ?? []) },
    {
      title: 'Reference',
      pages: sidebarReference()
        .flatMap(group => group.items ?? [])
        .filter(page => !isProject(page.link)),
    },
    {
      title: 'Project',
      summary:
        'About Znight itself: not needed to build an application, and left out of `llms-full.txt`. The architecture page is the specification of the framework (over 400 kB).',
      pages: project,
      full: false,
    },
  ]
}

/** What an agent gets wrong about Znight when it only knows NestJS. */
function llmsNotes(): string {
  return `This documentation describes version ${version}. The links below are Markdown pages; [llms-full.txt](${absoluteUrl('llms-full.txt')}) holds the guides, the package pages and the reference in one file.

- Znight looks like NestJS but has **no modules**: a class with \`@Injectable()\` that is exported is found by the compiler and injected by its type, or by the interface it implements. Do not write \`@Module()\`, \`providers\` arrays or injection tokens for classes and interfaces.
- Decorators are markers read at build time. There is no \`reflect-metadata\` and no \`emitDecoratorMetadata\`.
- The compiler writes \`src/.znight/container.generated.ts\`, which exports \`createApplication()\`. Never edit or commit it: \`znight dev\`, \`znight build\` and \`znight generate\` rebuild it.
- A wiring mistake fails the build with a \`ZNIGHTxxx\` code, a location and a hint: the [error codes](${absoluteUrl('reference/error-codes.md')}) page explains each one.
- Packages are ESM only and run on Node.js 24+ or Bun 1.3+.`
}

function normalizeBase(value: string | undefined): string {
  if (value === undefined || value === '') return '/'
  return `/${value.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/')
}

/** Absolute URL of a public asset when the site URL is known, a base-relative path otherwise. */
function absoluteUrl(asset: string): string {
  return `${siteUrl ?? ''}${base}${asset}`
}

/** Version of the framework (all `@znight/*` packages are versioned in lockstep). */
function readVersion(): string {
  const manifest = readFileSync(resolve(repoRoot, 'packages/core/package.json'), 'utf8')
  const { version } = JSON.parse(manifest) as { version?: unknown }
  return typeof version === 'string' ? version : '0.0.0'
}
