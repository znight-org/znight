---
description: "@znight/core - the runtime of Znight: container, application lifecycle, plugins, hooks, request scopes, method interceptors, marker decorators and errors."
---

# @znight/core <Badge type="tip" text="since 0.1.0" />

The runtime of Znight: the container, the application lifecycle, the plugins and the decorators. It
executes what the compiler generated, without reflection or type lookups. Resolving a singleton is one
`Map` lookup.

```sh
npm install @znight/core
```

It runs on Node.js 24+ and Bun 1.3+, ESM only. Decorators need `"experimentalDecorators": true`.

::: tip Guide
This page is the reference. The guides explain the concepts:
[Automatic wiring](/guide/automatic-wiring), [Dependency injection](/guide/dependency-injection),
[Scopes](/guide/scopes), [Lifecycle](/guide/lifecycle), [Plugins & hooks](/guide/plugins) and
[Method interceptors](/guide/aop).
:::

## At a glance

```ts
import { Injectable, type OnStart } from '@znight/core'
import { createApplication } from './.znight/container.generated.js'

@Injectable()
export class Warmup implements OnStart {
  constructor(private readonly cache: Cache) {}

  async onStart() {
    await this.cache.prime()
  }
}

const app = await createApplication({ plugins: [] })
await app.start()
```

## Decorators

They are compile-time markers: at runtime, each one returns a shared no-op function.

| Decorator                                          | Target                              | Purpose                                                  |
| -------------------------------------------------- | ----------------------------------- | -------------------------------------------------------- |
| `@Injectable({ scope?, name?, primary? })`         | class                               | Declares a provider (`singleton` by default)             |
| `@Factory()`                                       | class                               | A singleton whose `@Provides` methods produce providers  |
| `@Provides({ scope?, name?, primary?, dispose? })` | method of a `@Factory`              | Provides the method's return type (`Promise<T>` → async) |
| `@Inject(name)`                                    | constructor / `@Provides` parameter | Injects the provider qualified with `name`               |
| `@Optional()`                                      | constructor / `@Provides` parameter | Injects `undefined` when no provider exists              |
| `@Named(name)`                                     | class / `@Provides` method          | Qualifier                                                |
| `@Primary()`                                       | class / `@Provides` method          | Preferred candidate                                      |
| `@Intercept(Interceptor, options?)`                | method                              | Wraps calls with an interceptor provider                 |

Type helpers: `Lazy<T>`, `OnStart`, `OnReady`, `OnStop`, `MethodInterceptor<O>`, `MethodInvocation`.

## Custom parameter decorators

`createParamDecorator<T, D>(resolvers)` defines a decorator such as `@CurrentUser()`:

```ts
import { createParamDecorator } from '@znight/core'
import type { User } from './user.js'

export const CurrentUser = createParamDecorator<User>({
  http: ctx => ctx.state.get('user') as User,
})
```

- It takes one resolver per transport: `http`, `graphql`, `messaging`.
- A resolver is a function `(ctx, data) => T`, async or not, or a provider class implementing
  `ParamResolver<C, T, D>`.
- The compiler checks every use: the target, the transport, the data argument, and `T` against the
  type of the parameter. The generated code then calls the resolver directly.

Types: `ParamDecorator`, `ParamResolver`, `ParamResolvers`, and `ParamContexts`, which each transport
package augments. How to write one: [Custom parameters](/guide/custom-parameters).

## `Application`

```ts
const app = await Application.create(options)
await app.start()
await app.stop()
```

Applications usually call `createApplication(options)`, exported by the generated module. It is
`Application.create()` with the `metadata` already bound, and takes the other options below
(`CreateApplicationOptions`).

| Option      | Type                                | Description                                                                                                                  |
| ----------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `metadata`  | `ZnightMetadata`                    | The generated `metadata` (required; `createApplication()` binds it).                                                         |
| `plugins`   | `Plugin[]`                          | Runtime features, in order.                                                                                                  |
| `providers` | `Map` / `[key, value][]` / `Record` | Values for externals or replacements of compiled providers. Keys: classes or tokens.                                         |
| `overrides` | same as `providers`                 | Applied last, highest precedence (tests). Definitions (`{ scope, deps, factory }`) accepted.                                 |
| `logger`    | `CoreLogger`                        | Initial logger (console, level `info`). Replace later with `app.setLogger()`.                                                |
| `shutdown`  | `ShutdownOptions`                   | `{ signals?: ShutdownSignal[] \| false, timeoutMs?: 10_000, hookTimeoutMs?: 5_000, process? }`; `Infinity` disables a budget |
| `init`      | `InitOptions`                       | Forwarded to `container.init()`, e.g. `{ only: [UserController] }`.                                                          |
| `hot`       | `import.meta.hot`                   | Stops the application when the module is replaced; the HMR runtime waits for the stop.                                       |

| Member                                      | Description                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `start()`                                   | Providers' `onStart` → plugins' `onStart` → `onReady` hooks; installs signal handlers                        |
| `stop()`                                    | Idempotent graceful shutdown in three phases (see [Lifecycle](/guide/lifecycle)); callable from a start hook |
| `get(key)`                                  | Shortcut for `app.container.get(key)`                                                                        |
| `state`                                     | `'created' \| 'starting' \| 'ready' \| 'stopping' \| 'stopped' \| 'failed'`                                  |
| `container`, `hooks`, `metadata`, `plugins` | The application's parts                                                                                      |
| `logger`, `setLogger()`                     | The live application logger and its replacement                                                              |
| `getPlugin(name)`                           | A plugin by name                                                                                             |

## `Container`

Created by the application (`app.container`), or directly with `Container.create(metadata)`.

| Method                             | Description                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------ |
| `Container.create(metadata)`       | Checks the metadata format version ([`ZNIGHT018`](/reference/error-codes#znight018)) |
| `register(token, definition)`      | Runtime provider definition (plugin precedence)                                      |
| `registerValue(token, value)`      | Value for a token, typically an external (plugin precedence)                         |
| `registerExternal(definition)`     | Declares a runtime-provided token (`{ token, scope?, providedBy?, optional? }`)      |
| `provide(key, value)`              | Value with application precedence (`Application.create({ providers })`)              |
| `override(key, valueOrDefinition)` | Replacement with the highest precedence                                              |
| `init({ only? })`                  | Seals, validates and creates singletons (concurrently when independent)              |
| `get(key)` / `getOptional(key)`    | Resolve by class, token, alias or unique display name (below)                        |
| `has(key)` / `tokenOf(key)`        | Lookups                                                                              |
| `runInScope(fn, values?)`          | Runs `fn` in a new request scope seeded with `[key, value]` pairs                    |
| `openScope(values?)`               | The same scope without a callback: `run(fn, ...args)` in it, then `close()` it       |
| `currentScope()`                   | The active `ScopeContext` (`get`, `set`, `has`) or `undefined`                       |
| `instances()`                      | Created singletons in resolution order                                               |
| `dispose()`                        | Disposes singletons in reverse creation order                                        |

Precedence: `override()` > plugin `register()`/`registerValue()` > `provide()` > compiled. Any
registration after `init()` throws [`ZNIGHT016`](/reference/error-codes#znight016).

Built-in tokens (`CoreTokens`): `Container`, `Application`, `Hooks` and `Logger` (`CoreLogger`) are
injectable by any provider.

::: details How a class that is not a registered key is resolved
`get()` accepts classes the metadata does not list: an abstract base behind an alias, a class supplied
by a plugin. They are looked up by name:

- Only candidates of the same class hierarchy match. A class of yours named `Container` never resolves
  the Znight `Container`.
- Candidates whose class is unknown count only when nothing in the hierarchy matches. Those are
  external values, and `implements` fakes given to `override()`.
  :::

With `init({ only })`, the other singletons are created on first use. They are created outside of any
request scope, even when a request is the first to use them.

## Tokens

```ts
import { token, type TypedToken } from '@znight/core'

export const ClockToken: TypedToken<Clock> = token<Clock>('@acme/time#Clock')
container.registerValue(ClockToken, systemClock) // checked against Clock
const clock = container.get(ClockToken) // Clock
```

Helpers: `displayName(token)` (`'UserService'`), `describeToken(token)`, `formatPath(tokens)`
(`'A -> B -> C'`).

## Plugins

A `Plugin` is an object with a unique `name` and optional hooks, each receiving a `PluginContext`
(`app`, `container`, `metadata`, `hooks`, `logger`, `getPlugin(name)`):

| Member                    | When                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `register(ctx)`           | Before `container.init()`: supply externals (`registerValue`, `register`)                |
| `onBootstrap(ctx)`        | After `container.init()`: read the metadata, resolve options, register routes, consumers |
| `onStart`, `onReady`      | `app.start()`: start ingress, then announce readiness                                    |
| `onStop`, `onDispose`     | `app.stop()`, in reverse plugin order: drain, then release connections                   |
| `initRoots({ metadata })` | Not a lifecycle hook: the providers the plugin needs at boot (see below)                 |

`PluginOptions<O>` and `resolveOptions(options, container)` implement the
`XxxPlugin.configure(container => options)` convention: options, or a function of the container. How to
write a plugin: [Plugins & hooks](/guide/plugins).

::: details `initRoots(context)`, for partial boots
Tools such as [`TestApp`](/packages/testing) create only part of the application, with
`init: { only }`. They call `initRoots()` to learn which other providers the plugin resolves at boot,
and create those too. The application itself never calls it.

Return the classes or tokens that the metadata does not make entry points: the classes of the plugin's
options (the global `guards` of `HttpPlugin`), or providers derived from its section of
`context.metadata`.

It runs before the application exists, possibly several times. Keep it cheap, free of side effects and
non-throwing, and return `[]` when the options are a function of the container.
:::

## Hooks

`Hooks` is a typed event bus: `on(name, listener)`, `emit(name, event)`, `wrap(name, wrapper)`,
`run(name, event, fn)`, `hasListeners(name)`, `hasWrappers(name)`. The events of the feature
packages are defined in core so producers and observers share one type:

| Hook                   | Event                      | Produced by                                                            |
| ---------------------- | -------------------------- | ---------------------------------------------------------------------- |
| `http:request`         | `HttpRequestEvent`         | `@znight/http` (one request)                                           |
| `messaging:message`    | `MessageDeliveryEvent`     | `@znight/messaging` (one delivery)                                     |
| `messaging:publish`    | `MessagePublishEvent`      | `@znight/messaging` (one publish)                                      |
| `schedule:run`         | `ScheduledRunEvent`        | `@znight/schedule` (one occurrence of a job: trigger, outcome, error)  |
| `graphql:operation`    | `GraphQLOperationEvent`    | `@znight/graphql` (one GraphQL operation: type, name, outcome, errors) |
| `websocket:message`    | `WebSocketMessageEvent`    | `@znight/websocket` (one inbound message; `$ping` frames excluded)     |
| `websocket:connection` | `WebSocketConnectionEvent` | `@znight/websocket` (a connection opened or closed; emitted only)      |
| `events:publish`       | `EventPublishEvent`        | `@znight/events` (one publication that matched at least one listener)  |
| `events:listener`      | `EventListenerEvent`       | `@znight/events` (one listener invocation, inline or detached)         |
| `cache:call`           | `CacheCallEvent`           | `@znight/cache` (one operation on a cache; emitted only)               |
| `error:report`         | `ErrorReportEvent`         | every package above and core (one error turned into a failure)         |

**`error:report`** lets one listener send every failure to Sentry or the like: 5xx answers,
dead-lettered deliveries, failed runs, unexpected GraphQL and WebSocket errors, failed detached
listeners, lost cache evictions, a failed boot or shutdown step. The event carries `error`, `source`, `operation`,
`requestId`, `tags` and `context`. `source` is `http`, `messaging`, `schedule`, `graphql`,
`websocket`, `events`, `cache` or `lifecycle`. See
[Report errors](/guide/plugins#report-errors-error-report).

Augment `ZnightHooks` to declare your own hooks. See [Plugins & hooks](/guide/plugins#hooks).

## Error code ranges

| Codes                     | Package                                                |
| ------------------------- | ------------------------------------------------------ |
| `ZNIGHT001` – `ZNIGHT029` | core, compiler, http, messaging, config, observability |
| `ZNIGHT030` – `ZNIGHT039` | [`@znight/openapi`](/packages/openapi)                 |
| `ZNIGHT040` – `ZNIGHT049` | [`@znight/schedule`](/packages/schedule)               |
| `ZNIGHT050` – `ZNIGHT059` | [`@znight/websocket`](/packages/websocket)             |
| `ZNIGHT060` – `ZNIGHT069` | [`@znight/graphql`](/packages/graphql)                 |
| `ZNIGHT070` – `ZNIGHT079` | [`@znight/events`](/packages/events)                   |
| `ZNIGHT080` – `ZNIGHT089` | [`@znight/cloudflare`](/packages/cloudflare)           |
| `ZNIGHT090` – `ZNIGHT099` | [`@znight/cache`](/packages/cache)                     |

Third-party packages get no `ZNIGHT` code. Every code is in the
[error reference](/reference/error-codes).

## AOP

`MethodInterceptor<O>` and `MethodInvocation` define an interceptor. The container installs the chains
with `interceptMethod(target, method, chain, options?)` and
`applyInterceptors(target, interceptions, deps)`, which are handy in tests too. See [AOP](/guide/aop).

## Logging

`CoreLogger` is the minimal logger that the core and the plugins use: `debug`, `info`, `warn` and
`error`, each taking `(message, context?)`. Implementations: `createConsoleLogger({ level?, prefix?,
console? })`, `silentLogger` and `DelegatingLogger`. `@znight/observability` installs a structured pino
logger through `app.setLogger()`.

## Errors

Every runtime error is a `ZnightError` with a `code`, `hints` and, when relevant, a `cause`.

| Export                            | Description                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| `ZnightError`                     | Base class: `code`, `hints`                                                         |
| `InstantiationError`              | [`ZNIGHT015`](/reference/error-codes#znight015): `token`, `path`, `source`, `cause` |
| `ZnightAggregateError`            | Several failures (`errors`), e.g. [`ZNIGHT021`](/reference/error-codes#znight021)   |
| `getSuppressedErrors(error)`      | Cleanup errors attached to an error                                                 |
| `ErrorCode`, `ERROR_DESCRIPTIONS` | The catalogue shared with the compiler ([reference](/reference/error-codes))        |

## Metadata types

`ZnightMetadata`, `ProviderDefinition`, `DependencyRef`, `ExternalDefinition`,
`ZnightExtensionsMetadata` and `METADATA_VERSION` describe the contract between the compiler and the
runtime. Custom plugins read them, and tests can build them by hand. The normative description is in
[architecture §3](/contributing/architecture).

## Source

[`packages/core`](../../packages/core) on GitHub, with its
[README](../../packages/core/README.md).
