# @znight/cloudflare

Runs a [Znight](https://github.com/znight-org/znight) application on
[Cloudflare Workers](https://developers.cloudflare.com/workers/) (RFC 0016): the entry of the Worker, its bindings and
`waitUntil()` in your providers, and your `@Cron()` jobs run by Cron Triggers.

```sh
# bun
bun add @znight/core @znight/cloudflare @znight/http hono
bun add @znight/schedule                       # optional: jobs run by Cron Triggers
bun add -d @znight/compiler @cloudflare/vite-plugin vite wrangler

# npm
npm install @znight/core @znight/cloudflare @znight/http hono
npm install @znight/schedule                   # optional: jobs run by Cron Triggers
npm install -D @znight/compiler @cloudflare/vite-plugin vite wrangler
```

`@znight/http` and `@znight/schedule` are optional peer dependencies: a Worker may only answer requests, or only run
jobs. The Worker needs the `nodejs_compat` compatibility flag.

**Guide:** [Cloudflare Workers](../../docs/guide/cloudflare-workers.md) (project setup, one database client per request,
Cron Triggers, tests). **Reference:** [`@znight/cloudflare`](../../docs/packages/cloudflare.md).

## Usage

```ts
// src/worker.ts: the `main` of wrangler.jsonc
import { CloudflarePlugin, createWorker } from '@znight/cloudflare'
import { HttpPlugin } from '@znight/http'
import { honoAdapter } from '@znight/http/hono'
import { SchedulePlugin } from '@znight/schedule'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [CloudflarePlugin.configure(), SchedulePlugin.configure(), HttpPlugin.configure({ adapter: honoAdapter() })],
})

export default createWorker(app)
```

A provider injects `WorkerContext` like any other dependency, without `externals` option:

```ts
import type { WorkerContext } from '@znight/cloudflare'
import { Factory, Provides } from '@znight/core'
import postgres, { type Sql } from 'postgres'

export class Database {
  constructor(readonly sql: Sql) {}

  close(): Promise<void> {
    return this.sql.end()
  }
}

@Factory()
export class DatabaseFactory {
  constructor(private readonly worker: WorkerContext) {}

  // a connection belongs to the request that opened it: singletons inject Lazy<Database>
  @Provides({ scope: 'request', dispose: 'close' })
  database(): Database {
    return new Database(postgres(this.worker.env.HYPERDRIVE.connectionString))
  }
}
```

## `createWorker(app)`

Takes an application that is created and **not started** (never call `app.start()` on Workers), and returns only the
handlers that it can serve:

- `fetch(request, env, context)`, with `HttpPlugin` and `honoAdapter()`. `ctx.ip` is the `cf-connecting-ip` address,
  which Cloudflare always overwrites. The end of the request, disposal of its scope included, is given to
  `context.waitUntil()`.
- `scheduled(controller)`, with `SchedulePlugin`: `registry.runDue(controller.scheduledTime)`. The jobs whose own
  schedule, in their own time zone, has an occurrence in the minute of the trigger run, whatever its expression. Once
  they are all over, the handler rejects when one failed, with its error (an `AggregateError` when several failed). A
  trigger without a due job is logged at `debug`.

Spread the result to add a handler: `export default { ...createWorker(app), email }`.

## `CloudflarePlugin.configure({ env? })`

Supplies `WorkerContext`. `cloudflare:workers` is loaded in `register`, when the application is created, and never when
the package is imported.

In a test, give `env`: the bindings of the Worker, any subset of them, each complete or reduced to the members that the
application uses. `cloudflare:workers` is not loaded, so the test runs on Node.js or Bun. The promises given to
`waitUntil()` are awaited when the application stops, and the rejected ones are logged at `error`.

```ts
import { CloudflarePlugin } from '@znight/cloudflare'
import { HttpPlugin } from '@znight/http'
import { TestApp } from '@znight/testing'
import { metadata } from '../src/.znight/container.generated.js'

const env = { HYPERDRIVE: { connectionString: 'postgres://postgres:postgres@localhost:5432/test' } }

await using app = await TestApp.create({
  metadata,
  plugins: [CloudflarePlugin.configure({ env }), HttpPlugin.configure({ port: 0 })],
})
```

## `WorkerContext`

- `env: Cloudflare.Env`: bindings, variables and secrets. `wrangler types` generates this global interface; the package
  declares it empty, so that the type exists without it.
- `waitUntil(promise)`: keeps the Worker alive until the promise settles, 30 seconds at most.

## Diagnostics

`ZNIGHT080` is raised while the Worker loads: `CloudflarePlugin` without `env` away from Workers, `createWorker()`
without `HttpPlugin` nor `SchedulePlugin`, an HTTP adapter without `fetch`, `@Interval()` or `@Timeout()` jobs that are
not disabled. Its hints are part of the message, the only thing that Cloudflare prints.

## Compiler contract

The package has no compiler extension. Its manifest declares one external, `WorkerContext` (singleton, supplied by
`CloudflarePlugin`).

## Limitations

- Nothing starts: `onStart` and `onReady` hooks do not run, and neither does `runOnStart` of a job.
- A `@Cron()` job that no Cron Trigger covers never runs, without any warning (planned: RFC 0016, milestone 3).
- No support for Queues, Durable Objects, Workflows, WebSocket gateways and message consumers.
- Tried by hand in `workerd`; the test suite does not start this runtime.
