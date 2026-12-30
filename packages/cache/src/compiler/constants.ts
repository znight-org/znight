/**
 * Constants shared by the compiler extension modules. This module must stay free of runtime imports:
 * the extension entry is loaded by the compiler, which must never load the cache runtime.
 */
import type { ErrorCode } from '@znight/core'

/** Name of the extension, also the key of `metadata.extensions.cache`. */
export const EXTENSION_NAME = 'cache'

/** Package of the runtime, imported by the generated module. */
export const PACKAGE = '@znight/cache'

/** Canonical identities of the package. */
export const Ids: Readonly<
  Record<
    'Cacheable' | 'CacheEvict' | 'CacheableInterceptor' | 'CacheEvictInterceptor' | 'CacheManager' | 'createCache',
    string
  >
> = Object.freeze({
  Cacheable: '@znight/cache#Cacheable',
  CacheEvict: '@znight/cache#CacheEvict',
  CacheableInterceptor: '@znight/cache#CacheableInterceptor',
  CacheEvictInterceptor: '@znight/cache#CacheEvictInterceptor',
  CacheManager: '@znight/cache#CacheManager',
  createCache: '@znight/cache#createCache',
})

/** Options of `createCache()`, which `@Cacheable({ ... })` takes too. */
export const CACHE_OPTION_KEYS: readonly string[] = ['ttl', 'nullish', 'codec']

/** ZNIGHT090: invalid cache. */
export const INVALID_CACHE: ErrorCode = 'ZNIGHT090'

/** Deterministic string comparison (never `localeCompare`). */
export function compareStrings(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}
