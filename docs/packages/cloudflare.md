---
description: "@znight/cloudflare - run a Znight application on Cloudflare Workers: createWorker for requests and Cron Triggers, CloudflarePlugin and WorkerContext for the bindings and waitUntil."
---

# @znight/cloudflare <Badge type="tip" text="since 0.9.4" />

Runs a Znight application on [Cloudflare Workers](https://developers.cloudflare.com/workers/): the entry of the Worker,
its bindings in your providers, and your `@Cron()` jobs run by Cron Triggers.

::: tip Guide
This page is the reference. To set up a project, with a database, jobs and tests, read the
[Cloudflare Workers guide](/guide/cloudflare-workers).
:::

## Install

```sh
npm install @znight/core @znight/cloudflare @znight/http hono
npm install @znight/schedule # with Cron Triggers
```

`@znight/http` and `@znight/schedule` are optional: a Worker may only answer requests, or only run jobs.

```ts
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

## `createWorker(app)`

Returns the handlers of the Worker, from an application that is **created, not started**: never call `app.start()`
there. It only returns the handlers of the plugins that it finds:

| Handler     | With             | What it does                                                                                                                                       |
| ----------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetch`     | `HttpPlugin`     | Answers the request. `ctx.ip` is the `cf-connecting-ip` address, and the Worker stays alive until the request scope is disposed of                 |
| `scheduled` | `SchedulePlugin` | Runs the `@Cron()` jobs due at the time of the trigger ([`runDue()`](/packages/schedule#external-schedulers)), and rejects when one of them failed |

Spread the result to add a handler: `export default { ...createWorker(app), email }`.

It throws [`ZNIGHT080`](/reference/error-codes#znight080) while the Worker loads, so a deployment fails, when:

- the application has neither plugin;
- the HTTP adapter has no `fetch`: use `honoAdapter()`;
- an `@Interval()` or `@Timeout()` job is not disabled: it would never run.

## `CloudflarePlugin.configure(options?)`

Supplies [`WorkerContext`](#workercontext). It reads the bindings from `cloudflare:workers` when the application is
created.

| Option | Default                    | Effect                                                                                                                                        |
| ------ | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `env`  | The bindings of the Worker | **For tests**: the bindings to use on Node.js or Bun. Each one may be reduced to the members that you use. `cloudflare:workers` is not loaded |

## `WorkerContext`

Inject it in your providers. The compiler knows it from the package, without the `externals` option.

| Member               | Description                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env`                | Bindings, variables and secrets, typed by `wrangler types` (`Cloudflare.Env`)                                                                                                   |
| `waitUntil(promise)` | Keeps the Worker alive until the promise settles, 30 seconds at most. In tests, the promises are awaited when the application stops, and the rejected ones are logged as errors |

```ts
import type { WorkerContext } from '@znight/cloudflare'

import { Injectable } from '@znight/core'

@Injectable()
export class ReceiptStorage {
  constructor(private readonly worker: WorkerContext) {}

  async save(name: string, content: ArrayBuffer): Promise<void> {
    await this.worker.env.RECEIPTS.put(name, content)
  }
}
```

## Limitations

- The `onStart` and `onReady` hooks do not run, and neither does `runOnStart` of a job: nothing starts.
- A `@Cron()` job that no trigger of `wrangler.jsonc` covers never runs, without any warning. A build-time check is
  planned ([RFC 0016](../../rfcs/0016-cloudflare-workers.md), milestone 3).
- Queues, Durable Objects, Workflows, WebSocket gateways and message consumers are not supported. You can add your own
  handler for a queue.
- The package was tried in `workerd`, the runtime of Workers. The test suite of Znight does not start this runtime yet.
