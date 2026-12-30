import type { Logger } from '@znight/observability'
import type { StorageConfig } from '../config/storage.config.js'
import type { Database, Row } from './database.js'

import { Factory, Provides } from '@znight/core'

import { openDatabase } from './database.js'

/**
 * The data layer: `@Provides` makes the method a provider of its return type, the `Database`
 * interface. It is async, so the container awaits it at boot, and `dispose` closes the connections on
 * shutdown, after the providers that use them.
 */
@Factory()
export class DatabaseFactory {
  @Provides({ dispose: 'close' })
  async database(config: StorageConfig, logger: Logger): Promise<Database> {
    const database = await openDatabase(config.databaseUrl)
    return {
      query: async <R extends Row>(sql: string, params?: readonly unknown[]) => {
        const start = performance.now()
        const rows = await database.query<R>(sql, params)
        // the way to see the cache work with LOG_LEVEL=debug: a hit has no such line
        logger.debug('SQL', { sql, rows: rows.length, durationMs: Math.round((performance.now() - start) * 10) / 10 })
        return rows
      },
      close: () => database.close(),
    }
  }
}
