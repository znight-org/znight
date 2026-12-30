/** The default store: the memory of the process (RFC 0017 §4.7). */
import type { CacheRead, CacheStore, CacheWrite } from './store.ts'

import { describe, invalidCache } from './errors.ts'
import { EVICTION_MEMORY_MS } from './store.ts'

/** Options of {@link memoryCacheStore}. */
export interface MemoryCacheStoreOptions {
  /** Entries kept per cache; the least recently used leaves first. Default: 1 000. */
  readonly maxEntries?: number
}

/** Default of {@link MemoryCacheStoreOptions.maxEntries}. */
export const DEFAULT_MAX_ENTRIES = 1_000

/**
 * A store in the memory of the process. It keeps references: callers share the values, which nobody
 * should modify. It belongs to one process: **an eviction does not reach the other instances of the
 * application**, whose entries stay until their time to live ends.
 */
export function memoryCacheStore(options: MemoryCacheStoreOptions = {}): CacheStore {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw invalidCache(`memoryCacheStore(): 'maxEntries' must be an integer >= 1, got ${describe(maxEntries)}`)
  }
  return new MemoryCacheStore(maxEntries)
}

interface Entry {
  readonly value: unknown
  readonly expiresAt: number
  /** Position of the write in the history of the store. */
  readonly at: number
}

interface Eviction {
  readonly at: number
  readonly forgottenAt: number
}

/** The entries of one cache. */
class Bucket {
  /** Least recently used first (insertion order). */
  readonly entries = new Map<string, Entry>()
  /** The evictions of the last minute, oldest first. */
  readonly evictions = new Map<string, Eviction>()
  /** Writes whose token is older are refused: the evictions they could have missed are forgotten. */
  floor = 0
}

/** Evictions remembered per cache: beyond, the oldest one raises {@link Bucket.floor}. */
const MAX_EVICTIONS = 10_000

/**
 * Every change takes the next number of one counter. The token of a read is the number reached at that
 * moment, so a change that a write must respect has a greater number than its token.
 */
class MemoryCacheStore implements CacheStore {
  readonly name = 'memory'
  readonly format = 'reference'
  readonly #maxEntries: number
  readonly #buckets = new Map<string, Bucket>()
  /** Number of the last invalidation of each group. */
  readonly #invalidated = new Map<string, number>()
  #counter = 0

  constructor(maxEntries: number) {
    this.#maxEntries = maxEntries
  }

  read(key: string, groups: readonly string[]): CacheRead {
    const bucket = this.#bucket(groups)
    const entry = bucket.entries.get(key)
    if (entry === undefined) return { hit: false, token: this.#counter }
    bucket.entries.delete(key)
    if (entry.expiresAt <= performance.now() || this.#invalidatedSince(groups, entry.at)) {
      return { hit: false, token: this.#counter }
    }
    bucket.entries.set(key, entry) // the most recently used
    return { hit: true, value: entry.value, token: this.#counter }
  }

  write(key: string, write: CacheWrite): boolean {
    const bucket = this.#bucket(write.groups)
    const token = write.token as number
    const changedAt = Math.max(bucket.floor, bucket.evictions.get(key)?.at ?? 0, bucket.entries.get(key)?.at ?? 0)
    if (changedAt > token || this.#invalidatedSince(write.groups, token)) return false
    bucket.entries.delete(key)
    bucket.entries.set(key, {
      value: write.value,
      expiresAt: performance.now() + write.ttlMs,
      at: ++this.#counter,
    })
    if (bucket.entries.size > this.#maxEntries) bucket.entries.delete(first(bucket.entries))
    return true
  }

  evict(key: string, groups: readonly string[]): void {
    const bucket = this.#bucket(groups)
    const now = performance.now()
    bucket.entries.delete(key)
    bucket.evictions.delete(key)
    bucket.evictions.set(key, { at: ++this.#counter, forgottenAt: now + EVICTION_MEMORY_MS })
    for (const [oldest, eviction] of bucket.evictions) {
      if (bucket.evictions.size <= MAX_EVICTIONS && eviction.forgottenAt > now) break
      bucket.evictions.delete(oldest)
      bucket.floor = eviction.at
    }
  }

  invalidate(group: string): void {
    this.#invalidated.set(group, ++this.#counter)
    this.#buckets.delete(group)
  }

  close(): void {
    this.#buckets.clear()
  }

  /** The entries are kept by cache: the first group. */
  #bucket(groups: readonly string[]): Bucket {
    const name = groups[0] ?? ''
    let bucket = this.#buckets.get(name)
    if (bucket === undefined) {
      bucket = new Bucket()
      this.#buckets.set(name, bucket)
    }
    return bucket
  }

  #invalidatedSince(groups: readonly string[], at: number): boolean {
    for (const group of groups) if ((this.#invalidated.get(group) ?? 0) > at) return true
    return false
  }
}

function first(map: ReadonlyMap<string, unknown>): string {
  return map.keys().next().value as string
}
