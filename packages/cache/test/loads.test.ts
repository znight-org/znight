/** Loads, evictions and the race between them (RFC 0017 §4.3 to §4.5), through `CacheManager`. */
import type { CacheRead } from '../src/index.ts'

import { createCache, memoryCacheStore } from '../src/index.ts'
import { boot, deferred, outcomes, RemoteStore, settle } from './helpers.ts'
import { afterEach, describe, expect, test as it, spyOn } from 'bun:test'

const Users = createCache<[id: string], string | undefined | null>('users', { ttl: '5m' })
const Orders = createCache<[id: string], string>('orders', { ttl: '5m' })

describe('loads', () => {
  it('runs the method once, then serves its value', async () => {
    await using app = await boot({ caches: [Users] })
    let loads = 0
    const load = async (): Promise<string> => `user ${++loads}`
    expect(await app.caches.getOrLoad(Users, ['1'], load)).toBe('user 1')
    expect(await app.caches.getOrLoad(Users, ['1'], load)).toBe('user 1')
    expect(await app.caches.getOrLoad(Users, ['2'], load)).toBe('user 2')
    expect(outcomes(app.calls)).toEqual(['load miss', 'load hit', 'load miss'])
    expect(app.calls[0]).toMatchObject({ cache: 'users' })
    expect(app.calls[0]?.loadMs).toBeNumber()
    expect(app.calls[1]?.loadMs).toBeUndefined()
  })

  for (const [name, store] of [
    ['memory', () => memoryCacheStore()],
    ['remote', () => new RemoteStore()],
  ] as const) {
    it(`shares one load between concurrent callers (${name} store)`, async () => {
      await using app = await boot({ caches: [Users], cache: { store: store() } })
      const gate = deferred<string>()
      let loads = 0
      const callers = Array.from({ length: 20 }, () =>
        app.caches.getOrLoad(Users, ['1'], () => {
          loads++
          return gate.promise
        }),
      )
      await settle()
      gate.resolve('Ada')
      expect(await Promise.all(callers)).toEqual(Array.from({ length: 20 }, () => 'Ada'))
      expect(loads).toBe(1)
      expect(outcomes(app.calls).filter(outcome => outcome === 'load shared')).toHaveLength(19)
    })
  }

  it('gives an error to every caller, and stores nothing', async () => {
    await using app = await boot({ caches: [Users] })
    const failure = new Error('database is down')
    const load = (): Promise<string> => Promise.reject(failure)
    const results = await Promise.allSettled([
      app.caches.getOrLoad(Users, ['1'], load),
      app.caches.getOrLoad(Users, ['1'], load),
    ])
    expect(results.map(result => (result as PromiseRejectedResult).reason)).toEqual([failure, failure])
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
    expect(await app.caches.getOrLoad(Users, ['1'], async () => 'Ada')).toBe('Ada')
    expect(app.calls[0]?.error).toBe(failure)
  })

  it('rejects when the function throws', async () => {
    await using app = await boot({ caches: [Users] })
    const load = (): never => {
      throw new Error('not async')
    }
    await expect(app.caches.getOrLoad(Users, ['1'], load)).rejects.toThrow('not async')
  })

  it('stores null and undefined, unless the cache says otherwise', async () => {
    const Known = createCache<[id: string], string | undefined>('known', { ttl: '5m', nullish: false })
    await using app = await boot({ caches: [Users, Known] })
    let loads = 0
    const load = (): Promise<undefined> => {
      loads++
      return Promise.resolve(undefined)
    }
    await app.caches.getOrLoad(Users, ['1'], load)
    await app.caches.getOrLoad(Users, ['1'], load)
    expect(loads).toBe(1)
    expect(await app.caches.get(Users, ['1'])).toEqual({ value: undefined })
    await app.caches.getOrLoad(Known, ['1'], load)
    await app.caches.getOrLoad(Known, ['1'], load)
    expect(loads).toBe(3)
  })

  it('runs a load that asks for its own key instead of waiting for itself', async () => {
    await using app = await boot({ caches: [Users, Orders] })
    const load = (depth: number): Promise<string> =>
      app.caches.getOrLoad(Users, ['1'], async () =>
        depth === 0
          ? 'deep'
          : String(await app.caches.getOrLoad(Orders, [`${depth}`], async () => String(await load(depth - 1)))),
      ) as Promise<string>
    expect(await load(3)).toBe('deep')
  })

  it('serves the entry until its time to live ends', async () => {
    const Short = createCache<[id: string], number>('short', { ttl: 40 })
    await using app = await boot({ caches: [Short] })
    let loads = 0
    const load = (): Promise<number> => app.caches.getOrLoad(Short, ['1'], async () => ++loads)
    expect([await load(), await load()]).toEqual([1, 1])
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(await load()).toBe(2)
  })
})

describe('evictions', () => {
  it('removes one entry, or all those of a cache', async () => {
    await using app = await boot({ caches: [Users, Orders] })
    for (const id of ['1', '2', '3']) await app.caches.set(Users, [id], `user ${id}`)
    await app.caches.set(Orders, ['1'], 'order')
    await app.caches.evict(Users, ['1'])
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
    expect(await app.caches.get(Users, ['2'])).toEqual({ value: 'user 2' })
    await app.caches.clear(Users)
    expect(await app.caches.get(Users, ['2'])).toBeUndefined()
    expect(await app.caches.get(Users, ['3'])).toBeUndefined()
    expect(await app.caches.get(Orders, ['1'])).toEqual({ value: 'order' })
    expect(outcomes(app.calls)).toContain('clear done')
    expect(outcomes(app.calls)).toContain('evict done')
  })

  for (const [name, evict] of [
    ['evict()', app => app.caches.evict(Users, ['1'])],
    ['clear()', app => app.caches.clear(Users)],
    ['set()', app => app.caches.set(Users, ['1'], 'new')],
  ] as [string, (app: Awaited<ReturnType<typeof boot>>) => Promise<void>][]) {
    for (const store of [() => memoryCacheStore(), () => new RemoteStore()]) {
      it(`a load that started before ${name} is not stored, nor joined after it (${store().name})`, async () => {
        await using app = await boot({ caches: [Users], cache: { store: store() } })
        const gate = deferred<string>()
        const old = app.caches.getOrLoad(Users, ['1'], () => gate.promise)
        await settle()
        await evict(app)
        // the old load still runs: a caller that comes now must not wait for the old value
        expect(await app.caches.getOrLoad(Users, ['1'], async () => 'new')).toBe('new')
        gate.resolve('old')
        expect(await old).toBe('old')
        expect(await app.caches.get(Users, ['1'])).toEqual({ value: 'new' })
      })
    }
  }

  it('a load that starts while the store evicts is not stored', async () => {
    const store = new RemoteStore()
    await using app = await boot({ caches: [Users], cache: { store } })
    await app.caches.set(Users, ['1'], 'old')
    const evicting = deferred()
    store.before = operation => (operation === 'evict' ? evicting.promise : undefined)
    const evicted = app.caches.evict(Users, ['1'])
    // the store still has the old entry: this caller gets it, once
    expect(await app.caches.getOrLoad(Users, ['1'], async () => 'new')).toBe('old')
    evicting.resolve()
    await evicted
    expect(await app.caches.getOrLoad(Users, ['1'], async () => 'new')).toBe('new')
  })

  it('never serves an old value, whatever the order (300 rounds)', async () => {
    const store = new RemoteStore()
    const pause = (upTo = 3): Promise<void> => new Promise(resolve => setTimeout(resolve, Math.random() * upTo))
    store.before = () => pause()
    await using app = await boot({ caches: [Users], cache: { store }, listen: false })
    let stale = 0
    await Promise.all(
      Array.from({ length: 300 }, async (_, round) => {
        const key = [`${round}`] as [string]
        let row = 0
        const load = async (): Promise<string> => {
          const value = row
          await pause(10)
          return String(value)
        }
        const update = async (): Promise<void> => {
          await pause(12)
          row++
          await app.caches.evict(Users, key)
        }
        const loads = Array.from({ length: 4 }, () => pause().then(() => app.caches.getOrLoad(Users, key, load)))
        await Promise.all([...loads, update(), update()])
        if ((await app.caches.getOrLoad(Users, key, load)) !== '2') stale++
      }),
    )
    expect(stale).toBe(0)
  })
})

describe('long loads', () => {
  let clock: ReturnType<typeof spyOn> | undefined
  afterEach(() => {
    clock?.mockRestore()
    clock = undefined
  })

  it('does not store a load that lasts longer than the memory of the evictions', async () => {
    await using app = await boot({ caches: [Users] })
    let now = 5_000
    clock = spyOn(performance, 'now').mockImplementation(() => now)
    const slow = (): Promise<string> => {
      now += 60_000
      return Promise.resolve('late')
    }
    expect(await app.caches.getOrLoad(Users, ['1'], slow)).toBe('late')
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
  })
})

describe('get() and set()', () => {
  it('writes and reads by hand', async () => {
    await using app = await boot({ caches: [Users] })
    expect(await app.caches.get(Users, ['1'])).toBeUndefined()
    await app.caches.set(Users, ['1'], 'Ada')
    await app.caches.set(Users, ['1'], 'Grace')
    expect(await app.caches.get(Users, ['1'])).toEqual({ value: 'Grace' })
    expect(outcomes(app.calls)).toEqual(['get miss', 'set done', 'set done', 'get hit'])
  })

  it('evicts instead of storing a nullish value that the cache does not keep', async () => {
    const Known = createCache<[id: string], string | undefined>('known', { ttl: '5m', nullish: false })
    await using app = await boot({ caches: [Known] })
    await app.caches.set(Known, ['1'], 'Ada')
    await app.caches.set(Known, ['1'], undefined)
    expect(await app.caches.get(Known, ['1'])).toBeUndefined()
  })

  it('refuses a key that is not made of plain values', async () => {
    await using app = await boot({ caches: [Users] })
    const key = [new Map()] as never
    await expect(app.caches.get(Users, key)).rejects.toThrow(/ZNIGHT090/)
    await expect(app.caches.evict(Users, key)).rejects.toThrow(/ZNIGHT090/)
    await expect(app.caches.getOrLoad(Users, key, async () => 'Ada')).rejects.toThrow(/ZNIGHT090/)
  })

  it('gives the store the prefix, the name and the key', async () => {
    const store = new RemoteStore()
    await using app = await boot({ caches: [Users], cache: { store, prefix: 'shop:' } })
    await app.caches.getOrLoad(Users, ['1'], async () => 'Ada')
    await app.caches.evict(Users, ['1'])
    await app.caches.clear(Users)
    const key = store.operations[0]?.slice('read '.length)
    expect(key).toStartWith('shop:users:')
    expect(store.operations).toEqual([`read ${key}`, `write ${key}`, `evict ${key}`, 'invalidate shop:users'])
    const read = (await store.read(key as string, ['shop:users'])) as CacheRead
    expect(read.hit).toBe(false)
  })
})
