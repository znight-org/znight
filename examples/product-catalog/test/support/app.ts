import type { CacheStore } from '@znight/cache'
import type { ProviderKey } from '@znight/core'
import type { Database, Row } from '../../src/db/database.js'
import type { Product } from '../../src/products/product.js'

import { inline } from '@znight/config'
import { TestApp } from '@znight/testing'

import { metadata } from '../../src/.znight/container.generated.js'
import { plugins } from '../../src/plugins.js'

/** A product as JSON gives it. */
export type ProductJson = Omit<Product, 'updatedAt'> & { readonly updatedAt: string }

/** A database that remembers its statements: an answer of the cache has none. */
export interface ObservedDatabase extends Database {
  /** The first word of the statements since the last call: `SELECT`, `INSERT`... */
  taken(): string[]
  /** Called when a statement has read or written its rows: return a promise to keep them on their way. */
  after: () => unknown
}

export function observe(database: Database): ObservedDatabase {
  const statements: string[] = []
  const observed: ObservedDatabase = {
    after: () => undefined,
    taken: () => statements.splice(0),
    query: async <R extends Row>(sql: string, params?: readonly unknown[]) => {
      statements.push(sql.split(/\s/, 1)[0] as string)
      const rows = await database.query<R>(sql, params)
      await observed.after()
      return rows
    },
    close: () => database.close(),
  }
  return observed
}

export interface TestAppSetup {
  /** Default: a fresh PGlite in memory. */
  readonly database?: Database
  /** Default: the memory of the process, or Redis with `env.REDIS_URL`. */
  readonly store?: CacheStore
  /** Configuration values, over the test defaults. */
  readonly env?: Readonly<Record<string, string>>
}

/** The application with the plugins of `src/main.ts` and a configuration that does not depend on the machine. */
export function createTestApp({ database, store, env }: TestAppSetup = {}): Promise<TestApp> {
  // a value is never disposed by the container: the test closes its database
  const overrides: (readonly [ProviderKey, unknown])[] = database === undefined ? [] : [['Database', database]]
  return TestApp.create({
    metadata,
    plugins: plugins({
      config: [inline({ LOG_LEVEL: 'silent', PORT: '0', HOST: '127.0.0.1', ...env })],
      ...(store === undefined ? {} : { store }),
    }),
    overrides,
  })
}
