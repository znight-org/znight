/** Options of `CachePlugin.configure()` and their validation. */
import type { Duration } from '@znight/core'
import type { CacheStore } from './store.ts'

import { checkDuration } from '@znight/core'

import { ttlOf } from './cache.ts'
import { describe, invalidCache } from './errors.ts'
import { memoryCacheStore } from './memory.ts'

/** What an environment changes in a cache. */
export interface CacheOverride {
  /** Replaces the time to live of the declaration. */
  readonly ttl?: Duration
  /** `false`: the methods run each time. Evictions still go to the store. Default: `true`. */
  readonly enabled?: boolean
}

/** Options of `CachePlugin.configure()`. */
export interface CachePluginOptions {
  /** Where entries are kept. Default: `memoryCacheStore()`. */
  readonly store?: CacheStore
  /** Starts every key in the store: for several applications on one server. Default: none. */
  readonly prefix?: string
  /**
   * How long an operation of the store may take, up to 10 seconds: then the method runs without it.
   * Default: `'500ms'`. The memory store answers at once.
   */
  readonly timeout?: Duration
  /** Changes by cache name, checked at boot: `{ 'users.by-id': { ttl: config.userTtl } }`. */
  readonly caches?: Readonly<Record<string, CacheOverride>>
}

/** Default of {@link CachePluginOptions.timeout}. */
export const DEFAULT_TIMEOUT_MS = 500
const MAX_TIMEOUT_MS = 10_000

/** Validated options. */
export interface ResolvedCacheOptions {
  readonly store: CacheStore
  readonly prefix: string
  readonly timeoutMs: number
  readonly caches: ReadonlyMap<string, { readonly ttlMs?: number; readonly enabled?: boolean }>
}

const OPTION_KEYS: readonly string[] = ['store', 'prefix', 'timeout', 'caches']
const OVERRIDE_KEYS: readonly string[] = ['ttl', 'enabled']
const WHERE = 'CachePlugin.configure()'

/** Validates the options (ZNIGHT090). */
export function resolveCacheOptions(options: unknown = {}): ResolvedCacheOptions {
  const record = recordOf(options, `${WHERE}: options`, OPTION_KEYS)
  const { store = memoryCacheStore(), prefix = '', timeout = DEFAULT_TIMEOUT_MS, caches = {} } = record
  if (!isStore(store)) {
    throw invalidCache(`${WHERE}: 'store' must be a CacheStore, got ${describe(store)}`, [
      "store: memoryCacheStore({ maxEntries: 5000 }), from '@znight/cache'",
    ])
  }
  if (typeof prefix !== 'string') throw invalidCache(`${WHERE}: 'prefix' must be a string, got ${describe(prefix)}`)
  const limit = checkDuration(timeout)
  if (!limit.ok || limit.ms === 0 || limit.ms > MAX_TIMEOUT_MS) {
    throw invalidCache(
      `${WHERE}: 'timeout' ${limit.ok ? `must be between 1ms and 10s, got ${describe(timeout)}` : `is invalid: ${limit.message}`}`,
    )
  }
  const overrides = new Map<string, { ttlMs?: number; enabled?: boolean }>()
  for (const [name, value] of Object.entries(recordOf(caches, `${WHERE}: 'caches'`))) {
    const where = `${WHERE}: 'caches' of '${name}'`
    const { ttl, enabled } = recordOf(value, where, OVERRIDE_KEYS)
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      throw invalidCache(`${where}: 'enabled' must be a boolean, got ${describe(enabled)}`)
    }
    overrides.set(name, {
      ...(ttl === undefined ? {} : { ttlMs: ttlOf(ttl, where) }),
      ...(enabled === undefined ? {} : { enabled }),
    })
  }
  return { store, prefix, timeoutMs: limit.ms, caches: overrides }
}

function recordOf(value: unknown, where: string, keys?: readonly string[]): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidCache(`${where} must be an object, got ${describe(value)}`)
  }
  for (const key of keys === undefined ? [] : Object.keys(value)) {
    if (keys?.includes(key) === false) {
      throw invalidCache(`${where}: unknown option '${key}'`, [`Options: ${keys.join(', ')}`])
    }
  }
  return value as Readonly<Record<string, unknown>>
}

function isStore(value: unknown): value is CacheStore {
  const store = value as Partial<CacheStore> | null
  return (
    typeof store === 'object' &&
    store !== null &&
    typeof store.name === 'string' &&
    (store.format === 'reference' || store.format === 'string') &&
    [store.read, store.write, store.evict, store.invalidate].every(method => typeof method === 'function')
  )
}
