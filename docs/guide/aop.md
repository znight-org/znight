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

Use [`@znight/cache`](./caching): `@Cacheable()` and `@CacheEvict()` are interceptors, with typed caches, keys checked at
build time, and evictions that a slow call cannot undo.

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

[`@znight/cache`](./caching) has `@Cacheable()` and `@CacheEvict()`. `@znight/observability` has three decorators that
work as interceptors:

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
