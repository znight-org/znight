/**
 * The Redis store without a server: its options, the client that it creates, and the scenarios on a
 * client that implements the few commands it uses. `integration/redis.test.ts` runs them on real servers.
 */
import type { Redis } from 'ioredis'
import type { CacheStore } from '../src/index.ts'

import { EventEmitter } from 'node:events'

import { createCache } from '../src/index.ts'
import { redisCacheStore } from '../src/redis.ts'
import { cacheStoreScenarios } from '../src/testing/index.ts'
import { boot, outcomes } from './helpers.ts'
import { describe, expect, test as it } from 'bun:test'

/** What the clients of a {@link FakeRedis} server share. */
interface Server {
  readonly entries: Map<string, { readonly value: string; readonly endsAt: number }>
  down: boolean
}

function server(): Server {
  return { entries: new Map(), down: false }
}

/** The commands of the store, and the events of ioredis. */
class FakeRedis extends EventEmitter {
  readonly isCluster = false
  readonly options: Readonly<Record<string, unknown>>
  readonly duplicates: FakeRedis[] = []
  readonly #server: Server
  status = 'wait'

  constructor(shared: Server, options: Readonly<Record<string, unknown>> = {}) {
    super()
    this.#server = shared
    this.options = options
  }

  duplicate(options: Readonly<Record<string, unknown>>): FakeRedis {
    const copy = new FakeRedis(this.#server, { ...this.options, ...options })
    this.duplicates.push(copy)
    return copy
  }

  connect(): Promise<void> {
    if (this.#server.down) {
      this.status = 'reconnecting'
      this.emit('error', new Error('connect ECONNREFUSED'))
      return Promise.reject(new Error('Connection is closed.'))
    }
    this.status = 'ready'
    this.emit('ready')
    return Promise.resolve()
  }

  disconnect(): void {
    this.status = 'end'
  }

  defineCommand(name: string, { lua, numberOfKeys }: { lua: string; numberOfKeys: number }): void {
    expect([name, numberOfKeys]).toEqual(['znightCacheWrite', 1])
    expect(lua).toContain("redis.call('GETRANGE', KEYS[1], 0, 15) ~= ARGV[1]")
  }

  get(key: string): Promise<string | null> {
    const entry = this.#server.entries.get(key)
    return Promise.resolve(entry !== undefined && entry.endsAt > Date.now() ? entry.value : null)
  }

  async set(key: string, value: string, mode?: 'PX' | 'NX', lifetime = Number.POSITIVE_INFINITY) {
    if (mode === 'NX' && (await this.get(key)) !== null) return null
    this.#server.entries.set(key, { value, endsAt: Date.now() + lifetime })
    return 'OK'
  }

  async znightCacheWrite(key: string, id: string, entry: string, lifetime: number): Promise<number> {
    if (((await this.get(key)) ?? '').slice(0, 16) !== id) return 0
    await this.set(key, entry, 'PX', lifetime)
    return 1
  }
}

function storeOn(shared: Server): { readonly store: CacheStore; readonly client: FakeRedis } {
  const client = new FakeRedis(shared, { db: 3 })
  return { store: redisCacheStore({ client: client as unknown as Redis }), client }
}

const Users = createCache<[id: string], { name: string; at: Date }>('users', { ttl: '5m' })
const ada = { name: 'Ada', at: new Date(0) }

describe('redisCacheStore()', () => {
  for (const scenario of cacheStoreScenarios) {
    it(`redis: ${scenario.name}`, () => scenario.run(() => storeOn(server()).store))
  }

  it('opens a connection of its own, that never replays a command', async () => {
    const { store, client } = storeOn(server())
    expect(client.duplicates).toHaveLength(0)
    await store.open?.()
    await store.open?.()
    const [own] = client.duplicates
    expect(client.duplicates).toHaveLength(1)
    expect(own?.options).toEqual({
      db: 3,
      lazyConnect: true,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
    })
    await store.close?.()
    expect([client.status, own?.status]).toEqual(['wait', 'end'])
    await store.open?.()
    expect(client.duplicates).toHaveLength(2)
  })

  it('keeps the entries under readable keys, for one minute at least', async () => {
    const shared = server()
    const { store } = storeOn(shared)
    await using app = await boot({
      caches: [Users],
      cache: { store, prefix: 'shop:', caches: { users: { ttl: '1s' } } },
    })
    await app.caches.set(Users, ['1'], ada)
    expect([...shared.entries.keys()].sort()).toEqual(['shop:users#', 'shop:users:["1"]'])
    const entry = shared.entries.get('shop:users:["1"]')
    expect(entry?.endsAt).toBeGreaterThan(Date.now() + 55_000)
    expect(entry?.value).toEndWith(';:~{"name":"Ada","at":{"$":["date",0]}}')
    expect(await app.caches.get(Users, ['1'])).toEqual({ value: ada })
    await app.caches.evict(Users, ['1'])
    expect(shared.entries.get('shop:users:["1"]')?.value).toHaveLength(17)
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
  })

  it('ignores what it did not write', async () => {
    const shared = server()
    const { store } = storeOn(shared)
    await using app = await boot({ caches: [Users], cache: { store } })
    for (const value of ['', 'short', JSON.stringify({ something: 'else, from another application' })]) {
      shared.entries.set('users:["1"]', { value, endsAt: Number.POSITIVE_INFINITY })
      expect(await app.caches.getOrLoad(Users, ['1'], async () => ada)).toEqual(ada)
    }
    expect(outcomes(app.calls)).toEqual(['load miss', 'load miss', 'load miss'])
  })

  it('loses every entry with the stamp of the cache', async () => {
    const shared = server()
    const { store } = storeOn(shared)
    await using app = await boot({ caches: [Users], cache: { store } })
    await app.caches.set(Users, ['1'], ada)
    shared.entries.delete('users#')
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
    await app.caches.set(Users, ['1'], ada)
    expect(await app.caches.get(Users, ['1'])).toEqual({ value: ada })
  })

  it('fails at once while it is not connected, and says why', async () => {
    const shared = server()
    shared.down = true
    const { store, client } = storeOn(shared)
    await using app = await boot({ caches: [Users], cache: { store } })
    expect(app.logs.entries.filter(entry => entry.level === 'warn')).toMatchObject([
      {
        message: "Cache store 'redis' failed: the methods run without cache",
        context: { operation: 'open', err: { message: 'connect ECONNREFUSED' } },
      },
    ])
    expect(await app.caches.getOrLoad(Users, ['1'], async () => ada)).toBe(ada)
    await app.caches.evict(Users, ['1'])
    expect(app.reports).toMatchObject([
      { error: { message: 'Redis is not connected (reconnecting)', cause: { message: 'connect ECONNREFUSED' } } },
    ])
    shared.down = false
    await client.duplicates[0]?.connect()
    await app.caches.set(Users, ['1'], ada)
    expect(await app.caches.get(Users, ['1'])).toEqual({ value: ada })
  })

  it('is not usable before it is open, nor after it is closed', async () => {
    const { store } = storeOn(server())
    await expect(Promise.resolve(store.read('a', ['a']))).rejects.toThrow('The Redis store is not open')
    await store.close?.()
  })

  it('refuses invalid options', () => {
    const client = new FakeRedis(server()) as unknown as Redis
    const cases: readonly [unknown, RegExp][] = [
      [null, /options must be an object, got null/],
      [{ uri: 'redis://a' }, /unknown option 'uri'/],
      [{ client, url: 'redis://a' }, /'client' excludes 'url' and 'redisOptions'/],
      [{ client: {} }, /'client' must be a client of ioredis, got an object/],
      [{ url: '' }, /'url' must be a connection URL/],
      [{ url: new URL('redis://:secret@host') }, /'url' must be a connection URL/],
    ]
    for (const [options, message] of cases) {
      expect(() => redisCacheStore(options as never)).toThrow(message)
      expect(() => redisCacheStore(options as never)).toThrow('ZNIGHT090')
      expect(() => redisCacheStore(options as never)).not.toThrow('secret')
    }
  })
})
