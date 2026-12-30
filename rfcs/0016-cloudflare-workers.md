# RFC 0016: Cloudflare Workers (`@znight/cloudflare`)

|          |     |
| -------- | --- |
| Status   | Milestones 1 and 2 implemented (0.9.4), milestone 3 planned |
| Date     | 2026-12-30 |
| Affects  | `@znight/http` (optional `AdapterRequest.waitUntil`, two more arguments for `honoAdapter().fetch`, a clear error when an application listens on Workers), `@znight/schedule` (`SchedulerRegistry.runDue()`), a new package `@znight/cloudflare`. Specification §7, §9.1, §9.6 and a new §9.10. No change to the compiler, the metadata or the container. One new error code (`ZNIGHT080`), and another one in the last milestone |
| Decision | **Znight supports Cloudflare Workers with a small package on top of the Hono adapter.** `createWorker(app)` returns the `fetch` and `scheduled` handlers, `CloudflarePlugin` lets providers inject the bindings and `waitUntil()`, and `@Cron` jobs run from Cron Triggers. The database client stays a request-scoped provider written by the application |

## 1. Summary

Small applications often live where hosting is free, and Workers is one of these places. Znight already runs there: the
compiler works with the Vite plugin of Cloudflare, and `honoAdapter().fetch` is a Workers handler. The
[guide](../docs/guide/cloudflare-workers.md) shows how, with code that each application has to copy.

This RFC removes that code. The entry of a Worker becomes:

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

## 2. What exists today

Before milestone 1. Checked with Znight 0.9.3 in `workerd` (the runtime of Workers, on a local machine), with `@cloudflare/vite-plugin`
1.72, Hono 5, Postgres behind a local Hyperdrive binding, R2 and `nodejs_compat`. Nothing was deployed to Cloudflare.

**What works.** Routes, validation, guards and access decisions, streamed responses, `@znight/config` on `vars`,
`@znight/observability` (without metrics), R2, and `vite dev` with recompilation, build errors included. Creating the
application at the top level of the module works too, so its cost is not paid by a request.

**What does not, or not without care:**

| #   | Problem | Observed |
| --- | ------- | -------- |
| 1   | The disposal of a request scope is cut | `HonoAdapter.fetch(request, env)` drops the third argument of Workers, the `ExecutionContext`. The pipeline closes the scope without delaying the response, so nothing keeps the Worker alive: a `dispose` that takes 1.5 s never completes. Hono middleware cannot use `c.executionCtx` either |
| 2   | A singleton database client fails | Created at the top level, `postgres()` stops the Worker: `ZNIGHT015`, "Disallowed operation called within global scope". Created during a request, it answers 500 to the next one: "Cannot perform I/O on behalf of a different request" |
| 3   | `@Cron` jobs never run | They need `app.start()` and timers. `registry.trigger(name)` works from a hand-written `scheduled()` handler, but ignores the schedule and the time zone of the job |
| 4   | Bindings need plumbing | A provider importing `cloudflare:workers` breaks the tests on Node.js and Bun (module not found). Declaring an external by hand works |
| 5   | `ctx.ip` is `undefined` | The adapter only knows the address of a socket |
| 6   | `app.start()` misleads | It fails with a hint to install `@hono/node-server` |

Problem 2 has a good answer already: a request-scoped client, injected as `Lazy<Database>`. Controllers, services and
repositories stay singletons, and a forgotten `Lazy` is a `ZNIGHT003` at build time. This RFC documents this pattern
and does not replace it.

## 3. Goals and non-goals

Goals:

- a Worker entry without code to copy, for HTTP and Cron Triggers;
- the same application code on a server and on Workers: only the entry and the database factory differ;
- tests that run on Node.js and Bun, without the Workers runtime;
- mistakes reported at build time when they can be, with a precise error otherwise.

Non-goals: Durable Objects, Queues, Workflows, WebSocket gateways and message consumers on Workers. Each needs its own
design. Other Fetch platforms (Deno Deploy, Vercel) are not targeted, but milestone 1 helps them too.

## 4. Design

### 4.1 `@znight/http`: work after the response

`AdapterRequest` gets an optional method:

```ts
/**
 * Keeps the runtime alive until `promise` settles, although the response was sent. For platforms
 * that stop a request once it is answered (Workers). Optional: servers do not need it.
 */
waitUntil?(promise: Promise<void>): void
```

The pipeline calls it at most once per request, with a promise that never rejects and settles once the request is over:
response body sent or abandoned, scope closed, in-flight count released. It passes this promise as soon as it knows that
the request will outlive its reply, before a streamed body is read, so that a client that leaves in the middle does not
cut the disposal. A synchronous request with nothing to dispose never calls it: the fast path is unchanged.

`HonoAdapter.fetch` accepts what Workers passes, and the address of the client:

```ts
readonly fetch: (
  request: Request,
  env?: unknown,
  executionContext?: { waitUntil(promise: Promise<unknown>): void },
  connection?: { readonly remoteAddress?: string },
) => Response | Promise<Response>
```

- `executionContext` goes to Hono, which also fixes `c.executionCtx` in middleware.
- `connection.remoteAddress` becomes `ctx.ip`. The adapter never reads `cf-connecting-ip` by itself: away from
  Cloudflare, any client could forge it. Only `createWorker()`, which knows the platform, passes it.
- `listen()` on Workers fails with an explicit message: nothing listens there, export `createWorker(app)`.

In `workerd`, a client that takes 0.8 s to close is cut with 0.9.3. With this milestone, it closes after a JSON response,
after a streamed one, and after a client that left in the middle of a stream.

### 4.2 `@znight/schedule`: `runDue()`

```ts
export abstract class SchedulerRegistry {
  /**
   * Runs the cron jobs that have an occurrence in the minute of `at`, for an external scheduler.
   * Resolves with one result per job; never rejects for a job failure.
   */
  abstract runDue(at: Date | number): Promise<JobRunResult[]>
}
```

- **It compares instants, not expressions.** A job is due when its own schedule, in its own time zone, has an
  occurrence in that minute. The dialects do not have to agree: for Cloudflare, `1` is Sunday, for Znight it is Monday.
- **Time zones work, although Cron Triggers use UTC.** For a job at 18:00 in Paris, declare the two possible hours,
  `0 16,17 * * MON-FRI`. The trigger fires twice a day, and the job runs once, in winter as in summer.
- `ctx.scheduledAt` is the occurrence, and it runs once per process: a second call for the same minute gives `skipped`.
  Cloudflare may use several processes: with a lock store, two triggers that fire in the same minute still run the job
  once, since the store refuses an occurrence already claimed. Without a store, triggers must not overlap.
- It works with `enabled: false` and without `app.start()`. Paused and disabled jobs do not run.
- Intervals and timeouts are never due. A cron job with a seconds field runs at most once per call.

This is not specific to Cloudflare: a Kubernetes `CronJob`, Cloud Scheduler or EventBridge can call a protected route
that calls `runDue(new Date())`.

A version written with the public API (`jobs()`, `parseCron().matches()`, `trigger()`) ran in `workerd`, with a job in
`Europe/Paris` on a winter and a summer date.

### 4.3 `@znight/cloudflare`

**`CloudflarePlugin.configure()`** supplies one external, `WorkerContext`, declared in the manifest of the package:

```ts
export abstract class WorkerContext {
  /** The bindings, typed by `wrangler types`. */
  abstract readonly env: Cloudflare.Env
  /** Keeps the Worker alive until `promise` settles (the current request or trigger). */
  abstract waitUntil(promise: Promise<unknown>): void
}
```

The plugin loads `cloudflare:workers` in `register`, never when the package is imported. Tests give the values, and do
not need the Workers runtime:

```ts
CloudflarePlugin.configure({ env: { HYPERDRIVE: { connectionString } } }) // waitUntil: tracked, awaited by app.stop()
```

A provider injects it like any other dependency, without `externals` option:

```ts
@Factory()
export class DatabaseFactory {
  constructor(private readonly worker: WorkerContext) {}

  @Provides({ scope: 'request', dispose: 'close' }) // closed after the response, thanks to 4.1
  database(): Database {
    return new Database(postgres(this.worker.env.HYPERDRIVE.connectionString))
  }
}
```

**`createWorker(app)`** returns the handlers of the plugins it finds:

- `fetch`, with `HttpPlugin`: calls the adapter with the `ExecutionContext` and the `cf-connecting-ip` address. An
  adapter without `fetch` (Fastify, Express, `node:http`) is an error that names `honoAdapter()`;
- `scheduled`, with `SchedulePlugin`: calls `runDue(controller.scheduledTime)`, then throws when a job failed, so that
  Cloudflare reports the invocation as failed;
- it refuses `@Interval` and `@Timeout` jobs, which would never run, and names them (a job disabled in the options of
  `SchedulePlugin` is accepted). The error is raised when the Worker loads, so a deployment fails instead of losing a job.

`@znight/http` and `@znight/schedule` are optional peers: a Worker may only serve HTTP, or only run jobs. To add another
handler, spread the result: `export default { ...createWorker(app), email }`.

`app.start()` is not called, so `onStart` and `onReady` hooks do not run. Initialisation without I/O belongs in
constructors and factories, the rest in request-scoped providers.

### 4.4 Diagnostics

- **ZNIGHT015** gets a hint when the message of the runtime says "global scope": make the provider request-scoped and
  inject it with `Lazy<T>`.
- **ZNIGHT080** (new range `080`–`089`): the errors of `createWorker()` and `CloudflarePlugin` above. Their hints are
  part of the message, the only thing that Cloudflare prints when a Worker fails to load.
- **ZNIGHT081** (milestone 3): the compiler extension of `@znight/cloudflare` reads `wrangler.jsonc` through
  `ctx.inputFiles()`, and reports a `@Cron` job that no trigger covers, with the trigger to add. It compares occurrences
  over a fixed reference year, so that a build never depends on the date. `@Interval` and `@Timeout` jobs are reported
  at build time too (ZNIGHT080).

A singleton that opens a connection by itself cannot be detected at build time. The guide says so.

## 5. Milestones

| Milestone | Content | Release |
| --------- | ------- | ------- |
| M1 | 4.1: `waitUntil`, the arguments of `fetch`, the error of `listen()`, the hint of ZNIGHT015 | `patch`: optional additions |
| M2 | 4.2 and 4.3: `runDue()`, `@znight/cloudflare`, ZNIGHT080, the guide rewritten on top of them | `patch`, and a new package on npm |
| M3 | 4.4: ZNIGHT081 | `patch` |

M1 is useful alone, on any Fetch platform. Decide on M3 after a real application has used M2.

## 6. Test plan

- **Unit tests** (`bun:test`): the pipeline passes the end of the request to `waitUntil` for JSON, streamed and failed
  responses, and never calls it when there is nothing to dispose; `runDue()` on the DST changes, with a lock store and
  with paused jobs; `createWorker()` with and without each plugin.
- **In `workerd`**: the entry of the guide, built by Vite and run by `miniflare` (a new dev dependency). It covers two
  requests in a row on the database client, a slow disposal, and a Cron Trigger. It would join the opt-in suite
  `ZNIGHT_E2E=1`, in the existing CI job.
- **By hand, before M2 is released**: one deployment on the free plan, to measure the start-up time and the CPU time per
  request (limits: 1 s and 10 ms).

Sizes measured on the way: the Worker of the guide, with `postgres` and one job, is 690 kB (194 kB compressed), not
minified. Cloudflare allows 64 MiB, uncompressed.

## 7. Alternatives considered

- **Only documentation.** The guide works today. But every application copies `WorkerContext`, the `externals` option and
  a `scheduled()` handler, and problem 1 stays: a forgotten `waitUntil()` loses work without any error.
- **`@znight/http/cloudflare`, without a new package.** One package fewer to publish. But the Cron half would make
  `@znight/http` know `@znight/schedule`, a Worker that only runs jobs would need `@znight/http`, and a manifest only
  describes the root entry of a package: `WorkerContext` would need the `externals` option, or live in the root of
  `@znight/http`.
- **A dedicated adapter, without Hono.** Hono costs about 12 kB compressed. A fifth adapter to maintain is not worth it.
- **Creating one application per request.** Singleton clients would work, but each request would pay for the whole
  container, out of its 10 ms of CPU time.
- **A `defaultScope: 'request'` option.** It hides the problem instead of solving it, creates every provider on every
  request, and gives one more meaning to `@Injectable()`. Only the client needs the scope.
- **A provided Postgres client.** Znight leaves the data library to the application (roadmap, "Not planned").

## 8. Decisions on the open questions

1. **A new package or a subpath of `@znight/http`?** The package, `@znight/cloudflare` (2026-12-30). It has to be created
   on npm, with its trusted publisher, before its first release.
2. **Should the `workerd` test run in CI?** Open. Milestone 2 was checked by hand in `workerd`, on a local machine. A
   test in CI is the only way to notice a regression, since no other test loads this runtime. It adds `miniflare` to the dev dependencies.
3. **A template in `znight new`?** Open. It would help more than the package itself for a first try, but it adds a second
   project layout to the CLI.
