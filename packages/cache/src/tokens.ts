import type { TypedToken } from '@znight/core'
import type { CacheableInterceptor, CacheEvictInterceptor } from './interceptors.ts'
import type { CacheManager } from './manager.ts'

/** Tokens of the externals provided by `CachePlugin` (declared in the package manifest). */
export const CacheTokens: {
  /** The {@link CacheManager} singleton. */
  readonly CacheManager: TypedToken<CacheManager>
  /** The interceptor that `@Cacheable` adds. */
  readonly CacheableInterceptor: TypedToken<CacheableInterceptor>
  /** The interceptor that `@CacheEvict` adds. */
  readonly CacheEvictInterceptor: TypedToken<CacheEvictInterceptor>
} = Object.freeze({
  CacheManager: '@znight/cache#CacheManager',
  CacheableInterceptor: '@znight/cache#CacheableInterceptor',
  CacheEvictInterceptor: '@znight/cache#CacheEvictInterceptor',
})
