---
description: How a Znight application boots, starts and shuts down gracefully, the OnStart/OnReady/OnStop hooks, disposal, timeouts and signals.
---

# Lifecycle

An application goes through three calls:

```ts
const app = await createApplication({ plugins }) // create every singleton
await app.start() // accept traffic
// ...
await app.stop() // graceful shutdown, also triggered by SIGINT and SIGTERM
```

Your providers take part by implementing [hooks](#provider-hooks), such as `onStart()`, and by
[disposing](#disposal) what they opened. Most applications need nothing more: the rest of this page is the
detail of each step.

Each call runs the plugin and provider hooks in a fixed order:

![Lifecycle hooks in order. Application.create(): plugins' register(), container.init() creates the singletons, plugins' onBootstrap(). app.start(): providers' onStart(), plugins' onStart(), providers' onReady(), plugins' onReady(). app.stop(), in reverse order: plugins' onStop(), providers' onStop() and disposal, plugins' onDispose()](/diagrams/lifecycle-sequence.svg)

## Provider hooks

Implement a method on a singleton and it is called: there is nothing to register. The interfaces are
optional, they only help the type checker.

```ts
import { Injectable, type OnReady, type OnStart, type OnStop } from '@znight/core'

@Injectable()
export class Scheduler implements OnStart, OnReady, OnStop {
  #timer: NodeJS.Timeout | undefined

  async onStart() {
    // dependencies have started; plugins do not accept traffic yet
    await this.loadJobs()
  }

  onReady() {
    // every provider and plugin started
    this.#timer = setInterval(() => this.tick(), 60_000)
  }

  onStop() {
    // shutdown: called before the providers this one depends on stop
    clearInterval(this.#timer)
  }
}
```

| Hook                              | When                                                  | Order                                 |
| --------------------------------- | ----------------------------------------------------- | ------------------------------------- |
| `onStart()`                       | `app.start()`, before plugins start accepting traffic | Resolution order (dependencies first) |
| `onReady()`                       | `app.start()`, once every provider and plugin started | Resolution order                      |
| `onStop()`                        | `app.stop()`, after plugins stopped accepting traffic | Reverse resolution order              |
| `dispose` / `Symbol.asyncDispose` | `app.stop()`, and when a failed boot is rolled back   | Reverse resolution order              |

- A hook may be async. Each one is awaited before the next.
- A hook is an instance method without required parameters
  ([`ZNIGHT009`](/reference/error-codes#znight009)).
- Request-scoped and transient instances do not receive `onStart`, `onReady` or `onStop`.

## Disposal

Release what a constructor or a factory acquired in a **dispose** method, not in `onStop()`: disposal
also runs when the application failed to start, or never started.

```ts
@Injectable()
export class RedisCache {
  readonly #client = createClient()

  async [Symbol.asyncDispose]() {
    await this.#client.quit()
  }
}

@Factory()
export class DatabaseFactory {
  @Provides({ dispose: 'end' }) // calls pool.end() on shutdown
  async createPool(config: DatabaseConfig): Promise<Pool> {
    return new Pool({ connectionString: config.url })
  }
}
```

The container calls the method named by `@Provides({ dispose })`, otherwise `[Symbol.asyncDispose]()`,
otherwise `[Symbol.dispose]()`.

**It only disposes what it created.** A value you pass yourself (`providers`, `registerValue()`, a value
in `overrides`) is yours to close. An instance built from a definition you registered
(`container.register()`, an override with a `factory`) was created by the container, so it is disposed.

## Boot: `Application.create()`

`createApplication()` calls `Application.create()` with the generated metadata, which:

1. creates the container and adds your `providers`;
2. runs the `register()` of every plugin, in order: this is where plugins supply their values;
3. applies `overrides`, which win over everything else;
4. checks the graph and creates every singleton. A factory starts as soon as its dependencies are ready,
   so independent async singletons are created **concurrently**;
5. runs the `onBootstrap()` of every plugin: routes and consumers are registered, without traffic yet.

If a step fails, everything created so far is disposed and the error is rethrown. When a factory fails,
the error is a [`ZNIGHT015`](/reference/error-codes#znight015) with the dependency path and the original
`cause`.

## Start: `app.start()`

1. The `onStart()` of your providers, dependencies first.
2. The `onStart()` of the plugins: the HTTP server listens, consumers subscribe.
3. The `onReady()` of your providers, then of the plugins.

`app.state` is then `'ready'`.

On [Cloudflare Workers](./cloudflare-workers#limits) and other [HTTP functions](./deployment#http-functions), nobody
calls `app.start()`: these hooks do not run.

If a step fails, what was started is stopped, everything is disposed, `app.state` becomes `'failed'` and
the error is rethrown.

### Stopping from a start hook

A one-shot job does its work in `onReady()`, then stops the application itself. Inject `Application` and
call `stop()`:

```ts
import { Application, Injectable, type OnReady } from '@znight/core'

@Injectable()
export class MigrationJob implements OnReady {
  constructor(
    private readonly app: Application,
    private readonly migrations: Migrator,
  ) {}

  async onReady() {
    await this.migrations.run()
    await this.app.stop() // the job is done: shut down
  }
}
```

Called from a start hook, `stop()` shuts down **right away**: the remaining start hooks are skipped, and
only what completed its `onStart()` is stopped. `app.start()` resolves once the application is `stopped`.
It rejects if the hook throws afterwards.

## Graceful shutdown: `app.stop()`

`stop()` runs three phases. Calling it twice is safe.

| Phase | What runs                                                                    | Purpose                                                     |
| ----- | ---------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 1     | The `onStop()` of plugins, last plugin first                                 | Refuse new work, finish the requests and messages in flight |
| 2     | For each provider, dependents first: `onStop()` if it started, then disposal | Stop your services, release resources                       |
| 3     | The `onDispose()` of plugins, last plugin first                              | Close connections, flush logs and telemetry                 |

A failing step does not prevent the next ones. The failures are collected into one
`ZnightAggregateError` ([`ZNIGHT021`](/reference/error-codes#znight021)), whose `errors` lists them.

### Timeouts {#shutdown-timeouts}

Each step has a timeout, and the whole shutdown has a deadline:

```ts
const app = await createApplication({
  plugins,
  shutdown: {
    timeoutMs: 25_000, // the whole shutdown (default: 10 s)
    hookTimeoutMs: 5_000, // each step (default: 5 s)
    signals: ['SIGINT', 'SIGTERM'], // default; false disables signal handling
  },
})
```

Keep `timeoutMs` below the grace period of your orchestrator. `Infinity` disables a limit; a negative or
`NaN` value is rejected ([`ZNIGHT005`](/reference/error-codes#znight005)).

::: details Stopping while the application is still starting
`stop()` waits for a start in progress, within the same limits. A start hook that never settles, such as
a broker that never answers, does not block the shutdown: the remaining start hooks are skipped, and what
completed its `onStart()` is stopped. If the pending hook settles later, what it opened is closed then.
:::

### Signals

From the moment `start()` is called, `SIGINT` and `SIGTERM` trigger `app.stop()`. `Ctrl+C` during a slow
boot therefore shuts down cleanly.

- `Application stopped` is logged at the end.
- If the shutdown fails, `process.exitCode` is `1`.
- A **second** signal exits at once, with code `130`.
- Under `bun --watch` and `bun --hot`, the process also exits when the shutdown is complete: one `Ctrl+C` is enough.

An explicit `app.stop()` never touches the exit code: your code decides.

::: tip Containers and Kubernetes
Use the exec form, `CMD ["node", "dist/main.js"]`, so that the process receives `SIGTERM`. Keep
`shutdown.timeoutMs` below `terminationGracePeriodSeconds` (30 s by default). See
[Deployment](./deployment).
:::

## Application states

`app.state` is one of `created`, `starting`, `ready`, `stopping`, `stopped` and `failed`:

![Application states: created, start() to starting, then ready; stop() or a signal to stopping, then stopped; a stop() called from a start hook goes from starting to stopping; a failing start hook goes from starting to failed; stopped and failed are final](/diagrams/lifecycle-states.svg)

## Partial initialisation

A CLI command or a serverless handler often needs only part of the graph. `init: { only: [...] }` creates
the providers you list and their dependencies, nothing else:

```ts
const app = await createApplication({
  init: { only: [ReportService] },
  shutdown: { signals: false },
})
await app.get(ReportService).generate()
await app.stop()
```

The other singletons are created on first use, synchronously. A provider with an async factory must
therefore be in the list, or be a dependency of a provider in the list.

## Hot module replacement

`znight dev` restarts the whole process on every rebuild, which is the development loop we recommend.

If you use a runtime that replaces modules in place, pass `import.meta.hot`. The application then stops
before the new one starts:

```ts
const app = await createApplication({ plugins, hot: import.meta.hot })
```

Vite's module runner and Bun wait for the old application to release its port and its consumers. A failed
stop is logged as `Failed to stop the application`.

## Errors attached to errors

Suppose the boot fails, and disposing a provider fails too. You get the original error, with the cleanup
error attached to it. Read it with `getSuppressedErrors(error)`:

```ts
import { getSuppressedErrors } from '@znight/core'
import { createApplication } from './.znight/container.generated.js'

try {
  await createApplication({ plugins })
} catch (error) {
  console.error(error)
  for (const cleanup of getSuppressedErrors(error)) console.error('while cleaning up:', cleanup)
  process.exitCode = 1
}
```
