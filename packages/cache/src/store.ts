/**
 * The contract of a cache store (RFC 0017 §4.4 to §4.7). `memoryCacheStore()` implements it;
 * `@znight/cache/testing` has the scenarios that every implementation must pass.
 */

/** What {@link CacheStore.read} found. */
export interface CacheRead {
  /** The key has an entry that can be served. */
  readonly hit: boolean
  /** The value of the entry, as it was written. */
  readonly value?: unknown
  /**
   * What the store needs to recognise, in {@link CacheStore.write}, that the key has not changed since
   * this read. Opaque: `@znight/cache` hands it back and never looks inside.
   */
  readonly token: unknown
}

/** An entry to write. */
export interface CacheWrite {
  /** The value: a string when {@link CacheStore.format} is `'string'`. */
  readonly value: unknown
  /** Time to live, in milliseconds. */
  readonly ttlMs: number
  /** The token of the read that came before the load of this value. */
  readonly token: unknown
  /** Same groups as for the read. */
  readonly groups: readonly string[]
}

/**
 * Where entries are kept. A method may answer at once or with a promise; it reports a failure by
 * throwing or rejecting: `@znight/cache` then goes on without the store.
 *
 * What makes evictions hold is one rule: **a write is refused when the key was evicted, written or its
 * group invalidated since the read that gave its token**, even if that eviction has nothing to remove.
 * A store must remember an eviction for at least {@link EVICTION_MEMORY_MS}: longer loads are never written.
 */
export interface CacheStore {
  /** Names the store in logs. */
  readonly name: string
  /**
   * `'reference'`: keeps the values themselves. `'string'`: gets text, written by the codec of the cache
   * and preceded by the fingerprint of its type.
   */
  readonly format: 'reference' | 'string'
  /** `groups`: what can be invalidated together with the entry. Today the cache itself, alone. */
  read(key: string, groups: readonly string[]): CacheRead | Promise<CacheRead>
  /** `false` when the entry is refused, because the key or a group changed since {@link CacheWrite.token}. */
  write(key: string, entry: CacheWrite): boolean | Promise<boolean>
  evict(key: string, groups: readonly string[]): void | Promise<void>
  /** Makes every entry of a group a miss. */
  invalidate(group: string): void | Promise<void>
  /**
   * Called when the application starts, before the other methods, to connect. A failure does not stop the
   * application, which starts without the store: it may connect later. Does nothing on an open store.
   */
  open?(): void | Promise<void>
  /** Called when the application is disposed. The store may be opened again. */
  close?(): void | Promise<void>
}

/** How long a store remembers an eviction, and so the longest load whose value is written: one minute. */
export const EVICTION_MEMORY_MS = 60_000
