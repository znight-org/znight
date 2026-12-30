/**
 * `@znight/cache`: the results of methods, cached (RFC 0017). A cache is an exported constant with a
 * key type, a value type and a time to live; `@Cacheable` and `@CacheEvict` refer to it, and the
 * compiler checks both sides and generates the function that reads the key. Concurrent misses share one
 * load, and a load that started before an eviction is never stored.
 */

export type * from './metadata.ts'

export { type CacheCodec, type CacheOptions, type CacheRef, createCache } from './cache.ts'
export {
  type AsyncMethod,
  Cacheable,
  type CachedMethod,
  CacheEvict,
  type EvictAllOptions,
  type KeyedMethod,
  type KeyOptions,
  type ReturnsMethod,
} from './decorators.ts'
export { CacheTimeoutError } from './errors.ts'
export { CacheableInterceptor, CacheEvictInterceptor } from './interceptors.ts'
export { jsonCodec } from './json.ts'
export { CacheManager } from './manager.ts'
export { DEFAULT_MAX_ENTRIES, type MemoryCacheStoreOptions, memoryCacheStore } from './memory.ts'
export { type CacheOverride, type CachePluginOptions, DEFAULT_TIMEOUT_MS } from './options.ts'
export { CACHE_PLUGIN_NAME, CachePlugin, type CachePluginInstance } from './plugin.ts'
export { type CacheRead, type CacheStore, type CacheWrite, EVICTION_MEMORY_MS } from './store.ts'
export { CacheTokens } from './tokens.ts'
