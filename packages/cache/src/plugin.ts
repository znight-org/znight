import type { Plugin, PluginContext, PluginOptions } from '@znight/core'
import type { CacheRef } from './cache.ts'
import type { CacheMetadata } from './metadata.ts'
import type { CachePluginOptions } from './options.ts'
import type { CacheStore } from './store.ts'

import { ErrorCode, resolveOptions, ZnightError } from '@znight/core'

import { CacheEngine } from './engine.ts'
import { invalidCache } from './errors.ts'
import { CacheableInterceptor, CacheEvictInterceptor } from './interceptors.ts'
import { CacheManager } from './manager.ts'
import { resolveCacheOptions } from './options.ts'
import { CacheTokens } from './tokens.ts'

/** Name of the plugin (`app.getPlugin('cache')`). */
export const CACHE_PLUGIN_NAME = 'cache'

/** The plugin returned by {@link CachePlugin.configure}. */
export interface CachePluginInstance extends Plugin {
  readonly name: 'cache'
  /** The caches by hand (also injectable as `CacheManager`). */
  readonly caches: CacheManager
}

/**
 * Method caching (RFC 0017).
 *
 * ```ts
 * const app = await createApplication({
 *   plugins: [CachePlugin.configure(), HttpPlugin.configure({ adapter: honoAdapter(), port: 3000 })],
 * })
 * ```
 *
 * - `register`: provides `CacheManager` and the interceptors of `@Cacheable` and `@CacheEvict`;
 * - `onBootstrap`: checks the options and the caches (ZNIGHT090), and opens the store. Until then, the methods called by
 *   the constructors and the factories run without cache, and what they evict is evicted here;
 * - `onDispose`: closes the store.
 *
 * Options may be a function of the container, evaluated in `onBootstrap`.
 */
export const CachePlugin: {
  readonly name: 'cache'
  configure(options?: PluginOptions<CachePluginOptions>): CachePluginInstance
} = Object.freeze({
  name: CACHE_PLUGIN_NAME,
  configure: (options: PluginOptions<CachePluginOptions> = {}): CachePluginInstance => new CachePluginImpl(options),
})

class CachePluginImpl implements CachePluginInstance {
  readonly name = CACHE_PLUGIN_NAME
  readonly caches: CacheManager
  readonly #engine = new CacheEngine()
  readonly #options: PluginOptions<CachePluginOptions>
  #store: CacheStore | undefined
  #active = false

  constructor(options: PluginOptions<CachePluginOptions>) {
    this.#options = options
    this.caches = new CacheManagerImpl(this.#engine)
  }

  register(ctx: PluginContext): void {
    if (this.#active) {
      throw new ZnightError(ErrorCode.DuplicateProvider, 'This CachePlugin is already used by another application', {
        hints: ['Call CachePlugin.configure() once per application'],
      })
    }
    // an instance may serve several applications one after the other (shared test setups)
    this.#active = true
    ctx.container.registerValue(CacheTokens.CacheManager, this.caches)
    ctx.container.registerValue(CacheTokens.CacheableInterceptor, new CacheableInterceptor(this.#engine))
    ctx.container.registerValue(CacheTokens.CacheEvictInterceptor, new CacheEvictInterceptor(this.#engine))
  }

  async onBootstrap(ctx: PluginContext): Promise<void> {
    const options = resolveCacheOptions(resolveOptions(this.#options, ctx.container))
    this.#store = options.store
    const metadata = metadataOf(ctx.metadata.extensions?.cache)
    const { caches } = metadata
    await this.#engine.start({ container: ctx.container, hooks: ctx.hooks, logger: ctx.logger }, options, metadata)
    if (caches.length > 0) {
      ctx.logger.debug(`Cache: ${caches.length} cache(s) in the store '${options.store.name}'`, {
        caches: caches.map(cache => cache.name),
      })
    }
  }

  async onDispose(): Promise<void> {
    this.#engine.stop()
    this.#active = false
    const store = this.#store
    this.#store = undefined
    await store?.close?.()
  }
}

/** The section of the metadata, which can be hand-written. */
function metadataOf(section: unknown): CacheMetadata {
  if (section === undefined) return { caches: [] }
  const metadata = section as Partial<CacheMetadata> | null
  if (!Array.isArray(metadata?.caches)) {
    throw invalidCache('Malformed metadata.extensions.cache: expected { caches: [...] }', [
      'Generate the application again: @znight/cache and @znight/compiler must have the same version',
    ])
  }
  return metadata as CacheMetadata
}

class CacheManagerImpl extends CacheManager {
  readonly #engine: CacheEngine

  constructor(engine: CacheEngine) {
    super()
    this.#engine = engine
  }

  get<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K): Promise<{ readonly value: V } | undefined> {
    return this.#engine.get(cache, key) as Promise<{ readonly value: V } | undefined>
  }

  getOrLoad<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K, load: () => Promise<V>): Promise<V> {
    // `load` may be a plain function that throws
    return this.#engine.load(
      cache,
      () => key,
      async () => load(),
    )
  }

  set<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K, value: V): Promise<void> {
    return this.#engine.set(cache, key, value)
  }

  evict<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K): Promise<void> {
    return this.#engine.evict(cache, () => key)
  }

  clear(cache: CacheRef<readonly unknown[], unknown>): Promise<void> {
    return this.#engine.clear(cache)
  }
}
