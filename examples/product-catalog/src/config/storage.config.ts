import { Config, Env, Secret } from '@znight/config'

/** What the instances share. The URLs hold passwords: `@Secret` keeps them out of the logs and the errors. */
@Config('storage')
export class StorageConfig {
  /** PostgreSQL server. Unset: PGlite (PostgreSQL compiled to WebAssembly) in memory, for one instance. */
  @Secret('DATABASE_URL')
  databaseUrl?: string

  /** Redis or Valkey server of the cache. Unset: the memory of the process, for one instance. */
  @Secret('REDIS_URL')
  redisUrl?: string

  /** First characters of the keys in Redis: a server can be shared with other applications. */
  @Env('CACHE_PREFIX')
  cachePrefix = 'catalog:'
}
