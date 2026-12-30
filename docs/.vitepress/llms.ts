import type { RepositoryLinksOptions } from './repository-links.ts'

import { readFileSync } from 'node:fs'
import { dirname, posix, relative, resolve, sep } from 'node:path'

import { repositoryUrl, SCHEME } from './repository-links.ts'

/** A group of pages of `llms.txt` (an H2 heading and its list of links). */
export interface LlmsSection {
  readonly title: string
  /** A sentence under the heading. */
  readonly summary?: string
  /** Pages in reading order: the items of a sidebar. */
  readonly pages: readonly { readonly text?: string; readonly link?: string }[]
  /** `false` keeps the pages out of `llms-full.txt`. Default: `true`. */
  readonly full?: boolean
}

export interface LlmsOptions extends RepositoryLinksOptions {
  /** URL of the site with its trailing slash (`https://znight-org.github.io/znight/`), or its base path (`/`). */
  readonly site: string
  readonly title: string
  readonly summary: string
  /** What an agent must know before it opens a page (Markdown, no heading). */
  readonly notes: string
  readonly sections: readonly LlmsSection[]
  /** Source files of the site, relative to `docsDir`. */
  readonly pages: readonly string[]
  /** Published path of the source files served elsewhere (VitePress `rewrites`). */
  readonly rewrites: Readonly<Record<string, string | undefined>>
}

/** The home page is a layout made of Vue components: it has no Markdown version. */
export const HOME_PAGE = 'index.md'

/**
 * The files of the site made for AI agents (https://llmstxt.org), by path: `llms.txt` (the index),
 * `llms-full.txt` (the pages of the sections in one file) and the Markdown version of every page, at the
 * address of the page followed by `.md`.
 */
export function llmsFiles(options: LlmsOptions): Map<string, string> {
  const published = new Map(options.pages.map(page => [page, options.rewrites[page] ?? page]))
  const pages = new Map<string, Page>()
  for (const [source, path] of published) {
    if (source !== HOME_PAGE) pages.set(path, readPage(source, path, published, options))
  }

  const index = [`# ${options.title}`, `> ${options.summary}`, options.notes]
  const full: string[] = []
  for (const section of options.sections) {
    const links: string[] = []
    for (const { text, link } of section.pages) {
      if (link === undefined) continue
      const page = pages.get(pageFile(link.slice(1)))
      if (page === undefined) throw new Error(`llms.txt: "${section.title}" links to ${link}, which is not a page`)
      // package pages start their description with their name, which is already the text of the link
      const name = `${text} - `
      const description = page.description.startsWith(name) ? page.description.slice(name.length) : page.description
      links.push(`- [${text}](${options.site}${page.path})${description === '' ? '' : `: ${description}`}`)
      if (section.full !== false) full.push(page.markdown)
    }
    index.push(`## ${section.title}`, ...(section.summary === undefined ? [] : [section.summary]), links.join('\n'))
  }

  return new Map([
    ['llms.txt', `${index.join('\n\n')}\n`],
    ['llms-full.txt', full.join('\n')],
    ...[...pages.values()].map(page => [page.path, page.markdown] as const),
  ])
}

interface Page {
  /** Published path (`guide/scopes.md`). */
  readonly path: string
  readonly description: string
  readonly markdown: string
}

function readPage(source: string, path: string, published: ReadonlyMap<string, string>, options: LlmsOptions): Page {
  const text = readFileSync(resolve(options.docsDir, source), 'utf8')
  const [frontmatter = '', properties = ''] = /^---\n([\s\S]*?)\n---\n/.exec(text) ?? []
  const value = /^description: (.+)$/m.exec(properties)?.[1] ?? ''
  const description = value.startsWith('"') ? (JSON.parse(value) as string) : value
  const link = (href: string): string => resolveLink(href, source, published, options)
  const header = [
    `url: ${options.site}${path.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')}`,
    ...(value === '' ? [] : [`description: ${value}`]),
  ]
  const body = plainMarkdown(text.slice(frontmatter.length), link).trim()
  return { path, description, markdown: `---\n${header.join('\n')}\n---\n\n${body}\n` }
}

/** The file of a page address without its leading slash (`guide/scopes`, `packages/`). */
function pageFile(address: string): string {
  return address === '' || address.endsWith('/') ? `${address}index.md` : `${address.replace(/\.md$/, '')}.md`
}

/** Absolute address of a link of the page `source`: the Markdown version of a page, a file of the site or of the repository. */
function resolveLink(
  href: string,
  source: string,
  published: ReadonlyMap<string, string>,
  options: LlmsOptions,
): string {
  if (href.startsWith('#') || SCHEME.test(href)) return href
  const dir = dirname(resolve(options.docsDir, source))
  const outside = repositoryUrl(href, dir, options)
  if (outside !== undefined) return outside
  const [, address = '', suffix = ''] = /^([^?#]*)(.*)$/.exec(href) ?? []
  const directory = address.endsWith('/') ? '/' : ''
  const target = address.startsWith('/')
    ? posix.normalize(address).slice(1)
    : `${relative(options.docsDir, resolve(dir, address)).split(sep).join('/')}${directory}`
  const file = pageFile(target)
  const page = published.get(file) ?? ([...published.values()].includes(file) ? file : undefined)
  if (page === HOME_PAGE) return `${options.site}${suffix}`
  return `${options.site}${page ?? target}${suffix}`
}

/** Markdown without what only VitePress renders (Vue components, anchors, comments), links rewritten. Code is untouched. */
function plainMarkdown(text: string, link: (href: string) => string): string {
  const lines: string[] = []
  let fence: string | undefined
  for (const line of text.split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence !== undefined || marker !== undefined) {
      if (fence === undefined) fence = marker
      else if (marker?.startsWith(fence) === true && line.trim() === marker) fence = undefined
      lines.push(line)
      continue
    }
    const plain = line
      .split(/(`+[^`]+`+)/) // the odd parts are code spans
      .map((part, index) => (index % 2 === 1 ? part : plainText(part, link)))
      .join('')
      .trimEnd()
    // a line made of a component leaves no gap
    if (plain !== '' || lines.at(-1) !== '') lines.push(plain)
  }
  return lines.join('\n')
}

function plainText(text: string, link: (href: string) => string): string {
  return text
    .replace(/<!--.*?-->|<[A-Z]\w*(?: [^>]*)?\/>|<a id="[^"]*"><\/a>/g, '')
    .replace(/\]\(([^)\s]+)/g, (_, href: string) => `](${link(href)}`)
}
