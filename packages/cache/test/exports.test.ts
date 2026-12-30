import * as compiler from '../src/compiler/index.ts'
import * as entry from '../src/index.ts'
import * as testing from '../src/testing/index.ts'
import { expect, test as it } from 'bun:test'

it('exports the public runtime API', () => {
  expect(Object.keys(entry).sort()).toEqual([
    'CACHE_PLUGIN_NAME',
    'CacheEvict',
    'CacheEvictInterceptor',
    'CacheManager',
    'CachePlugin',
    'CacheTimeoutError',
    'CacheTokens',
    'Cacheable',
    'CacheableInterceptor',
    'DEFAULT_MAX_ENTRIES',
    'DEFAULT_TIMEOUT_MS',
    'EVICTION_MEMORY_MS',
    'createCache',
    'jsonCodec',
    'memoryCacheStore',
  ])
})

it('exports the testing utilities and the compiler extension', () => {
  expect(Object.keys(testing)).toEqual(['cacheStoreScenarios'])
  expect(compiler.default).toMatchObject({ apiVersion: 1, name: 'cache' })
  expect(Object.keys(compiler.default.decorators).sort()).toEqual([
    '@znight/cache#CacheEvict',
    '@znight/cache#Cacheable',
  ])
})

it('decorators are no-op markers', () => {
  const cache = entry.createCache<[id: string], string>('exports.names', { ttl: '1m' })
  const marker = entry.Cacheable({ ttl: '1m' })
  expect(entry.Cacheable(cache) as unknown).toBe(marker)
  expect(entry.CacheEvict(cache, { all: true })).toBe(marker)
  expect((marker as unknown as () => unknown)()).toBeUndefined()
})
