/**
 * The Redis store on real servers: the scenarios of every store, several instances of an application,
 * outages, and a cluster.
 */
import type { CacheStore } from '../../src/index.ts'
import type { Booted } from '../helpers.ts'

import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis'
import { Cluster, Redis } from 'ioredis'

import { createCache } from '../../src/index.ts'
import { type RedisCacheStoreOptions, redisCacheStore } from '../../src/redis.ts'
import { type CacheStoreScenario, cacheStoreScenarios } from '../../src/testing/index.ts'
import { boot, outcomes } from '../helpers.ts'
import { eventually, integration, networkTo, sleep, startContainer } from './support.ts'
import { afterAll, beforeAll, describe, expect, test as it } from 'bun:test'

/** The oldest supported version, a current one, and Valkey. */
const SERVERS = [
  { name: 'redis 6.2', image: 'redis:6.2-alpine', command: ['redis-server'] },
  { name: 'redis', image: 'redis:7.4-alpine', command: ['redis-server'] },
  { name: 'valkey', image: 'valkey/valkey:9.0-alpine', command: ['valkey-server'] },
] as const

const Prices = createCache<[id: string], { cents: number; since: Date }>('prices', { ttl: '5m' })
const Stock = createCache<[id: string], number>('stock', { ttl: '5m' })

const price = (cents: number) => ({ cents, since: new Date(cents) })

async function runScenario(scenario: CacheStoreScenario, options: RedisCacheStoreOptions): Promise<void> {
  const stores: CacheStore[] = []
  try {
    await scenario.run(() => {
      const store = redisCacheStore(options)
      stores.push(store)
      return store
    })
  } finally {
    for (const store of stores) await store.close?.()
  }
}

function warnings(app: Booted): string[] {
  return app.logs.messages('warn')
}

for (const server of SERVERS) {
  describe.skipIf(!integration)(`Redis store on ${server.name} (testcontainers)`, () => {
    let container: StartedRedisContainer
    let url: string
    let client: Redis

    beforeAll(async () => {
      container = await startContainer(() => new RedisContainer(server.image).withCommand([...server.command]).start())
      url = container.getConnectionUrl()
      client = new Redis(url)
    }, 180_000)

    afterAll(async () => {
      client?.disconnect()
      await container?.stop()
    })

    /** An instance of the application: every one shares the store of the server. */
    const instance = (options: RedisCacheStoreOptions = { url }, timeout?: number): Promise<Booted> =>
      boot({
        caches: [Prices, Stock],
        cache: { store: redisCacheStore(options), ...(timeout === undefined ? {} : { timeout }) },
      })

    for (const scenario of cacheStoreScenarios) {
      it(`store: ${scenario.name}`, () => runScenario(scenario, { url }))
    }

    it('shares the entries, the evictions and the clears between the instances', async () => {
      await client.flushall()
      await using a = await instance()
      await using b = await instance({ client })
      expect(await a.caches.getOrLoad(Prices, ['1'], async () => price(100))).toEqual(price(100))
      expect(await b.caches.getOrLoad(Prices, ['1'], async () => price(200))).toEqual(price(100))
      await b.caches.evict(Prices, ['1'])
      expect(await a.caches.getOrLoad(Prices, ['1'], async () => price(200))).toEqual(price(200))
      await a.caches.set(Stock, ['1'], 3)
      await b.caches.clear(Prices)
      expect(await a.caches.get(Prices, ['1'])).toBeUndefined()
      expect(await b.caches.get(Stock, ['1'])).toEqual({ value: 3 })
      expect(outcomes(b.calls)).toContain('load hit')
      expect([...warnings(a), ...warnings(b)]).toEqual([])
      expect((await client.keys('*')).sort()).toEqual(['prices#', 'prices:["1"]', 'stock#', 'stock:["1"]'])
    })

    it('never keeps a value older than an eviction, with several instances', async () => {
      await using a = await instance()
      await using b = await instance()
      const apps = [a, b]
      let stale = 0
      let cached = 0
      for (let round = 0; round < 150; round++) {
        const key = `race-${round}`
        let database = 0
        const load = async (): Promise<number> => {
          const found = database
          await sleep(Math.random() * 4)
          return found
        }
        const read = async (index: number): Promise<void> => {
          await sleep(Math.random() * 6)
          await apps[index % 2]?.caches.getOrLoad(Stock, [key], load)
        }
        const update = async (index: number): Promise<void> => {
          await sleep(Math.random() * 6)
          database++
          await apps[index % 2]?.caches.evict(Stock, [key])
        }
        await Promise.all([read(0), read(1), read(2), read(3), update(0), update(1)])
        const found = await a.caches.get(Stock, [key])
        if (found !== undefined) cached++
        if (found !== undefined && found.value !== database) stale++
      }
      expect(stale).toBe(0)
      // otherwise the test shows nothing
      expect(cached).toBeGreaterThan(0)
    }, 60_000)

    it('works again after a restart that loses the scripts and the data', async () => {
      await using app = await instance()
      await app.caches.set(Stock, ['script'], 1)
      await client.script('FLUSH')
      await client.flushall()
      expect(await app.caches.get(Stock, ['script'])).toBeUndefined()
      await app.caches.set(Stock, ['script'], 2)
      expect(await app.caches.get(Stock, ['script'])).toEqual({ value: 2 })
      expect(warnings(app)).toEqual([])
    })

    it('fails at once during an outage, then uses the cache again', async () => {
      await using network = await networkTo(container.getHost(), container.getPort())
      await using app = await instance({ url: `redis://127.0.0.1:${network.port}` }, 5_000)
      await app.caches.set(Stock, ['outage'], 1)
      network.mode = 'cut'
      await eventually(() => app.caches.get(Stock, ['outage']).then(found => found === undefined), 'the outage')
      const start = performance.now()
      for (let index = 0; index < 20; index++) {
        expect(await app.caches.getOrLoad(Stock, ['outage'], async () => 2)).toBe(2)
      }
      expect(performance.now() - start).toBeLessThan(1_000)
      expect(warnings(app)).toEqual(["Cache store 'redis' failed: the methods run without cache"])
      network.mode = 'open'
      await eventually(() => app.caches.get(Stock, ['outage']).then(found => found !== undefined), 'the connection')
      // the loads of the outage have written nothing, not even later
      expect(await app.caches.get(Stock, ['outage'])).toEqual({ value: 1 })
      expect(warnings(app)).toHaveLength(1)
    }, 60_000)

    it('does not wait longer than the timeout for a server that does not answer', async () => {
      await using network = await networkTo(container.getHost(), container.getPort())
      await using app = await instance({ url: `redis://127.0.0.1:${network.port}` }, 100)
      await app.caches.set(Stock, ['slow'], 1)
      network.mode = 'stall'
      const start = performance.now()
      expect(await app.caches.getOrLoad(Stock, ['slow'], async () => 2)).toBe(2)
      expect(performance.now() - start).toBeLessThan(1_000)
      expect(warnings(app)).toHaveLength(1)
    }, 60_000)

    it('starts without the server, and uses it when it answers', async () => {
      await using network = await networkTo(container.getHost(), container.getPort())
      network.mode = 'cut'
      await using app = await instance({ url: `redis://127.0.0.1:${network.port}` })
      expect(warnings(app)).toEqual(["Cache store 'redis' failed: the methods run without cache"])
      expect(await app.caches.getOrLoad(Stock, ['late'], async () => 1)).toBe(1)
      network.mode = 'open'
      await eventually(async () => {
        await app.caches.set(Stock, ['late'], 2)
        return (await app.caches.get(Stock, ['late'])) !== undefined
      }, 'the connection')
    }, 60_000)

    it('neither uses nor closes the client of the application', async () => {
      const own = new Redis(url, { lazyConnect: true, keyPrefix: 'app:' })
      const app = await instance({ client: own })
      await app.caches.set(Stock, ['own'], 1)
      expect(own.status).toBe('wait')
      await app.app.stop()
      expect(await client.exists('app:stock:["own"]')).toBe(1)
      expect(await own.exists('stock:["own"]')).toBe(1)
      own.disconnect()
    })
  })

  describe.skipIf(!integration)(`Redis store on a cluster of ${server.name} (testcontainers)`, () => {
    let container: StartedRedisContainer
    let cluster: Cluster

    // one node with every slot: it refuses a command whose keys are in different slots, like a larger cluster
    beforeAll(async () => {
      container = await startContainer(() =>
        new RedisContainer(server.image)
          .withPassword('secret')
          .withCommand([...server.command, '--cluster-enabled', 'yes'])
          .start(),
      )
      const node = { host: container.getHost(), port: container.getPort() }
      const admin = new Redis({ ...node, password: 'secret' })
      // the node must tell its clients an address, and does not know the port of the host
      await admin.config('SET', 'cluster-announce-ip', '127.0.0.1')
      await admin.cluster('ADDSLOTS', ...Array.from({ length: 16_384 }, (_, slot) => slot))
      await eventually(async () => (await admin.cluster('INFO')).includes('cluster_state:ok'), 'the cluster')
      admin.disconnect()
      cluster = new Cluster([node], { natMap: () => node, redisOptions: { password: 'secret' } })
    }, 180_000)

    afterAll(async () => {
      cluster?.disconnect()
      await container?.stop()
    })

    for (const scenario of cacheStoreScenarios) {
      it(`store: ${scenario.name}`, () => runScenario(scenario, { client: cluster }))
    }
  })
}
