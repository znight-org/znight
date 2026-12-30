/** `CachePlugin`: options, the caches of the application, and what happens before and after it runs. */
import type { CachePluginOptions } from '../src/index.ts'

import { Application, ZnightError } from '@znight/core'

import { CacheManager, CachePlugin, CacheTokens, createCache, memoryCacheStore } from '../src/index.ts'
import { boot, metadataWith, RemoteStore } from './helpers.ts'
import { describe, expect, test as it } from 'bun:test'

const Users = createCache<[id: string], string>('users.by-id', { ttl: '5m' })
const Orders = createCache<[id: string], string>('orders', { ttl: '5m' })

describe('CachePlugin.configure()', () => {
  it('provides CacheManager', async () => {
    await using app = await boot({ caches: [Users] })
    expect(app.app.get(CacheManager)).toBe(app.caches)
    expect(app.app.get(CacheTokens.CacheManager)).toBe(app.caches)
    expect(app.logs.entries.find(entry => entry.level === 'debug' && entry.message.startsWith('Cache:'))).toMatchObject(
      {
        message: "Cache: 1 cache(s) in the store 'memory'",
        context: { caches: ['users.by-id'] },
      },
    )
  })

  it('refuses invalid options at boot', async () => {
    const invalid: readonly [unknown, RegExp][] = [
      [{ storage: 'redis' }, /unknown option 'storage'/],
      [{ store: 'redis' }, /'store' must be a CacheStore, got "redis"/],
      [{ store: { ...memoryCacheStore() } }, /'store' must be a CacheStore, got an object/],
      [{ prefix: 3 }, /'prefix' must be a string, got 3/],
      [{ timeout: 0 }, /'timeout' must be between 1ms and 10s, got 0/],
      [{ timeout: '1m' }, /'timeout' must be between 1ms and 10s, got "1m"/],
      [{ timeout: 'fast' }, /'timeout' is invalid/],
      [{ caches: [] }, /'caches' must be an object, got an array/],
      [{ caches: { orders: { ttl: '1 day' } } }, /'caches' of 'orders': 'ttl'/],
      [{ caches: { orders: { enabled: 'no' } } }, /'enabled' must be a boolean, got "no"/],
      [{ caches: { orders: { max: 1 } } }, /unknown option 'max'/],
      [{ caches: { order: { ttl: '1m' } } }, /'caches' names 'order', which is not a cache of the application/],
    ]
    for (const [cache, message] of invalid) {
      const booted = boot({ caches: [Users, Orders], cache: cache as CachePluginOptions })
      const error = await booted.then(
        () => undefined,
        (reason: unknown) => reason as ZnightError,
      )
      expect(error).toBeInstanceOf(ZnightError)
      expect(error?.code).toBe('ZNIGHT090')
      expect(error?.message).toMatch(message)
    }
  })

  it('reads its options from the container', async () => {
    const store = new RemoteStore()
    await using app = await boot({
      caches: [Users],
      providers: { 'src/config.ts#Config': { scope: 'singleton', deps: [], factory: () => ({ store }) } },
      cache: container => container.get<{ store: RemoteStore }>('src/config.ts#Config'),
    })
    await app.caches.get(Users, ['1'])
    expect(store.operations).toHaveLength(1)
  })

  it('changes the time to live of a cache', async () => {
    await using app = await boot({ caches: [Users], cache: { caches: { 'users.by-id': { ttl: 20 } } } })
    await app.caches.set(Users, ['1'], 'Ada')
    expect(await app.caches.get(Users, ['1'])).toEqual({ value: 'Ada' })
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
  })

  it('turns a cache off, and still evicts', async () => {
    const store = new RemoteStore()
    const cache = { store, caches: { 'users.by-id': { enabled: false } } }
    await using app = await boot({ caches: [Users], cache })
    let loads = 0
    const load = async (): Promise<string> => `${++loads}`
    await app.caches.getOrLoad(Users, ['1'], load)
    await app.caches.getOrLoad(Users, ['1'], load)
    await app.caches.set(Users, ['1'], 'Ada')
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
    expect(loads).toBe(2)
    expect(store.operations).toEqual([])
    // another instance, or the previous version, may still read these entries
    await app.caches.evict(Users, ['1'])
    expect(store.operations).toHaveLength(1)
  })

  it('refuses two caches with one name', async () => {
    const Twin = createCache<[id: string], string>('users.by-id', { ttl: '1m' })
    await expect(boot({ caches: [Users, Twin] })).rejects.toThrow(/ZNIGHT090.*Two caches are named 'users.by-id'/)
    // a cache that the compiler has not seen (not exported) is registered at its first use
    await using app = await boot({ caches: [Users] })
    await app.caches.set(Orders, ['1'], 'order')
    expect(await app.caches.get(Orders, ['1'])).toEqual({ value: 'order' })
    await expect(app.caches.get(Twin, ['1'])).rejects.toThrow(/Two caches are named 'users.by-id'/)
  })

  it('refuses a cache that createCache() did not make, and malformed metadata', async () => {
    await using app = await boot({ caches: [Users] })
    await expect(app.caches.get('users.by-id' as never, ['1'])).rejects.toThrow(/ZNIGHT090.*createCache\(\)/)
    const metadata = { ...metadataWith(), extensions: { cache: { caches: 'none' } as never } }
    await expect(boot({ metadata })).rejects.toThrow(/ZNIGHT090.*Malformed metadata.extensions.cache/)
  })

  it('serves one application at a time', async () => {
    const plugin = CachePlugin.configure()
    const create = (): Promise<Application> =>
      Application.create({ metadata: metadataWith([Users]), plugins: [plugin], shutdown: { signals: false } })
    const first = await create()
    await plugin.caches.set(Users, ['1'], 'Ada')
    await expect(create()).rejects.toThrow(/ZNIGHT.*already used by another application/)
    await first.stop()
    const second = await create()
    expect(await plugin.caches.get(Users, ['1'])).toBeUndefined()
    await second.stop()
  })
})

describe('outside of the life of the application', () => {
  /** A provider that calls the caches while the container starts. */
  const early = (use: (caches: CacheManager) => Promise<unknown>) => ({
    'src/warm.ts#Warm': {
      scope: 'singleton' as const,
      deps: [CacheTokens.CacheManager],
      async: true as const,
      factory: async (deps: readonly unknown[]) => ({ result: await use(deps[0] as CacheManager) }),
    },
  })

  it('runs the methods without cache before the plugin starts, and evicts then', async () => {
    const store = new RemoteStore()
    let loads = 0
    await using app = await boot({
      caches: [Users],
      cache: { store },
      providers: early(async caches => {
        await caches.getOrLoad(Users, ['1'], async () => `${++loads}`)
        await caches.getOrLoad(Users, ['1'], async () => `${++loads}`)
        await caches.set(Users, ['1'], 'ignored')
        await caches.evict(Users, ['2'])
        return caches.get(Users, ['1'])
      }),
    })
    expect(loads).toBe(2)
    expect(app.app.get<{ result: unknown }>('src/warm.ts#Warm').result).toBeUndefined()
    expect(store.operations).toHaveLength(1)
    expect(store.operations[0]).toStartWith('evict users.by-id:')
  })

  it('runs the methods without cache after the application stopped, and closes the store', async () => {
    const store = new RemoteStore()
    const app = await boot({ caches: [Users], cache: { store } })
    await app.app.stop()
    expect(store.operations).toEqual(['close'])
    expect(await app.caches.getOrLoad(Users, ['1'], async () => 'Ada')).toBe('Ada')
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
    await app.caches.evict(Users, ['1'])
    expect(store.operations).toEqual(['close'])
    expect(app.reports).toEqual([])
  })

  it('reports an eviction that a shared store no longer gets', async () => {
    const codec = { encode: String, decode: String }
    const Shared = createCache<[id: string], string>('shared', { ttl: '5m', codec })
    const app = await boot({ caches: [Shared], cache: { store: new RemoteStore('string') } })
    await app.app.stop()
    await app.caches.evict(Shared, ['1'])
    expect(app.logs.messages('error')).toEqual([
      "Cache 'shared': an eviction was lost, old values may be served until they expire",
    ])
  })
})
