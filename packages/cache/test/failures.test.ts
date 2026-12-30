/** A store that fails or hangs never breaks a call (RFC 0017 §4.8). */
import type { CacheCodec } from '../src/index.ts'

import { createCache } from '../src/index.ts'
import { boot, outcomes, RemoteStore } from './helpers.ts'
import { afterEach, describe, expect, test as it, spyOn } from 'bun:test'

const Users = createCache<[id: string], string>('users', { ttl: '5m' })
const down = new Error('connection refused')

function failing(...operations: string[]): RemoteStore {
  const store = new RemoteStore()
  store.before = operation => {
    if (operations.includes(operation)) throw down
  }
  return store
}

describe('a store that fails', () => {
  it('a read: the method runs, and nothing is written', async () => {
    const store = failing('read')
    await using app = await boot({ caches: [Users], cache: { store } })
    expect(await app.caches.getOrLoad(Users, ['1'], async () => 'Ada')).toBe('Ada')
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
    await app.caches.set(Users, ['1'], 'Ada')
    expect(store.operations.filter(operation => operation.startsWith('write'))).toEqual([])
    expect(outcomes(app.calls)).toEqual(['load error', 'get error', 'set error'])
  })

  it('a write: the caller gets its result', async () => {
    await using app = await boot({ caches: [Users], cache: { store: failing('write') } })
    expect(await app.caches.getOrLoad(Users, ['1'], async () => 'Ada')).toBe('Ada')
    expect(app.logs.messages('warn')).toHaveLength(1)
  })

  it('an eviction: it is logged and reported, without the key', async () => {
    await using app = await boot({ caches: [Users], cache: { store: failing('evict', 'invalidate') } })
    await app.caches.evict(Users, ['secret'])
    await app.caches.clear(Users)
    expect(app.logs.messages('error')).toEqual([
      "Cache 'users': an eviction was lost, old values may be served until they expire",
      "Cache 'users': an eviction was lost, old values may be served until they expire",
    ])
    expect(app.reports).toMatchObject([
      { error: down, source: 'cache', operation: 'evict users', tags: { cache: 'users', operation: 'evict' } },
      { error: down, source: 'cache', operation: 'clear users', tags: { cache: 'users', operation: 'clear' } },
    ])
    expect(JSON.stringify([app.logs.entries, app.reports, app.calls])).not.toContain('secret')
    expect(outcomes(app.calls)).toEqual(['evict error', 'clear error'])
  })

  it('a synchronous store may throw', async () => {
    const store = failing()
    store.read = () => {
      throw down
    }
    await using app = await boot({ caches: [Users], cache: { store } })
    expect(await app.caches.getOrLoad(Users, ['1'], async () => 'Ada')).toBe('Ada')
  })
})

describe('a store that does not answer', () => {
  it('is given up after the timeout', async () => {
    const store = new RemoteStore()
    store.before = () => new Promise(() => {})
    await using app = await boot({ caches: [Users], cache: { store, timeout: 20 } })
    const started = performance.now()
    expect(await app.caches.getOrLoad(Users, ['1'], async () => 'Ada')).toBe('Ada')
    expect(performance.now() - started).toBeLessThan(400)
    await app.caches.evict(Users, ['1'])
    expect(app.logs.entries.at(-1)?.context?.['err']).toMatchObject({
      name: 'CacheTimeoutError',
      message: "Cache store 'remote' did not answer to evict within 20 ms",
    })
  })
})

describe('outages', () => {
  let clock: ReturnType<typeof spyOn> | undefined
  afterEach(() => {
    clock?.mockRestore()
    clock = undefined
  })

  it('are logged once, until the store has answered for a while', async () => {
    const store = failing('read')
    await using app = await boot({ caches: [Users], cache: { store }, listen: false })
    let now = 100_000
    clock = spyOn(performance, 'now').mockImplementation(() => now)
    const call = async (): Promise<unknown> => app.caches.get(Users, ['1'])
    for (let index = 0; index < 5; index++) await call()
    const { before } = store
    store.before = () => undefined
    now += 1_000
    await call() // one answer between two failures: the same outage
    store.before = before
    await call()
    expect(app.logs.messages('warn')).toEqual(["Cache store 'remote' failed: the methods run without cache"])
    store.before = () => undefined
    now += 10_000
    await call()
    expect(app.logs.messages('info')).toContain("Cache store 'remote' answers again")
    store.before = before
    await call()
    expect(app.logs.messages('warn')).toHaveLength(2)
  })
})

describe('a store that keeps strings', () => {
  const json: CacheCodec<{ name: string }> = {
    encode: value => JSON.stringify(value),
    decode: text => JSON.parse(text) as { name: string },
  }

  it('gets the values encoded by the codec', async () => {
    const People = createCache<[id: string], { name: string }>('people', { ttl: '5m', codec: json })
    await using app = await boot({ caches: [People], cache: { store: new RemoteStore('string') } })
    const ada = { name: 'Ada' }
    expect(await app.caches.getOrLoad(People, ['1'], async () => ada)).toBe(ada)
    const found = await app.caches.get(People, ['1'])
    expect(found).toEqual({ value: ada })
    expect(found?.value).not.toBe(ada)
  })

  it('goes on when the codec fails, and says it once', async () => {
    const codec: CacheCodec<string> = {
      encode: value => value,
      decode: () => {
        throw new Error('old format')
      },
    }
    const Broken = createCache<[id: string], string>('broken', { ttl: '5m', codec })
    await using app = await boot({ caches: [Broken], cache: { store: new RemoteStore('string') } })
    let loads = 0
    for (let index = 0; index < 3; index++) await app.caches.getOrLoad(Broken, ['1'], async () => `${++loads}`)
    expect(loads).toBe(3)
    expect(app.logs.messages('warn')).toEqual([
      "The codec of the cache 'broken' cannot decode a value: it is not cached",
    ])
  })

  it('refuses at boot a cache without codec', async () => {
    await expect(boot({ caches: [Users], cache: { store: new RemoteStore('string') } })).rejects.toThrow(
      /ZNIGHT090.*The store 'remote' keeps strings: the cache 'users' needs a codec/,
    )
  })
})
