import type { CacheRead, CacheStore } from '../store.ts'

import { randomUUID } from 'node:crypto'

/** A conformance scenario of {@link CacheStore}: `run` throws on failure (runner-agnostic). */
export interface CacheStoreScenario {
  readonly name: string
  /**
   * Runs the scenario against a store built by `create` (called once per scenario), and opened. Keys and
   * groups are random, so one store may serve every scenario. Closing it is up to the test. Takes up to
   * about half a second (real expirations).
   */
  run(create: () => CacheStore | Promise<CacheStore>): Promise<void>
}

/** Time to live of the scenarios that wait for the end of an entry. */
const SHORT_TTL = 100
/** Long enough for a short entry to expire, whatever the clock of the store. */
const EXPIRY_WAIT = 250

/**
 * What every store must do (RFC 0017 §4.4, §4.5): keep and expire entries, evict, invalidate a group,
 * and above all refuse the write of a load that started before an eviction, an invalidation or another
 * write.
 *
 * ```ts
 * for (const scenario of cacheStoreScenarios) {
 *   test(`MemcachedStore: ${scenario.name}`, () => scenario.run(() => new MemcachedStore(client)))
 * }
 * ```
 *
 * The values are strings, which both formats keep.
 */
export const cacheStoreScenarios: readonly CacheStoreScenario[] = Object.freeze([
  scenario('a written entry is read back', async cache => {
    const miss = await cache.expectMiss('a key never written')
    await cache.expectWritten(miss, 'one', 'the write that follows a miss')
    await cache.expectValue('one', 'after the write')
    await cache.expectValue('one', 'on the second read')
  }),
  scenario('an entry expires after its time to live', async cache => {
    await cache.expectWritten(await cache.read(), 'one', 'the write', SHORT_TTL)
    await cache.expectValue('one', 'before the end of the time to live')
    await sleep(EXPIRY_WAIT)
    const miss = await cache.expectMiss('after the time to live')
    await cache.expectWritten(miss, 'two', 'the write that follows the expiration')
    await cache.expectValue('two', 'after the second write')
  }),
  scenario('an evicted entry is a miss, and can be written again', async cache => {
    await cache.expectWritten(await cache.read(), 'one', 'the first write')
    await cache.evict()
    const miss = await cache.expectMiss('after the eviction')
    await cache.expectWritten(miss, 'two', 'the write of a load that started after the eviction')
    await cache.expectValue('two', 'after the second write')
  }),
  scenario('a load that started before an eviction is refused', async cache => {
    const before = await cache.read()
    await cache.evict() // nothing to remove: the store must remember it all the same
    await cache.expectRefused(before, 'old', 'the write of a load that started before the eviction')
    await cache.expectMiss('after the refused write')
  }),
  scenario('a refresh that started before an eviction is refused', async cache => {
    await cache.expectWritten(await cache.read(), 'one', 'the first write')
    const before = await cache.read()
    await cache.evict()
    await cache.expectRefused(before, 'old', 'the write whose read found the evicted entry')
    await cache.expectMiss('after the refused write')
  }),
  scenario('an entry that expires does not hide the eviction that came before it', async cache => {
    const before = await cache.read()
    await cache.evict()
    await cache.expectWritten(await cache.read(), 'new', 'the write after the eviction', SHORT_TTL)
    await sleep(EXPIRY_WAIT)
    await cache.expectRefused(before, 'old', 'the write of a load that started before the eviction')
    await cache.expectMiss('after the refused write')
  }),
  scenario('of two loads that started together, the second write is refused', async cache => {
    const first = await cache.read()
    const second = await cache.read()
    await cache.expectWritten(first, 'one', 'the first write')
    await cache.expectRefused(second, 'two', 'the write of the other load')
    await cache.expectValue('one', 'after both writes')
  }),
  scenario('an entry is replaced with the token of a read that found it', async cache => {
    await cache.expectWritten(await cache.read(), 'one', 'the first write')
    await cache.expectWritten(await cache.read(), 'two', 'the write that follows a hit')
    await cache.expectValue('two', 'after the second write')
  }),
  scenario('invalidating a group makes all its entries a miss, and no other', async (cache, store) => {
    const sibling = new Probe(store, cache.groups)
    const other = new Probe(store)
    for (const probe of [cache, sibling, other]) await probe.expectWritten(await probe.read(), 'one', 'the write')
    await store.invalidate(cache.group)
    await sibling.expectMiss('of the same group, after its invalidation')
    const miss = await cache.expectMiss('after the invalidation of its group')
    await other.expectValue('one', 'in another group')
    await cache.expectWritten(miss, 'two', 'the write of a load that started after the invalidation')
    await cache.expectValue('two', 'after the second write')
  }),
  scenario('a load that started before the invalidation of its group is refused', async (cache, store) => {
    const before = await cache.read()
    await store.invalidate(cache.group)
    await cache.expectRefused(before, 'old', 'the write of a load that started before the invalidation')
    await cache.expectMiss('after the refused write')
  }),
  scenario('keys are independent', async (cache, store) => {
    const sibling = new Probe(store, cache.groups)
    await cache.expectWritten(await cache.read(), 'one', 'the first key')
    const before = await cache.read()
    await sibling.expectWritten(await sibling.read(), 'two', 'the second key')
    await sibling.evict()
    await sibling.expectMiss('of the evicted key')
    await cache.expectValue('one', 'of the other key')
    await cache.expectWritten(before, 'three', 'a write when only another key changed')
  }),
])

/** One key of a store, with its expectations. */
class Probe {
  readonly #store: CacheStore
  readonly #key: string
  readonly groups: readonly string[]

  constructor(store: CacheStore, groups: readonly string[] = [`znight:cache:scenario:${randomUUID()}`]) {
    this.#store = store
    this.groups = groups
    this.#key = `${this.group}:${randomUUID()}`
  }

  get group(): string {
    return this.groups[0] as string
  }

  async read(): Promise<CacheRead> {
    return await this.#store.read(this.#key, this.groups)
  }

  async evict(): Promise<void> {
    await this.#store.evict(this.#key, this.groups)
  }

  async expectMiss(when: string): Promise<CacheRead> {
    const read = await this.read()
    if (read.hit) throw new Error(`expected a miss ${when}, got ${JSON.stringify(read.value)}`)
    return read
  }

  async expectValue(value: string, when: string): Promise<void> {
    const read = await this.read()
    if (!read.hit) throw new Error(`expected ${JSON.stringify(value)} ${when}, got a miss`)
    if (read.value !== value) {
      throw new Error(`expected ${JSON.stringify(value)} ${when}, got ${JSON.stringify(read.value)}`)
    }
  }

  async expectWritten(read: CacheRead, value: string, what: string, ttlMs = 60_000): Promise<void> {
    if (!(await this.#write(read, value, ttlMs))) throw new Error(`expected ${what} to be accepted (true), got false`)
  }

  async expectRefused(read: CacheRead, value: string, what: string): Promise<void> {
    if (await this.#write(read, value, 60_000)) throw new Error(`expected ${what} to be refused (false), got true`)
  }

  async #write(read: CacheRead, value: string, ttlMs: number): Promise<boolean> {
    return await this.#store.write(this.#key, { value, ttlMs, token: read.token, groups: this.groups })
  }
}

function scenario(name: string, body: (cache: Probe, store: CacheStore) => Promise<void>): CacheStoreScenario {
  return Object.freeze({
    name,
    async run(create: () => CacheStore | Promise<CacheStore>): Promise<void> {
      const store = await create()
      await store.open?.()
      try {
        await body(new Probe(store), store)
      } catch (error) {
        if (error instanceof Error) error.message = `[cache store '${store.name}'] ${name}: ${error.message}`
        throw error
      }
    },
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
