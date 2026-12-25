---
description: Method interceptors (AOP) in Znight - @Intercept, MethodInterceptor, ordering, sync and async methods, and the observability decorators built on them.
---

# Method interceptors (AOP)

Timing, caching, retries and audit logs do not belong in your business code. With an **interceptor**, you write them
once and apply them to any method of a provider:

```ts
@Injectable()
export class UserService {
  @Intercept(TimingInterceptor, { label: 'users.find' })
  async findById(id: string): Promise<User | undefined> {
    // ...
  }
}
```

The interceptor receives the call, and decides when to run the original method.

## Writing an interceptor

An interceptor is a provider that implements `MethodInterceptor<O>`, where `O` is the type of its options. It calls
`invocation.proceed()` to run the method:

```ts
import { Injectable, type MethodInterceptor, type MethodInvocation } from '@znight/core'

@Injectable()
export class TimingInterceptor implements MethodInterceptor<{ label?: string }> {
  constructor(private readonly metrics: MetricsClient) {} // interceptors are injected like any provider

  async intercept(invocation: MethodInvocation, options: { label?: string }) {
    const started = performance.now()
    try {
      return await invocation.proceed()
    } finally {
      this.metrics.timing(
        options.label ?? `${invocation.className}.${invocation.methodName}`,
        performance.now() - started,
      )
    }
  }
}
```

`MethodInvocation` describes the call:

| Member           | Description                                                                        |
| ---------------- | ---------------------------------------------------------------------------------- |
| `proceed(args?)` | Runs the next interceptor or the method, with new arguments if you pass some       |
| `args`           | The arguments of this call                                                         |
| `className`      | The name of the class (`UserService`)                                              |
| `methodName`     | The name of the method                                                             |
| `target`         | The instance                                                                       |
| `isAsync`        | Whether the method is async: see [Sync and async methods](#sync-and-async-methods) |

You can call `proceed()` several times, to retry for example, or not at all.

## Applying interceptors

Put `@Intercept(Interceptor, options)` on a method. TypeScript checks the options against the interceptor:

```ts
@Injectable()
export class InvoiceService {
  @Intercept(AuditInterceptor, { action: 'invoice.issue' })
  @Intercept(RetryInterceptor, { attempts: 3 })
  async issue(order: Order): Promise<Invoice> {
    // ...
  }
}
```

- **Order.** The first `@Intercept` is the outermost. Here, `AuditInterceptor` sees one call, even when
  `RetryInterceptor` runs the method three times.
- **Options.** The compiler evaluates them, so use literals, constants or exported values.
- **Scopes.** An interceptor is a dependency of the class. A singleton cannot use a request-scoped interceptor: see
  the [scope rules](./scopes#rules-between-scopes).

## Sync and async methods

An interceptor must keep the nature of the method:

- for an **async** method, return a promise. An `async intercept()` does it;
- for a **synchronous** method, return the value itself. Otherwise, a
  [`ZNIGHT005`](/reference/error-codes#znight005) error is thrown in development.

An interceptor made for both reads `invocation.isAsync`:

```ts
intercept(invocation: MethodInvocation) {
  const started = performance.now()
  const done = () => this.log(invocation.methodName, performance.now() - started)
  if (!invocation.isAsync) {
    try {
      return invocation.proceed()
    } finally {
      done()
    }
  }
  return (invocation.proceed() as Promise<unknown>).finally(done)
}
```

## How it works

The compiler records the interceptors of each method, and the container installs them on the instance when it creates
it. There is no `Proxy` and no reflection, so:

- an intercepted call costs a few function calls;
- `#private` fields work;
- calls inside the class are intercepted too: `this.findById()` goes through the interceptors.

## Recipes

### Retry

```ts
@Injectable()
export class RetryInterceptor implements MethodInterceptor<{ attempts: number; delayMs?: number }> {
  async intercept(invocation: MethodInvocation, { attempts, delayMs = 100 }: { attempts: number; delayMs?: number }) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await invocation.proceed()
      } catch (error) {
        if (attempt >= attempts) throw error
        await new Promise(resolve => setTimeout(resolve, delayMs * 2 ** (attempt - 1)))
      }
    }
  }
}
```

### Cache

This recipe caches the result of an async method for a while. The key comes from the arguments, and the values live in
a store that you can replace:

::: code-group

```ts [src/cache/cache.store.ts]
import { Injectable } from '@znight/core'

/** Where cached values live. Swap the implementation (Redis...) without touching the interceptor. */
export interface CacheStore {
  /** The entry, or `undefined` when absent or expired (a cached `undefined` is `{ value: undefined }`) */
  get(key: string): Promise<{ value: unknown } | undefined>
  set(key: string, value: unknown, ttlMs: number): Promise<void>
  delete(key: string): Promise<void>
}

@Injectable()
export class MemoryCacheStore implements CacheStore {
  readonly #entries = new Map<string, { value: unknown; expiresAt: number }>()

  async get(key: string) {
    const entry = this.#entries.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= Date.now()) {
      this.#entries.delete(key)
      return undefined
    }
    return { value: entry.value }
  }

  async set(key: string, value: unknown, ttlMs: number) {
    this.#entries.set(key, { value, expiresAt: Date.now() + ttlMs })
  }

  async delete(key: string) {
    this.#entries.delete(key)
  }
}
```

```ts [src/cache/cache.interceptor.ts]
import { Injectable, type MethodInterceptor, type MethodInvocation } from '@znight/core'
import type { CacheStore } from './cache.store.js'

export interface CacheOptions {
  /** Time to live of an entry, in milliseconds. */
  ttlMs: number
  /** Key prefix. Default: `<Class>.<method>`. */
  prefix?: string
}

/** The cache key of a call: the prefix and the arguments (ids, strings, plain objects). */
export function cacheKey(invocation: MethodInvocation, options: CacheOptions): string {
  const prefix = options.prefix ?? `${invocation.className}.${invocation.methodName}`
  return `${prefix}:${JSON.stringify(invocation.args)}`
}

@Injectable()
export class CacheInterceptor implements MethodInterceptor<CacheOptions> {
  /** Calls in flight: concurrent identical calls share one execution. */
  readonly #pending = new Map<string, Promise<unknown>>()

  constructor(private readonly store: CacheStore) {}

  intercept(invocation: MethodInvocation, options: CacheOptions) {
    if (!invocation.isAsync) return invocation.proceed() // a synchronous method must stay synchronous
    const key = cacheKey(invocation, options)
    let pending = this.#pending.get(key)
    if (pending === undefined) {
      pending = this.#load(key, invocation, options.ttlMs).finally(() => this.#pending.delete(key))
      this.#pending.set(key, pending)
    }
    return pending
  }

  async #load(key: string, invocation: MethodInvocation, ttlMs: number): Promise<unknown> {
    const hit = await this.store.get(key)
    if (hit !== undefined) return hit.value
    const value = await invocation.proceed() // a failure is not cached
    await this.store.set(key, value, ttlMs)
    return value
  }
}
```

```ts [src/products/product.service.ts]
import { Injectable, Intercept } from '@znight/core'
import { CacheInterceptor } from '../cache/cache.interceptor.js'

@Injectable()
export class ProductService {
  constructor(private readonly products: ProductRepository) {}

  @Intercept(CacheInterceptor, { ttlMs: 60_000 })
  async findById(id: string): Promise<Product | undefined> {
    return this.products.findById(id) // runs at most once a minute per id
  }
}
```

:::

Before you use it in production:

- **Limit the memory store.** It drops an expired entry only when it is read again. Use an LRU if your keys never
  come back.
- **Share the store between instances.** The memory store belongs to one process. To use Redis, write a
  `RedisCacheStore implements CacheStore` and mark it `@Primary()`.
- **Check your arguments.** The key uses `JSON.stringify`, which works for ids, strings and plain objects, but not for
  class instances nor `bigint`.
- **Invalidate after a write.** Inject `CacheStore` and call `delete(key)`.
- **Do not modify a cached value.** All the callers share it.

A dedicated `@znight/cache` package is on the [roadmap](/roadmap#znight-cache).

### Rewriting arguments

```ts
@Injectable()
export class TrimInterceptor implements MethodInterceptor {
  intercept(invocation: MethodInvocation) {
    return invocation.proceed(invocation.args.map(arg => (typeof arg === 'string' ? arg.trim() : arg)))
  }
}
```

## Built-in interceptor decorators

`@znight/observability` has three decorators that work as interceptors:

```ts
import { Logged, Metric, Traced } from '@znight/observability'

@Injectable()
export class PaymentService {
  @Logged({ level: 'debug' })
  @Traced()
  @Metric()
  async charge(order: Order): Promise<Receipt> {
    // ...
  }
}
```

They need the `ObservabilityPlugin`. Their options are in the
[observability reference](/packages/observability#interceptor-decorators).

### Shorthand decorators in your own packages

You may want to write `@Timed()` instead of `@Intercept(TimingInterceptor)`. A function that wraps `Intercept` does
**not** work, because the compiler reads your decorators without running them. It warns you with
[`ZNIGHT005`](/reference/error-codes#znight005).

Declare the shorthand in the manifest of a package instead, as `@znight/observability` does:

::: code-group

```json [package.json]
{
  "name": "@acme/timing",
  "znight": {
    "apiVersion": 1,
    "interceptors": [{ "decorator": "Timed", "interceptor": "TimingInterceptor" }]
  }
}
```

:::

## Interceptors outside of the container

`interceptMethod()` applies interceptors to any object. It is handy to unit test one:

```ts
import { interceptMethod } from '@znight/core'

const service = {
  async find(id: string) {
    return { id }
  },
}
interceptMethod(service, 'find', [{ interceptor: new RetryInterceptor(), options: { attempts: 2 } }], { async: true })
await service.find('42')
```

::: info HTTP interceptors are different
`@UseInterceptor()` of `@znight/http` wraps a **route**, and sees the request and the response. `@Intercept()` wraps a
**method** of any provider.
:::
