import type { SiteConfig } from 'vitepress'

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveConfig } from 'vitepress'

import { type LlmsOptions, llmsFiles } from '../.vitepress/llms.ts'
import { afterAll, beforeAll, describe, expect, test as it } from 'bun:test'

const docsDir = resolve(import.meta.dir, '..')

const GITHUB = 'https://github.com/znight-org/znight'

const temporary: string[] = []

function temporaryDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'znight-llms-'))
  temporary.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true })
})

/** Text outside fenced code blocks and code spans. */
function prose(markdown: string): string {
  return markdown.replace(/^\s*(`{3,})[^\n]*\n[\s\S]*?^\s*\1$/gm, '').replace(/(`+)[^`]+\1/g, '')
}

/** Destinations of the links and images of a page. */
const links = (markdown: string): string[] =>
  [...prose(markdown).matchAll(/\]\(([^)\s]+)/g)].map(match => match[1] ?? '')

describe('the files of the site for AI agents', () => {
  let outDir: string
  let site: SiteConfig
  const read = (path: string): string => readFileSync(join(outDir, path), 'utf8')

  beforeAll(async () => {
    // the site as `vitepress build` resolves it: its pages, its rewrites, its buildEnd hook
    site = await resolveConfig(docsDir, 'build', 'production')
    outDir = temporaryDir()
    await site.buildEnd?.({ ...site, outDir })
  })

  it('writes a Markdown version of every page but the home page', () => {
    const published = site.pages.filter(page => page !== 'index.md').map(page => site.rewrites.map[page] ?? page)
    expect(published).toContain('contributing/architecture.md')
    const written = readdirSync(outDir, { recursive: true, encoding: 'utf8' })
      .map(path => path.split('\\').join('/'))
      .filter(path => path.endsWith('.md'))
    expect(written.sort()).toEqual(published.sort())
  })

  it('lists every page once in llms.txt', () => {
    const index = read('llms.txt')
    expect(index).toMatch(/^# Znight\n\n> .+\n\n/)
    const listed = [...index.matchAll(/^- \[[^\]]+\]\(\/([^)]+)\)/gm)].map(match => match[1] ?? '')
    const published = site.pages.filter(page => page !== 'index.md').map(page => site.rewrites.map[page] ?? page)
    expect(listed.sort()).toEqual(published.sort())
  })

  it('puts the pages of llms.txt in llms-full.txt, except those of the project itself', () => {
    const full = read('llms-full.txt')
    expect(full).toContain(read('guide/scopes.md'))
    expect(full).toContain(read('packages/index.md'))
    expect(full).toContain(read('reference/error-codes.md'))
    expect(full).not.toContain('\nurl: /contributing/architecture\n')
    expect(full).not.toContain('\nurl: /roadmap\n')
  })

  it('only links to files that exist', () => {
    const files = ['llms.txt', ...site.pages.filter(p => p !== 'index.md').map(page => site.rewrites.map[page] ?? page)]
    const broken = files.flatMap(file =>
      links(read(file))
        .filter(link => !/^(?:https?:|mailto:|#)/.test(link))
        .map(link => link.replace(/[?#].*$/, ''))
        .filter(link => link !== '/' && !existsSync(join(outDir, link)) && !existsSync(join(docsDir, 'public', link)))
        .map(link => `${file}: ${link}`),
    )
    expect(broken).toEqual([])
  })

  it('leaves no Vue component nor comment in the text', () => {
    for (const page of site.pages) {
      if (page === 'index.md') continue
      const text = prose(read(site.rewrites.map[page] ?? page))
      expect(text).not.toMatch(/<!--|<[A-Z]\w*[^>]*\/>/)
    }
  })
})

describe('llmsFiles', () => {
  function site(files: Record<string, string>, options: Partial<LlmsOptions> = {}): Map<string, string> {
    const root = temporaryDir()
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
    return llmsFiles({
      docsDir: root,
      repoRoot: resolve(root, '..'),
      githubUrl: GITHUB,
      site: 'https://example.com/znight/',
      title: 'Znight',
      summary: 'A framework.',
      notes: 'Read this first.',
      sections: [{ title: 'Guide', pages: [{ text: 'One', link: '/one' }] }],
      pages: Object.keys(files),
      rewrites: {},
      ...options,
    })
  }

  it('writes the index with absolute links and descriptions', () => {
    const files = site({ 'one.md': '---\ndescription: "One - the first page: start here."\n---\n\n# One\n' })
    expect(files.get('llms.txt')).toBe(
      '# Znight\n\n> A framework.\n\nRead this first.\n\n## Guide\n\n- [One](https://example.com/znight/one.md): the first page: start here.\n',
    )
  })

  it('removes the name of the page from the start of its description only', () => {
    const files = site({ 'one.md': '---\ndescription: Read One - or two.\n---\n# One\n' })
    expect(files.get('llms.txt')).toContain('one.md): Read One - or two.\n')
  })

  it('rewrites the links of a page, never its code', () => {
    const page = [
      '# One <Badge type="tip" text="new" />',
      '',
      '<Chart />',
      '',
      '[two](/two#a) [two](./two) [home](/) [img](/a.svg) [up](../README.md#b) [out](https://bun.sh) [here](#c)',
      '`[two](/two)` [`two`](/two)',
      '```md',
      '[two](/two) <Badge />',
      '',
      '',
      '```',
    ].join('\n')
    const files = site({ 'one.md': page, 'two.md': '# Two\n', 'index.md': '' })
    expect(files.get('one.md')).toBe(
      [
        '---',
        'url: https://example.com/znight/one',
        '---',
        '',
        '# One',
        '',
        '[two](https://example.com/znight/two.md#a) [two](https://example.com/znight/two.md) ' +
          '[home](https://example.com/znight/) [img](https://example.com/znight/a.svg) ' +
          `[up](${GITHUB}/blob/main/README.md#b) [out](https://bun.sh) [here](#c)`,
        '`[two](/two)` [`two`](https://example.com/znight/two.md)',
        '```md',
        '[two](/two) <Badge />',
        '',
        '',
        '```',
        '',
      ].join('\n'),
    )
    expect(files.has('index.md')).toBe(false)
  })

  it('publishes rewritten pages at their address', () => {
    const files = site(
      { 'one.md': '[spec](/spec) [spec](./source.md)', 'source.md': '# Spec\n' },
      { rewrites: { 'source.md': 'spec.md' } },
    )
    expect(files.get('spec.md')).toContain('url: https://example.com/znight/spec\n')
    expect(files.get('one.md')).toContain(
      '[spec](https://example.com/znight/spec.md) [spec](https://example.com/znight/spec.md)',
    )
  })

  it('refuses a section linking to a page that does not exist', () => {
    expect(() => site({ 'two.md': '# Two\n' })).toThrow('llms.txt: "Guide" links to /one, which is not a page')
  })
})
