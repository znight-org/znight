/** Declaration of caches (RFC 0017 §4.1): `createCache()` and the types of its options. */
import type { Duration } from '@znight/core'

import { checkDuration } from '@znight/core'

import { describe, invalidCache } from './errors.ts'
import { nameProblem } from './names.ts'

/** Turns the values of a cache into text, for the stores that keep strings (`CacheStore.format`). */
export interface CacheCodec<V = unknown> {
  encode(value: V): string
  /** Gets what {@link encode} returned. Throwing makes the entry a miss. */
  decode(text: string): V
}

/** Options of {@link createCache}. */
export interface CacheOptions<V = unknown> {
  /**
   * Time to live of an entry: milliseconds, or a number with one unit (`'30s'`, `'5m'`, `'1h'`).
   * Required: it also limits how long a lost eviction can hurt. Static: use the `caches` option of
   * `CachePlugin.configure()` for a value that depends on the environment.
   */
  readonly ttl: Duration
  /**
   * Keep `null` and `undefined` results. Default `true`: unknown ids are the easiest way to hammer a
   * database. A method that creates the row evicts the key.
   */
  readonly nullish?: boolean
  /**
   * How a store that keeps strings writes the values. Default: `jsonCodec()`. The memory store keeps the
   * values themselves.
   */
  readonly codec?: CacheCodec<V>
}

declare const types: unique symbol

/**
 * A cache declared with {@link createCache}: `K` is its key, a tuple, and `V` the type of its values.
 * Decorators and `CacheManager` take it, so every side builds the same key.
 */
export interface CacheRef<K extends readonly unknown[] = readonly unknown[], V = unknown> {
  readonly name: string
  readonly options: CacheOptions
  /** Types only: never set. */
  readonly [types]?: { readonly key: K; readonly value: V }
}

const OPTION_KEYS: readonly string[] = ['ttl', 'nullish', 'codec']

/**
 * Declares a cache. Export the constant: the generated code imports it.
 *
 * ```ts
 * export const UserById = createCache<[id: string], User | undefined>('users.by-id', { ttl: '5m' })
 * ```
 *
 * @param name unique in the application; it names the cache in the store, the metrics and the logs
 * @throws ZnightError (ZNIGHT090) when the name or an option is invalid
 */
export function createCache<K extends readonly unknown[], V>(name: string, options: CacheOptions<V>): CacheRef<K, V> {
  const problem = nameProblem(name)
  if (problem !== undefined) throw invalidCache(`createCache(${describe(name)}): ${problem.message}`, [problem.hint])
  const where = `createCache('${name}')`
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw invalidCache(`${where}: options must be an object, got ${describe(options)}`, ["{ ttl: '5m' }"])
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.includes(key)) {
      throw invalidCache(`${where}: unknown option '${key}'`, [`Options: ${OPTION_KEYS.join(', ')}`])
    }
  }
  ttlOf(options.ttl, where)
  if (options.nullish !== undefined && typeof options.nullish !== 'boolean') {
    throw invalidCache(`${where}: 'nullish' must be a boolean, got ${describe(options.nullish)}`)
  }
  const codec: unknown = options.codec
  if (codec !== undefined && !isCodec(codec)) {
    throw invalidCache(`${where}: 'codec' must have the methods encode() and decode()`)
  }
  return Object.freeze({ name, options: Object.freeze({ ...options }) }) as CacheRef<K, V>
}

/** Milliseconds of a time to live (ZNIGHT090 when it is not a duration, or zero). */
export function ttlOf(value: unknown, where: string): number {
  if (value === undefined) {
    throw invalidCache(`${where}: 'ttl' is required`, ["Give the entries a time to live: { ttl: '5m' }"])
  }
  const result = checkDuration(value)
  if (!result.ok)
    throw invalidCache(`${where}: 'ttl': ${result.message}`, result.hint === undefined ? [] : [result.hint])
  if (result.ms === 0) throw invalidCache(`${where}: 'ttl' must be longer than 0`)
  return result.ms
}

function isCodec(value: unknown): value is CacheCodec {
  const codec = value as Partial<CacheCodec> | null
  return typeof codec === 'object' && typeof codec?.encode === 'function' && typeof codec.decode === 'function'
}
