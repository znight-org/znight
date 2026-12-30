/**
 * Two instances of the application behind a load balancer: what one writes, the other must not hide
 * with an old entry.
 *
 * The same tests run twice: in memory, where both share a PGlite and a `memoryCacheStore()`, and with
 * `ZNIGHT_INTEGRATION=1` (`bun run test:integration`, Docker required) on PostgreSQL and Redis, where
 * each instance opens its own connections.
 */
import type { CacheStore } from '@znight/cache'
import type { TestApp } from '@znight/testing'

import { RedisContainer } from '@testcontainers/redis'
import { memoryCacheStore } from '@znight/cache'
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers'

import { type Database, openDatabase } from '../src/db/database.js'
import { createTestApp, type ObservedDatabase, observe, type ProductJson, type TestAppSetup } from './support/app.js'
import { afterAll, afterEach, beforeAll, describe, expect, test as it } from 'bun:test'

interface Instance {
  readonly app: TestApp
  readonly database: ObservedDatabase
}

/** What the instances share, and the way to start one of them. */
interface Servers extends AsyncDisposable {
  connect(): Promise<Required<Pick<TestAppSetup, 'database'>> & TestAppSetup>
}

async function inMemory(): Promise<Servers> {
  const database: Database = await openDatabase(undefined)
  const memory = memoryCacheStore()
  // an instance that stops must not empty the store of the other
  const store: CacheStore = {
    name: 'shared memory',
    format: memory.format,
    read: (key, groups) => memory.read(key, groups),
    write: (key, entry) => memory.write(key, entry),
    evict: (key, groups) => memory.evict(key, groups),
    invalidate: group => memory.invalidate(group),
  }
  return {
    connect: async () => ({ database: { query: database.query, close: async () => {} }, store }),
    [Symbol.asyncDispose]: () => database.close(),
  }
}

async function inContainers(): Promise<Servers> {
  const containers: StartedTestContainer[] = []
  const redis = await new RedisContainer('redis:7.4-alpine').start()
  containers.push(redis)
  const postgres = await new GenericContainer('postgres:18-alpine')
    .withEnvironment({ POSTGRES_PASSWORD: 'catalog', POSTGRES_DB: 'catalog' })
    .withExposedPorts(5432)
    // the image starts the server twice: once to create the database
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start()
  containers.push(postgres)
  const url = `postgres://postgres:catalog@${postgres.getHost()}:${postgres.getMappedPort(5432)}/catalog`
  return {
    connect: async () => ({ database: await openDatabase(url), env: { REDIS_URL: redis.getConnectionUrl() } }),
    [Symbol.asyncDispose]: async () => {
      for (const container of containers) await container.stop()
    },
  }
}

const INTEGRATION = process.env.ZNIGHT_INTEGRATION === '1'

for (const { name, start, enabled } of [
  { name: 'in memory', start: inMemory, enabled: true },
  { name: 'PostgreSQL and Redis (testcontainers)', start: inContainers, enabled: INTEGRATION },
]) {
  describe.skipIf(!enabled)(`two instances: ${name}`, () => {
    let servers: Servers
    const instances: Instance[] = []

    beforeAll(async () => {
      servers = await start()
    }, 180_000)
    afterAll(() => servers?.[Symbol.asyncDispose]())
    afterEach(async () => {
      for (const { app, database } of instances.splice(0)) {
        await app.close()
        await database.close()
      }
    })

    async function startInstance(): Promise<Instance> {
      const { database: opened, ...setup } = await servers.connect()
      const database = observe(opened)
      const instance = { app: await createTestApp({ ...setup, database }), database }
      instances.push(instance)
      return instance
    }

    const read = async ({ app }: Instance, id: string) =>
      (await app.inject({ url: `/products/${id}` })).json<ProductJson>()

    const price = async ({ app }: Instance, id: string, priceCents: number) => {
      const body = { name: 'Any', category: 'coffee', priceCents, stock: 1 }
      expect((await app.inject({ method: 'PUT', url: `/products/${id}`, body })).status).toBe(200)
    }

    it('share the entries and the evictions', async () => {
      const [a, b] = await Promise.all([startInstance(), startInstance()])
      const first = await read(a, 'aeropress')
      expect(await read(b, 'aeropress')).toEqual(first)
      expect([a.database.taken(), b.database.taken()]).toEqual([['SELECT'], []])

      await price(b, 'aeropress', 100)
      expect((await read(a, 'aeropress')).priceCents).toBe(100)
      expect((await read(b, 'aeropress')).priceCents).toBe(100)
    })

    it('never put an old product back', async () => {
      const [a, b] = await Promise.all([startInstance(), startInstance()])
      await price(a, 'burr-grinder', 1)

      // instance A has read the price of 1, and is slow to come back with it...
      const reading = Promise.withResolvers<void>()
      const slow = Promise.withResolvers<void>()
      a.database.after = () => {
        reading.resolve()
        return slow.promise
      }
      const late = read(a, 'burr-grinder')
      await reading.promise
      // ...while instance B writes the price of 2, and evicts
      await price(b, 'burr-grinder', 2)
      slow.resolve()

      // the request in progress gets what it has read, and the cache does not keep it
      expect((await late).priceCents).toBe(1)
      expect((await read(a, 'burr-grinder')).priceCents).toBe(2)
      expect((await read(b, 'burr-grinder')).priceCents).toBe(2)
    })
  })
}
