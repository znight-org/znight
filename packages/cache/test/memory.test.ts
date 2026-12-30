import type { CacheRead, CacheStore } from '../src/index.ts'

import { EVICTION_MEMORY_MS, memoryCacheStore } from '../src/index.ts'
import { cacheStoreScenarios } from '../src/testing/index.ts'
import { RemoteStore } from './helpers.ts'
import { afterEach, describe, expect, test as it, spyOn } from 'bun:test'

const GROUPS = ['users']

function put(store: CacheStore, key: string, value: unknown, ttlMs = 60_000): unknown {
  const { token } = store.read(key, GROUPS) as CacheRead
  return store.write(key, { value, ttlMs, token, groups: GROUPS })
}

function read(store: CacheStore, key: string): unknown {
  const found = store.read(key, GROUPS) as CacheRead
  return found.hit ? found.value : 'miss'
}

describe('store scenarios', () => {
  for (const scenario of cacheStoreScenarios) {
    it(`memory: ${scenario.name}`, () => scenario.run(() => memoryCacheStore()))
  }

  it('fail on a store that forgets its evictions, and name it', async () => {
    const forgetful = new RemoteStore()
    forgetful.write = async () => true
    const failures: string[] = []
    for (const scenario of cacheStoreScenarios) {
      await scenario.run(() => forgetful).catch(error => failures.push((error as Error).message))
    }
    expect(failures).toContain(
      "[cache store 'remote'] a load that started before an eviction is refused: expected the write of a load that started before the eviction to be refused (false), got true",
    )
  })
})

/** The memory store answers at once: its methods never return promises. */
function evict(store: CacheStore, key: string): void {
  void store.evict(key, GROUPS)
}

describe('memoryCacheStore()', () => {
  let clock: ReturnType<typeof spyOn> | undefined
  afterEach(() => {
    clock?.mockRestore()
    clock = undefined
  })

  it('keeps the values themselves', () => {
    const store = memoryCacheStore()
    const user = { id: '1' }
    put(store, 'a', user)
    expect(read(store, 'a')).toBe(user)
    expect(store.format).toBe('reference')
  })

  it('drops the least recently used entry of a cache beyond maxEntries', () => {
    const store = memoryCacheStore({ maxEntries: 2 })
    put(store, 'a', 1)
    put(store, 'b', 2)
    read(store, 'a')
    put(store, 'c', 3)
    expect([read(store, 'a'), read(store, 'b'), read(store, 'c')]).toEqual([1, 'miss', 3])
  })

  it('counts the entries of each cache apart', () => {
    const store = memoryCacheStore({ maxEntries: 1 })
    put(store, 'a', 1)
    const other = ['orders']
    const { token } = store.read('b', other) as CacheRead
    expect(store.write('b', { value: 2, ttlMs: 1000, token, groups: other })).toBe(true)
    expect(read(store, 'a')).toBe(1)
  })

  it('remembers more evictions than it keeps by refusing the oldest loads', () => {
    const store = memoryCacheStore()
    const before = store.read('a', GROUPS) as CacheRead
    evict(store, 'a')
    for (let index = 0; index < 10_050; index++) evict(store, `other-${index}`)
    expect(store.write('a', { value: 'old', ttlMs: 1000, token: before.token, groups: GROUPS })).toBe(false)
    expect(put(store, 'a', 'new')).toBe(true)
  })

  it('forgets an eviction after a minute, without letting an older load in', () => {
    const store = memoryCacheStore()
    let now = 1_000
    clock = spyOn(performance, 'now').mockImplementation(() => now)
    const before = store.read('a', GROUPS) as CacheRead
    evict(store, 'a')
    now += EVICTION_MEMORY_MS + 1
    evict(store, 'b') // cleans up
    expect(store.write('a', { value: 'old', ttlMs: 1000, token: before.token, groups: GROUPS })).toBe(false)
  })

  it('refuses an invalid maxEntries', () => {
    for (const maxEntries of [0, -1, 1.5, Number.NaN, '10' as never]) {
      expect(() => memoryCacheStore({ maxEntries })).toThrow(/ZNIGHT090.*'maxEntries' must be an integer >= 1/)
    }
  })
})
