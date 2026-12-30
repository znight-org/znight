# @znight/core

The runtime of [Znight](../../README.md): a dependency injection container driven by **compile-time
metadata**, the application lifecycle, plugins, hooks, request scopes, method interceptors (AOP) and
the marker decorators.

`@znight/compiler` analyses your sources at build time and generates the `metadata` of the
application (and `createApplication()`, bound to it): every provider, its dependencies, its scope and a precomputed resolution order. `@znight/core` only executes
that plan. There is no `reflect-metadata`, no runtime type lookup, and resolving a singleton is a
single `Map` lookup.

```sh
# bun
bun add @znight/core
bun add -d @znight/compiler vite

# npm
npm install @znight/core
npm install -D @znight/compiler vite
```

Runs on Node.js >= 24 and Bun >= 1.3 (ESM only). Decorators require
`"experimentalDecorators": true` in your `tsconfig.json`.

**Documentation:** [`@znight/core`](https://github.com/znight-org/znight/blob/main/docs/packages/core.md)
and the guides on [dependency injection](https://github.com/znight-org/znight/blob/main/docs/guide/dependency-injection.md),
[scopes](https://github.com/znight-org/znight/blob/main/docs/guide/scopes.md),
[lifecycle](https://github.com/znight-org/znight/blob/main/docs/guide/lifecycle.md) and
[data access](https://github.com/znight-org/znight/blob/main/docs/guide/data-access.md).
**Examples:** every [example application](https://github.com/znight-org/znight/tree/main/examples)
uses it; [`rest-api`](https://github.com/znight-org/znight/tree/main/examples/rest-api) provides a
Drizzle database through `@Factory`/`@Provides`, [`monorepo`](https://github.com/znight-org/znight/tree/main/examples/monorepo)
shares providers through a library package.

## Quick start

```ts
// src/users/user.service.ts
import { Injectable, type OnStart } from '@znight/core'

@Injectable()
export class UserService implements OnStart {
  constructor(private readonly repository: UserRepository) {}

  async onStart() {
    await this.repository.warmUp()
  }

  findById(id: string) {
    return this.repository.findById(id)
  }
}
```

```ts
// src/main.ts
import { HttpPlugin } from '@znight/http'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ port: 3000 })],
})
await app.start() // SIGINT / SIGTERM trigger a graceful app.stop()
```

## Decorators

Decorators are **markers**: they do nothing at runtime (each returns the same shared no-op function)
and the compiler reads them from the AST. Arguments must be statically evaluable (literals, `const`
references...).

| Decorator                                          | Target                              | Purpose                                                    |
| -------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| `@Injectable({ scope?, name?, primary? })`         | class                               | Declares a provider (`singleton` by default)               |
| `@Factory()`                                       | class                               | A singleton whose `@Provides` methods produce providers    |
| `@Provides({ scope?, name?, primary?, dispose? })` | method of a `@Factory`              | Provides the method's return type (`Promise<T>` → async)   |
| `@Inject(name)`                                    | constructor / `@Provides` parameter | Injects the provider qualified with `name`                 |
| `@Optional()`                                      | constructor / `@Provides` parameter | Injects `undefined` when no provider exists                |
| `@Named(name)` / `@Primary()`                      | class / `@Provides` method          | Qualifier / preferred candidate                            |
| `@Intercept(Interceptor, options?)`                | method                              | Wraps calls with an interceptor provider (see [AOP](#aop)) |

```ts
@Factory()
export class DatabaseFactory {
  @Provides({ dispose: 'end' })
  async createPool(config: DatabaseConfig): Promise<Pool> {
    const pool = new Pool({ connectionString: config.url })
    await pool.query('select 1')
    return pool
  }
}
```

## Custom parameter decorators

`createParamDecorator<T, D>(resolvers)` defines a parameter decorator of your own (RFC 0010), usable
on HTTP routes, GraphQL fields and message handlers. Each key of `resolvers` is a transport
(`http`, `graphql`, `messaging`: the installed transport packages declare them in `ParamContexts`)
and its value computes the parameter: a function `(ctx, data) => T | PromiseLike<T>`, or the class
of a provider implementing `ParamResolver<C, T, D>` (constructor injection, any scope).

```ts
import { createParamDecorator } from '@znight/core'
import type { User } from './user.js'

/** The authenticated user, stored in the request state by the authentication guard. */
export const CurrentUser = createParamDecorator<User>({
  http: ctx => ctx.state.get('user') as User,
})

// @Get('/me') me(@CurrentUser() user: User) { ... }
```

- `T` (required) is the injected type; the compiler checks it against every decorated parameter.
- `D` is the type of the data argument (`@Claim('sub')`): none by default, required when it excludes
  `undefined`. The argument is a `value` argument: statically evaluable or an exported binding.
- The definition is an exported top-level `const`: the generated module imports it and calls
  `CurrentUser.resolvers.http(ctx, data)` (no lookup, no closure, no promise when the resolver
  returns a value). `resolvers` is frozen.
- Using the decorator on a handler of a transport it has no resolver for, on a constructor parameter,
  with a data argument that cannot be emitted or on a parameter whose type does not accept `T` is a
  ZNIGHT005 at build time.

## Application

Applications usually call `createApplication(options)`, exported by the generated module: it is
`Application.create({ ...options, metadata })` with the generated `metadata`, and its options
(`CreateApplicationOptions`, exported by this package) are the ones below without `metadata`.

`Application.create(options)` builds the container and runs the plugins:

1. supplies `providers`, runs each plugin's `register` (in order), applies `overrides`;
2. `container.init()`: validates the graph and instantiates singletons;
3. runs each plugin's `onBootstrap`.

If anything fails, everything created so far is disposed (plugins receive `onDispose`) and the error
is rethrown.

`providers` and `overrides` accept a `Map`, an iterable of `[key, value]` pairs or a record keyed by
token; keys may be tokens or classes. Override values that look like a provider definition
(`{ scope, deps, factory }`) are registered as definitions.

| Option      | Description                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `metadata`  | The generated `metadata` (`createApplication()` binds it).                                      |
| `plugins`   | Runtime features (`HttpPlugin`, `MessagingPlugin`, `ConfigPlugin`...).                          |
| `providers` | Values for externals or replacements of compiled providers (see below).                         |
| `overrides` | Same shape as `providers`, applied last with the highest precedence. Ideal for tests.           |
| `logger`    | Initial `CoreLogger` (console by default). Replace it later with `app.setLogger()`.             |
| `shutdown`  | `{ signals?: ShutdownSignal[] \| false, timeoutMs?: 10_000, hookTimeoutMs?: 5_000, process? }`. |
| `init`      | Forwarded to `container.init()`, e.g. `{ only: [UserController] }`.                             |
| `hot`       | Pass `import.meta.hot`: the application stops before the replaced module is loaded again.       |

**`app.start()`** runs providers' `onStart` (resolution order: dependencies first), plugins' `onStart`
(start listening), then providers' and plugins' `onReady`. Signal handlers are installed when the start
begins. If a step fails, what was started is stopped, everything is disposed and the error is rethrown.

**`app.stop()`** is idempotent and waits for an in-progress start, at most `hookTimeoutMs` (a start
hook that never settles cannot block the shutdown: past that budget, a `Waiting for start() timed out`
failure is recorded, the remaining start hooks are skipped and what completed its `onStart` is
stopped; a plugin whose `onStart` is still in flight is stopped and disposed when that hook settles,
not before). It runs three phases:

1. plugins' `onStop`, in reverse order (stop ingress, drain in-flight work);
2. for each provider in reverse resolution order: `onStop` (if it was started), then disposal;
3. plugins' `onDispose`, in reverse order (close connections, flush buffers).

Every step is attempted, each within `hookTimeoutMs` and all within `timeoutMs`. Failures are collected
into a `ZnightAggregateError` (`ZNIGHT021`, `error.errors`). Both budgets accept `Infinity` for "no
limit"; a budget above `2^31 - 1` ms (about 24.8 days, the range of timers) means no limit as well.

A start hook (`onStart` / `onReady` of a provider or plugin) may call `app.stop()`, awaited or not,
e.g. a job that ends its work in `onReady`. The shutdown then runs right away instead of waiting for the
start (which is waiting for that hook): what completed its `onStart` is stopped, the remaining start
hooks are skipped and `app.start()` resolves once the application is stopped (it rejects if the hook
throws afterwards).

With `hot: import.meta.hot`, the dispose callback returns the `stop()` promise, so the HMR runtime
(Vite's module runner, Bun) waits for the old application to release its ports and consumers before
it loads the new module. A failed stop is logged, not thrown at the HMR runtime.

On `SIGINT`/`SIGTERM` the application stops gracefully and logs `Application stopped` once, at `info`
(at `debug` after an explicit `app.stop()`). `process.exitCode` is set to `1` when this shutdown fails,
and a second signal forces `process.exit(130)`. Under `bun --watch` and `bun --hot`, which keep a
finished process alive, the process exits once the shutdown is complete. An explicit `app.stop()` never
touches the exit code nor ends the process.

`app.state` is one of `created`, `starting`, `ready`, `stopping`, `stopped` or `failed`.

## Lifecycle

Singletons are duck-typed: implement any of these methods, no registration needed.

```ts
@Injectable()
export class Scheduler implements OnStart, OnReady, OnStop {
  onStart() {} // after the container is ready, dependencies first
  onReady() {} // once every provider and plugin started
  onStop() {} // on shutdown, dependents first (only if onStart ran)
  async [Symbol.asyncDispose]() {} // always called on shutdown / rollback
}
```

Disposal calls the `dispose` method declared with `@Provides({ dispose })`, otherwise
`[Symbol.asyncDispose]()`, otherwise `[Symbol.dispose]()`. Release resources acquired in a constructor
or a factory there: unlike `onStop`, disposal also runs when the application was never started or
failed to start. Transient instances belong to their consumer and are never disposed by the
container. Values you register (`providers`, `registerValue`, `overrides`) are not disposed either.

## Container

The `Container` is created by the application (`app.container`); you can also use it directly, e.g.
in tests:

```ts
const container = Container.create(metadata)
container.registerValue('@znight/observability#Logger', fakeLogger)
await container.init()

container.get(UserService) // by class
container.get('src/users/user.service.ts#UserService') // by token
container.get('UserService') // by unique display name
container.get(UserRepository) // abstract class / alias
container.getOptional(Cache) // undefined when there is no provider
container.has(Cache)
container.tokenOf(UserService)
```

A class that is not a registered key (an abstract base behind an alias, a class supplied as an
external) falls back to its name, filtered by prototype chain. A candidate matches when its class (the
class of its definition, or the class it was compiled or registered with, kept when `override()`
replaces it with a fake) or its value is of that class or a subclass; a candidate whose class belongs
to another hierarchy is ignored. Candidates whose class is unknown (an unbound external, a `@Provides`
factory, a value that is not an instance of the class, e.g. an `implements` fake) are only considered
when no candidate matches. So `get(Logger)` finds the `ConsoleLogger` aliased as `Logger` even when
`@znight/observability#Logger` is also declared, and a user class named `Container` never resolves the
Znight `Container`.

Registrations are only allowed before `init()` (afterwards they throw `ZNIGHT016`). When several
registrations target the same token, the highest precedence wins:

`override()` > plugin `register()` / `registerValue()` > `Application.create({ providers })` > compiled providers

`registerValue()` on a compiled provider throws (`ZNIGHT004`, use `override()`), and registering the
same token twice at the same level throws as well.

`init()` validates the merged graph (compiled and runtime definitions) and reports every missing
dependency at once (`ZNIGHT001`, naming the plugin expected to provide it), cycles (`ZNIGHT002`) and
scope mismatches (`ZNIGHT003`). A singleton factory starts as soon as its dependencies are ready, so
independent async singletons (database pools, caches...) are created concurrently. If a factory fails,
the error is a `ZNIGHT015` `InstantiationError` carrying the token, the dependency path, the source
location and the original `cause`; already created instances are disposed in reverse creation order.

`init({ only: [UserController] })` instantiates only the dependency closure of the given providers;
other singletons are created synchronously on first use (async factories must be in the closure) and
only receive lifecycle hooks if they exist when the application starts. Like during `init()`, such a
singleton is created outside of any request scope, even when a request uses it first: the timers,
sockets and promises it creates never see that request's `currentScope()`.

## Scopes

| Scope       | Lifetime                                                                 |
| ----------- | ------------------------------------------------------------------------ |
| `singleton` | One instance for the application (default). Async factories are allowed. |
| `request`   | One instance per `runInScope()` call, disposed when the scope ends.      |
| `transient` | A new instance for every injection or `get()`.                           |

```ts
const user = await container.runInScope(
  async () => container.get(CurrentUser).load(),
  [['@znight/http#HttpContext', ctx]], // seed values (request-scoped externals)
)
```

Scopes are isolated with `AsyncLocalStorage` (concurrent requests never share instances). Resolving a
request-scoped provider outside of a scope throws `ZNIGHT013`. `container.currentScope()` exposes the
active scope (`get`, `set`, `has`). Plugins (HTTP, messaging) open the scopes for you.

`container.openScope(values?)` opens the same scope without a callback, for hot paths that stay
synchronous as long as their work is (the HTTP pipeline): `run(fn, ...args)` calls `fn` in the scope
and returns its result (its continuations stay in the scope), `close()` disposes the instances created
in it. `close()` returns `undefined` when there is nothing to dispose (no instance created in the scope
has a dispose method, `[Symbol.asyncDispose]` or `[Symbol.dispose]`), otherwise a promise that
rejects with `ZNIGHT021` when a disposal fails; it must be called once the work is over.

```ts
const scope = container.openScope([['@znight/http#HttpContext', ctx]])
const user = scope.run(() => container.get(CurrentUser).name)
await scope.close()
```

## Lazy dependencies

`Lazy<T>` injects a handle resolved at call time, in the current scope. It breaks cycles and lets a
singleton use a request-scoped value:

```ts
@Injectable()
export class AuditService {
  constructor(private readonly context: Lazy<HttpContext>) {}

  record(action: string) {
    const { user } = this.context.get() // resolved in the current request scope
  }
}
```

## Plugins

```ts
import { type Plugin, type PluginOptions, resolveOptions } from '@znight/core'

export const HeartbeatPlugin = {
  configure(options: PluginOptions<{ intervalMs: number }>): Plugin {
    let timer: NodeJS.Timeout | undefined
    let intervalMs = 1000
    return {
      name: 'heartbeat',
      register(ctx) {
        ctx.container.registerValue('@acme/heartbeat#Clock', systemClock)
      },
      onBootstrap(ctx) {
        // options may be a function of the container: HeartbeatPlugin.configure(c => ({ intervalMs: c.get(AppConfig).beat }))
        intervalMs = resolveOptions(options, ctx.container).intervalMs
        ctx.logger.info('heartbeat configured', { intervalMs })
      },
      onStart() {
        timer = setInterval(beat, intervalMs)
      },
      onStop() {
        clearInterval(timer)
      },
    }
  },
}
```

A plugin receives a `PluginContext` with `app`, `container`, `metadata`, `hooks`, a live `logger`
(follows `app.setLogger()`) and `getPlugin(name)`.

A plugin that resolves providers at boot which the metadata does not make entry points (classes
given in its options, like the global guards of `HttpPlugin`, or hosts it reads from its own
metadata section) lists them in an optional `initRoots(context)` method. The application never calls
it; tools that restrict the boot to a few providers do, so that those providers and their async
dependencies are created at boot (an async factory cannot run on demand): `TestApp` of
`@znight/testing`, or your own `init: { only }` list.

```ts
const AuditPlugin = {
  configure(options: { sinks: readonly (new (...args: never[]) => AuditSink)[] }): Plugin {
    return {
      name: 'audit',
      // called before the application exists: cheap, side-effect free, never throws
      initRoots: () => options.sinks,
      onBootstrap(ctx) {
        for (const sink of options.sinks) ctx.container.get(sink).open()
      },
    }
  },
}

const audit = AuditPlugin.configure({ sinks: [S3AuditSink] })
await Application.create({
  metadata,
  plugins: [audit],
  init: { only: [UserController, ...(audit.initRoots?.({ metadata }) ?? [])] },
})
```

`initRoots` receives `{ metadata }` (`PluginRootsContext`) and returns classes or tokens
(`ProviderKey[]`). Options given as a function of the container cannot be read before the boot:
return what is known (`[]`).

## Hooks

`app.hooks` is a typed event bus. The hooks of the first-party packages and their event types are
declared in core, so producers and observers (`@znight/observability`, your plugins) share them
without depending on each other:

| Hook                   | Event                      | Produced by                                                                  |
| ---------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| `http:request`         | `HttpRequestEvent`         | `@znight/http`, one request                                                  |
| `messaging:message`    | `MessageDeliveryEvent`     | `@znight/messaging`, one delivery                                            |
| `messaging:publish`    | `MessagePublishEvent`      | `@znight/messaging`, one `MessageBroker` publication                         |
| `schedule:run`         | `ScheduledRunEvent`        | `@znight/schedule`, one occurrence of a job (executed or not, see `outcome`) |
| `graphql:operation`    | `GraphQLOperationEvent`    | `@znight/graphql` (RFC 0005), one GraphQL operation                          |
| `websocket:message`    | `WebSocketMessageEvent`    | `@znight/websocket` (RFC 0003), one inbound message (`$ping` excluded)       |
| `websocket:connection` | `WebSocketConnectionEvent` | `@znight/websocket`, a connection opened or closed (emitted only)            |
| `events:publish`       | `EventPublishEvent`        | `@znight/events` (RFC 0011), one publication with at least one listener      |
| `events:listener`      | `EventListenerEvent`       | `@znight/events`, one listener invocation, inline or detached                |
| `cache:call`           | `CacheCallEvent`           | `@znight/cache` (RFC 0017), one operation on a cache (emitted only)          |
| `error:report`         | `ErrorReportEvent`         | every package above and core, one error turned into a failure (emitted only) |

`ScheduledRunEvent` carries `job`, `kind` (`cron` / `interval` / `timeout`), `host`, `method`,
`runId`, `trigger` (`schedule` / `start` / `manual` / `queued`), `scheduledAt` (epoch ms),
`context` (the `JobContext`), `startTime`, and, once settled, `outcome` (`completed` / `failed` /
`skipped` / `not-acquired`), `error` and `aborted` (`timeout` / `lock-lost` / `removed` /
`shutdown`). Runs handed to the job are wrapped with `hooks.run`, then emitted; occurrences that
never reach the wrappers (`context` is `undefined`) are only emitted. Listeners always see the final
`outcome`. Wrappers do not: it is `undefined` until the job settles (`completed` when `next()`
resolves, `failed` with `error` when the job threw), and stays `undefined` when the job did not
start: a wrapper vetoed the run (returned without calling `next()`), the run was dropped while the
wrappers waited (job removed or paused, scheduler stopping), or a wrapper threw first (`next()`
rejects). The producer settles it after `hooks.run` (`skipped`, or `failed` for a wrapper that
threw), so a wrapper that reports it reads `event.outcome ?? (nextRejected ? 'failed' : 'skipped')`.

`GraphQLOperationEvent` carries `operationType` (`query` / `mutation` / `subscription`, `undefined`
when the request was rejected before an operation was selected), `operationName`, `documentId`
(SHA-256 of the query text), `transport` (`http` / `sse` / `ws` / `direct`; `ws` is reserved for
`graphql-ws`), `driver` (the GraphQL driver that received the operation: `builtin` for the built-in
transport and direct calls, `yoga`...), `requestId`, `context` (the `GraphQLContext`), `startTime`,
and, once settled, `outcome` (`success` / `partial` / `error` /
`rejected`) and `errors` (`{ message, code, path? }`, as sent to the client). A subscription is one
operation from its start to its end.

`ErrorReportEvent` is the hook of error reporters (Sentry...): `error` (as thrown; a `ZnightError`
with the original `cause` for `lifecycle`), `source` (`http` / `messaging` / `schedule` / `graphql` /
`websocket` / `events` / `lifecycle`), `operation` (`GET /users/:id`, `orders order.created`,
`digest.daily`, `query Shelf`, `ChatGateway.send`, `UserCreated WelcomeMail.send`,
`Application.start()`...), `requestId`, flat `tags` (route, status, queue, job...) and `context`
(`HttpContext`, `InboundMessage`, `JobContext`, `GraphQLContext`, `WsMessageContext`, the published
event). Each package emits it once per error it turns into a failure (a 5xx, a dead-lettered
delivery, a failed run, an unexpected GraphQL or WebSocket error, a failed detached listener), where
it logs that error, and only when the hook has listeners; expected errors (4xx, validation, retried
attempts) are not reported. Core reports a failed `create()` (before the rollback) or `start()` and
each failed shutdown step (`tags.phase`: `bootstrap` / `start` / `stop`), before the plugins'
`onDispose`, so that a reporter plugin registered first flushes after the others stopped. The
sources, tags and rules are in the specification (§8.3), a Sentry recipe in the
[plugins guide](https://github.com/znight-org/znight/blob/main/docs/guide/plugins.md#report-errors-error-report).

Other packages declare their hooks by augmenting `ZnightHooks`:

```ts
declare module '@znight/core' {
  interface ZnightHooks {
    'acme:sync': AcmeSyncEvent
  }
}

hooks.on('http:request', event => metrics.count(event.route)) // observe; errors are logged, never thrown
// wrap; the first registered wrapper is the outermost
hooks.wrap('http:request', async (event, next) => {
  const started = performance.now()
  try {
    return await next()
  } finally {
    histogram.observe(performance.now() - started)
  }
})
await hooks.run('http:request', event, () => handle(event))
```

## AOP

Interceptors are providers implementing `MethodInterceptor`. They are installed by the container right
after the factory, as own properties of the instance (no Proxy): `#private` fields keep working and
`this.method()` calls are intercepted too. The top-most `@Intercept` is the outermost interceptor.

```ts
@Injectable()
export class TimingInterceptor implements MethodInterceptor<{ label?: string }> {
  async intercept(invocation: MethodInvocation, options: { label?: string }) {
    const started = performance.now()
    try {
      return await invocation.proceed() // or proceed(newArgs)
    } finally {
      console.log(options.label ?? invocation.methodName, performance.now() - started)
    }
  }
}

@Injectable()
export class UserService {
  @Intercept(TimingInterceptor, { label: 'users.find' })
  async findById(id: string) {}
}
```

For a synchronous method, an interceptor must return synchronously: in development
(`NODE_ENV !== 'production'`) returning a promise throws a `ZNIGHT005` error naming the interceptor.

## Errors

Every runtime error is a `ZnightError` with a `code` (`ZNIGHT001`...), `hints` and, when relevant, a
`cause`. `InstantiationError` (`ZNIGHT015`) adds `token`, `path` and `source`; `ZnightAggregateError`
(`ZNIGHT021`) adds `errors`. Cleanup failures that happened while handling an error are attached to it:
read them with `getSuppressedErrors(error)`. The catalogue is exported as `ErrorCode` /
`ERROR_DESCRIPTIONS` and documented in the [error reference](../../docs/reference/error-codes.md) and
the [architecture specification](../../docs/internals/architecture.md#48-validations).

The catalogue is shared by the compiler and every first-party package. `ZNIGHT001`–`ZNIGHT029`
belong to the core, the compiler and the features of the first release (`ZNIGHT023`, a missing
route decision, is reported by `@znight/http`). From `ZNIGHT030`, each package owns a block of ten:
`ZNIGHT030`–`039` `@znight/openapi`, `ZNIGHT040`–`049` `@znight/schedule`, `ZNIGHT050`–`059`
`@znight/websocket` (RFC 0003), `ZNIGHT060`–`069` `@znight/graphql` (RFC 0005, RFC 0007),
`ZNIGHT070`–`079` `@znight/events` (RFC 0011), `ZNIGHT080`–`089` `@znight/cloudflare` (RFC 0016),
`ZNIGHT090`–`099` `@znight/cache` (RFC 0017).
Inside a block, codes are allocated in order; third-party packages get no `ZNIGHT` code.
