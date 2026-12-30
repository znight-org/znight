---
description: Run a Znight application on Cloudflare Workers - the Worker entry, one database client per request, bindings, waitUntil, Cron Triggers, tests outside the Workers runtime, and what does not work there.
---

# Cloudflare Workers

A Znight application can run on [Cloudflare Workers](https://developers.cloudflare.com/workers/), with the
[Hono adapter](/packages/http#adapters) and the Vite plugin of Cloudflare. Workers are not servers, so three things
change:

- nothing listens on a port: you export a `fetch` function, and you never call `app.start()`;
- a **connection belongs to the request that opened it**: a database client cannot be a singleton;
- the Worker may stop as soon as the response is sent.

::: warning Young support
The samples of this page were run with Znight 0.9.3 in `workerd`, the runtime of Workers, on a local machine. The test
suite of Znight does not cover this platform yet. Try your application there before you rely on it.
:::

## Set up the project {#setup}

```sh
npm install @znight/core @znight/http hono
npm install -D @znight/compiler @cloudflare/vite-plugin vite wrangler
```

::: code-group

```ts [vite.config.ts]
import { cloudflare } from '@cloudflare/vite-plugin'
import { znight } from '@znight/compiler'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    znight({
      app: false, // the Cloudflare plugin configures the build
      externals: ['src/worker-context.ts#WorkerContext'], // supplied by src/worker.ts
    }),
    cloudflare(),
  ],
})
```

```jsonc [wrangler.jsonc]
{
  "name": "budget-api",
  "main": "src/worker.ts",
  "compatibility_date": "2026-12-01",
  "compatibility_flags": ["nodejs_compat"], // Znight uses AsyncLocalStorage and node:buffer
  "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "<your Hyperdrive id>" }]
}
```

:::

`vite dev` then runs your application in `workerd`, and reloads it when a file changes. `wrangler types` generates the
type of your bindings, `Cloudflare.Env`.

::: details A front-end in the same project
The compiler scans `src/**` by default. If `src/` holds your front-end, put the Worker in its own folder and tell the
compiler:

```ts
znight({
  app: false,
  include: ['worker/**/*.ts'],
  outFile: 'worker/.znight/container.generated.ts',
  externals: ['worker/worker-context.ts#WorkerContext'],
})
```

:::

## The Worker entry {#entry}

`cloudflare:workers` exports your bindings (`env`) and `waitUntil()`. Import it **in the entry only**, and give both to
your providers through a class of your own. The rest of the application then never depends on the Workers runtime:

::: code-group

```ts [src/worker.ts]
import { env, waitUntil } from 'cloudflare:workers'
import { HttpPlugin } from '@znight/http'
import { honoAdapter } from '@znight/http/hono'

import { createApplication } from './.znight/container.generated.js'
import { WorkerContext } from './worker-context.js'

const adapter = honoAdapter()

await createApplication({
  plugins: [HttpPlugin.configure({ adapter })],
  providers: [[WorkerContext, { env, waitUntil }]],
})

export default { fetch: adapter.fetch } satisfies ExportedHandler<Cloudflare.Env>
```

```ts [src/worker-context.ts]
/** What Cloudflare gives to the Worker: supplied by `worker.ts`, and by a fake in the tests. */
export abstract class WorkerContext {
  abstract readonly env: Cloudflare.Env
  abstract waitUntil(promise: Promise<unknown>): void
}
```

:::

`WorkerContext` is an [external](./plugins#supplying-values-to-the-container): the compiler knows its type from the
`externals` option, and the entry supplies its value.

**Create the application at the top level of the module**, as above. It is created once, when Cloudflare loads the
Worker, and it does not use the CPU time of a request. In return, Cloudflare forbids I/O, timers and random values at
that moment. A singleton that needs one of them stops the Worker:

```txt
ZNIGHT015: Failed to instantiate DatabaseFactory.database: Disallowed operation called within global scope.
Asynchronous I/O (ex: fetch() or connect()), setting a timeout, and generating random values are not allowed
within global scope.
```

Create such a value in a request-scoped provider, or on first use.

## One database client per request {#database}

On a server, the database client is a singleton. On Workers, a client shared between two requests fails with
`Cannot perform I/O on behalf of a different request`. The error comes and goes, since it depends on which request
opened the connection.

Make the **client** request-scoped, and nothing else. Your repositories, services and controllers stay singletons, and
read the client of the current request through [`Lazy<T>`](./scopes#using-request-data-from-a-singleton-lazy-t):

::: code-group

```ts [src/database.ts]
import type { WorkerContext } from './worker-context.js'

import { Factory, Provides } from '@znight/core'
import postgres, { type Sql } from 'postgres'

export class Database {
  constructor(
    readonly sql: Sql,
    private readonly worker: WorkerContext,
  ) {}

  close(): void {
    this.worker.waitUntil(this.sql.end()) // the response does not wait for it
  }
}

@Factory()
export class DatabaseFactory {
  constructor(private readonly worker: WorkerContext) {}

  @Provides({ scope: 'request', dispose: 'close' })
  database(): Database {
    return new Database(postgres(this.worker.env.HYPERDRIVE.connectionString), this.worker)
  }
}
```

```ts [src/accounts/account.repository.ts]
import type { Database } from '../database.js'

import { Injectable, type Lazy } from '@znight/core'

@Injectable() // a singleton: only the client is request-scoped
export class AccountRepository {
  constructor(private readonly db: Lazy<Database>) {}

  async count(): Promise<number> {
    const [row] = await this.db.get().sql<{ count: number }[]>`select count(*)::int as count from accounts`
    return row?.count ?? 0
  }
}
```

:::

- **The compiler finds the singletons that you forgot.** One that injects `Database` without `Lazy` is a
  [`ZNIGHT003`](/reference/error-codes#znight003). It cannot find a client that a singleton creates by itself.
- **No client, no cost.** A request that never calls `db.get()` opens no connection.
- **Let [Hyperdrive](https://developers.cloudflare.com/hyperdrive/) keep the pool.** It holds the connections to your
  database, so opening a client for each request stays cheap.

The bindings of Cloudflare, such as an R2 bucket, are not connections: a singleton can use them.

## Work after the response {#wait-until}

Once the response is sent, Cloudflare may cancel what is still running. Pass this work to `waitUntil()`, which keeps
the Worker alive for up to 30 seconds.

This also applies to the **disposal of the request-scoped providers**, which Znight runs without delaying the response.
Without the `waitUntil()` of `close()` above, a client that is slow to close is cut.

## Cron Triggers {#cron-triggers}

`@Cron()` jobs rely on timers, which do not exist between two requests. Let a
[Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) call the job, through
[`SchedulerRegistry`](./scheduling):

::: code-group

```ts [src/worker.ts (excerpt)]
import { SchedulePlugin } from '@znight/schedule'

const schedule = SchedulePlugin.configure()

await createApplication({
  plugins: [schedule, HttpPlugin.configure({ adapter })],
  providers: [[WorkerContext, { env, waitUntil }]],
})

export default {
  fetch: adapter.fetch,
  async scheduled() {
    const run = await schedule.registry.trigger('closing') // the name given to @Cron()
    if (run.outcome === 'failed') throw run.error // Cloudflare reports the failure
  },
} satisfies ExportedHandler<Cloudflare.Env>
```

```jsonc [wrangler.jsonc (excerpt)]
{
  "triggers": { "crons": ["0 17 * * MON-FRI"] }
}
```

:::

The job runs in its own request scope, with its own database client. With several triggers, `controller.cron`, the
first argument of `scheduled()`, tells which one fired.

::: warning Write the days with letters
For Cloudflare, `1` is **Sunday**. For Znight and most cron tools, it is Monday. `1-5` therefore runs from Sunday to
Thursday on Workers. `MON-FRI` means the same everywhere.
:::

Cron Triggers use UTC. The schedule and the `timeZone` of `@Cron()` have no effect on Workers: only the triggers of
`wrangler.jsonc` count.

## Tests {#tests}

Since only `worker.ts` imports `cloudflare:workers`, the tests run on Node.js or Bun, without the Workers runtime. Give
them a fake `WorkerContext`:

::: code-group

```ts [test/accounts.test.ts]
import { HttpPlugin } from '@znight/http'
import { TestApp } from '@znight/testing'
import { expect, it } from 'vitest'

import { metadata } from '../src/.znight/container.generated.js'
import { WorkerContext } from '../src/worker-context.js'

const worker = {
  env: { HYPERDRIVE: { connectionString: 'postgres://postgres:postgres@localhost:5432/test' } },
  waitUntil: () => {},
}

it('counts the accounts', async () => {
  await using app = await TestApp.create({
    metadata,
    plugins: [HttpPlugin.configure({ port: 0 })],
    providers: [[WorkerContext, worker]],
  })

  const response = await app.inject({ method: 'GET', url: '/accounts/count' })
  expect(response.json()).toEqual({ count: 0 })
})
```

```ts [vitest.config.ts]
import { znight } from '@znight/compiler'
import { defineConfig } from 'vitest/config'

// the options of vite.config.ts, without the cloudflare() plugin
export default defineConfig({
  plugins: [znight({ app: false, externals: ['src/worker-context.ts#WorkerContext'] })],
})
```

:::

## What does not work there {#limits}

- **Everything that `app.start()` starts**: the `onStart` and `onReady` hooks, `@Interval()` and `@Timeout()` jobs,
  message consumers and WebSocket gateways.
- **`HttpResponse.file()`**: a Worker has no disk. Serve your files with
  [static assets](https://developers.cloudflare.com/workers/static-assets/), or stream them from R2 with
  `HttpResponse.stream()`.
- **`ctx.ip`** is `undefined`. Read the `cf-connecting-ip` header instead, which Cloudflare sets.
- **The context of the Worker in Hono middleware**: `c.executionCtx` throws. Use the `waitUntil()` of
  `cloudflare:workers`.

Check the [limits of Workers](https://developers.cloudflare.com/workers/platform/limits/) too: the free plan gives 10 ms
of CPU time to each request.
