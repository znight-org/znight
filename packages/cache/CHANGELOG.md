# @znight/cache

## 0.9.7

### Patch Changes

- aba59c9: `@znight/cache/redis` shares the entries and the evictions of `@znight/cache` between the instances of an application, on Redis, Valkey or a Redis Cluster (`redisCacheStore({ url })`, with `ioredis`). `jsonCodec()` writes the values of a shared store, dates, maps, sets, `bigint` and binary data included, and an entry written by a previous version of the application is ignored when the type of its values has changed (RFC 0017, milestone 2). For the authors of compiler extensions, `types.shape()` accepts `{ definition, typeArgument }`.
- Updated dependencies [aba59c9]
  - @znight/compiler@0.9.7
  - @znight/core@0.9.7

## 0.9.6

### Patch Changes

- @znight/compiler@0.9.6
  - @znight/core@0.9.6

## 0.9.5

### Patch Changes

- 0a60a55: New package `@znight/cache` (RFC 0017, milestone 1): cache the results of methods with typed caches. `createCache()` declares a cache, `@Cacheable()` fills it, `@CacheEvict()` empties it, and the compiler checks the keys and the values (`ZNIGHT090`). Concurrent calls share one load, and a load that started before an eviction is never stored. In-memory store, `CacheManager`, and a conformance suite to write a store of your own. `@znight/observability` adds the metrics `cache_calls_total` and `cache_load_duration_seconds`. Compiler extensions can now add method interceptors with generated options (`DecoratorSpec.interceptor`, `CompilerExtension.interceptorOptions`). `Duration` moves to `@znight/core`, and `@znight/schedule` still exports it.
- Updated dependencies [0a60a55]
  - @znight/core@0.9.5
  - @znight/compiler@0.9.5
