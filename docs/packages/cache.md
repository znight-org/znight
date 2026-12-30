---
description: "@znight/cache - cache the results of methods with typed caches checked at build time: createCache, @Cacheable, @CacheEvict, CacheManager, the memory store and the contract to write your own."
---

# @znight/cache <Badge type="tip" text="since 0.9.5" />

Caches the results of methods. A cache is a typed constant, and the compiler checks the methods that fill it and the
ones that evict its entries.

::: tip Guide
This page is the reference. To cache your first method, evict after a commit and choose your settings, read the
[Caching guide](/guide/caching).
:::

## Install

```sh
npm install @znight/cache
```

```ts
import { CachePlugin } from '@znight/cache'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [CachePlugin.configure()],
})
```

## `createCache<K, V>(name, options)`

Declares a cache. `K` is its key, a tuple, and `V` the type of its values.

```ts
import { createCache } from '@znight/cache'

export const UserById = createCache<
  [id: string], // the key
  User | undefined // the values
>('users.by-id', { ttl: '5m' })
```

| Option    | Default  | Effect                                                                                                       |
| --------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| `ttl`     | required | Time to live of an entry: milliseconds, or a number with one unit (`ms`, `s`, `m`, `h`, `d`), up to 366 days |
| `nullish` | `true`   | Keep `null` and `undefined` results                                                                          |
| `codec`   | none     | `{ encode, decode }`: how a store that keeps text writes the values. The memory store does not use it        |

The compiler reads the name, `ttl` and `nullish`: write literals or constants. Export the constant, since the generated code
imports it. A name has at most 200 characters, without spaces, `[`, `]` nor `#`.

## `@Cacheable`

| Form                                          | Key                                     | Cache                             |
| --------------------------------------------- | --------------------------------------- | --------------------------------- |
| `@Cacheable(UserById)`                        | The parameters                          | The constant                      |
| `@Cacheable(UserById, { key: ['query.id'] })` | The paths: a parameter, or its property | The constant                      |
| `@Cacheable({ ttl: '10m' })`                  | The parameters, or `key`                | Its own, named `<Class>.<method>` |

The method must be async, and its result must be exactly the `V` of the cache. It runs when there is no entry, once for all
the callers that wait for this key, and in a [request scope of its own](/guide/caching#scope). An error goes to these callers,
and is not cached.

## `@CacheEvict`

| Form                                          | Evicts                                       |
| --------------------------------------------- | -------------------------------------------- |
| `@CacheEvict(UserById)`                       | The entry whose key is the parameters        |
| `@CacheEvict(UserById, { key: ['user.id'] })` | The entry whose key is read from these paths |
| `@CacheEvict(UserById, { all: true })`        | Every entry, in one operation of the store   |

It runs once the method has succeeded, and before its result is returned. A load that started before the eviction is never
stored. Repeat the decorator to evict from several caches.

Both decorators add a [method interceptor](/guide/aop): the first decorator of a method is the outermost.

## Keys {#keys}

A key contains strings, numbers, booleans, bigints, dates, `null`, `undefined`, and arrays or plain objects of them. Anything
else, such as a class instance, is refused.

- Types stay apart: `1`, `'1'` and `1n` are three keys.
- The order of the properties does not matter, and a property that is `undefined` is left out.
- `find(id)` and `find(id, undefined)` have the same key. A static default value of a parameter is part of the key.
- A long key is replaced by its SHA-256.

## `CacheManager`

Inject it in any provider. In a test, use `app.get(CacheManager)`.

| Method                        | Returns                              |
| ----------------------------- | ------------------------------------ |
| `get(cache, key)`             | `Promise<{ value: V } \| undefined>` |
| `getOrLoad(cache, key, load)` | `Promise<V>`                         |
| `set(cache, key, value)`      | `Promise<void>`                      |
| `evict(cache, key)`           | `Promise<void>`                      |
| `clear(cache)`                | `Promise<void>`                      |

None of them rejects because the store failed. `getOrLoad()` rejects with the error of `load()`.

## `CachePlugin.configure(options?)`

| Option    | Default              | Effect                                                                                   |
| --------- | -------------------- | ---------------------------------------------------------------------------------------- |
| `store`   | `memoryCacheStore()` | Where the entries live                                                                   |
| `prefix`  | `''`                 | Starts every key, when several applications share a store                                |
| `timeout` | `'500ms'`            | How long an operation of the store may take, up to 10 s. Then the method runs without it |
| `caches`  | `{}`                 | Settings by cache name: `{ 'users.by-id': { ttl: '1m', enabled: false } }`               |

The options may be a function of the container. They are checked at boot
([`ZNIGHT090`](/reference/error-codes#znight090)). With `enabled: false`, the methods run each time.

## Stores {#stores}

`memoryCacheStore({ maxEntries })` keeps up to `maxEntries` entries per cache (1 000), and drops the least recently used one
first. It belongs to one process: an eviction does not reach the other instances of the application.

To share the entries, implement `CacheStore`:

```ts
interface CacheStore {
  readonly name: string
  /** 'reference': keeps the values themselves. 'string': gets the text of the codec. */
  readonly format: 'reference' | 'string'
  read(key: string, groups: readonly string[]): CacheRead | Promise<CacheRead>
  write(key: string, entry: CacheWrite): boolean | Promise<boolean>
  evict(key: string, groups: readonly string[]): void | Promise<void>
  invalidate(group: string): void | Promise<void>
  close?(): void | Promise<void>
}
```

One rule makes evictions hold: **`write()` is refused when the key or its group changed since the `read()` that gave its
`token`**, even if the eviction had nothing to remove. A store remembers an eviction for one minute
(`EVICTION_MEMORY_MS`), and the value of a longer load is never written.

Check your store with the scenarios of `@znight/cache/testing`:

```ts
import { cacheStoreScenarios } from '@znight/cache/testing'
import { it } from 'bun:test'

for (const scenario of cacheStoreScenarios) {
  it(scenario.name, () => scenario.run(() => new MyCacheStore()))
}
```

A store with the `'string'` format needs a `codec` on each cache. The application refuses to start without it.

## When something fails {#failures}

| What fails                              | The caller gets          | You get                                                                              |
| --------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------ |
| A read or a write, or it takes too long | The result of the method | One warning per outage                                                               |
| An eviction                             | The result of the method | An error in the log, and [`error:report`](/guide/plugins#report-errors-error-report) |
| The codec                               | The result of the method | One warning per cache                                                                |

## Hook

| Hook         | Event            | Fields                                                           |
| ------------ | ---------------- | ---------------------------------------------------------------- |
| `cache:call` | `CacheCallEvent` | `cache`, `operation`, `outcome`, `durationMs`, `loadMs`, `error` |

`operation` is `load` (a cached method, or `getOrLoad()`), `get`, `set`, `evict` or `clear`. The event has no key, which may be
personal data. See [Hooks](/guide/plugins#hooks), and the
[metrics](/packages/observability#caches) that `@znight/observability` makes from it.

## Limitations

- Only async methods. A synchronous one is a build error.
- A destructured parameter cannot be named in `key`: give it a name.
- On Cloudflare Workers, concurrent callers do not share a call: a promise belongs to one request there.
- The caches of a compiled library that you only use through `CacheManager` cannot be named in `caches`.
- No Redis store yet: it is the [next step](/roadmap#znight-cache).
- The package has not been tried on Cloudflare Workers yet.
