# RFC 0017: Method caching (`@znight/cache`)

|          |     |
| -------- | --- |
| Status   | Implemented: milestone 1 in 0.9.5, milestone 2 in 0.9.7 |
| Date     | 2026-12-30 |
| Affects  | New package `@znight/cache` (`createCache`, marker decorators `@Cacheable` and `@CacheEvict`, compiler extension, `CachePlugin`, injectable `CacheManager`, `/redis` and `/testing`). `@znight/compiler`: a decorator owned by an extension may add an interceptor (§6). `@znight/core`: one hook, one error code (`ZNIGHT090`, block `090`–`099`), the source `cache` of `error:report`. `@znight/observability`: metrics of the hook. Specification §4.8, §6.5, §7, §8.3 and a new §9.11. Docs |
| Decision | **Typed caches, checked at build time.** A cache is an exported constant with a key type, a value type and a time to live; `@Cacheable(UserById)` and `@CacheEvict(UserById)` refer to it, so both sides always build the same key. Concurrent misses share one load, and a load that started before an eviction is never stored. Memory and Redis stores first; tags, stale values and two levels later, on demand |

## 1. Summary

Today, caching is a [recipe](../docs/guide/aop.md#cache) that each application copies. This package replaces it:

```ts
// src/users/user.caches.ts
import { createCache } from '@znight/cache'

/** Users by id. */
export const UserById = createCache<[id: string], User | undefined>('users.by-id', { ttl: '5m' })
```

```ts
// src/users/user.service.ts
import { Injectable } from '@znight/core'
import { Cacheable, CacheEvict } from '@znight/cache'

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
// src/app.ts
CachePlugin.configure({ store: redisCacheStore({ url: config.redisUrl }) }) // milestone 2; default: memoryCacheStore()
```

1. **One declaration per cache.** Name, key type, value type and time to live are in one place. TypeScript checks that
   the methods agree with it, and the compiler checks what types cannot say (§5).
2. **Keys built by the compiler.** `key: ['user.id']` names a parameter and a property. The compiler checks the path and
   generates the function that reads it. Renaming the parameter breaks the build, not the cache.
3. **No stampede.** Concurrent misses of a key share one load in each process.
4. **Evictions that hold.** A slow load that read the old value cannot write it back after an eviction (§4.4). The
   libraries tested in §2.2 all do.
5. **Never a new point of failure.** When the store is down or slow, the method runs.

## 2. What exists elsewhere

### 2.1 Frameworks

| | Spring | NestJS | Asena | This RFC |
| --- | --- | --- | --- | --- |
| Caches the result of | Any bean method | A `GET` route (`CacheInterceptor`) | Any service method | Any provider method |
| Names and keys | Cache names in strings, keys in SpEL | `@CacheKey('...')`, URL by default | `prefix` in strings, `key` function whose parameters are not checked | A typed constant, parameter paths checked at build time |
| Concurrent misses | `sync = true`, off by default | Each request runs the handler | Each call runs the method | One load per process |
| Clearing a cache | `allEntries = true` | By hand | `allEntries`: `SCAN` of the prefix | One write (§4.5) |
| A call inside the class | Not cached (proxy) | Not applicable | Cached | Cached |
| A missing store | Fails at startup | Fails at startup | Without the `@RedisCache` class, nothing is cached and nothing is reported; a missing Redis service fails on the first cached call | Fails at startup |

Sources: the documentation of [Spring](https://docs.spring.io/spring-framework/reference/integration/cache/annotations.html)
and of [Asena](https://asena.sh/raw/packages/redis.md), and the code of `@nestjs/cache-manager` 12.0.6, read on
2026-12-30. The two "Fails at startup" cells of Spring and NestJS were not tested.

### 2.2 Libraries

A small script (20 concurrent misses, then an eviction in the middle of a load) gives the same result for the three
libraries that people use most, with their memory stores:

| Library | Loads for 20 concurrent misses | Value left after the eviction |
| --- | --- | --- |
| `bentocache` 1.6.1 (`getOrSet`) | 1 | **the old one** |
| `cache-manager` 7.2.12 (`wrap`) | 1 | **the old one** |
| `cacheable` 2.6.0 (`getOrSet`) | 1 | **the old one** |

So the stampede is a solved problem, and the eviction race is not: a value read before an update is stored after it, and
stays until its time to live ends. Asena documents the same limit. BentoCache has features that this RFC leaves for
later: stale values when a load fails, tags, two levels with a bus.

## 3. Goals and non-goals

**Goals**: cache the result of async methods; make a wrong key, a wrong type or a value that cannot be stored a build
error; the same behaviour on every store, on Node.js and Bun; correct evictions with several instances; no cost for an
application without cache.

**Non-goals**

- **HTTP caching.** `cache-control`, `ETag` and CDNs are the business of `@znight/http`. Caching what a route returns
  means caching the service that it calls.
- **Synchronous methods.** A shared store is asynchronous. `@Cacheable` on a synchronous method is a build error.
- **`@CachePut`** (always run, then overwrite). Two concurrent updates can write in the wrong order and leave the older
  value. Evicting is always correct. `CacheManager.set()` remains for the applications that accept it.
- **Conditions in decorators** (`condition`, `unless`). Use `CacheManager` in the method.

## 4. Design

### 4.1 API

```ts
/** Milliseconds, or a number with one unit: '500ms', '30s', '5m', '1h', '1d' (the `Duration` of @znight/schedule). */
export interface CacheOptions {
  /** Time to live of an entry. Required: it also limits how long a lost eviction can hurt. */
  readonly ttl: Duration
  /** Keep `null` and `undefined` results. Default `true`: unknown ids are the easiest way to hammer a database. */
  readonly nullish?: boolean
  /** How a shared store writes values. Default: `jsonCodec()` (§4.6), from milestone 2. */
  readonly codec?: CacheCodec
}

export function createCache<K extends readonly unknown[], V>(name: string, options: CacheOptions): CacheRef<K, V>

export function Cacheable<K extends readonly unknown[], V>(cache: CacheRef<K, V>): CachedMethod<K, V>
export function Cacheable<K extends readonly unknown[], V>(cache: CacheRef<K, V>, options: KeyOptions): ReturnsMethod<V>
/** A cache used by one method only, named `<Class>.<method>`. */
export function Cacheable(options: CacheOptions & Partial<KeyOptions>): AsyncMethod

export function CacheEvict<K extends readonly unknown[], V>(cache: CacheRef<K, V>): KeyedMethod<K>
export function CacheEvict<K extends readonly unknown[], V>(cache: CacheRef<K, V>, options: KeyOptions | { readonly all: true }): AsyncMethod

export interface KeyOptions {
  /** One path per element of the key: a parameter, or a property of a parameter (`'user.id'`). Default: every parameter. */
  readonly key: readonly string[]
}

/** The same caches, by hand: conditions, evictions after a commit, warm-up. */
export abstract class CacheManager {
  abstract get<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K): Promise<{ readonly value: V } | undefined>
  abstract getOrLoad<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K, load: () => Promise<V>): Promise<V>
  abstract set<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K, value: V): Promise<void>
  abstract evict<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K): Promise<void>
  abstract clear(cache: CacheRef<readonly unknown[], unknown>): Promise<void>
}
```

`CachedMethod<K, V>` accepts a method only when its parameters fit the key and its result is exactly `Promise<V>`: a
value written by one method is read by another. A prototype of these types behaves as expected with TypeScript 7: another
key type, another value type, a result that forgets `undefined` and a synchronous method are all refused.

`@CacheEvict` runs after the method, and only when it succeeded. Several decorators on a method follow the order of
interceptors: the first one is the outermost.

The time to live is static, like every decorator option. What depends on the environment goes through the plugin, checked
at boot, as `SchedulePlugin` does with `jobs`:

```ts
CachePlugin.configure({
  store: redisCacheStore({ url: config.redisUrl }),
  prefix: 'shop:', // several applications on one Redis
  timeout: '500ms', // per operation of the store
  caches: { 'users.by-id': { ttl: config.userTtl }, 'reports.daily': { enabled: false } },
})
```

### 4.2 Keys

A key is a list of plain values: strings, numbers, booleans, bigints, dates, `null`, `undefined`, and arrays or plain
objects of them. The encoding keeps types apart (`1` is not `'1'`) and sorts the properties of objects. Keys over 200
characters are replaced by their SHA-256.

The full key is `<prefix><cache name>:<key>`. Names are literals in the generated code, so a minifier cannot change them.

### 4.3 A call

1. The interceptor builds the key. A load in flight for this key is joined.
2. It reads the store. On a hit, the method does not run.
3. On a miss, the method runs **in a new request scope**, then the value is written. An error is thrown to every caller
   that joined, and nothing is stored.

The new scope matters. The result will be served to other requests, so the load must not read the current one:
`Lazy<HttpContext>` throws ZNIGHT013 there instead of leaking the data of a user to the next. A request-scoped database
client still works: the load gets its own, outside of the transaction of the caller, whose uncommitted rows are then
never cached. The load does not depend on the caller that started it either, which may leave first.

On Cloudflare Workers, a promise cannot be shared between requests ("Cannot perform I/O on behalf of a different
request"): loads are not joined there, and a stampede is possible.

### 4.4 Evictions and slow loads

The race: a load reads the old row, an update commits and evicts the key, then the load writes the old row back.

Each entry has a random id. A read returns a **token**: the id of what is there, or nothing. A write carries the token of
the read that came before it, and the store refuses it when the entry has changed since. An eviction does not delete the
key: it replaces the entry with a tombstone, which has a new id and lives one minute. So the token of the slow load no
longer matches. A load that lasts longer than the tombstone is not stored at all.

In Redis, an entry is one key, a read is one `GET`, and a write is a script of five lines. This was tried on a real Redis
with 300 rounds of four loads and two updates in random order: **no stale entry, against 148 with `DEL` and a plain
`SET`**.

Redis also keeps every entry for one minute at least, with its real end inside. Otherwise, an entry with a short time to
live could take the place of the tombstone, then expire before the slow load ends: 21 stale entries in 1,500 rounds with
a 3 ms time to live, none with the minimum. A Redis that evicts keys because its memory is full can still drop a
tombstone early: the time to live is then the limit.

In the process that evicts, the load in flight is also forgotten: a call that starts after the eviction runs the method
again. In another process, a call can still join a load that started before the eviction. It gets the old value, once,
and that value is not stored.

What stays with the application: evict **after the commit**. `@CacheEvict` belongs on the method that opens the
transaction, not on one that runs inside it. The guide shows both, and the version with `CacheManager`.

### 4.5 Clearing a whole cache

`{ all: true }` and `clear()` do not look for keys. Each cache has a stamp in the store, copied in its entries. Clearing
writes a new stamp, and an entry with another one is a miss. It is one write, whatever the number of entries, which leave
with their time to live. A hit then costs two reads, sent together. A missing stamp is created again with a new value, so
losing it empties the cache instead of bringing old entries back.

### 4.6 Values

The memory store keeps references: fast, but callers share the object, which nobody should modify. A shared store needs a
codec. `jsonCodec()` is JSON that also keeps what `JSON.stringify` loses: `Date`, `bigint`, `Map`, `Set`, `Uint8Array`,
`undefined`.

A class instance comes back as a plain object, without its methods. The compiler knows the value type, so it reports it
(§5) instead of letting a method fail on the second call.

**After a deployment**, the store holds values written by the previous version. The compiler computes a fingerprint of
the value type, stored with each entry: when the type has changed, the old entry is a miss. During a rolling deployment,
both versions overwrite each other's entries, which costs loads but never gives a value of the wrong shape. A method
without return annotation has no fingerprint.

### 4.7 Stores

```ts
export interface CacheStore {
  readonly name: string
  /** `'reference'`: keeps the values themselves. `'string'`: gets them encoded by the codec. */
  readonly format: 'reference' | 'string'
  read(key: string, groups: readonly string[]): Promise<CacheRead>
  /** Resolves `false` when the entry or its tombstone is no longer the one of `entry.token`. */
  write(key: string, entry: CacheWrite): Promise<boolean>
  evict(key: string, groups: readonly string[]): Promise<void>
  /** Changes the stamp of a group (§4.5). */
  invalidate(group: string): Promise<void>
  close?(): Promise<void>
}
```

- **`memoryCacheStore({ maxEntries })`**, the default: 1,000 entries per cache, least recently used first out. It belongs
  to one process: an eviction does not reach the other instances, and the documentation says so first.
- **`redisCacheStore({ url } | { client })`**, in `@znight/cache/redis`, with `ioredis` as an optional peer, like the
  Redis driver of `@znight/messaging`.
- Every method may also answer synchronously, as the memory store does.
- `groups` has only the cache itself in version 1. It is a list so that tags do not break third-party stores.
- **`@znight/cache/testing`** has the scenarios that a store must pass, the race of §4.4 included.

### 4.8 When the store fails

- **A read** that fails or exceeds `timeout` (500 ms): the method runs, and nothing is written.
- **A write** that fails: the caller gets its result.
- **An eviction** that fails: the method has already done its work, so its result is returned. The error is logged and
  sent to `error:report`, because the old value stays until its time to live ends. This is why `ttl` is required.
- The Redis store fails at once while its client is not ready, rather than wait in the offline queue of the client, where
  a late write could land minutes later.
- One warning per outage, not per call.

### 4.9 Observability

The hook `cache:call` is emitted when it has listeners, with the cache, the operation, the duration and the outcome
(`hit`, `miss`, `shared` for a joined load, `error`). `@znight/observability` turns it into `cache_calls_total` and
`cache_load_duration_seconds`. The key is never in a metric, a log or a span: it may hold personal data.

### 4.10 Tests

`TestBed` does not apply interceptors, so a unit test runs the method each time, without anything to configure. `TestApp`
uses the store of the application, or `memoryCacheStore()` through an override.

## 5. What the compiler checks

One code, `ZNIGHT090` "Invalid cache", for errors in the source:

| Mistake | Example |
| --- | --- |
| Two caches with the same name | `createCache('users.by-id', ...)` in two files |
| A name or duration that is not static | `createCache('users', { ttl: config.userTtl })` |
| A path that is not a parameter, or not a property of it | `key: ['userId']` on `save(user: User)`: "did you mean `user.id`?" |
| A path whose type does not fit the key | `key: ['user.age']` for a `[id: string]` |
| A parameter that cannot be a key, without `key` | `find(id: string, signal: AbortSignal)` |
| A value that no shared store can keep | A class with methods, a function, a stream, without `codec` |
| A synchronous method, or a generator | `@Cacheable({ ttl: '1m' }) total(): number` |
| A **request-scoped** class | Its instance holds data of the current request, which the cache would give to others |

A cache that generated code cannot import (`const UserById = createCache(...)` without `export`) is the usual ZNIGHT005.
Types that the compiler cannot read (no annotation, `unknown`) are not reported. `@CacheEvict` of a cache that no method
fills is a warning. Without `CachePlugin`, the error is the one of any missing plugin, at boot.

## 6. Compiler extension

Today, a decorator either belongs to a compiler extension or is an interceptor declared in a manifest
(`package.json#znight.interceptors`, like `@Logged`). In the second case the compiler passes the first argument as it is,
and no extension sees the decorator. `@Cacheable` needs both: a place in the interceptor chain, and generated options.

**One addition to the extension API**: `DecoratorSpec.interceptor`, the identity of the interceptor that the decorator
adds, and `CompilerExtension.interceptorOptions(use, ctx)`, which returns the generated options. The position in the
chain comes from the source, as for `@Intercept`. The metadata does not change:

```ts
interceptors: {
  ['save']: {
    async: true,
    chain: [{ dep: 2, options: { ['cache']: UserById, ['key']: (a: Parameters<UserService['save']>) => [a[0]['id']] } }],
  },
}
```

Everything else exists: `definitionsOf()` finds the caches, `types.shape()` describes the values and the keys, and
`types.assignable()` compares the paths with the key type. Compiled libraries keep the data of extensions, from which the
application generates these options again. The interceptors of a library are stored apart from that data, and now say which
class declares the method, so that both can be matched.

## 7. Milestones

| Milestone | Content |
| --------- | ------- |
| M1 | §6 in the compiler; hook, error code; the package with `createCache`, both decorators, `CacheManager`, `memoryCacheStore()`, `/testing`; metrics; specification, package page, guide page. The recipe of the AOP guide becomes a link |
| M2 | `@znight/cache/redis`, `jsonCodec()`, the fingerprint, integration tests on a real Redis, an example application that uses it |
| Later, on demand | Tags; stale values while a load runs or when it fails; a memory level in front of Redis, with a bus; a store for Workers KV |

Each milestone is a `patch`. The package has to be created on npm by its owner before the first release (`RELEASING.md`,
"A new package").

Measured in M1, in a cloud container (not the machine of `docs/benchmarks.md`), as the best of three runs of a million
calls (200,000 for the misses). An application without cache pays nothing: its generated module does not change.

| A call of a method that returns at once | Node.js 24 | Bun 1.5 |
| --- | --- | --- |
| Without cache | 0.05 µs | 0.04 µs |
| Hit in memory, the key is a string | 0.4 µs | 0.6 µs |
| Hit in memory, the key is an object of three properties | 2.0 µs | 1.3 µs |
| Miss | 3.1 µs | 2.4 µs |

## 8. Alternatives considered

- **Keep the recipe.** It protects against a stampede, but not against the race of §4.4, and its key uses
  `JSON.stringify`. Making it correct takes more code than a recipe should have.
- **A layer over BentoCache.** Mature, with tags, stale values and two levels. But the race of §2.2 is in its core, its
  keys are strings that nothing checks, and Znight would follow its releases. An application can still wrap it in a
  `CacheStore`, or inject it as any provider.
- **Keyv as the store contract.** Many adapters at once. Its `get`, `set` and `delete` cannot refuse a write, which §4.4
  needs.
- **A `key` function** (`key: (id: string) => id`). The compiler cannot evaluate a function written in a decorator, only
  import an exported one. Paths cover the usual cases, and can be checked. `CacheManager` covers the others.
- **Cache names as strings**, like Spring. Simple to write, but nothing links the two sides: a typo gives a cache that is
  never evicted.
- **In `@znight/core`.** Most applications start without a cache.

## 9. Decisions on the open questions

Accepted on 2026-12-30, with the recommended answers:

1. **Names.** `@Cacheable` and `@CacheEvict`, known from Spring, over `@Cached` and `@Evict`; `createCache`, like
   `createRouteDecorator`.
2. **`createCache` or a decorator alone?** Both, with `@Cacheable({ ttl })` for a cache that nobody evicts.
3. **`ttl` required?** Yes. A cache without limit hides every lost eviction.
4. **Cache `null` and `undefined` by default?** Yes, like Spring. A method that creates the row then evicts the key.
5. **A new scope for each load?** Yes (§4.3). The price is a surprise: a request-scoped provider is not the instance of the
   caller.
6. **`Duration`.** Moved from `@znight/schedule` to `@znight/core`. `@znight/schedule` still exports it.
7. **Redis in M2 or in M1?** M2. The compiler part deserves its own review.
8. **Error codes.** `090`–`099`, since RFC 0016 has `080`–`089`.

What the implementation of M1 changed or made precise:

- There are two interceptors, `CacheableInterceptor` and `CacheEvictInterceptor`, one per decorator.
- The cache of `@Cacheable({ ttl })` is named after the **provider** class. A cached method of a base class has one cache per
  provider that inherits it: their results may differ.
- The compiler reports a request-scoped class, and also a transient one that depends on a request-scoped provider.
- A load that asks for its own key, directly or not, runs the method instead of waiting for itself.
- An eviction asked before the plugin has started, by a provider that starts, is done when it starts.
- Until M2 brings `jsonCodec()`, a store of the format `'string'` needs a `codec` on each cache, checked at boot.

What the implementation of M2 changed or made precise:

- `jsonCodec()` is the default codec of the stores of the format `'string'`. It also keeps `NaN`, the infinities, and every kind
  of binary data. Plain data is written as plain JSON.
- `CacheStore` has an optional `open()`, called at boot. An application starts without its store, with one warning.
- The Redis store always has a connection of its own, even with `{ client }`: the client of an application usually keeps the
  commands of an outage and sends them later, which §4.8 forbids.
- An eviction leaves a key without value for one minute, so that Redis refuses the write of a load that started before. An entry
  with a shorter time to live also stays one minute, with its real end inside.
- The type shapes of the compiler accept one more target, `{ definition, typeArgument }`: without it, the fingerprint would not
  see inside a type alias (`type User = { ... }`).
- A fingerprint is absent for a type that the compiler cannot read, a type parameter included, and does not see a codec.
