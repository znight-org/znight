/**
 * The marker decorators of `@znight/cache` (RFC 0017 §4.1). Like every Znight decorator they do nothing
 * at runtime: the compiler extension (`@znight/cache/compiler`) reads them, checks the cache, the key and
 * the value (ZNIGHT090), and adds an interceptor to the method, with a generated function that reads the
 * key from the arguments. Their types refuse a method that does not agree with the cache.
 */
import type { CacheOptions, CacheRef } from './cache.ts'

/** Names what identifies an entry in the arguments of a method. */
export interface KeyOptions {
  /**
   * One path per element of the key: a parameter (`'id'`), or a property of a parameter (`'user.id'`).
   * Default: every parameter, in order. Checked at build time.
   */
  readonly key: readonly string[]
}

/** Evicts every entry of the cache. */
export interface EvictAllOptions {
  readonly all: true
}

type AsyncFunction = (...args: never[]) => Promise<unknown>

/** A decorator for any async method. */
export type AsyncMethod = <F extends AsyncFunction>(
  target: object,
  propertyKeyOrContext: string | symbol | ClassMethodDecoratorContext,
  descriptor?: TypedPropertyDescriptor<F>,
) => void

/** `unknown` when both types are the same, else a type that names the expected one in the error. */
type SameValue<A, V> = [A] extends [V] ? ([V] extends [A] ? unknown : ValueMismatch<V>) : ValueMismatch<V>
interface ValueMismatch<V> {
  readonly 'the cache holds values of type': V
}

/** `unknown` when the parameters of `F` are a key of type `K`. */
type FitsKey<F extends AsyncFunction, K> = [Parameters<F>] extends [Loose<K>] ? unknown : KeyMismatch<K>

/**
 * `K` whose optional elements accept `undefined`, like optional parameters do: `exactOptionalPropertyTypes`
 * tells `[page?: number]` from the parameters of `list(page?: number)`.
 */
type Loose<K> = K extends readonly [infer Head, ...infer Tail]
  ? [Head, ...Loose<Tail>]
  : K extends readonly []
    ? K
    : K extends readonly (infer Element)[]
      ? Element[] extends K
        ? K
        : K extends readonly [(infer Head)?, ...infer Tail]
          ? [(Head | undefined)?, ...Loose<Tail>]
          : K
      : K
interface KeyMismatch<K> {
  readonly 'the key of the cache is': K
}

/** A decorator for the async methods whose result is exactly `Promise<V>`. */
export type ReturnsMethod<V> = <F extends AsyncFunction>(
  target: object,
  propertyKeyOrContext: string | symbol | ClassMethodDecoratorContext,
  descriptor: TypedPropertyDescriptor<F> & SameValue<Awaited<ReturnType<F>>, V>,
) => void

/** A decorator for the async methods whose parameters are a key of type `K`. */
export type KeyedMethod<K extends readonly unknown[]> = <F extends AsyncFunction>(
  target: object,
  propertyKeyOrContext: string | symbol | ClassMethodDecoratorContext,
  descriptor: TypedPropertyDescriptor<F> & FitsKey<F, K>,
) => void

/** A decorator for the async methods that take a key of type `K` and return exactly `Promise<V>`. */
export type CachedMethod<K extends readonly unknown[], V> = <F extends AsyncFunction>(
  target: object,
  propertyKeyOrContext: string | symbol | ClassMethodDecoratorContext,
  descriptor: TypedPropertyDescriptor<F> & FitsKey<F, K> & SameValue<Awaited<ReturnType<F>>, V>,
) => void

function marker(): void {
  // intentionally empty: decorators are compile-time markers
}

/**
 * Caches the result of an async method of a provider: the method only runs when the cache has no entry
 * for the key, once for all the concurrent callers, and in a request scope of its own.
 *
 * ```ts
 * @Cacheable(UserById)
 * async findById(id: string): Promise<User | undefined> {
 *   return this.users.findById(id)
 * }
 * ```
 *
 * The parameters are the key. Otherwise, name what identifies the entry:
 * `@Cacheable(UserById, { key: ['query.id'] })`. An error is thrown to the callers and not stored.
 */
export function Cacheable<K extends readonly unknown[], V>(cache: CacheRef<K, V>): CachedMethod<K, V>
export function Cacheable<K extends readonly unknown[], V>(cache: CacheRef<K, V>, options: KeyOptions): ReturnsMethod<V>
/**
 * Caches the result of an async method in a cache of its own, named `<Class>.<method>`. Declare the
 * cache with `createCache()` to evict its entries.
 *
 * ```ts
 * @Cacheable({ ttl: '10m' })
 * async bestSellers(category: string): Promise<Book[]> { ... }
 * ```
 */
export function Cacheable(options: CacheOptions & Partial<KeyOptions>): AsyncMethod
export function Cacheable(_cache: CacheRef | (CacheOptions & Partial<KeyOptions>), _options?: KeyOptions): AsyncMethod {
  return marker
}

/**
 * Evicts the entry of a cache after an async method succeeded: nothing happens when it throws.
 *
 * ```ts
 * @CacheEvict(UserById, { key: ['user.id'] })
 * async save(user: User): Promise<void> { ... }
 *
 * @CacheEvict(UserById, { all: true })
 * async importAll(users: User[]): Promise<void> { ... }
 * ```
 *
 * Put it on the method that opens the transaction, not on one that runs inside it: evict after the
 * commit. The key is read from the arguments once the method is over.
 */
export function CacheEvict<K extends readonly unknown[], V>(cache: CacheRef<K, V>): KeyedMethod<K>
export function CacheEvict<K extends readonly unknown[], V>(
  cache: CacheRef<K, V>,
  options: KeyOptions | EvictAllOptions,
): AsyncMethod
export function CacheEvict(_cache: CacheRef, _options?: KeyOptions | EvictAllOptions): AsyncMethod {
  return marker
}
