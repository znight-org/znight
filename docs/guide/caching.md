---
description: Cache the results of methods with @znight/cache - typed caches, @Cacheable and @CacheEvict, keys checked at build time, evictions after a commit, a Redis store shared by every instance, metrics and tests.
---

# Caching

Some answers are slow to compute and rarely change: a product page, a price list, the profile of a user. Keep them in a
cache, and the next caller gets them at once.

You declare the cache once, with the types of its key and of its values. The methods that read and change the data refer
to it, and the compiler checks that they all agree.

```sh
npm install @znight/cache
```

Add the plugin. Without option, the entries live in the memory of the process:

```ts [src/main.ts]
import { CachePlugin } from '@znight/cache'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [CachePlugin.configure()],
})
await app.start()
```

## Declare a cache {#declare}

A cache is an exported constant: a name, the type of its key, the type of its values, and how long an entry lives.

```ts [src/users/user.caches.ts]
import { createCache } from '@znight/cache'
import type { User } from './user.js'

/** Users by id. */
export const UserById = createCache<
  [id: string], // the key
  User | undefined // the values
>('users.by-id', { ttl: '5m' })
```

- **The key** is a tuple, here one string. A list of products could use `[category: string, page: number]`.
- **The name** is unique in the application. You find it in the metrics and in the logs.
- **`ttl`** is required: `'30s'`, `'5m'`, `'1h'`, or a number of milliseconds. It also limits how long an old value can
  stay if something goes wrong.

## Cache a method, evict an entry {#use}

`@Cacheable` keeps the result of an async method. `@CacheEvict` removes an entry, once the method has succeeded.

```ts [src/users/user.service.ts]
import { Injectable } from '@znight/core'
import { Cacheable, CacheEvict } from '@znight/cache'
import { UserById } from './user.caches.js'
import type { User } from './user.js'
import { UserRepository } from './user.repository.js'

@Injectable()
export class UserService {
  constructor(private readonly users: UserRepository) {}

  @Cacheable(UserById)
  async findById(id: string): Promise<User | undefined> {
    return this.users.findById(id) // runs when the cache has no entry for this id
  }

  @CacheEvict(UserById, { key: ['user.id'] })
  async save(user: User): Promise<void> {
    await this.users.save(user)
  }
}
```

- **One call for all.** When ten requests ask for the same missing user, the method runs once, and they all get its
  result.
- **An eviction holds.** A slow `findById()` that read the old user cannot put it back after `save()`.
- **Errors are not cached.** The callers get the error, and the next call tries again.
- **`undefined` and `null` are cached**, so that unknown ids do not reach the database each time. The method that creates
  the row evicts its key. To keep only real values, declare the cache with `nullish: false`.

To empty the whole cache, after an import for example, use `@CacheEvict(UserById, { all: true })`. A method can evict
several caches: write one decorator for each.

## Choose the key {#keys}

By default, the parameters of the method are the key. When they are not, name what identifies the entry with `key`: a
parameter (`'id'`), or a property of a parameter (`'user.id'`).

```ts
@Cacheable(ProductPage, { key: ['query.category', 'query.page'] })
async list(query: ListQuery, signal: AbortSignal): Promise<Product[]> {
  // ...
}
```

The compiler checks each path against the types. Rename `user` or its `id`, and the build tells you, instead of a cache
that is never evicted:

```txt
✗ ZNIGHT090: @CacheEvict on UserService.save(): 'userId' is not a parameter of the method (did you mean 'user.id'?)
```

A key is made of plain values: strings, numbers, booleans, bigints, dates, `null`, `undefined`, and arrays or plain objects
of them. `1` and `'1'` are two keys. `{ page: 1, sort: 'name' }` and `{ sort: 'name', page: 1 }` are the same one.

## Without a declaration {#inline}

A cache that nobody evicts needs no constant. Give the time to live to the decorator:

```ts
@Cacheable({ ttl: '10m' })
async bestSellers(category: string): Promise<Book[]> {
  // ...
}
```

It is named after the method, here `BookService.bestSellers`.

## Evict after the commit {#transactions}

Evict once the new data is visible to the others. If you evict inside a transaction, another request can read the old row
before the commit, and cache it again.

`@CacheEvict` runs when the method is over. So put it on the method that **opens** the transaction, not on one that runs
inside:

```ts
@CacheEvict(UserById, { key: ['id'] })
async rename(id: string, name: string): Promise<void> {
  await this.db.transaction(async tx => {
    await tx.update(users).set({ name }).where(eq(users.id, id))
    await tx.insert(audit).values({ userId: id, action: 'rename' })
  }) // committed here, evicted next
}
```

When the id is only known at the end, evict by hand.

## By hand: `CacheManager` {#cache-manager}

Inject `CacheManager` for what a decorator cannot say: a condition, a key computed in the method, a warm-up.

```ts
import { Injectable } from '@znight/core'
import { CacheManager } from '@znight/cache'

@Injectable()
export class UserImport {
  constructor(
    private readonly users: UserRepository,
    private readonly caches: CacheManager,
  ) {}

  async run(file: string): Promise<void> {
    const ids = await this.users.importFrom(file)
    for (const id of ids) await this.caches.evict(UserById, [id])
  }
}
```

| Method                        | What it does                                                           |
| ----------------------------- | ---------------------------------------------------------------------- |
| `get(cache, key)`             | The entry, as `{ value }`, or `undefined`                              |
| `getOrLoad(cache, key, load)` | The entry, or the result of `load()`, which is kept: like `@Cacheable` |
| `set(cache, key, value)`      | Writes an entry                                                        |
| `evict(cache, key)`           | Removes an entry                                                       |
| `clear(cache)`                | Removes every entry of a cache                                         |

It shares everything with the decorators: the entries, the calls in progress and the settings. After an update, prefer
`evict()` to `set()`: two updates at the same time can write in the wrong order.

## What a cached method may use {#scope}

The result will be given to other requests, so it must not depend on the current one:

- **A cached method runs in a request scope of its own.** A request-scoped database client works: the method gets a new one,
  outside of the transaction of the caller. `Lazy<HttpContext>` throws
  [`ZNIGHT013`](/reference/error-codes#znight013), instead of giving the data of a user to the next one.
- **A request-scoped class cannot have a `@Cacheable` method.** It is a build error. Move the method to a singleton, and
  pass what it needs as parameters: they become part of the key.
- **Do not modify a cached value.** The memory store gives the same object to every caller.

## Several instances {#instances}

The memory store belongs to one process. With several instances of your application, `@CacheEvict` empties the entry of
the instance that ran it, and **the others keep the old value until its time to live ends**. That is fine for data that may
be a few minutes late. Choose the `ttl` accordingly.

Otherwise, share the entries in Redis or Valkey. Your methods do not change: only the plugin does.

```sh
npm install ioredis
```

```ts
import { CachePlugin } from '@znight/cache'
import { redisCacheStore } from '@znight/cache/redis'

CachePlugin.configure({
  store: redisCacheStore({ url: 'redis://localhost:6379' }),
  prefix: 'shop:', // starts every key, when other applications use the same server
})
```

Now an entry written by one instance is there for all, and so is an eviction. It still holds when another instance was
reading the old row at that moment: its value is not stored.

To use Redis in production and the memory on your machine, choose the store [from the configuration](#settings):

```ts
store: config.redisUrl === undefined ? memoryCacheStore() : redisCacheStore({ url: config.redisUrl })
```

The [`product-catalog`](/examples#product-catalog) example does this, with two instances behind the same Redis.

## What a shared store can keep {#values}

The memory store keeps your objects as they are. Redis keeps text, so each value is written as JSON, and read back. Dates,
`bigint`, `Map`, `Set`, binary data and `undefined` survive, which plain JSON would lose.

**An instance of a class with methods does not**: it would come back without them. The compiler reports it, as soon as it can
read the type of the value. Cache plain data, and build your objects from it.

**After a deployment**, Redis still has the entries of the previous version. If you changed the type of the values, they would
have the wrong shape. So the compiler computes a fingerprint of this type, stored with each entry, and an entry with another
fingerprint is ignored. You have nothing to do, as long as the type is written: in `createCache<K, V>()`, or as the return
type of the method for `@Cacheable({ ttl })`.

## Change the settings per environment {#settings}

What a decorator says is read at build time. What depends on the environment goes through the plugin, by cache name:

```ts
CachePlugin.configure(container => {
  const config = container.get(AppConfig)
  return {
    store: memoryCacheStore({ maxEntries: 5_000 }), // per cache, 1 000 by default
    caches: {
      'users.by-id': { ttl: config.userTtl },
      'BookService.bestSellers': { enabled: false },
    },
  }
})
```

A name that matches no cache stops the application at boot, with the list of the names.

## When the store fails {#failures}

A cache must not become a new way to break your application. When a store is down, or slower than `timeout` (500 ms), the
methods run without cache, and you get one warning.

A lost **eviction** is different: the data changed, and the old value may stay until its time to live ends. The method still
returns its result, but the error is logged, and sent to the
[`error:report`](/guide/plugins#report-errors-error-report) hook.

With Redis, the application also starts when the server is down, and uses it as soon as it answers. So leave Redis out of your
health check: an instance without cache is slow, not broken.

## Metrics {#metrics}

With [`@znight/observability`](./observability), you get:

- `cache_calls_total{cache, operation, outcome}`: `outcome` is `hit`, `miss`, `shared` (the call joined another one),
  `done` or `error`;
- `cache_load_duration_seconds{cache}`: the time spent in the methods.

The hit rate of a cache is a good first graph:

```txt
sum by (cache) (rate(cache_calls_total{operation="load", outcome="hit"}[5m]))
  / sum by (cache) (rate(cache_calls_total{operation="load"}[5m]))
```

For your own instrumentation, listen to the [`cache:call`](/guide/plugins#hooks) hook. No key ever appears in a metric nor in
a hook, because it may be personal data.

## Test {#testing}

- **In a unit test**, [`TestBed`](./testing) creates the class without its interceptors: the method runs each time.
- **With `TestApp`**, the cache works as in production. To run every method each time, disable the caches in the options of
  the plugin, or clear them between two tests with `app.get(CacheManager)`.

## Checked at build time {#checks}

The compiler reports these mistakes as [`ZNIGHT090`](/reference/error-codes#znight090): two caches with one name, a key path
that does not exist or has the wrong type, a parameter that cannot be a key, a synchronous method, a class that lives in a
request. TypeScript refuses a method whose parameters or result do not match the cache.

It also warns you about an eviction that is useless, because no method fills the cache.

## Next steps

- [`@znight/cache`](/packages/cache): every option, the contract of a store, the limitations.
- [`product-catalog`](/examples#product-catalog): a complete application, with its tests.
- [Method interceptors](./aop): how the decorators run around your methods.
- [Data access](./data-access): transactions and request-scoped clients.
