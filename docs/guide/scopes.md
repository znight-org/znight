---
description: Singleton, request and transient scopes, the rules the compiler enforces between them, request scopes with AsyncLocalStorage and Lazy<T>.
---

# Scopes

The **scope** of a provider decides how many instances exist and how long they live. Most providers are
singletons, the default. Read on when one of them needs data from the current request.

| Scope                 | Instances                                                                                   | Typical use                                    |
| --------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `singleton` (default) | One for the whole application, created during startup                                       | Services, repositories, clients, controllers   |
| `request`             | One per request scope (HTTP request, WebSocket connection, message delivery, scheduled run) | Current user, per-request caches, unit of work |
| `transient`           | A new one for every injection (and every `container.get()`)                                 | Stateful helpers owned by their consumer       |

![Provider scopes over the life of the application: one singleton instance from create() to stop(); one request-scoped instance per request scope (HTTP request or message delivery), concurrent scopes being isolated; a new transient instance for every injection, owned by the singleton or request-scoped instance it is injected into](/diagrams/scopes.svg)

```ts
@Injectable({ scope: 'request' })
export class CurrentUser {
  constructor(private readonly context: HttpContext) {}

  get id(): string {
    // read from the request (e.g. a header set by an auth guard)
  }
}

@Injectable({ scope: 'transient' })
export class QueryBuilder {}
```

## Rules between scopes

A provider must not outlive what it depends on. The compiler checks this for every dependency, guards
and interceptors included:

| Dependent ↓ / dependency → | singleton | request                                           | transient             |
| -------------------------- | --------- | ------------------------------------------------- | --------------------- |
| **singleton**              | ✓         | ✗ [`ZNIGHT003`](/reference/error-codes#znight003) | ✓ (owns its instance) |
| **request**                | ✓         | ✓ (same scope)                                    | ✓                     |
| **transient**              | ✓         | ✓ only when used from a request-scoped consumer   | ✓                     |

A singleton is created once, at startup, before any request exists. It cannot hold the instance of one
particular request:

```txt
✗ ZNIGHT003: Scope mismatch: singleton AuditService depends on request-scoped CurrentUser (AuditService -> CurrentUser)
  --> src/audit/audit.service.ts:7:40
   = hint: Inject Lazy<CurrentUser> and call .get() while a request is being handled
   = hint: Or make AuditService request-scoped: @Injectable({ scope: 'request' })
```

## Using request data from a singleton: `Lazy<T>`

Keep your services singletons. When one needs data from the current request, inject a `Lazy<T>` handle
and resolve it **while the request is being handled**:

```ts
@Injectable()
export class AuditService {
  constructor(
    private readonly log: AuditLog,
    private readonly currentUser: Lazy<CurrentUser>,
  ) {}

  async record(action: string) {
    await this.log.append({ action, userId: this.currentUser.get().id }) // this request's CurrentUser
  }
}
```

You can also pass the value as a method argument. Making the service request-scoped works too, but it
spreads: everything that depends on it must then be request-scoped or use `Lazy`.

## Request scopes

Inside a request scope, a request-scoped provider is created on first use, then shared by everything
resolved in that scope. Concurrent requests never share instances: `AsyncLocalStorage` isolates them.

Plugins open the scopes, and seed them with values that your providers can inject:

| One scope for each...                                  | Package             | Values you can inject         |
| ------------------------------------------------------ | ------------------- | ----------------------------- |
| HTTP request                                           | `@znight/http`      | `HttpContext`, `RequestId`    |
| WebSocket connection, as long as it is open            | `@znight/websocket` | `HttpContext`, `WsConnection` |
| Message delivery                                       | `@znight/messaging` | `InboundMessage`              |
| Run of a job                                           | `@znight/schedule`  | `JobContext`                  |
| GraphQL operation outside an HTTP request              | `@znight/graphql`   | `GraphQLContext`              |
| [Detached event listener](./events#inline-or-detached) | `@znight/events`    | None                          |
| Run of a [cached method](./caching#scope)              | `@znight/cache`     | None                          |

A GraphQL operation inside an HTTP request uses the scope of the request. Events published outside any
scope get one for their inline listeners.

### Opening a scope yourself {#opening-a-scope}

In a script or a custom plugin, use `runInScope()`:

```ts
const report = await app.container.runInScope(
  async () => app.container.get(ReportService).generate(),
  [['@acme/jobs#JobContext', { jobId: 'nightly-report' }]], // seed values: [token or class, value]
)
```

When the callback settles, the instances created in the scope are disposed, last created first. Await
everything the callback starts: resolving a request-scoped provider outside a scope, or after it closed,
throws [`ZNIGHT013`](/reference/error-codes#znight013).

`container.currentScope()` returns the active scope, or `undefined`.

::: details Without a callback: `openScope()`
Use `container.openScope(values?)` when your code decides later when the work ends. `scope.run(fn, ...args)`
runs code in the scope, as many times as you need. You must call `await scope.close()` yourself: it
disposes the instances. `scope.context` is the `ScopeContext`.
:::

## Transient providers

A transient provider gives every consumer its own instance. Use it for an object whose state belongs to
one consumer:

```ts
@Injectable({ scope: 'transient' })
export class RateLimiter {
  #tokens = 10
  tryAcquire(): boolean {
    return this.#tokens-- > 0
  }
}

@Injectable()
export class EmailService {
  constructor(private readonly limiter: RateLimiter) {} // its own RateLimiter
}
```

A transient instance belongs to its consumer: the container neither calls its lifecycle hooks nor
disposes it.

## Async providers and scopes

Only a singleton can have an async factory, a `@Provides()` method that returns a `Promise<T>`: the
container awaits it once, during startup. On a request-scoped or transient provider, it is
[`ZNIGHT014`](/reference/error-codes#znight014).

Provide an object with async methods instead: a connection pool rather than a connection.

## Controllers and consumers

Controllers and consumers are singletons by default, the fastest option. They accept a `scope` too:
`@Controller({ path: '/me', scope: 'request' })`. When only part of the logic needs request data, prefer
`Lazy<T>`.
