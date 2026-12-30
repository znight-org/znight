/** The interceptors of the decorators, on hand-written metadata like the compiler generates. */
import type { ProviderDefinition, Token } from '@znight/core'

import { CacheTokens, createCache } from '../src/index.ts'
import { type Booted, type BootOptions, boot, deferred, outcomes, RemoteStore } from './helpers.ts'
import { describe, expect, test as it } from 'bun:test'

interface User {
  id: string
  name: string
}

const UserById = createCache<[id: string], User | undefined>('users.by-id', { ttl: '5m' })
const SERVICE: Token = 'src/users.ts#UserService'

class UserService {
  readonly rows = new Map<string, User>([['1', { id: '1', name: 'Ada' }]])
  loads = 0
  gate: Promise<unknown> = Promise.resolve()

  async findById(id: string): Promise<User | undefined> {
    this.loads++
    const row = this.rows.get(id)
    await this.gate
    return row
  }

  async findTwice(id: string): Promise<(User | undefined)[]> {
    return [await this.findById(id), await this.findById(id)]
  }

  save(user: User): Promise<string> {
    if (user.name === '') return Promise.reject(new Error('a name is required'))
    this.rows.set(user.id, user)
    return Promise.resolve('saved')
  }

  importAll(users: User[]): Promise<number> {
    for (const user of users) this.rows.set(user.id, user)
    return Promise.resolve(users.length)
  }
}

const definition: ProviderDefinition = {
  scope: 'singleton',
  class: UserService,
  deps: [CacheTokens.CacheableInterceptor, CacheTokens.CacheEvictInterceptor],
  factory: () => new UserService(),
  interceptors: {
    findById: {
      async: true,
      chain: [{ dep: 0, options: { cache: UserById, key: (a: [string]) => [a[0]] } }],
    },
    save: {
      async: true,
      chain: [{ dep: 1, options: { cache: UserById, key: (a: [User]) => [a[0].id] } }],
    },
    importAll: { async: true, chain: [{ dep: 1, options: { cache: UserById } }] },
  },
}

async function start(options: BootOptions = {}): Promise<Booted & { readonly users: UserService }> {
  const app = await boot({ caches: [UserById], providers: { [SERVICE]: definition }, ...options })
  return { ...app, users: app.app.get<UserService>(SERVICE), [Symbol.asyncDispose]: app[Symbol.asyncDispose] }
}

describe('@Cacheable', () => {
  it('serves the calls from the cache, those of the class included', async () => {
    await using app = await start()
    expect(await app.users.findById('1')).toEqual({ id: '1', name: 'Ada' })
    expect(await app.users.findTwice('1')).toHaveLength(2)
    expect(await app.users.findById('404')).toBeUndefined()
    expect(await app.users.findById('404')).toBeUndefined()
    expect(app.users.loads).toBe(2)
  })

  it('shares the entries with CacheManager', async () => {
    await using app = await start()
    await app.users.findById('1')
    expect(await app.caches.get(UserById, ['1'])).toEqual({ value: { id: '1', name: 'Ada' } })
    await app.caches.evict(UserById, ['1'])
    await app.users.findById('1')
    expect(app.users.loads).toBe(2)
  })

  it('emits nothing without listeners', async () => {
    await using app = await start({ listen: false })
    await app.users.findById('1')
    expect(app.calls).toEqual([])
  })
})

describe('@CacheEvict', () => {
  it('evicts the entry once the method succeeded', async () => {
    await using app = await start()
    await app.users.findById('1')
    expect(await app.users.save({ id: '1', name: 'Grace' })).toBe('saved')
    expect(await app.users.findById('1')).toEqual({ id: '1', name: 'Grace' })
    expect(app.users.loads).toBe(2)
  })

  it('evicts nothing when the method throws', async () => {
    await using app = await start()
    await app.users.findById('1')
    await expect(app.users.save({ id: '1', name: '' })).rejects.toThrow('a name is required')
    await app.users.findById('1')
    expect(app.users.loads).toBe(1)
  })

  it('clears the cache', async () => {
    await using app = await start()
    await Promise.all([app.users.findById('1'), app.users.findById('2')])
    expect(await app.users.importAll([{ id: '2', name: 'Grace' }])).toBe(1)
    expect(await app.users.findById('2')).toEqual({ id: '2', name: 'Grace' })
    expect(outcomes(app.calls)).toContain('clear done')
  })

  it('returns the result of the method when the eviction is lost', async () => {
    const store = new RemoteStore()
    store.before = operation => {
      if (operation === 'evict') throw new Error('connection refused')
    }
    await using app = await start({ cache: { store } })
    expect(await app.users.save({ id: '1', name: 'Grace' })).toBe('saved')
    expect(app.reports).toHaveLength(1)
    // a key that cannot be read is a lost eviction too: the method has done its work
    expect(await app.users.save({ id: new Map() as never, name: 'Grace' })).toBe('saved')
    expect(app.reports).toHaveLength(2)
    expect(app.reports[1]?.error).toMatchObject({ code: 'ZNIGHT090' })
  })
})

describe('the scope of a load', () => {
  const REQUEST: Token = 'src/tenant.ts#Tenant'
  const REPORTS: Token = 'src/reports.ts#Reports'
  const Reports = createCache<[name: string], string>('reports', { ttl: '5m' })
  let opened = 0
  let disposed = 0

  class Tenant {
    readonly number = ++opened;
    [Symbol.dispose](): void {
      disposed++
    }
  }

  class ReportService {
    gate: Promise<unknown> = Promise.resolve()
    constructor(readonly tenant: { get(): Tenant }) {}
    async build(name: string): Promise<string> {
      await this.gate
      return `${name} by ${this.tenant.get().number}`
    }
  }

  const providers: Record<Token, ProviderDefinition> = {
    [REQUEST]: { scope: 'request', class: Tenant, deps: [], factory: () => new Tenant() },
    [REPORTS]: {
      scope: 'singleton',
      class: ReportService,
      deps: [{ lazy: REQUEST }, CacheTokens.CacheableInterceptor],
      factory: deps => new ReportService(deps[0] as never),
      interceptors: {
        build: { async: true, chain: [{ dep: 1, options: { cache: Reports, key: (a: [string]) => [a[0]] } }] },
      },
    },
  }

  it('is its own: a load never sees the request of its caller', async () => {
    opened = 0
    disposed = 0
    await using app = await boot({ caches: [Reports], providers })
    const reports = app.app.get<ReportService>(REPORTS)
    const { container } = app.app
    const inRequest = await container.runInScope(async () => {
      const mine = container.get<Tenant>(REQUEST).number
      return { mine, report: await reports.build('sales') }
    })
    expect(inRequest).toEqual({ mine: 1, report: 'sales by 2' })
    expect(disposed).toBe(2)
  })

  it('outlives the request that started it', async () => {
    await using app = await boot({ caches: [Reports], providers })
    const reports = app.app.get<ReportService>(REPORTS)
    const gate = deferred()
    reports.gate = gate.promise
    let left: Promise<string> | undefined
    await app.app.container.runInScope(() => {
      left = reports.build('sales')
    })
    const joined = app.app.container.runInScope(() => reports.build('sales'))
    gate.resolve()
    expect(left).toBeDefined()
    expect(await joined).toBe((await left) as string)
  })
})
