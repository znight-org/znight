/**
 * What the compiler generates for `@znight/cache` (RFC 0017 §6, architecture §9.11): the section
 * `metadata.extensions.cache`, and the options of the interceptors that the decorators add.
 */
import type { CacheRef } from './cache.ts'

/** The caches of the application. The section is absent when there is none. */
export interface CacheMetadata {
  /** Every exported `createCache()` constant and the caches of `@Cacheable({ ttl })`, sorted by name. */
  readonly caches: readonly CacheRef[]
  /**
   * Fingerprint of the type of the values, by name of cache: the text written in a shared store starts
   * with it (§4.6). A cache whose type cannot be read has none.
   */
  readonly fingerprints?: Readonly<Record<string, string>>
}

/** Reads the key from the arguments of a call. */
// biome-ignore lint/suspicious/noExplicitAny: the generated function is typed with the parameters of the method
export type KeyReader = (args: any) => readonly unknown[]

/** Options of the interceptor of `@Cacheable`. */
export interface CacheableOptions {
  readonly cache: CacheRef
  readonly key: KeyReader
}

/** Options of the interceptor of `@CacheEvict`: without `key`, the whole cache is cleared. */
export interface CacheEvictOptions {
  readonly cache: CacheRef
  readonly key?: KeyReader
}

declare module '@znight/core' {
  interface ZnightExtensionsMetadata {
    readonly cache?: CacheMetadata
  }
}
