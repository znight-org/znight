---
description: Run scheduled work in production with Znight - choosing a trigger, cooperative jobs, dynamic jobs, time zones and daylight saving time, one runner across instances with Postgres and Redis lock stores, graceful shutdown, testing on a virtual clock and observability.
---

# Scheduling

With [`@znight/schedule`](/packages/schedule), a job is a method with a schedule:

```ts [src/digest/digest.jobs.ts (simplified)]
import { Cron, type JobContext } from '@znight/schedule'

export class DigestJobs {
  constructor(private readonly mailer: Mailer) {}

  /** 08:00 in Paris, Monday to Friday. */
  @Cron('0 8 * * MON-FRI', { name: 'digest.daily', timeZone: 'Europe/Paris' })
  async sendDaily(ctx: JobContext): Promise<void> {
    await this.mailer.send(digestOf(ctx.scheduledAt))
  }
}
```

Add the plugin, and the job runs:

```ts [src/main.ts]
import { SchedulePlugin } from '@znight/schedule'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({ plugins: [SchedulePlugin.configure()] })
await app.start()
```

The compiler checks the expression. `'0 25 * * *'` fails the build: _hour 25 is out of range (0-23)_.

The rest of this page is about running jobs **in production**:

- [write a job](#writing-jobs) that stops cleanly and can run twice;
- [create jobs at runtime](#dynamic-jobs), from your data;
- deal with [time zones](#time-zones);
- [run several instances](#instances) without running a job twice;
- [test](#testing) and [observe](#observability) your jobs.

The options and the cron syntax are in the [package reference](/packages/schedule).

::: info Where the samples come from
They are files of [`examples/uptime-monitor`](/examples#uptime-monitor), an application that you can run. It checks
websites with one job per monitor, sends a digest on weekdays, and purges old results at night.
:::

## Choose a trigger {#triggers}

| You need                                         | Use                                                     |
| ------------------------------------------------ | ------------------------------------------------------- |
| A time of the day: 08:00 in Paris on weekdays    | `@Cron(expression, { timeZone })`                       |
| A period: every minute, every six hours          | `@Interval(every)`                                      |
| Once, shortly after the start                    | `@Timeout(delay)`                                       |
| Schedules that come from your data or your users | [`SchedulerRegistry`](#dynamic-jobs)                    |
| Retries, or work that must survive a crash       | A message, with [`@znight/messaging`](/guide/messaging) |

```ts [src/status/status.cache.ts (simplified)]
import { Interval, type JobContext, Timeout } from '@znight/schedule'

/** No @Injectable(): a class with jobs becomes a singleton provider, injectable like any other. */
export class StatusCache {
  #snapshot: StatusSnapshot | undefined

  constructor(private readonly results: ProbeResultRepository) {}

  /** Every minute (at hh:mm:00, on every instance), and once when the scheduler starts. */
  @Interval('1m', { name: 'status-cache.refresh', lock: false, runOnStart: true })
  async refresh(ctx: JobContext): Promise<void> {
    const rows = await this.results.statuses(new Date(ctx.scheduledAt.getTime() - DAY))
    this.#snapshot = toSnapshot(rows, ctx.scheduledAt)
  }

  /** Once, 2 s after the scheduler started: the first probes have run by then. */
  @Timeout('2s', { name: 'status-cache.warm', lock: false })
  warm(ctx: JobContext): Promise<void> {
    return this.refresh(ctx)
  }

  get snapshot(): StatusSnapshot | undefined {
    return this.#snapshot
  }
}
```

- **Name your jobs.** The name identifies the job in logs, metrics and locks. Without one, it is
  `<Class>.<method>`, which changes when you rename the class.
- **Intervals do not depend on when the process started.** `'1m'` runs at hh:mm:00, and `'6h'` at 00:00, 06:00, 12:00
  and 18:00 UTC. All your instances agree, and a deployment never delays a job, unlike `setInterval`.
- **Arguments are constants**, because the compiler checks them. For a value that changes with the environment, see
  [per-deployment schedules](#per-deployment-schedules).

## Write cooperative jobs {#writing-jobs}

### Use the occurrence, not the clock {#occurrence}

`ctx.scheduledAt` is the time at which the run was planned, its **occurrence**. Compute everything from it, and never
from `new Date()`:

- a run that starts late still works on the right period;
- if you use the occurrence as a key when you write, running it twice changes nothing;
- your tests choose the date, and get the same result each time.

```ts [src/digest/digest.jobs.ts (excerpt)]
@Cron('0 8 * * MON-FRI', { name: 'digest.daily', timeZone: 'Europe/Paris', maxDuration: '10m' })
async sendDaily(ctx: JobContext): Promise<void> {
  const until = ctx.scheduledAt // the occurrence, never `new Date()`
  // since the previous occurrence of the job's own schedule: Monday's digest covers the weekend
  const job = this.registry.get(ctx.job)
  const since = (job === undefined ? undefined : previousRun(job, until)) ?? new Date(until.getTime() - DAY)

  const report = await this.reports.build({ since, until, signal: ctx.signal })
  // one e-mail per occurrence (the outbox ignores a key it already has)
  await this.mailer.send(digestMail(report, this.config.recipients, `${ctx.job}:${until.toISOString()}`))
}
```

### Pass the signal {#signal}

Znight cannot stop your code by force: JavaScript has no way to stop a promise. Instead, it aborts `ctx.signal`, and
your job must react. Pass the signal to `fetch` and to your database driver, and check it between two steps.

`ctx.signal.reason` is a `JobAbortedError`, whose own `reason` says why:

| `reason`    | The run is aborted because                                        |
| ----------- | ----------------------------------------------------------------- |
| `timeout`   | It takes longer than `maxDuration`                                |
| `shutdown`  | The application stops                                             |
| `lock-lost` | The [lock](#with-lock) could not be renewed                       |
| `removed`   | The job was removed with `registry.remove(name, { abort: true })` |

This job deletes old rows in batches, and checks the signal before each batch:

```ts [src/maintenance/purge.jobs.ts (excerpt)]
import type { JobContext } from '@znight/schedule'

import { Cron, JobAbortedError } from '@znight/schedule'

export class PurgeJobs {
  constructor(
    private readonly results: ProbeResultRepository,
    private readonly config: ProbesConfig,
    private readonly logger: Logger,
  ) {}

  /** 6 fields: 03:30:00, in the plugin's zone. Batches keep the table available. */
  @Cron('0 30 3 * * *', { name: 'probes.purge', maxDuration: '10m' })
  async purge(ctx: JobContext): Promise<void> {
    const before = new Date(ctx.scheduledAt.getTime() - this.config.retentionDays * DAY)
    let deleted = 0
    for (;;) {
      // shutdown: stop at a batch boundary, the next night resumes
      if (isShutdown(ctx.signal)) {
        this.logger.info('Probe results purge interrupted by the shutdown', { deleted })
        return
      }
      ctx.signal.throwIfAborted() // timeout, lost lease: fail the run (logs, metrics)
      const batch = await this.results.purgeBatch(before, this.config.purgeBatchSize)
      deleted += batch
      if (batch < this.config.purgeBatchSize) break
    }
  }
}

function isShutdown(signal: AbortSignal): boolean {
  return signal.aborted && signal.reason instanceof JobAbortedError && signal.reason.reason === 'shutdown'
}
```

This one passes the signal to `fetch`. A timeout is recorded as a failure of the website. A shutdown is not, because
the website is not to blame:

```ts [src/monitors/probe.service.ts (excerpt)]
try {
  ;({ status } = await this.prober.probe({ url: monitor.url, signal: ctx.signal }))
} catch (cause) {
  const aborted = abortReason(ctx.signal) // JobAbortedError.reason
  if (aborted !== undefined && aborted !== 'timeout') return // shutdown, removed, lock-lost
  error = aborted === 'timeout' ? `No answer within ${monitor.timeoutMs} ms` : describeError(cause)
}
```

### Bound runs and overlaps {#overlap}

**`maxDuration`** aborts the signal after a duration. If the run ignores its signal, it goes on, and the job still
counts as running.

**`overlap`** says what to do when it is time to run again, but the previous run is not finished:

| `overlap`          | Effect                                               |
| ------------------ | ---------------------------------------------------- |
| `'skip'` (default) | Skips the new run, and logs a warning                |
| `'queue'`          | Runs it after the current one. At most one run waits |
| `'allow'`          | Runs both at the same time, without lock             |

## Dynamic jobs {#dynamic-jobs}

When the schedules live in your data, such as one job per monitor or per customer, add the jobs at runtime with the
injectable `SchedulerRegistry`:

```ts [src/monitors/monitor.scheduler.ts (simplified)]
import { Injectable, type OnReady } from '@znight/core'
import { Interval, type JobContext, type ScheduledJob, SchedulerRegistry } from '@znight/schedule'

@Injectable()
export class MonitorScheduler implements OnReady {
  constructor(
    private readonly registry: SchedulerRegistry,
    private readonly monitors: MonitorRepository,
    private readonly probes: ProbeService,
  ) {}

  async onReady(): Promise<void> {
    await this.sync()
  }

  /** Dynamic jobs are neither persisted nor shared: every instance reconciles with the database. */
  @Interval('30s', { name: 'monitors.sync', lock: false })
  async sync(): Promise<void> {
    const monitors = await this.monitors.all()
    const wanted = new Set(monitors.map(monitor => monitorJobName(monitor.id)))
    for (const job of this.registry.jobs()) {
      if (monitorIdOf(job.name) !== undefined && !wanted.has(job.name)) this.registry.remove(job.name, { abort: true })
    }
    for (const monitor of monitors) if (!this.registry.has(monitorJobName(monitor.id))) this.#schedule(monitor)
  }

  #schedule(monitor: Monitor): ScheduledJob {
    const name = monitorJobName(monitor.id) // 'monitor.42': logs, metrics, lock key
    const probe = (ctx: JobContext): Promise<void> => this.probes.run(monitor, ctx)
    const options = { maxDuration: monitor.timeoutMs } // ctx.signal aborts after the monitor's timeout
    return 'every' in monitor.schedule
      ? this.registry.addInterval(name, monitor.schedule.every, probe, options)
      : this.registry.addCron(name, monitor.schedule.cron, probe, { ...options, timeZone: monitor.schedule.timeZone })
  }
}
```

**Nothing is saved.** Dynamic jobs, pauses and new schedules belong to one process. That is why this class rebuilds
its jobs from the database at `onReady`, and compares again every 30 seconds: another instance may have added a
monitor.

**Names must be unique**, among all the jobs. A prefix such as `monitor.` makes the jobs of a kind easy to find.

### Validate the schedules of your users {#user-schedules}

The compiler cannot check a schedule typed by a user. `parseCron()` and `parseDuration()` apply the same rules at
runtime, and throw the same messages. Call them in your schema:

```ts [src/monitors/monitor.schemas.ts (simplified)]
import { parseCron, parseDuration } from '@znight/schedule'
import { z } from 'zod'

const Duration = z.union([z.number(), z.string()]).transform((value, ctx) => {
  try {
    return parseDuration(value) // '30s' → 30_000
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: messageOf(error) })
    return z.NEVER
  }
})

export const CreateMonitor = z
  .object({
    name: z.string(),
    url: z.url(),
    every: Duration.optional(),
    cron: z.string().optional(),
    timeZone: z.string().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.cron === undefined) return
    try {
      parseCron(input.cron, { timeZone: input.timeZone ?? 'UTC' })
    } catch (error) {
      // "Invalid cron expression '0 25 * * *': hour 25 is out of range (0-23)"
      ctx.addIssue({ code: 'custom', path: ['cron'], message: messageOf(error) })
    }
  })
```

## Time zones and daylight saving time {#time-zones}

A cron expression is read in the `timeZone` of the job, else in the one of the plugin, else in **UTC**. The zone of
the machine does not matter: your laptop and your server run the job at the same time.

```ts
// 08:00 in Paris: 07:00Z in winter (CET), 06:00Z in summer (CEST)
@Cron('0 8 * * MON-FRI', { name: 'digest.daily', timeZone: 'Europe/Paris' })

// no zone: the plugin's (SchedulePlugin.configure({ timeZone: 'Europe/Paris' })), UTC by default
@Cron('0 30 3 * * *', { name: 'probes.purge' })
```

**A daily job runs exactly once a day**, even when the clocks change:

| When the clocks change          | What happens                           | Example: `30 2 * * *` in Paris      |
| ------------------------------- | -------------------------------------- | ----------------------------------- |
| In spring, 02:30 does not exist | The job runs once, right after the gap | On 2027-03-28, at 03:00             |
| In autumn, 02:30 exists twice   | The job runs the first time only       | On 2026-10-25, at 02:30 summer time |

A job that runs every hour or more often keeps its rhythm: `*/30 * * * *` still runs every 30 minutes of real time.

`timeZone` accepts a name such as `'Europe/Paris'`, `'UTC'`, or an offset such as `'+05:30'`. A typo fails the build,
with a suggestion. `'local'` uses the zone of the machine: avoid it on a server.

To see when a job will run, ask for its next runs:

```ts
parseCron('0 8 * * MON-FRI', { timeZone: 'Europe/Paris' }).nextRuns(5, new Date('2027-03-26T00:00:00Z'))
```

### Per-deployment schedules {#per-deployment-schedules}

You may want the digest every hour in staging. Override the schedule from your configuration, with the `jobs` option
of the plugin:

```ts [src/plugins.ts (excerpt)]
SchedulePlugin.configure(container => {
  const schedule = container.get(ScheduleConfig)
  return {
    timeZone: schedule.timeZone, // SCHEDULE_TIME_ZONE
    // DIGEST_CRON replaces the decorator's expression (the zone stays Europe/Paris)
    jobs: schedule.digestCron === undefined ? {} : { 'digest.daily': { cron: schedule.digestCron } },
  }
})
```

You can override `cron` and `timeZone` for a cron job, `every` for an interval, and `delay` for a timeout.

Overrides are checked at boot. An invalid expression is [`ZNIGHT040`](/reference/error-codes#znight040), and an unknown
job name is [`ZNIGHT042`](/reference/error-codes#znight042).

## Run several instances {#instances}

### Without a lock store {#without-lock}

Every instance runs every job. With three replicas, the digest is sent three times.

This is fine with a single instance, or for work that each instance must do, such as refreshing its own cache.

### With a lock store {#with-lock}

Give the plugin a store that all the instances share. Each occurrence then runs on **one instance only**. For the jobs
that every instance must run, set `lock: false`:

```ts [src/plugins.ts (excerpt)]
SchedulePlugin.configure((container): SchedulePluginOptions => {
  const schedule = container.get(ScheduleConfig)
  return {
    enabled: schedule.enabled, // SCHEDULE_ENABLED=false on replicas that only serve HTTP
    lock: {
      store: new PostgresLockStore(container.get<Database>('Database')),
      ttl: parseDuration(schedule.lockTtl), // '30s' by default
    },
    drainTimeoutMs: schedule.drainTimeoutMs,
  }
})
```

Copy the [Postgres](#postgres-lock-store) or the [Redis](#redis-lock-store) store below in your application.

**What a lock guarantees:**

- An occurrence never runs twice, even when the clocks of the instances differ.
- If the store does not answer, the job does not run.
- If an instance crashes during a run, another one can run the next occurrence after one `ttl`, 30 s by default.

**What it does not guarantee:**

- An occurrence lost in a crash is not run again. For work that must never be lost, publish a
  [message](/guide/messaging).
- `@Timeout` and `runOnStart` run once per process, not once for all the instances.

::: details How it works: leases and occurrences
A store has one method, `acquire(key, { owner, occurrence, ttlMs })`. It returns a **lease**, which the plugin renews
every `ttl / 3` while the job runs. If the renewal fails, the run is aborted with `lock-lost`.

The store accepts a claim only when no lease is live, **and** when the occurrence is later than all the ones claimed
before. This second condition matters. Imagine two instances whose clocks differ by 300 ms:

1. the first one claims "08:00", sends the digest in 50 ms, and releases the lease;
2. the second one arrives late. The lease is free, but "08:00" was already claimed, so it is refused.

With a plain mutex, the digest would be sent twice. Since occurrences only increase, `ctx.scheduledAt` can also serve
as a fencing token for your own writes.
:::

### Deployment topologies {#topologies}

| You run                                         | Settings                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| One instance                                    | No store                                                           |
| Several replicas that all run jobs              | A store. The simplest choice                                       |
| Some replicas for HTTP, and others for the jobs | A store, and `enabled: false` on the HTTP replicas. For heavy jobs |
| An external scheduler that calls your app       | `enabled: false`, and [`runDue()`](#external-schedulers)           |

- **During a deployment**, old and new versions run together. With a store, no job runs twice.
- **With `enabled: false`**, jobs are not scheduled, but you can still run them with `trigger()`. Keep the store on
  these replicas, since a manual run also takes the lock.
- **A pause applies to one instance.** To stop a job everywhere, override it with `enabled: false` in `jobs`, and
  redeploy.
- **The default `ttl` of 30 s suits most jobs.** A shorter one gives a faster takeover after a crash, with more
  requests to the store.

### External schedulers {#external-schedulers}

A serverless platform has no process to keep the time between two runs. Let its scheduler (Cloud Scheduler,
EventBridge, a Kubernetes `CronJob`) call a protected route every minute, and call `registry.runDue(new Date())` there.
Your `@Cron()` jobs run as usual, each on its own schedule and in its own time zone.
See the [reference](/packages/schedule#external-schedulers).

On [Cloudflare Workers](./cloudflare-workers#cron-triggers), `createWorker()` does it for you.

### Postgres lock store {#postgres-lock-store}

The store keeps one row per job. It uses the clock of the database, so the clocks of your instances do not matter.

Copy the file into your application, and create its table in a migration:

```ts [src/db/migrations.ts (excerpt)]
import { POSTGRES_LOCK_TABLE } from '../schedule/postgres-lock-store.js'

export const MIGRATIONS: readonly Migration[] = [
  // ...the application's tables
  { id: '0002_schedule_locks', sql: POSTGRES_LOCK_TABLE },
]
```

```ts [src/schedule/postgres-lock-store.ts]
import type { LockClaim, LockLease, ScheduleLockStore } from '@znight/schedule'

import { randomUUID } from 'node:crypto'

/** What the store needs from a Postgres client: a parameterized query returning its rows. */
export interface PostgresQuery {
  query(sql: string, params: readonly unknown[]): Promise<readonly unknown[]>
}

/** The table of the leases: one row per job (create it in a migration). */
export const POSTGRES_LOCK_TABLE = `CREATE TABLE IF NOT EXISTS znight_schedule_locks (
  key text PRIMARY KEY,
  occurrence bigint NOT NULL,
  owner text NOT NULL,
  token text NOT NULL,
  expires_at timestamptz NOT NULL
)`

/** $1 key, $2 occurrence, $3 owner, $4 token, $5 ttl ms: a row back when the claim is granted. */
const ACQUIRE = `INSERT INTO znight_schedule_locks AS lock (key, occurrence, owner, token, expires_at)
VALUES ($1, $2, $3, $4, clock_timestamp() + $5::double precision * interval '1 millisecond')
ON CONFLICT (key) DO UPDATE
  SET occurrence = excluded.occurrence, owner = excluded.owner, token = excluded.token, expires_at = excluded.expires_at
  WHERE lock.expires_at <= clock_timestamp() AND lock.occurrence < excluded.occurrence
RETURNING token`

/** $1 key, $2 token, $3 ttl ms: a row back while the lease is live. */
const EXTEND = `UPDATE znight_schedule_locks
SET expires_at = clock_timestamp() + $3::double precision * interval '1 millisecond'
WHERE key = $1 AND token = $2 AND expires_at > clock_timestamp()
RETURNING token`

/** $1 key, $2 token: ends a live lease (the occurrence stays claimed). */
const RELEASE = `UPDATE znight_schedule_locks SET expires_at = clock_timestamp()
WHERE key = $1 AND token = $2 AND expires_at > clock_timestamp()`

export class PostgresLockStore implements ScheduleLockStore {
  readonly name = 'postgres'

  constructor(private readonly db: PostgresQuery) {}

  async acquire(key: string, claim: LockClaim): Promise<LockLease | undefined> {
    const token = randomUUID()
    const rows = await this.db.query(ACQUIRE, [key, claim.occurrence, claim.owner, token, claim.ttlMs])
    if (rows.length !== 1) return undefined
    return {
      extend: async ttlMs => (await this.db.query(EXTEND, [key, token, ttlMs])).length === 1,
      release: async () => {
        await this.db.query(RELEASE, [key, token])
      },
    }
  }
}
```

It works with any client that can run a query and return its rows:

```ts
// Bun
import { SQL } from 'bun'
const sql = new SQL(process.env.DATABASE_URL)
const store = new PostgresLockStore({ query: (text, params) => sql.unsafe(text, [...params]) })

// node-postgres
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const store = new PostgresLockStore({ query: async (text, params) => (await pool.query(text, [...params])).rows })
```

::: details If you adapt the SQL

- Keep `clock_timestamp()`. `now()` does not change during a transaction, so a lease would expire at the wrong time.
- Keep the random token. It prevents an instance whose lease expired from touching the lease of the next one.
- Keep the row on release. It remembers the last occurrence.
  :::

### Redis lock store {#redis-lock-store}

The store keeps two keys per job: the lease, and the last occurrence. A Lua script updates both at once. It also works
on Redis Cluster.

```ts [src/schedule/redis-lock-store.ts]
import type { LockClaim, LockLease, ScheduleLockStore } from '@znight/schedule'

/** What the store needs from a Redis client: `EVAL script numkeys key... arg...`. */
export interface RedisEval {
  eval(script: string, keys: readonly string[], args: readonly (string | number)[]): Promise<unknown>
}

/** KEYS[1] = lease, KEYS[2] = last occurrence; ARGV = owner:occurrence, occurrence, ttl ms. */
const ACQUIRE = `local last = redis.call('GET', KEYS[2])
if last and tonumber(last) >= tonumber(ARGV[2]) then return 0 end
if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[3]) then
  redis.call('SET', KEYS[2], ARGV[2])
  return 1
end
return 0`

/** ARGV = owner:occurrence, ttl ms. */
const EXTEND = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 0`

/** ARGV = owner:occurrence. */
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`

export class RedisLockStore implements ScheduleLockStore {
  readonly name = 'redis'

  constructor(private readonly redis: RedisEval) {}

  async acquire(key: string, claim: LockClaim): Promise<LockLease | undefined> {
    const keys = [`{${key}}:lease`, `{${key}}:occurrence`]
    const lease = `${claim.owner}:${claim.occurrence}`
    const acquired = await this.redis.eval(ACQUIRE, keys, [lease, claim.occurrence, claim.ttlMs])
    if (Number(acquired) !== 1) return undefined
    return {
      extend: async ttlMs => Number(await this.redis.eval(EXTEND, keys, [lease, ttlMs])) === 1,
      release: async () => {
        await this.redis.eval(RELEASE, keys, [lease])
      },
    }
  }
}
```

It works with any client that can run a script:

```ts
// Bun (built-in client, no dependency)
import { RedisClient } from 'bun'
const client = new RedisClient(process.env.REDIS_URL)
const store = new RedisLockStore({
  eval: (script, keys, args) => client.send('EVAL', [script, String(keys.length), ...keys, ...args.map(String)]),
})

// ioredis
const redis = new Redis(process.env.REDIS_URL)
const store = new RedisLockStore({ eval: (script, keys, args) => redis.eval(script, keys.length, ...keys, ...args) })
```

Turn on the persistence of Redis (AOF). Otherwise, a restart forgets the last occurrences, and a job could run twice.

### Check a store {#lock-store-conformance}

If you write your own store, test it with the scenarios of `@znight/schedule/testing`, on a real database. They cover
expiry, takeover and concurrent claims:

```ts [test/postgres-lock-store.test.ts (excerpt)]
import { PGlite } from '@electric-sql/pglite'
import { lockStoreScenarios } from '@znight/schedule/testing'
import { afterAll, beforeAll, describe, expect, test as it } from 'bun:test'

describe('PostgresLockStore', () => {
  let client: PGlite
  let store: PostgresLockStore

  beforeAll(async () => {
    client = await PGlite.create()
    await migrate(client) // the application's migrations create the lock table
    store = new PostgresLockStore(pgliteDatabase(client))
  })

  afterAll(() => client.close())

  for (const scenario of lockStoreScenarios) {
    it(scenario.name, async () => {
      await expect(scenario.run(() => store)).resolves.toBeUndefined() // a scenario throws on failure
    })
  }
})
```

## Graceful shutdown {#shutdown}

On `SIGTERM` or `app.stop()`, the scheduler:

1. stops scheduling, and drops the runs that wait;
2. aborts the signal of the running jobs, with the reason `shutdown`;
3. waits for them, for at most `drainTimeoutMs` (4 s by default);
4. gives up on the ones that are still running, and logs a warning. Their locks are not released: they expire, so that
   no other instance starts the job while the old run may still be writing.

List `SchedulePlugin` **before** `HttpPlugin`. Plugins stop in reverse order, so HTTP stops accepting requests before
the jobs end:

```ts [src/plugins.ts (excerpt)]
export function plugins(options: PluginsOptions = {}): Plugin[] {
  return [
    ObservabilityPlugin.configure(/* ... */), // first: its hooks wrap every request and run
    ConfigPlugin.configure(),
    SchedulePlugin.configure(/* ... */), // before HttpPlugin: drains after HTTP stopped
    HttpPlugin.configure(/* ... */),
  ]
}
```

If you raise `drainTimeoutMs`, also raise the timeouts of the application: see
[how long each plugin waits](./deployment#plugin-timeouts).

A process that only runs jobs stays alive as long as the scheduler runs.

## Test scheduled code {#testing}

### Unit tests: a job is a method {#unit-tests}

Call the method, with the dependencies mocked by `TestBed` and the occurrence that you want:

```ts [test/digest.jobs.test.ts (excerpt)]
import { SchedulerRegistry } from '@znight/schedule'
import { createJobContext } from '@znight/schedule/testing'
import { TestBed } from '@znight/testing'

test("reports on the period ending at the run's occurrence", async () => {
  const { instance, mocks } = await TestBed.create(DigestJobs, {
    metadata,
    config: { digest: { recipients: ['ops@example.com'] } },
  })
  mocks.get(SchedulerRegistry).get.mockReturnValue(digestJob()) // its schedule, for the previous occurrence
  mocks.get(ReportService).build.mockResolvedValue(aReport())
  const ctx = createJobContext({ job: 'digest.daily', scheduledAt: new Date('2027-03-29T06:00:00Z') })

  await instance.sendDaily(ctx)

  expect(mocks.get(ReportService).build).toHaveBeenCalledWith({
    since: new Date('2027-03-26T07:00:00Z'), // Friday 08:00 CET: Monday's digest covers the weekend
    until: new Date('2027-03-29T06:00:00Z'),
    signal: ctx.signal,
  })
  expect(mocks.get<Mailer>('Mailer').send).toHaveBeenCalledTimes(1)
})
```

### The schedule on a virtual clock {#test-clock}

To test **when** a job runs, start the application with a test clock. Time moves only when your test calls
`advance()` or `advanceTo()`, which wait for the jobs they start:

```ts [test/digest.schedule.test.ts (excerpt)]
import { SchedulerRegistry } from '@znight/schedule'
import { createTestClock } from '@znight/schedule/testing'

test('runs at 08:00 Paris time on weekdays, across the March 2027 DST switch', async () => {
  const clock = createTestClock('2027-03-26T06:00:00Z') // Friday 07:00 in Paris (CET)
  await using app = await createTestApp({ clock, jobs: onlyJobs('digest.daily') })

  await clock.advanceTo('2027-03-29T07:00:00Z') // Monday 09:00 in Paris (CEST)

  // Friday 08:00 CET (07:00Z) and Monday 08:00 CEST (06:00Z), none on the weekend
  expect((await app.get(OutboxMailer).queued(10)).map(mail => mail.key).toReversed()).toEqual([
    'digest.daily:2027-03-26T07:00:00.000Z',
    'digest.daily:2027-03-29T06:00:00.000Z',
  ])
  expect(app.get(SchedulerRegistry).get('digest.daily')?.nextRun?.toISOString()).toBe('2027-03-30T06:00:00.000Z')
})
```

Two helpers come from [the example](../../examples/uptime-monitor/test/support/app.ts):

- `createTestApp()` starts a `TestApp` with the plugins of `main.ts` and the clock;
- `onlyJobs()` turns the other jobs off. Without it, a test that covers three days would run the jobs of every minute
  thousands of times.

### HTTP and time together {#http-and-clock}

This test creates a monitor over HTTP, then moves the clock:

```ts [test/monitors.http.test.ts (excerpt)]
test("bounds a probe with the monitor's timeout", async () => {
  const prober = new FakeProber().answer(TARGET, 'hang') // never answers until its signal aborts
  const clock = createTestClock('2027-01-04T09:00:00Z', { settleTimeoutMs: 200 })
  await using app = await createTestApp({ clock, prober, jobs: onlyJobs() })
  await app.inject({
    method: 'POST',
    url: '/monitors',
    headers: admin,
    body: { name: 'Slow', url: TARGET, every: '1m', timeout: '5s' },
  })

  await clock.advance('1m') // the probe starts at 09:01:00 and hangs
  await clock.advance('5s') // maxDuration: ctx.signal aborts, and fetch with it

  expect(prober.requests[0]?.signal.reason).toMatchObject({ name: 'JobAbortedError', reason: 'timeout' })
})
```

Here, the job never ends by itself. `advance()` waits for such a run for one second of real time, then goes on. Lower
`settleTimeoutMs`, as above, to make these tests faster.

### Several instances in one process {#instances-in-tests}

Two `TestApp`s with the same database and the same clock behave like two replicas:

```ts [test/single-runner.test.ts (excerpt)]
const database = await PGlite.create()
const clock = createTestClock('2027-01-04T09:00:00Z', { settleTimeoutMs: 200 })
const setup = {
  clock,
  prober,
  database,
  jobs: onlyJobs(),
  env: { SCHEDULE_LOCK_TTL: '2s', SCHEDULE_DRAIN_TIMEOUT_MS: '100' },
}
const first = await createTestApp(setup) // the database is a value: no application closes it
// ...a monitor created through `first`, scheduled by `second` from the database at its start
const second = await createTestApp(setup)

await clock.advance('2m')

expect(prober.requests).toHaveLength(4) // one probe per occurrence, not two
```

The [test of the example](../../examples/uptime-monitor/test/single-runner.test.ts) also covers a crash and the takeover
by the other instance.

### Build-time checks {#build-checks}

You can also test that a mistake fails the build. `compile()` of `@znight/compiler` returns the errors that
`znight build` prints: see [`build-check.test.ts`](../../examples/uptime-monitor/test/build-check.test.ts).

## Observe and operate {#observability}

### Logs, metrics and traces {#logs-metrics-traces}

With [`@znight/observability`](/guide/observability), each run gets a log entry, metrics and a trace:

```txt
{"level":30,"msg":"job completed","job":"monitor.1","runId":"a9512f88-…","trigger":"schedule","scheduledAt":"2026-10-28T11:10:00.000Z","durationMs":245.1,"lateMs":41}
```

| Message            | Level   | Meaning                          |
| ------------------ | ------- | -------------------------------- |
| `job completed`    | `info`  | The run succeeded                |
| `job failed`       | `error` | It threw an error                |
| `job skipped`      | `warn`  | The previous run is not finished |
| `job not acquired` | `debug` | Another instance has the lock    |

Everything that your job logs carries its `job` and `runId`. The metrics are listed in the
[reference](/packages/observability#scheduled-jobs-websockets-and-application-events).

**Alert when a job has not succeeded for too long.** Take the maximum over the instances, since any of them may have
run it:

```yaml
- alert: DigestNotSent
  expr: time() - max(schedule_last_success_timestamp_seconds{job="digest.daily"}) > 26 * 3600
```

For a job that does not run on weekends, enable this alert on weekdays only.

### Health checks {#health}

A `/health` route can also list the jobs that keep failing. This provider listens to the `schedule:run` hook, and
reports the jobs that missed two occurrences in a row:

```ts [src/health/job-health.ts (simplified)]
import { type Application, type Hooks, Injectable, type OnStart, type OnStop } from '@znight/core'
import { SCHEDULE_PLUGIN_NAME, type SchedulePluginInstance, SchedulerRegistry } from '@znight/schedule'

@Injectable()
export class JobHealth implements OnStart, OnStop {
  readonly #lastSuccess = new Map<string, number>()
  #since = 0
  #unsubscribe: (() => void) | undefined

  constructor(
    private readonly app: Application,
    private readonly hooks: Hooks,
    private readonly registry: SchedulerRegistry,
  ) {}

  /** Providers start before the scheduler arms anything: no occurrence is missed. */
  onStart(): void {
    this.#since = this.#now()
    this.#unsubscribe = this.hooks.on('schedule:run', event => {
      // not-acquired: another instance claimed the occurrence
      if (event.outcome === 'completed' || event.outcome === 'not-acquired') {
        this.#lastSuccess.set(event.job, Math.max(event.scheduledAt, this.#lastSuccess.get(event.job) ?? 0))
      }
    })
  }

  onStop(): void {
    this.#unsubscribe?.()
  }

  /** Armed jobs (not paused, done or disabled) that missed two occurrences in a row. */
  overdue(): string[] {
    const now = this.#now()
    return this.registry
      .jobs()
      .filter(job => job.kind !== 'timeout' && job.nextRun !== undefined)
      .filter(job => {
        const [, second] = job.nextRuns(2, new Date(this.#lastSuccess.get(job.name) ?? this.#since))
        return second !== undefined && second.getTime() < now
      })
      .map(job => job.name)
  }

  /** The scheduler clock: virtual in tests. */
  #now(): number {
    return this.app.getPlugin<SchedulePluginInstance>(SCHEDULE_PLUGIN_NAME)?.clock?.now() ?? Date.now()
  }
}
```

Answer `200` even when a job is late. With a `503`, your platform would restart the instance, which does not fix the
job.

### Admin endpoints {#admin-endpoints}

To list, run and pause your jobs, write a controller that uses the registry, and protect it with your guards:

```ts [src/schedule/jobs.controller.ts (excerpt)]
import { Controller, Get, HttpCode, NotFoundException, Param, Post } from '@znight/http'
import { type ScheduledJob, SchedulerRegistry } from '@znight/schedule'

@Controller('/admin/jobs')
@Roles(['admin'])
export class JobsController {
  constructor(private readonly registry: SchedulerRegistry) {}

  @Get()
  list(): JobView[] {
    return this.registry.jobs().map(toJobView) // name, schedule, state, running, nextRun, lastRun
  }

  @Post('/:name/run')
  @HttpCode(202)
  run(@Param('name') name: string): { readonly job: string; readonly accepted: true } {
    const job = this.#find(name)
    void job.trigger() // own scope and lock; never rejects for a job failure; the response does not wait
    return { job: job.name, accepted: true }
  }

  @Post('/:name/pause')
  pause(@Param('name') name: string): JobView {
    const job = this.#find(name)
    job.pause() // this instance only; a run in flight goes on
    return toJobView(job)
  }

  #find(name: string): ScheduledJob {
    const job = this.registry.get(name)
    if (job === undefined) throw new NotFoundException(`Unknown job "${name}"`)
    return job
  }
}
```

A manual run follows the same rules as the others: it is skipped when the job is already running, and it takes the
lock.

## Limits {#limits}

- **No history, no retry, no catch-up.** A run missed while no instance was up is lost. Publish a
  [message](/guide/messaging) for work that must survive a failure.
- **A crash loses the current run.** Write jobs that finish what the previous one left: the purge deletes everything
  that is too old, not one day of data.
- **Dynamic jobs and pauses are not shared** between instances.
- **Lock stores are files to copy**, not part of the package.
