import type { CacheStore } from '@znight/cache'
import type { ConfigLoader } from '@znight/config'
import type { Plugin } from '@znight/core'

import { CachePlugin, memoryCacheStore } from '@znight/cache'
import { redisCacheStore } from '@znight/cache/redis'
import { ConfigPlugin } from '@znight/config'
import { HttpPlugin } from '@znight/http'
import { nodeAdapter } from '@znight/http/node'
import { ObservabilityPlugin } from '@znight/observability'

import { ServerConfig } from './config/server.config.js'
import { StorageConfig } from './config/storage.config.js'

/** What the tests change; `main.ts` passes nothing. */
export interface PluginsOptions {
  /** Where the configuration comes from. Default: `.env` files, then the environment (which wins). */
  readonly config?: readonly ConfigLoader[]
  /** Replaces the store that `REDIS_URL` gives: tests share one between two applications, or make it fail. */
  readonly store?: CacheStore
}

/**
 * The plugins of the application, shared by `main.ts` and the tests so that both run the same
 * wiring. They start in this order and stop in the reverse one: HTTP drains its requests before the
 * connection to Redis closes.
 */
export function plugins(options: PluginsOptions = {}): Plugin[] {
  return [
    ObservabilityPlugin.configure(container => {
      const server = container.get(ServerConfig)
      return {
        logging: {
          level: server.logLevel,
          requests: { ignore: event => event.route === '/health' },
        },
        // cache_calls_total{cache, operation, outcome} and cache_load_duration_seconds{cache}, among others
        metrics: server.metricsPort === undefined ? false : { server: { port: server.metricsPort } },
      }
    }),

    ConfigPlugin.configure(options.config === undefined ? {} : { loaders: options.config }),

    CachePlugin.configure(container => {
      const { redisUrl, cachePrefix } = container.get(StorageConfig)
      return {
        // One line decides where the entries live. The decorators and the services do not know.
        store: options.store ?? (redisUrl === undefined ? memoryCacheStore() : redisCacheStore({ url: redisUrl })),
        prefix: cachePrefix,
        // longer than Redis ever takes, shorter than a client waits: then the method runs without cache
        timeout: '250ms',
      }
    }),

    HttpPlugin.configure(container => {
      const server = container.get(ServerConfig)
      return {
        adapter: nodeAdapter(),
        port: server.port,
        host: server.host,
        exposeErrors: server.exposeErrors,
        bodyLimit: '1mb', // an import has up to 1,000 products
      }
    }),
  ]
}
