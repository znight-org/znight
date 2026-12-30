# @znight/cache

Caches the results of methods in [Znight](https://github.com/znight-org/znight) applications (RFC 0017). A cache is an
exported constant with a key type, a value type and a time to live. `@Cacheable()` fills it, `@CacheEvict()` empties it, and
the compiler checks that both sides agree on the key.

```sh
# bun
bun add @znight/core @znight/cache
bun add -d @znight/compiler vite

# npm
npm install @znight/core @znight/cache
npm install -D @znight/compiler vite

# for the Redis store
npm install ioredis
```

Runs on Node.js >= 24 and Bun >= 1.3 (ESM only). `ioredis` 5.4 or later is an optional peer dependency, for
`@znight/cache/redis` only.

**Guide:** [Caching](../../docs/guide/caching.md) (keys, evictions after a commit, several instances, settings, tests).
**Reference:** [`@znight/cache`](../../docs/packages/cache.md).
**Example:** [`product-catalog`](../../examples/product-catalog), two instances that share their cache.

## Usage

```ts
// src/users/user.caches.ts
import { createCache } from '@znight/cache'
import type { User } from './user.js'

export const UserById = createCache<
  [id: string], // the key
  User | undefined // the values
>('users.by-id', { ttl: '5m' })
```

```ts
// src/users/user.service.ts
import { Injectable } from '@znight/core'
import { Cacheable, CacheEvict } from '@znight/cache'
import { UserById } from './user.caches.js'

@Injectable()
export class UserService {
  constructor(private readonly users: UserRepository) {}

  @Cacheable(UserById)
  async findById(id: string): Promise<User | undefined> {
    return this.users.findById(id)
  }

  @CacheEvict(UserById, { key: ['user.id'] })
  async save(user: User): Promise<void> {
    await this.users.save(user)
  }
}
```

```ts
// src/main.ts
import { CachePlugin } from '@znight/cache'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({ plugins: [CachePlugin.configure()] })
await app.start()
```

The entries live in the memory of the process. To share them, and the evictions, between several instances:

```ts
import { redisCacheStore } from '@znight/cache/redis'

CachePlugin.configure({ store: redisCacheStore({ url: 'redis://localhost:6379' }), prefix: 'shop:' })
```

## What it guarantees

- **One load per key and process.** Concurrent callers of a missing entry share one run of the method (not on Cloudflare
  Workers, where a promise belongs to one request).
- **Evictions that hold.** A load that started before an eviction is never stored, even when both run in different instances
  with the Redis store. A call that starts after the eviction in the same process runs the method again.
- **No request in the cache.** A load runs in a request scope of its own (`container.runInScope()`): a request-scoped
  provider is a new instance, and `Lazy<HttpContext>` throws ZNIGHT013. `@Cacheable` on a class that lives in a request is a
  build error.
- **The store may fail.** The methods then run without cache. A lost eviction is logged and sent to `error:report` (source
  `cache`), because the old value may stay until its time to live ends.
- **Nothing for an application without cache.** The generated module is the same as without the package.

## API

| Export                                                              | What it is                                                                               |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `createCache<K, V>(name, { ttl, nullish?, codec? })`                | Declares a cache (`CacheRef<K, V>`)                                                      |
| `@Cacheable(cache, { key? })`, `@Cacheable({ ttl, ... })`           | Caches the result of an async method, in a declared cache or in its own                  |
| `@CacheEvict(cache, { key? })`, `@CacheEvict(cache, { all: true })` | Evicts an entry, or all of them, once the method succeeded                               |
| `CachePlugin.configure({ store?, prefix?, timeout?, caches? })`     | The plugin; the options may be a function of the container                               |
| `CacheManager`                                                      | Injectable: `get`, `getOrLoad`, `set`, `evict`, `clear`                                  |
| `memoryCacheStore({ maxEntries? })`                                 | The default store: 1 000 entries per cache, in the memory of the process                 |
| `redisCacheStore({ url?, redisOptions? } \| { client })` (`/redis`) | The store shared by every instance, on Redis, Valkey or a Redis Cluster                  |
| `CacheStore`, `CacheRead`, `CacheWrite`, `EVICTION_MEMORY_MS`       | The contract of a store                                                                  |
| `jsonCodec()`, `CacheCodec`                                         | How the stores that keep text write the values: `{ encode, decode }`                     |
| `CacheTimeoutError`                                                 | The error of a store that did not answer in time (in the logs, never thrown to a caller) |
| `cacheStoreScenarios` (`@znight/cache/testing`)                     | The conformance scenarios of a store                                                     |

The hook `cache:call` of `@znight/core` gets one event per operation, without the key.
[`@znight/observability`](../observability) turns it into metrics.

## Writing a store

`read()` returns `{ hit, value?, token }`, and `write()` gives the token back. The store **must refuse a write** (`false`) when
the key was written or evicted, or its group invalidated, since that read, even if the eviction had nothing to remove. It
must remember an eviction for one minute (`EVICTION_MEMORY_MS`): the value of a longer load is never written.

A store that keeps the values themselves has the format `'reference'`, and answers synchronously if it can. One that keeps
text has the format `'string'`, and gets what the `codec` of the cache returns, after the fingerprint of the type of the values.
`open()` connects the store when the application starts: it is called again if the store is used by another application after
`close()`, and the application starts even if it fails.

```ts
import { cacheStoreScenarios } from '@znight/cache/testing'
import { test } from 'bun:test'

for (const scenario of cacheStoreScenarios) {
  test(scenario.name, () => scenario.run(() => new MyCacheStore()))
}
```

## Compiler contract

- Manifest: `compiler: '@znight/cache/compiler'`, `provides: CacheManager, CacheableInterceptor, CacheEvictInterceptor →
  CachePlugin (singleton)`.
- The extension owns `@znight/cache#Cacheable` and `@znight/cache#CacheEvict` (target `method`). Each one adds its interceptor
  to the chain of the method (`DecoratorSpec.interceptor`, specification §6.5), and the extension generates its options
  (`interceptorOptions`), typed `CacheableOptions` and `CacheEvictOptions`:

  ```ts
  // @Cacheable(UserById)
  { ['cache']: UserById, ['key']: (a: Parameters<UserService['findById']>) => [a[0]] }
  // @CacheEvict(UserById, { key: ['user.id'] })
  { ['cache']: UserById, ['key']: (a: Parameters<UserService['save']>) => [a[0]['id']] }
  // @CacheEvict(UserById, { all: true })
  { ['cache']: UserById }
  ```

- It generates `metadata.extensions.cache`, absent without cache:

  ```ts
  { ['caches']: [UserById], ['fingerprints']: { ['users.by-id']: 'x4Qz0c1dVb' } }
  ```

  - `caches`: the exported `createCache()` constants and the caches of `@Cacheable({ ttl })`, sorted by name.
  - `fingerprints`: by cache name, 60 bits of the SHA-256 of the structure of the values. A type that cannot be read has none, and
    the property is absent when no cache has one. A store that keeps text gets `<fingerprint>:<text of the codec>`, and an entry
    with another fingerprint is a miss.
- The generated code calls `createCache()`, for the caches of `@Cacheable({ ttl })`:
  `const BookService$bestSellers = createCache('BookService.bestSellers', { ['ttl']: '10m' })`.
- Diagnostics: ZNIGHT005 (from the core) and ZNIGHT090. Specification: §9.11 of
  [`docs/internals/architecture.md`](../../docs/internals/architecture.md).

## Limitations

- Async methods only.
- The memory store belongs to one process: an eviction does not reach the other instances.
- In Redis, an entry that lives less than one minute ends with the clock of the instance that reads it.
- A fingerprint does not see a change of `codec`: change the name of the cache too.
- A destructured parameter cannot be named in `key`.
- The caches of a compiled library, and those that are not exported, are unknown to the `caches` option when only
  `CacheManager` uses them.
- An application that uses a compiled library with caches must import `@znight/cache` itself, at least to add `CachePlugin`.

## License

MIT
