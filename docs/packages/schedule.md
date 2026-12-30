---
description: "@znight/schedule - cron, interval and timeout jobs validated at build time, with time zones, overlap control, a lock for one runner across instances and graceful shutdown."
---

# @znight/schedule <Badge type="tip" text="since 0.1.0" />

Scheduled jobs for Znight, with the decorators NestJS users know: `@Cron`, `@Interval` and `@Timeout`.

- **Checked at build time.** A wrong cron expression, duration, time zone or job name fails the build,
  with a caret under the faulty field.
- **No surprise at runtime.** Overlapping runs are skipped by default, runs can be bounded, and the
  shutdown drains the running jobs.
- **One runner across instances.** With a lock store, each occurrence runs on one instance only.
- **Testable.** A virtual clock makes time-based tests deterministic.

The cron engine is built in, and runs on Node.js 24+ and Bun 1.3+.

```sh
npm install @znight/schedule
```

::: tip Guide
This page is the reference. To write and operate scheduled jobs step by step, read the
[Scheduling guide](/guide/scheduling).
:::

## Quick start

```ts [src/digest/digest.jobs.ts]
import { Cron, type JobContext } from '@znight/schedule'

export class DigestJobs {
  constructor(
    private readonly reports: ReportService,
    private readonly mailer: Mailer,
  ) {}

  /** 08:00 in Paris, Monday to Friday. */
  @Cron('0 8 * * MON-FRI', { name: 'digest.daily', timeZone: 'Europe/Paris', maxDuration: '10m' })
  async sendDaily(ctx: JobContext): Promise<void> {
    const report = await this.reports.build({ until: ctx.scheduledAt, signal: ctx.signal })
    await this.mailer.send(digestEmail(report))
  }
}
```

```ts [src/main.ts]
import { SchedulePlugin } from '@znight/schedule'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [SchedulePlugin.configure()],
})
await app.start() // the process stays alive while the scheduler runs; SIGTERM drains running jobs
```

A class with jobs needs no decorator: it becomes a singleton provider with constructor injection. Add
`@Injectable({ scope })` for another scope. A mistake fails the build:

```txt
✗ ZNIGHT040: Invalid cron expression for job 'digest.daily': hour 25 is out of range (0-23)
  --> src/digest/digest.jobs.ts:9:9
```

## Jobs

```ts
import { Cron, Interval, type JobContext, Timeout } from '@znight/schedule'

export class OutboxJobs {
  constructor(
    private readonly outbox: OutboxRepository,
    private readonly broker: MessageBroker,
  ) {}

  /** 6 fields: every 10 seconds. A tick that fires during a run is queued (at most one). */
  @Cron('*/10 * * * * *', { name: 'outbox.flush', overlap: 'queue', maxDuration: '30s' })
  async flush(ctx: JobContext): Promise<void> {
    for (const batch of await this.outbox.pendingBatches()) {
      ctx.signal.throwIfAborted() // checkpoint: shutdown, maxDuration or lost lock
      await this.broker.publishAll(batch)
    }
  }

  /** Every minute, on every instance (a per-instance cache). */
  @Interval('1m', { lock: false, runOnStart: true })
  refresh() {}

  /** Once per process, 5 s after the scheduler started. */
  @Timeout('5s', { name: 'outbox.recover', lock: false })
  recover(): Promise<void> {
    return this.outbox.releaseStaleClaims()
  }
}
```

- **Signature.** A job method takes no parameter, or one `ctx: JobContext`: `job`, `runId`, `trigger`,
  `scheduledAt`, `startedAt`, `previous` and `signal`. Its promise is awaited.
- **Names** are unique across the application and its libraries. A method with several triggers names
  each of them.
- **Arguments** are literals and constants. For values that depend on the environment, use the
  [`jobs` option](#plugin-options) of the plugin.
- **Scope.** Each run has its own request scope, so request-scoped providers work in jobs. There is no
  `HttpContext` in it.

| Option        | `@Cron` | `@Interval` | `@Timeout` | Default                                             |
| ------------- | ------- | ----------- | ---------- | --------------------------------------------------- |
| `name`        | ✓       | ✓           | ✓          | `<Class>.<method>`                                  |
| `enabled`     | ✓       | ✓           | ✓          | `true` (`false`: listed, never scheduled)           |
| `lock`        | ✓       | ✓           | ✓          | `true` with a lock store, unless `overlap: 'allow'` |
| `maxDuration` | ✓       | ✓           | ✓          | none (aborts `ctx.signal` when exceeded)            |
| `overlap`     | ✓       | ✓           | —          | `'skip'` (or `'queue'`, `'allow'`)                  |
| `runOnStart`  | ✓       | ✓           | —          | `false`                                             |
| `timeZone`    | ✓       | —           | —          | the plugin `timeZone`, `'UTC'`                      |

Durations are milliseconds or a number with a unit: `'500ms'`, `'30s'`, `'5m'`, `'1.5h'`, `'1d'`.

## Cron expressions and time zones

An expression has five fields, or six with the seconds first:
`minute hour day-of-month month day-of-week`.

| Syntax                                                | Meaning                                         |
| ----------------------------------------------------- | ----------------------------------------------- |
| `*`, `5`, `1-5`, `1,15`                               | Any value, a value, a range, a list             |
| `*/10`, `8-18/2`                                      | A step                                          |
| `JAN`, `MON-FRI`                                      | Names of months and days                        |
| `L`                                                   | The last day of the month                       |
| `5L`, `MON#2`                                         | The last Friday, the second Monday of the month |
| `@yearly`, `@monthly`, `@weekly`, `@daily`, `@hourly` | Nicknames                                       |

When both the day of month and the day of week are restricted, either one matches, as in classic cron.

**Time zones.** Cron jobs run in UTC. Set `timeZone` per job, or for every job in the plugin: an IANA
name, `'UTC'`, `'local'`, or an offset such as `'+05:30'`.

**Daylight saving time.** A daily job never runs twice, and is never skipped:

- a local time skipped in spring fires once, right after the gap;
- a local time repeated in autumn fires once, at its first occurrence;
- sub-hourly jobs keep their real-time rhythm.

The engine is public. Use it to validate the schedules your users enter, with the same rules:

```ts
import { parseCron, parseDuration } from '@znight/schedule'

const schedule = parseCron('0 8 * * MON-FRI', { timeZone: 'Europe/Paris' }) // throws ZNIGHT040 when invalid
schedule.next(new Date('2026-10-27T10:00:00Z')) // 2026-10-28T07:00:00.000Z
parseDuration('1.5h') // 5_400_000
```

## Plugin options

`SchedulePlugin.configure(options)`, or a function of the container:

| Option           | Default | Description                                                                        |
| ---------------- | ------- | ---------------------------------------------------------------------------------- |
| `enabled`        | `true`  | `false` schedules nothing (web-only replicas); the registry can still trigger jobs |
| `timeZone`       | `'UTC'` | Default zone of cron jobs                                                          |
| `lock`           | none    | A lock store, or `{ store, ttl, keyPrefix, owner }`                                |
| `jobs`           | none    | Overrides by job name, validated at boot (below)                                   |
| `drainTimeoutMs` | `4000`  | Maximum wait for running jobs on shutdown                                          |
| `clock`          | system  | Time source and timers: a test clock in tests                                      |

An entry of `jobs` can set `enabled`, `cron`, `timeZone`, `every`, `delay`, `overlap`, `lock` and
`maxDuration`.

```ts
SchedulePlugin.configure(container => {
  const config = container.get(ScheduleConfig)
  return {
    enabled: config.enabled, // SCHEDULE_ENABLED=false on web-only replicas
    lock: { store: new PostgresLockStore(container.get(Database)), ttl: '30s' }, // a recipe: see below
    jobs: { 'digest.daily': { cron: config.digestCron } }, // validated at boot
  }
})
```

Put `SchedulePlugin` before `HttpPlugin`. Plugins stop in reverse order: the server stops taking requests
first, then the running jobs are drained.

## One runner across instances

Without a lock store, every instance runs every job. That is right for a single instance, and for work
that each instance must do.

With several replicas, give the plugin a store they share. Jobs are then locked by default, and each
occurrence runs once across the fleet. `lock: false` opts a job out. A job with `lock: true` and no store
fails the boot ([`ZNIGHT043`](/reference/error-codes#znight043)).

| Store                                                                                       | For                                                |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `memoryLockStore()`                                                                         | A single process, and tests                        |
| [`postgres-lock-store.ts`](../../packages/schedule/test/integration/postgres-lock-store.ts) | A tested Postgres recipe to copy into your project |
| [`redis-lock-store.ts`](../../packages/schedule/test/integration/redis-lock-store.ts)       | A tested Redis recipe to copy into your project    |

To write another one, implement one method: `acquire(key, { owner, occurrence, ttlMs })` claims an
occurrence and returns a lease to extend and release. The
[package README](../../packages/schedule/README.md) describes the contract, and the conformance scenarios
a store must pass.

## Dynamic jobs

Inject `SchedulerRegistry` to list, trigger, pause and reschedule the decorated jobs, or to add jobs at
runtime:

```ts
import { Injectable, type OnReady } from '@znight/core'
import { SchedulerRegistry } from '@znight/schedule'

@Injectable()
export class MonitorScheduler implements OnReady {
  constructor(
    private readonly registry: SchedulerRegistry,
    private readonly monitors: MonitorRepository,
    private readonly prober: Prober,
  ) {}

  async onReady(): Promise<void> {
    for (const monitor of await this.monitors.all()) {
      this.registry.addInterval(`monitor.${monitor.id}`, monitor.every, ctx => this.prober.probe(monitor, ctx), {
        maxDuration: '10s',
      })
    }
  }
}
```

`registry.trigger(name)` runs a job now, through the whole pipeline: overlap, lock, scope and hooks. It
resolves with the result of the run, so an admin endpoint takes a few lines.

### External schedulers {#external-schedulers}

`registry.runDue(date)` lets another scheduler drive your `@Cron()` jobs: a Kubernetes `CronJob`, Cloud Scheduler, or
the Cron Triggers of [Cloudflare Workers](/guide/cloudflare-workers#cron-triggers), where `createWorker()` calls it for
you. It runs the jobs whose own schedule, in their own time zone, falls in the minute of `date`:

```ts
const results = await registry.runDue(new Date())
const failed = results.filter(result => result.outcome === 'failed')
```

- It works without `app.start()` and with `enabled: false`. Paused and disabled jobs do not run, and intervals and
  timeouts are never due.
- It resolves with one result per due job, and never rejects because a job failed.
- An occurrence runs once per process. When several processes may be called for the same minute, use a
  [lock store](#one-runner-across-instances).

## Observability and testing

Every occurrence goes through the `schedule:run` hook of `@znight/core`.
[`@znight/observability`](/packages/observability#scheduled-runs) turns it into logs, metrics and traces.

In tests, `SchedulePlugin.configure({ enabled: false })` keeps the schedule quiet. You can still run a job
on demand:

```ts
import { SchedulePlugin, SchedulerRegistry } from '@znight/schedule'
import { TestApp } from '@znight/testing'

test('a manual run goes through the whole pipeline', async () => {
  await using app = await TestApp.create({
    metadata,
    plugins: [SchedulePlugin.configure({ enabled: false })],
    overrides: [[Mailer, new FakeMailer()]],
  })
  const result = await app.get(SchedulerRegistry).trigger('digest.daily')
  expect(result.outcome).toBe('completed')
})
```

To test the schedule itself, use a virtual clock: `createTestClock(start)` of
`@znight/schedule/testing`. Time moves only when the test advances it, and advancing waits for the runs it
started. A run that makes no progress for 1 000 ms of real time is no longer waited for
(`settleTimeoutMs`). See [Testing jobs](/guide/scheduling#testing) and the
[package README](../../packages/schedule/README.md).

## Coming from `@nestjs/schedule`

| `@nestjs/schedule`                     | `@znight/schedule`                                               |
| -------------------------------------- | ---------------------------------------------------------------- |
| `ScheduleModule.forRoot()`             | `SchedulePlugin.configure()`                                     |
| `@Cron(expr, { name, timeZone })`      | `@Cron(expr, { name, timeZone, overlap, lock, ... })`            |
| `CronExpression.EVERY_DAY_AT_MIDNIGHT` | `'@daily'` or `'0 0 * * *'`                                      |
| `@Interval('name', 10000)`             | `@Interval('10s', { name })`                                     |
| `@Timeout('name', 5000)`               | `@Timeout('5s', { name })`                                       |
| `schedulerRegistry.getCronJob(name)`   | `registry.get(name)`: `pause`, `resume`, `reschedule`, `trigger` |
| Overlapping runs, server time zone     | `overlap: 'skip'` and UTC by default                             |
| No distributed lock                    | a lock store: one runner per occurrence                          |

## Diagnostics

| Code                                            | Meaning                                                                             |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| [`ZNIGHT040`](/reference/error-codes#znight040) | Invalid schedule: cron expression, duration, time zone, options or signature        |
| [`ZNIGHT041`](/reference/error-codes#znight041) | Two jobs share a name                                                               |
| [`ZNIGHT042`](/reference/error-codes#znight042) | Unknown job name (`jobs` override, `registry.trigger` / `remove`)                   |
| [`ZNIGHT043`](/reference/error-codes#znight043) | A job requires a lock but the plugin has no lock store                              |
| [`ZNIGHT044`](/reference/error-codes#znight044) | The reason of an aborted run's `ctx.signal` (timeout, lost lock, removal, shutdown) |
