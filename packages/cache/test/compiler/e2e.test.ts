/**
 * End to end (RFC 0017 §6): applications compiled with `compile()` (the extension discovered through
 * the manifest), then booted with `CachePlugin`: the generated options, the key functions, the caches
 * of one method, base classes, compiled libraries.
 */
import type { ZnightMetadata } from '@znight/core'
import type { TempApp } from './helpers.ts'

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { generate } from '@znight/compiler'
import { silentLogger } from '@znight/core'
import { TestApp } from '@znight/testing'

import { CacheManager, CachePlugin } from '../../src/index.ts'
import { cleanupApps, compileAndLoad, TSC, tempApp } from './helpers.ts'
import { afterAll, describe, expect, test as it } from 'bun:test'

afterAll(cleanupApps)

const APP: Readonly<Record<string, string>> = {
  'src/caches.ts': `import { createCache } from '@znight/cache'

export interface User {
  id: string
  name: string
}

export interface Query {
  filter?: { id: string; tags: string[] } | null
}

export const UserById = createCache<[id: string], User | undefined>('users.by-id', { ttl: '5m' })
export const Pages = createCache<[category: string, page?: number], string[]>('users.pages', { ttl: '5m' })
export const UserByFilter = createCache<[id?: string], User | undefined>('users.by-filter', { ttl: '5m' })
export const Unused = createCache<[id: number], string>('a.unused', { ttl: '5m' })
`,
  'src/users.ts': `import { Injectable } from '@znight/core'
import { Cacheable, CacheEvict } from '@znight/cache'
import { Pages, type Query, type User, UserByFilter, UserById } from './caches.ts'

@Injectable()
export class UserService {
  readonly log: string[] = []
  readonly rows = new Map<string, User>([['1', { id: '1', name: 'Ada' }]])

  @Cacheable(UserById)
  async findById(id: string): Promise<User | undefined> {
    this.log.push(\`findById \${id}\`)
    return this.rows.get(id)
  }

  @Cacheable(UserByFilter, { key: ['query.filter.id'] })
  async search(query: Query): Promise<User | undefined> {
    this.log.push('search')
    return this.rows.get(query.filter?.id ?? '')
  }

  @CacheEvict(UserById, { key: ['user.id'] })
  @CacheEvict(Pages, { all: true })
  async save(user: User): Promise<void> {
    this.rows.set(user.id, user)
  }

  @Cacheable(Pages)
  async page(category: string, page = 1): Promise<string[]> {
    this.log.push(\`page \${category} \${page}\`)
    return [category, String(page)]
  }

  @Cacheable({ ttl: '1m' })
  async many(prefix: string, ...ids: string[]): Promise<string> {
    this.log.push('many')
    return prefix + ids.join()
  }

  @Cacheable({ ttl: '1m', key: ['ids'] })
  async list(...ids: string[]): Promise<string> {
    this.log.push('list')
    return ids.join()
  }

  @Cacheable({ ttl: '1m', nullish: false })
  async total(): Promise<number | undefined> {
    this.log.push('total')
    return undefined
  }

  @Cacheable({ ttl: '1m' })
  private async secret(id: string): Promise<string> {
    this.log.push('secret')
    return id
  }

  @Cacheable({ ttl: '1m' })
  protected async hidden(id: string): Promise<string> {
    this.log.push('hidden')
    return id
  }

  @Cacheable({ ttl: '1m' })
  async generic<T extends string>(id: T): Promise<T> {
    this.log.push('generic')
    return id
  }

  async overloaded(id: string): Promise<string>
  async overloaded(id: number): Promise<string>
  @Cacheable({ ttl: '1m' })
  async overloaded(id: string | number): Promise<string> {
    this.log.push('overloaded')
    return String(id)
  }

  @Cacheable({ ttl: '1m', key: ['input.id'] })
  async loose(input: any): Promise<string> {
    this.log.push('loose')
    return String(input?.id)
  }

  async inside(): Promise<string[]> {
    return [await this.secret('1'), await this.secret('1'), await this.hidden('1'), await this.hidden('1')]
  }
}
`,
  'src/base.ts': `import { Cacheable } from '@znight/cache'

export abstract class Repository<T extends { id: number }> {
  readonly log: string[] = []
  abstract load(id: number): T

  @Cacheable({ ttl: '1m' })
  async find(id: number): Promise<T> {
    this.log.push(\`find \${id}\`)
    return this.load(id)
  }
}
`,
  'src/stock.ts': `import { Injectable } from '@znight/core'
import { Repository } from './base.ts'

@Injectable()
export class Books extends Repository<{ id: number; title: string }> {
  load(id: number): { id: number; title: string } {
    return { id, title: 'book' }
  }
}

@Injectable()
export class Movies extends Repository<{ id: number; director: string }> {
  load(id: number): { id: number; director: string } {
    return { id, director: 'movie' }
  }
}
`,
}

/** A service of a compiled application: its methods write in `log` when they run. */
class Service {
  readonly log: string[]
  readonly #instance: Record<string, (...args: unknown[]) => Promise<unknown>>

  constructor(app: { get(token: string): unknown }, token: string) {
    this.#instance = app.get(token) as Record<string, never>
    this.log = this.#instance['log'] as never
  }

  call(method: string, ...args: unknown[]): Promise<unknown> {
    return (this.#instance[method] as (...args: unknown[]) => Promise<unknown>)(...args)
  }

  /** What ran since the last call. */
  taken(): string[] {
    return this.log.splice(0)
  }
}

function boot(metadata: ZnightMetadata) {
  return TestApp.create({ metadata, plugins: [CachePlugin.configure()], logger: silentLogger })
}

/** The `chain` of a method in the generated module, on one line. */
function chainOf(code: string, token: string, method: string): string {
  const provider = code.indexOf(`['${token}']: {`)
  const start = code.indexOf(`['${method}']: {`, code.indexOf('interceptors: {', provider))
  const chain = code.indexOf('chain: ', start)
  return code.slice(chain, code.indexOf('\n        },', chain)).replace(/\s+/g, ' ').trim()
}

function typecheck(app: TempApp, file: string): string {
  const compilerOptions = {
    target: 'ES2024',
    lib: ['ES2024', 'ESNext.Disposable'],
    module: 'preserve',
    moduleResolution: 'bundler',
    customConditions: ['@znight/source'],
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noPropertyAccessFromIndexSignature: true,
    exactOptionalPropertyTypes: true,
    verbatimModuleSyntax: true,
    experimentalDecorators: true,
    allowImportingTsExtensions: true,
    skipLibCheck: true,
    noEmit: true,
    types: ['node'],
  }
  app.write('tsconfig.check.json', JSON.stringify({ compilerOptions, files: [path.relative(app.root, file)] }))
  const run = spawnSync(process.execPath, [TSC, '-p', 'tsconfig.check.json', '--listFiles'], {
    cwd: app.root,
    encoding: 'utf8',
  })
  expect(run.stdout).toContain('container.generated.ts')
  return run.status === 0
    ? ''
    : run.stdout
        .split('\n')
        .filter(line => line.includes(': error'))
        .join('\n')
}

describe('compiled application', () => {
  it('generates the options of the interceptors and the caches, in strict TypeScript', async () => {
    const app = tempApp(APP)
    const { result, metadata } = await compileAndLoad(app)
    const users = (method: string): string => chainOf(result.code, 'src/users.ts#UserService', method)
    const read = "(a: Parameters<UserService['"
    expect(users('findById')).toContain(`{ ['cache']: UserById, ['key']: ${read}findById']>) => [a[0]] }`)
    expect(users('search')).toContain(`['key']: ${read}search']>) => [a[0]['filter']?.['id']]`)
    expect(users('save')).toContain(`['key']: ${read}save']>) => [a[0]['id']]`)
    expect(users('save')).toContain("{ ['cache']: Pages }")
    expect(users('page')).toContain(`['key']: ${read}page']>) => [a[0], a[1] === undefined ? 1 : a[1]]`)
    expect(users('many')).toContain(`['key']: ${read}many']>) => [a[0], ...a.slice(1)]`)
    expect(users('list')).toContain(`['key']: ${read}list']>) => [a]`)
    expect(users('total')).toContain("{ ['cache']: UserService$total, ['key']: () => [] }")
    expect(users('generic')).toContain("['key']: (a: any[]) => [a[0]]")
    expect(users('overloaded')).toContain("['key']: (a: any[]) => [a[0]]")
    expect(users('loose')).toContain("['key']: (a: any[]) => [a[0]?.['id']]")
    expect(result.code).toContain(
      "const UserService$total = createCache('UserService.total', { ['ttl']: '1m', ['nullish']: false })",
    )
    expect((metadata.extensions?.cache?.caches ?? []).map(cache => cache.name)).toEqual([
      'Books.find',
      'Movies.find',
      'UserService.generic',
      'UserService.hidden',
      'UserService.list',
      'UserService.loose',
      'UserService.many',
      'UserService.overloaded',
      'UserService.secret',
      'UserService.total',
      'a.unused',
      'users.by-filter',
      'users.by-id',
      'users.pages',
    ])
    expect(typecheck(app, result.outFile)).toBe('')
  }, 60_000)

  it('caches, evicts, and builds the same key everywhere', async () => {
    const { metadata } = await compileAndLoad(tempApp(APP))
    await using app = await boot(metadata)
    const users = new Service(app, 'src/users.ts#UserService')

    await users.call('findById', '1')
    await users.call('findById', '1')
    expect(users.taken()).toEqual(['findById 1'])
    for (const filter of [{ id: '1', tags: ['a'] }, { id: '1', tags: ['b'] }, null, undefined]) {
      await users.call('search', { filter })
    }
    expect(users.taken()).toEqual(['search', 'search'])
    await users.call('page', 'books')
    await users.call('page', 'books', 1)
    await users.call('page', 'books', 2)
    expect(users.taken()).toEqual(['page books 1', 'page books 2'])

    await users.call('save', { id: '1', name: 'Grace' })
    expect(await users.call('findById', '1')).toEqual({ id: '1', name: 'Grace' })
    await users.call('page', 'books')
    expect(users.taken()).toEqual(['findById 1', 'page books 1'])

    for (const args of [
      ['a', 'b', 'c'],
      ['a', 'b', 'c'],
      ['a', 'b'],
    ]) {
      await users.call('many', ...args)
    }
    for (const args of [
      ['a', 'b'],
      ['a', 'b'],
      ['b', 'a'],
    ]) {
      await users.call('list', ...args)
    }
    expect(users.taken()).toEqual(['many', 'many', 'list', 'list'])
    await users.call('total')
    await users.call('total')
    expect(users.taken()).toEqual(['total', 'total'])
    expect(await users.call('inside')).toEqual(['1', '1', '1', '1'])
    expect(users.taken()).toEqual(['secret', 'hidden'])
    for (const id of ['1', 1, '1']) await users.call('overloaded', id)
    for (const id of ['1', '1']) await users.call('generic', id)
    for (const input of [{ id: '1' }, { id: '1' }, undefined]) await users.call('loose', input)
    expect(users.taken()).toEqual(['overloaded', 'overloaded', 'generic', 'loose', 'loose'])
  })

  it('gives each provider that inherits a method a cache of its own', async () => {
    const { metadata } = await compileAndLoad(tempApp(APP))
    await using app = await boot(metadata)
    const books = new Service(app, 'src/stock.ts#Books')
    const movies = new Service(app, 'src/stock.ts#Movies')
    expect(await books.call('find', 1)).toEqual({ id: 1, title: 'book' })
    expect(await movies.call('find', 1)).toEqual({ id: 1, director: 'movie' })
    expect(await books.call('find', 1)).toEqual({ id: 1, title: 'book' })
    expect(books.taken()).toEqual(['find 1'])
  })

  it('has no section without cache', async () => {
    const { result } = await compileAndLoad(
      tempApp({
        'src/main.ts': `import { Injectable } from '@znight/core'
import { CacheManager } from '@znight/cache'

@Injectable()
export class Warm {
  constructor(readonly caches: CacheManager) {}
}
`,
      }),
    )
    expect(result.code).not.toContain("['cache']")
  })
})

describe('compiled library', () => {
  it('keeps its caches and its keys', async () => {
    const library = tempApp({
      'package.json': JSON.stringify({
        name: '@acme/users',
        version: '1.0.0',
        type: 'module',
        exports: { '.': { 'acme-source': './src/index.ts', types: './dist/index.d.ts', default: './dist/index.js' } },
        znight: { apiVersion: 1, providers: './dist/znight.providers.json' },
        dependencies: { '@znight/cache': '0.9.0', '@znight/core': '0.9.0' },
      }),
      'src/index.ts': "export * from './users.ts'\n",
      'src/users.ts': `import { Injectable } from '@znight/core'
import { Cacheable, CacheEvict, createCache } from '@znight/cache'

export const NameById = createCache<[id: string], string>('acme.names', { ttl: '5m' })

@Injectable()
export class Names {
  readonly log: string[] = []

  @Cacheable(NameById, { key: ['query.id'] })
  async find(query: { id: string }): Promise<string> {
    this.log.push('find ' + query.id)
    return 'name ' + query.id
  }

  @Cacheable({ ttl: '1m' })
  async count(kind = 'all'): Promise<number> {
    this.log.push('count ' + kind)
    return 1
  }

  @CacheEvict(NameById)
  async remove(id: string): Promise<void> {}
}
`,
      'dist/index.d.ts': `export declare const NameById: import('@znight/cache').CacheRef<[id: string], string>
export declare class Names { readonly log: string[]; find(query: { id: string }): Promise<string>; count(kind?: string): Promise<number>; remove(id: string): Promise<void> }
`,
      'dist/index.js': `import { createCache } from '@znight/cache'
export const NameById = createCache('acme.names', { ttl: '5m' })
export class Names {
  log = []
  async find(query) { this.log.push('find ' + query.id); return 'name ' + query.id }
  async count(kind = 'all') { this.log.push('count ' + kind); return 1 }
  async remove() {}
}
`,
    })
    const conditions = ['acme-source', '@znight/source']
    const built = await generate({ root: library.root, conditions, library: true })
    expect(built.diagnostics).toEqual([])
    const app = tempApp({
      'src/main.ts': `import { Injectable } from '@znight/core'
import { CachePlugin } from '@znight/cache'
import { Names } from '@acme/users'

export const plugins = [CachePlugin.configure()]

@Injectable()
export class Home {
  constructor(readonly names: Names) {}
}
`,
    })
    app.write(
      'package.json',
      JSON.stringify({
        name: 'app',
        type: 'module',
        dependencies: { '@acme/users': '1.0.0', '@znight/cache': '0.9.0', '@znight/core': '0.9.0' },
      }),
    )
    fs.mkdirSync(app.path('node_modules/@acme'), { recursive: true })
    fs.symlinkSync(library.root, app.path('node_modules/@acme/users'), 'dir')
    const { result, metadata } = await compileAndLoad(app)
    expect((metadata.extensions?.cache?.caches ?? []).map(cache => cache.name)).toEqual(['Names.count', 'acme.names'])
    expect(typecheck(app, result.outFile)).toBe('')
    await using running = await boot(metadata)
    const names = new Service(running, '@acme/users#Names')
    await names.call('find', { id: '1' })
    await names.call('find', { id: '1' })
    expect(names.taken()).toEqual(['find 1'])
    await names.call('remove', '1')
    await names.call('find', { id: '1' })
    expect(names.taken()).toEqual(['find 1'])
    await names.call('count')
    await names.call('count', 'all')
    await names.call('count', 'new')
    expect(names.taken()).toEqual(['count all', 'count new'])
    expect(running.get(CacheManager)).toBeDefined()
  }, 60_000)
})
