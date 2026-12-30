/**
 * `@znight/cache/compiler`: the compiler extension of `@znight/cache` (RFC 0017 §5, §6).
 *
 * Loaded by `@znight/compiler` through the package manifest (`package.json#znight.compiler`). It reads
 * the `createCache()` constants and the `@Cacheable` / `@CacheEvict` methods, checks them (ZNIGHT090),
 * and generates the options of the interceptors, with the function that reads each key, and
 * `metadata.extensions.cache`.
 *
 * This entry only `import type`s from `@znight/compiler` and never loads the cache runtime: it reaches
 * the import-free module `src/names.ts` only.
 */
import type { CompilerExtension, DecoratorSpec } from '@znight/compiler'
import type { CacheData } from './data.ts'

import { analyzeCacheClass } from './analyze.ts'
import { EXTENSION_NAME, Ids } from './constants.ts'
import { cacheInterceptorOptions, generateCaches } from './generate.ts'
import { validateCaches } from './validate.ts'

export type { CacheData, CacheUse, KeyElement, KeyStep } from './data.ts'

/** Decorators owned by the extension: a cache or options, then static options. */
const decorators: Readonly<Record<string, DecoratorSpec>> = Object.freeze({
  [Ids.Cacheable]: { targets: ['method'], params: ['value', 'static'], interceptor: Ids.CacheableInterceptor },
  [Ids.CacheEvict]: { targets: ['method'], params: ['value', 'static'], interceptor: Ids.CacheEvictInterceptor },
} satisfies Record<string, DecoratorSpec>)

/** The `@znight/cache` compiler extension. */
export const cacheCompilerExtension: CompilerExtension<CacheData> = Object.freeze({
  apiVersion: 1,
  name: EXTENSION_NAME,
  decorators,
  analyzeClass: analyzeCacheClass,
  validate: validateCaches,
  generate: generateCaches,
  interceptorOptions: cacheInterceptorOptions,
})

export default cacheCompilerExtension
