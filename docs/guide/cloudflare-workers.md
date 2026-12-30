---
description: Run a Znight application on Cloudflare Workers - the Worker entry with createWorker, bindings, one database client per request, waitUntil, Cron Triggers, tests outside the Workers runtime, and what does not work there.
---

# Cloudflare Workers

A Znight application can run on [Cloudflare Workers](https://developers.cloudflare.com/workers/), with
[`@znight/cloudflare`](/packages/cloudflare), the [Hono adapter](/packages/http#adapters) and the Vite plugin of
Cloudflare. Workers are not servers, so three things change:

- nothing listens on a port: you export `createWorker(app)`, and you never call `app.start()`;
- a **connection belongs to the request that opened it**: a database client cannot be a singleton;
- the Worker may stop as soon as the response is sent.

::: warning Young support
The samples of this page were run in `workerd`, the runtime of Workers, on a local machine. The test suite of Znight
does not start this runtime yet. Try your application there before you rely on it.
:::

## Set up the project {#setup}

```sh
npm install @znight/core @znight/http @znight/cloudflare hono
npm install -D @znight/compiler @cloudflare/vite-plugin vite wrangler
```

::: code-group

```ts [vite.config.ts]
import { cloudflare } from '@cloudflare/vite-plugin'
import { znight } from '@znight/compiler'
import { defineConfig } from 'vite'

export default defineConfig({
  // app: false, since the Cloudflare plugin configures the build
  plugins: [znight({ app: false }), cloudflare()],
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
type of your bindings, `Cloudflare.Env`. Run it again when you change `wrangler.jsonc`.

::: details A front-end in the same project
The compiler scans `src/**` by default. If `src/` holds your front-end, put the Worker in its own folder and tell the
compiler:

```ts
znight({
  app: false,
  include: ['worker/**/*.ts'],
  outFile: 'worker/.znight/container.generated.ts',
})
```

:::

## The Worker entry {#entry}

```ts [src/worker.ts]
import { CloudflarePlugin, createWorker } from '@znight/cloudflare'
import { HttpPlugin } from '@znight/http'
import { honoAdapter } from '@znight/http/hono'

import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [CloudflarePlugin.configure(), HttpPlugin.configure({ adapter: honoAdapter() })],
})

export default createWorker(app)
```

- `CloudflarePlugin` lets your providers inject the [bindings](#bindings).
- `createWorker(app)` returns the handlers that Cloudflare calls: `fetch` for the requests, and `scheduled` for the
  [Cron Triggers](#cron-triggers). `ctx.ip` is the address of the client, as Cloudflare gives it.

To add another handler, spread the result: `export default { ...createWorker(app), email }`.

**Create the application at the top level of the module**, as above. It is created once, when Cloudflare loads the
Worker, and it does not use the CPU time of a request. In return, Cloudflare forbids I/O, timers and random values at
that moment. A singleton that needs one of them stops the Worker:

```txt
ZNIGHT015: Failed to instantiate DatabaseFactory.database: Disallowed operation called within global scope.
Asynchronous I/O (ex: fetch() or connect()), setting a timeout, and generating random values are not allowed
within global scope.
```

Create such a value in a request-scoped provider, or on first use.

## Bindings {#bindings}

Inject `WorkerContext` to read your bindings, variables and secrets. The compiler knows this class from the package:
there is nothing to configure.

```ts [src/files/receipt.storage.ts]
import type { WorkerContext } from '@znight/cloudflare'

import { Injectable } from '@znight/core'

@Injectable()
export class ReceiptStorage {
  constructor(private readonly worker: WorkerContext) {}

  async save(name: string, content: ArrayBuffer): Promise<void> {
    await this.worker.env.RECEIPTS.put(name, content) // an R2 bucket
  }
}
```

Do not import `cloudflare:workers` in your providers: that module only exists on Workers, so your
[tests](#tests) could not load them.

`vars` and secrets are also in `process.env`, where [`@znight/config`](./configuration) reads them.

## One database client per request {#database}

On a server, the database client is a singleton. On Workers, a client shared between two requests fails with
`Cannot perform I/O on behalf of a different request`. The error comes and goes, since it depends on which request
opened the connection.

Make the **client** request-scoped, and nothing else. Your repositories, services and controllers stay singletons, and
read the client of the current request through [`Lazy<T>`](./scopes#using-request-data-from-a-singleton-lazy-t):

::: code-group

```ts [src/database.ts]
import type { WorkerContext } from '@znight/cloudflare'

import { Factory, Provides } from '@znight/core'
import postgres, { type Sql } from 'postgres'

export class Database {
  constructor(readonly sql: Sql) {}

  close(): Promise<void> {
    return this.sql.end() // after the response, which does not wait for it
  }
}

@Factory()
export class DatabaseFactory {
  constructor(private readonly worker: WorkerContext) {}

  @Provides({ scope: 'request', dispose: 'close' })
  database(): Database {
    return new Database(postgres(this.worker.env.HYPERDRIVE.connectionString))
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

Once the response is sent, Cloudflare may cancel what is still running. Pass this work to
`WorkerContext.waitUntil()`, which keeps the Worker alive for up to 30 seconds:

```ts
this.worker.waitUntil(this.mailer.send(receipt))
```

A request-scoped provider is disposed of when its request ends, so work that goes on after the response must not use
the database client of the request.

Znight waits for you for the **disposal of the request-scoped providers**, such as the client above: it runs after the
response, and `createWorker()` tells Cloudflare to wait for it.

## Cron Triggers {#cron-triggers}

Between two requests, a Worker has no timer to run your [`@Cron()` jobs](./scheduling). A
[Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) of Cloudflare wakes it up
instead. Add `SchedulePlugin` to the entry, and declare when to wake up:

::: code-group

```ts [src/jobs/closing.job.ts]
import { Cron } from '@znight/schedule'

import { AccountRepository } from '../accounts/account.repository.js'

export class ClosingJob {
  constructor(private readonly accounts: AccountRepository) {}

  @Cron('0 18 * * MON-FRI', { name: 'closing', timeZone: 'Europe/Paris' })
  async run(): Promise<void> {
    console.log(`Closing ${await this.accounts.count()} accounts`)
  }
}
```

```ts [src/worker.ts (excerpt)]
import { SchedulePlugin } from '@znight/schedule'

const app = await createApplication({
  plugins: [CloudflarePlugin.configure(), SchedulePlugin.configure(), HttpPlugin.configure({ adapter: honoAdapter() })],
})
```

```jsonc [wrangler.jsonc (excerpt)]
{
  // 18:00 in Paris is 16:00 UTC in summer, and 17:00 UTC in winter
  "triggers": { "crons": ["0 16,17 * * MON-FRI"] }
}
```

:::

**The trigger wakes the Worker, `@Cron()` decides what runs.** On each trigger, Znight runs the jobs whose own schedule,
in their own time zone, falls in the current minute. Cron Triggers only know UTC, so list every UTC hour that may match:
here the trigger fires twice a day, and the job runs once.

A job that no trigger covers never runs, and nothing warns you yet. When in doubt, `* * * * *` covers every job.

::: warning Write the days with letters
For Cloudflare, `1` is **Sunday**. For Znight and most cron tools, it is Monday. In `wrangler.jsonc`, `1-5` therefore
means from Sunday to Thursday. `MON-FRI` means the same everywhere.
:::

Each job runs in its own request scope, with its own database client. When a job fails, Cloudflare reports the trigger
as failed. `@Interval()` and `@Timeout()` jobs would never run: `createWorker()` refuses them with
[`ZNIGHT080`](/reference/error-codes#znight080).

To try a trigger with `vite dev`, give the time of the job in `time`, in milliseconds (here a Monday at 17:00 UTC):

```sh
curl "http://localhost:5173/cdn-cgi/handler/scheduled?cron=0+16,17+*+*+MON-FRI&time=1799082000000"
```

## Tests {#tests}

Give the bindings to `CloudflarePlugin`, and your tests run on Node.js or Bun, without the Workers runtime. A binding
only needs the members that your code uses:

::: code-group

```ts [test/accounts.test.ts]
import { CloudflarePlugin } from '@znight/cloudflare'
import { HttpPlugin } from '@znight/http'
import { TestApp } from '@znight/testing'
import { expect, it } from 'vitest'

import { metadata } from '../src/.znight/container.generated.js'

const env = { HYPERDRIVE: { connectionString: 'postgres://postgres:postgres@localhost:5432/test' } }

it('counts the accounts', async () => {
  await using app = await TestApp.create({
    metadata,
    plugins: [CloudflarePlugin.configure({ env }), HttpPlugin.configure({ port: 0 })],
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
  plugins: [znight({ app: false })],
})
```

:::

The promises given to `waitUntil()` are awaited when the test application stops.

## What does not work there {#limits}

- **Everything that `app.start()` starts**: the `onStart` and `onReady` hooks, `runOnStart`, `@Interval()` and
  `@Timeout()` jobs, message consumers and WebSocket gateways.
- **`HttpResponse.file()`**: a Worker has no disk. Serve your files with
  [static assets](https://developers.cloudflare.com/workers/static-assets/), or stream them from R2 with
  `HttpResponse.stream()`.

Check the [limits of Workers](https://developers.cloudflare.com/workers/platform/limits/) too: the free plan gives 10 ms
of CPU time to each request.
