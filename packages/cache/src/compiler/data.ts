/**
 * Data stored by the extension during analysis (`ctx.store()`), read back by `validate` and
 * `generate`, compiled libraries included: `ClassInfo` and `ValueRef` are recorded by their public
 * identities (`znight.providers.json`), everything else is plain data.
 */
import type { ClassInfo, Location, StaticPrimitive, StaticValue, ValueRef } from '@znight/compiler'

/** One step of a path: `.id`, or `?.id` when what comes before may be nullish or is not known. */
export interface KeyStep {
  readonly name: string
  readonly optional: boolean
}

/** How the generated function reads one element of the key from the arguments. */
export interface KeyElement {
  /** Index of the parameter. */
  readonly param: number
  /** The parameter is a rest parameter: the element is the array of the remaining arguments. */
  readonly rest: boolean
  /** Without path, the arguments of a rest parameter are spread in the key. */
  readonly spread: boolean
  readonly steps: readonly KeyStep[]
  /** Static default value of the parameter: `find(page = 1)` and `find(1)` have one key. */
  readonly fallback?: { readonly value: StaticPrimitive }
}

/** One use of `@Cacheable` or `@CacheEvict` on a method. */
export interface CacheUse {
  readonly kind: 'use'
  /** The class declaring the method. */
  readonly cls: ClassInfo
  readonly method: string
  /** Identity of the decorator. */
  readonly decorator: string
  /** Position among the uses of the same decorator on the method. */
  readonly index: number
  /** The declared cache; `undefined` for `@Cacheable({ ttl })`. */
  readonly cache?: ValueRef
  /** Name of the declared cache, when its declaration could be read. */
  readonly name?: string
  /** Options of a cache used by this method only. */
  readonly options?: Readonly<Record<string, StaticValue>>
  /** `undefined`: the whole cache (`{ all: true }`). */
  readonly key?: readonly KeyElement[]
  /** Fingerprint of the type of the values, when it can be read. */
  readonly fingerprint?: string
  /** The function that reads the key can be typed with `Parameters<Class['method']>`. */
  readonly typed: boolean
  /** Location of the decorator. */
  readonly location: Location
}

/** Everything the extension stores. */
export type CacheData = CacheUse
