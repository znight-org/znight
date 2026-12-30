---
description: Write Znight plugins - lifecycle hooks, supplying runtime values to the container, options computed from the container, HTTP routes served by a plugin, and the typed hooks bus, with a Sentry error reporting recipe.
---

# Plugins & hooks

Every runtime feature of Znight is a **plugin**: the HTTP server, the message consumers, the
configuration. Write your own when you need to:

- run something along with the application, such as a gRPC server ([anatomy](#anatomy-of-a-plugin));
- supply a value that only exists at runtime ([values](#supplying-values-to-the-container));
- observe every request, message or job, or report errors ([hooks](#hooks)).

A plugin is not a module. To share services, write [providers](./dependency-injection).

```ts
const app = await createApplication({
  plugins: [ConfigPlugin.configure(), HttpPlugin.configure({ port: 3000 }), HeartbeatPlugin.configure()],
})
```

## Anatomy of a plugin

A plugin is an object with a unique `name` and optional hooks. By convention, `XxxPlugin.configure(options)`
returns it:

```ts
import type { Plugin } from '@znight/core'

export const HeartbeatPlugin = {
  configure(options: { tickMs?: number } = {}): Plugin {
    let timer: NodeJS.Timeout | undefined
    return {
      name: 'heartbeat',
      onStart(ctx) {
        timer = setInterval(() => ctx.logger.debug('tick'), options.tickMs ?? 1_000)
      },
      onStop() {
        clearInterval(timer)
      },
    }
  },
}
```

| Hook          | When                                        | Typical work                          |
| ------------- | ------------------------------------------- | ------------------------------------- |
| `register`    | Before the singletons are created           | Supply values to the container        |
| `onBootstrap` | Once the singletons exist                   | Read the options, register the routes |
| `onStart`     | `app.start()`, after the providers          | Listen, subscribe                     |
| `onReady`     | Everything has started                      | Announce readiness                    |
| `onStop`      | `app.stop()`, first                         | Refuse new work, finish the rest      |
| `onDispose`   | `app.stop()`, last, and after a failed boot | Close connections, flush buffers      |

- Every hook may be async.
- Hooks run in the order of the plugins. `onStop` and `onDispose` run in **reverse** order.
- `onDispose` always runs after `register`, even when the boot fails. Release there what `register` opened.

[Lifecycle](./lifecycle) has the full sequence.

## The plugin context

Every hook receives a `PluginContext`:

| Property          | Description                                                                    |
| ----------------- | ------------------------------------------------------------------------------ |
| `app`             | The `Application`                                                              |
| `container`       | The `Container`. Register values in `register` only                            |
| `metadata`        | The generated metadata, with the data of each feature (`http`, `messaging`...) |
| `hooks`           | The application [hooks](#hooks)                                                |
| `logger`          | The application logger                                                         |
| `getPlugin(name)` | Another plugin of the application                                              |

## Supplying values to the container

Some values only exist at runtime: a logger, a broker connection, the current request. Znight calls them
**externals**. A plugin supplies them in `register`:

```ts
import { type Plugin, token } from '@znight/core'

export interface Clock {
  now(): Date
}

/** The token of the Clock interface: '<file>#<name>' for application code. */
export const ClockToken = token<Clock>('src/clock/clock.ts#Clock')

export const ClockPlugin = {
  configure(): Plugin {
    return {
      name: 'clock',
      register(ctx) {
        ctx.container.registerValue(ClockToken, { now: () => new Date() })
      },
    }
  },
}
```

Then tell the compiler that `Clock` arrives at runtime. Otherwise it reports a missing provider:

::: code-group

```ts [znight.config.ts]
import type { ZnightOptions } from '@znight/compiler'

export default { externals: ['src/clock/clock.ts#Clock'] } satisfies ZnightOptions
```

:::

Providers now inject `Clock` like any other dependency. If you forget the plugin, the boot fails with a
[`ZNIGHT001`](/reference/error-codes#znight001) that says so.

A **published package** declares these types in its `package.json` instead. The compiler reads it by itself:

::: code-group

```json [package.json]
{
  "name": "@acme/clock",
  "znight": {
    "apiVersion": 1,
    "provides": [{ "export": "Clock", "plugin": "ClockPlugin", "scope": "singleton" }]
  }
}
```

:::

The token is then `@acme/clock#Clock`. The [specification](/contributing/architecture) describes every field
of the manifest.

### Definitions with dependencies

To build the value from other providers, register a definition instead of a value:

```ts
import { CoreTokens } from '@znight/core'

register(ctx) {
  ctx.container.register(MailerToken, {
    scope: 'singleton',
    deps: [CoreTokens.Logger, 'src/mail/smtp.config.ts#SmtpConfig'], // compiled or runtime tokens
    factory: ([logger, config]) => new SmtpMailer(config, logger),
  })
}
```

Each entry of `deps` is a token, `{ token, optional: true }`, `{ multi: [...] }` or `{ lazy: token }`.

### Request-scoped values

A value can also belong to a request, such as the current tenant. Declare it in `register`, then set it when
the scope opens, here from a [hook](#wrap-wrap):

```ts
register(ctx) {
  ctx.container.registerExternal({ token: TenantToken, scope: 'request', providedBy: 'TenantPlugin' })
},
onBootstrap(ctx) {
  ctx.hooks.wrap('http:request', async (event, next) => {
    ctx.container.currentScope()?.set(TenantToken, resolveTenant(event.headers['x-tenant-id']))
    return next()
  })
},
```

The compiler must know the type too: in `externals`, or in the manifest with `"scope": "request"`.

### Precedence

When a token is registered several times, the first of these wins:

1. `overrides`;
2. the `register()` of a plugin;
3. `createApplication({ providers })`;
4. compiled providers.

A plugin cannot replace a compiled provider: that is [`ZNIGHT004`](/reference/error-codes#znight004), and so
are two plugins that register the same token. Use `overrides` or `container.override()` to replace one.
Registering after the container is initialised is [`ZNIGHT016`](/reference/error-codes#znight016).

## Options computed from the container

Options often come from the configuration, which only exists once the container is ready. Accept
`PluginOptions<O>`: either the options, or a function that receives the container. Resolve it in
`onBootstrap`:

```ts
import { type Plugin, type PluginOptions, resolveOptions } from '@znight/core'

export const HeartbeatPlugin = {
  configure(options: PluginOptions<{ tickMs: number }>): Plugin {
    let tickMs = 1_000
    return {
      name: 'heartbeat',
      onBootstrap(ctx) {
        tickMs = resolveOptions(options, ctx.container).tickMs
      },
      // ...
    }
  },
}

// usage
HeartbeatPlugin.configure(container => ({ tickMs: container.get(HeartbeatConfig).tickMs }))
```

The function can `get()` any provider. It replaces the `forRootAsync({ useFactory, inject })` of NestJS.

::: details Options that name provider classes: `initRoots()`
Some options name classes that the plugin resolves in `onBootstrap`, like the global `guards` of
`HttpPlugin`. Return those classes from an optional `initRoots({ metadata })` method.
[`TestApp`](/guide/testing) then creates them, even in a test that boots only part of the application.

Return `[]` when the options are a function of the container. The method must not throw: report invalid
options in `onBootstrap`.
:::

## Serving HTTP routes

A plugin can expose an endpoint, such as a status page, without a server of its own. Implement
`PluginHttpRoutes`, and `HttpPlugin` serves the routes along with your controllers:

```ts
import type { Plugin } from '@znight/core'
import type { PluginHttpRoutes, PluginRoute } from '@znight/http'

import { Public } from './auth/access.js'

export class StatusPlugin implements Plugin, PluginHttpRoutes {
  readonly name = 'status'

  httpRoutes(): readonly PluginRoute[] {
    return [{ method: 'GET', path: '/status', name: 'status', handler: () => ({ up: true }), meta: [Public.meta()] }]
  }
}
```

Global guards, hooks and exception mappers apply. Paths are relative to the HTTP `prefix`, and `meta` carries
the [access decision](./security#route-decisions) of the route. See
[plugin routes](/packages/http#plugin-routes).

## Hooks

Hooks let a plugin observe or wrap what other plugins do, without depending on them. Reach them with
`ctx.hooks` in a plugin, or `app.hooks`:

| Hook                   | Event                      | Emitted by                                                |
| ---------------------- | -------------------------- | --------------------------------------------------------- |
| `http:request`         | `HttpRequestEvent`         | `@znight/http`                                            |
| `messaging:message`    | `MessageDeliveryEvent`     | `@znight/messaging`                                       |
| `messaging:publish`    | `MessagePublishEvent`      | `@znight/messaging`                                       |
| `schedule:run`         | `ScheduledRunEvent`        | `@znight/schedule`                                        |
| `graphql:operation`    | `GraphQLOperationEvent`    | [`@znight/graphql`](/packages/graphql)                    |
| `websocket:message`    | `WebSocketMessageEvent`    | [`@znight/websocket`](/packages/websocket)                |
| `websocket:connection` | `WebSocketConnectionEvent` | [`@znight/websocket`](/packages/websocket) (emitted only) |
| `events:publish`       | `EventPublishEvent`        | [`@znight/events`](/packages/events)                      |
| `events:listener`      | `EventListenerEvent`       | [`@znight/events`](/packages/events)                      |
| `cache:call`           | `CacheCallEvent`           | [`@znight/cache`](/packages/cache) (emitted only)         |
| `error:report`         | `ErrorReportEvent`         | every package above, and core (emitted only)              |

### Observe: `on`

```ts
const off = hooks.on('http:request', event => {
  if (event.status !== undefined && event.status >= 500) alerts.notify(event.route, event.error)
})
off() // unsubscribe
```

Listeners are synchronous. When one fails, the error is logged and the request goes on.

### Wrap: `wrap`

A wrapper runs **around** the operation, and must call `next()`. The first one registered is the outermost:

```ts
hooks.wrap('http:request', async (event, next) => {
  const started = performance.now()
  try {
    return await next()
  } finally {
    histogram.observe({ route: event.route ?? 'unmatched', status: event.status }, performance.now() - started)
  }
})
```

`@znight/observability` works this way: it logs, measures and traces every request from a wrapper.

### Events

The types of the most used events:

```ts
interface HttpRequestEvent {
  readonly method: string
  readonly path: string // without query string
  readonly route: string | undefined // matched pattern, e.g. '/users/:id'
  readonly requestId: string
  readonly headers: Readonly<Record<string, string | undefined>> // lower-cased
  readonly context: unknown // HttpContext
  readonly startTime: number // performance.now()
  status?: number // set before run() resolves
  error?: unknown
  readonly responseHeaders: Record<string, string> // e.g. trace context
}

interface MessageDeliveryEvent {
  readonly queue: string
  readonly type: string | undefined
  readonly messageId: string
  readonly attempt: number // 1-based
  readonly headers: Readonly<Record<string, string>>
  readonly consumer: string
  readonly handler: string | undefined
  readonly message: unknown // InboundMessage
  readonly startTime: number
  outcome?: 'ack' | 'retry' | 'dead-letter'
  error?: unknown
}

interface ScheduledRunEvent {
  readonly job: string // 'digest.daily'
  readonly kind: 'cron' | 'interval' | 'timeout'
  readonly host: string | undefined // host class; undefined for dynamic jobs
  readonly method: string | undefined
  readonly runId: string
  readonly trigger: 'schedule' | 'start' | 'manual' | 'queued'
  readonly scheduledAt: number // epoch ms of the occurrence
  readonly context: unknown // JobContext; undefined when the run did not execute
  readonly startTime: number
  outcome?: 'completed' | 'failed' | 'skipped' | 'not-acquired'
  error?: unknown
  aborted?: 'timeout' | 'lock-lost' | 'removed' | 'shutdown'
}

interface GraphQLOperationEvent {
  readonly operationType: 'query' | 'mutation' | 'subscription' | undefined // undefined: rejected before
  readonly operationName: string | undefined // undefined: anonymous
  readonly documentId: string | undefined // SHA-256 (hex) of the query text
  readonly transport: 'http' | 'sse' | 'ws' | 'direct' // 'ws': reserved for graphql-ws
  readonly driver: string // the GraphQL driver: 'builtin' (built-in transport, direct calls), 'yoga', 'apollo'...
  readonly requestId: string
  readonly context: unknown // GraphQLContext
  readonly startTime: number
  outcome?: 'success' | 'partial' | 'error' | 'rejected' // set before run() resolves
  errors?: readonly {
    readonly message: string
    readonly code: string | undefined
    readonly path?: readonly (string | number)[]
  }[]
}
```

**`schedule:run`** is emitted for every occurrence, including those that did not run: `skipped` because the
previous run was not over, `not-acquired` because another instance holds the lock. A wrapper that does not
call `next()` cancels the run, for a feature flag or a maintenance window.

**`graphql:operation`** is emitted once per operation, and once for the whole life of a subscription.

### Report errors: `error:report`

An error reporter such as Sentry, Bugsnag or Rollbar needs only this hook. Every package emits it when an
error makes something fail, with the context of the failure:

```ts
interface ErrorReportEvent {
  readonly error: unknown // what was thrown, as is
  readonly source: 'http' | 'messaging' | 'schedule' | 'graphql' | 'websocket' | 'events' | 'cache' | 'lifecycle'
  readonly operation: string // 'GET /users/:id', 'orders order.created', 'digest.daily', 'query Shelf'...
  readonly requestId: string | undefined // HTTP, GraphQL and WebSocket
  readonly tags: Readonly<Record<string, string | number | boolean>> // route, status, queue, job...
  readonly context: unknown // HttpContext, InboundMessage, JobContext, GraphQLContext, WsMessageContext...
}
```

| `source`    | Reported                                                                   |
| ----------- | -------------------------------------------------------------------------- |
| `http`      | An error answered with a 5xx, a response stream that failed                |
| `messaging` | A message dead-lettered or rejected (`tags.reason`)                        |
| `schedule`  | A failed run: the job, a wrapper or the lock store threw                   |
| `graphql`   | An unexpected resolver error, the `cause` of a `GraphQLException`          |
| `websocket` | An unexpected failure of a handler, `@OnConnect` or `@OnDisconnect`        |
| `events`    | An error of a detached listener or of `emit()`                             |
| `cache`     | An eviction that the store lost: the old value may stay until it expires   |
| `lifecycle` | A failed `create()` or `start()`, each failed shutdown step (`tags.phase`) |

Each error is reported once. These are **not** reported:

- client errors: 4xx, validation, rejected GraphQL operations;
- an attempt that will be retried;
- a failure that your code handled: an exception mapper that answers with its own `HttpResponse`, an
  `@OnError` that returns `'ack'`;
- the error of an inline event listener: it rejects `publish()`, so its caller decides.

The hook does not log. `@znight/observability` logs these errors on its own. The specification lists the
[tags of each source](/contributing/architecture#error-reporting-error-report).

#### Recipe: Sentry

Sentry must be initialised before the application, from a preload:
`node --import ./instrument.mjs dist/main.js`. Then report from a plugin. List it first, so that it stops last
and sends what the other plugins reported:

```ts
// src/sentry.plugin.ts
import type { Plugin } from '@znight/core'

import * as Sentry from '@sentry/node'
import { createApplication } from './.znight/container.generated.js'

export const SentryPlugin: Plugin = {
  name: 'sentry',
  register({ hooks }) {
    hooks.on('error:report', report => {
      // a malformed message is a contract problem, not a crash: keep it out of Sentry
      if (report.source === 'messaging' && report.tags['reason'] === 'validation') return
      Sentry.withScope(scope => {
        scope.setTransactionName(report.operation)
        scope.setTag('znight.source', report.source)
        scope.setTags(report.tags)
        if (report.requestId !== undefined) scope.setTag('request_id', report.requestId)
        Sentry.captureException(report.error)
      })
    })
  },
  async onDispose() {
    await Sentry.flush(2_000)
  },
}

// src/main.ts
const app = await createApplication({
  plugins: [SentryPlugin, ObservabilityPlugin.configure(), HttpPlugin.configure({ port: 3000 })],
})
```

The listener runs in the context of the failure, so Sentry links the error to the current trace. Uncaught
exceptions and unhandled rejections happen outside the application: Sentry captures them itself.

### Declaring your own hooks

Add the types to `ZnightHooks`, then `emit` or `run` your hook:

```ts
declare module '@znight/core' {
  interface ZnightHooks {
    'heartbeat:tick': { readonly at: number }
  }
}

hooks.emit('heartbeat:tick', { at: Date.now() })
const result = await hooks.run('heartbeat:tick', { at: Date.now() }, () => beat())
```

`run(name, event, fn)` calls `fn` through the wrappers and resolves with its result. When an event is
costly to build, check `hooks.hasListeners(name)` or `hooks.hasWrappers(name)` first.

## A complete example

This plugin serves a health endpoint on its own port. It reads the port from the container, and stops
gracefully:

```ts
import { createServer, type Server } from 'node:http'
import { type Plugin, type PluginOptions, resolveOptions } from '@znight/core'

export const HealthPlugin = {
  configure(options: PluginOptions<{ port: number }>): Plugin {
    let server: Server | undefined
    let port = 0
    let ready = false
    return {
      name: 'health',
      onBootstrap(ctx) {
        port = resolveOptions(options, ctx.container).port
      },
      onStart(ctx) {
        server = createServer((_req, res) => {
          res.writeHead(ready ? 200 : 503).end(ready ? 'ok' : 'starting')
        })
        server.listen(port)
        ctx.logger.info('health endpoint listening', { port })
      },
      onReady() {
        ready = true
      },
      onStop() {
        ready = false // fail readiness first, so the load balancer drains us
      },
      async onDispose() {
        await new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve()))
      },
    }
  },
}
```
