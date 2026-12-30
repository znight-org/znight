/** The interceptors that the decorators add to the methods, supplied by `CachePlugin`. */
import type { MethodInterceptor, MethodInvocation } from '@znight/core'
import type { CacheEngine } from './engine.ts'
import type { CacheableOptions, CacheEvictOptions } from './metadata.ts'

/** Serves the calls of a `@Cacheable` method from its cache. */
export class CacheableInterceptor implements MethodInterceptor<CacheableOptions> {
  readonly #engine: CacheEngine

  constructor(engine: CacheEngine) {
    this.#engine = engine
  }

  intercept(invocation: MethodInvocation, options: CacheableOptions): Promise<unknown> {
    return this.#engine.load(
      options.cache,
      () => options.key(invocation.args),
      () => invocation.proceed() as Promise<unknown>,
    )
  }
}

/** Evicts an entry, or the whole cache, once a `@CacheEvict` method succeeded. */
export class CacheEvictInterceptor implements MethodInterceptor<CacheEvictOptions> {
  readonly #engine: CacheEngine

  constructor(engine: CacheEngine) {
    this.#engine = engine
  }

  async intercept(invocation: MethodInvocation, options: CacheEvictOptions): Promise<unknown> {
    const result = await invocation.proceed()
    const { cache, key } = options
    if (key === undefined) await this.#engine.clear(cache)
    else await this.#engine.evict(cache, () => key(invocation.args), true)
    return result
  }
}
