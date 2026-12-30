import type { Application } from '@znight/core'
import type { HttpPlugin } from '@znight/http'
import type { HonoAdapter } from '@znight/http/hono'
import type { JobRunResult, ScheduledJob, SchedulePluginInstance } from '@znight/schedule'

import { invalidSetup } from './errors.ts'

/** The part of the `ExecutionContext` of Cloudflare that a Worker uses. */
export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void
}

/** The part of the `ScheduledController` of Cloudflare that a Worker uses. */
export interface WorkerScheduledController {
  /** When the trigger was due, in epoch milliseconds. */
  readonly scheduledTime: number
  /** The expression of the trigger, as written in `wrangler.jsonc`. */
  readonly cron: string
}

/** The handlers of {@link createWorker}: only those whose plugin the application has. */
export interface WorkerHandlers {
  /** With `HttpPlugin`: answers a request. */
  readonly fetch?: (request: Request, env: unknown, context: WorkerExecutionContext) => Response | Promise<Response>
  /** With `SchedulePlugin`: runs the `@Cron` jobs due at the minute of the trigger; rejects when one failed. */
  readonly scheduled?: (controller: WorkerScheduledController) => Promise<void>
}

/**
 * The default export of a Cloudflare Worker, from an application that is created but **not started**
 * (never call `app.start()` on Workers).
 *
 * ```ts
 * const app = await createApplication({
 *   plugins: [CloudflarePlugin.configure(), SchedulePlugin.configure(), HttpPlugin.configure({ adapter: honoAdapter() })],
 * })
 *
 * export default createWorker(app)
 * ```
 *
 * - `fetch`, with `HttpPlugin` and `honoAdapter()`: `ctx.ip` is the address given by Cloudflare, and the
 *   Worker stays alive until the scope of the request is disposed of;
 * - `scheduled`, with `SchedulePlugin`: a Cron Trigger runs the `@Cron` jobs whose own schedule, in
 *   their own time zone, has an occurrence in the minute of the trigger.
 *
 * Spread the result to add a handler: `export default { ...createWorker(app), email }`.
 *
 * @throws ZNIGHT080 when the application cannot run on Workers: neither plugin, an adapter without
 * `fetch`, or `@Interval` / `@Timeout` jobs, which would never run.
 */
export function createWorker(app: Application): WorkerHandlers {
  const http = app.getPlugin<HttpPlugin>('http')
  const schedule = app.getPlugin<SchedulePluginInstance>('schedule')
  if (http === undefined && schedule === undefined) {
    throw invalidSetup('createWorker(): the application has neither HttpPlugin nor SchedulePlugin: nothing to run', [
      'Add HttpPlugin.configure({ adapter: honoAdapter() }) to the plugins of createApplication()',
    ])
  }
  return {
    ...(http === undefined ? undefined : { fetch: fetchHandler(http) }),
    ...(schedule === undefined ? undefined : { scheduled: scheduledHandler(app, schedule) }),
  }
}

function fetchHandler(http: HttpPlugin): NonNullable<WorkerHandlers['fetch']> {
  const adapter = http.adapter as Partial<HonoAdapter> & { readonly name: string }
  if (typeof adapter.fetch !== 'function') {
    throw invalidSetup(`createWorker(): the "${adapter.name}" HTTP adapter cannot answer the requests of a Worker`, [
      "Use the Hono adapter: HttpPlugin.configure({ adapter: honoAdapter() }), from '@znight/http/hono'",
    ])
  }
  const answer = adapter.fetch
  // Cloudflare always sets cf-connecting-ip, a client cannot forge it
  return (request, env, context) =>
    answer(request, env, context, { remoteAddress: request.headers.get('cf-connecting-ip') ?? undefined })
}

function scheduledHandler(
  app: Application,
  schedule: SchedulePluginInstance,
): NonNullable<WorkerHandlers['scheduled']> {
  const { registry } = schedule
  refuseTimers(registry.jobs())
  return async controller => {
    const runs = await registry.runDue(controller.scheduledTime)
    if (runs.length === 0) {
      // expected with a time zone: the trigger lists every UTC hour that may match
      app.logger.debug(`Cloudflare: no job is due at ${new Date(controller.scheduledTime).toISOString()}`, {
        trigger: controller.cron,
      })
    }
    const failed = runs.filter(run => run.outcome === 'failed')
    if (failed.length > 0) throw failure(failed)
  }
}

/** Intervals and timeouts need a timer that outlives the requests: they would never run. */
function refuseTimers(jobs: readonly ScheduledJob[]): void {
  const timers = jobs.filter(job => job.kind !== 'cron' && job.state !== 'disabled')
  if (timers.length === 0) return
  const names = timers.map(job => `'${job.name}' (${job.schedule})`).join(', ')
  throw invalidSetup(`createWorker(): ${names} would never run: Cloudflare Workers has no timer between two requests`, [
    'Make it a @Cron() job, run by a Cron Trigger of wrangler.jsonc (every minute at most)',
    `Or disable it there: SchedulePlugin.configure({ jobs: { '${timers[0]?.name}': { enabled: false } } })`,
  ])
}

/** What the handler rejects with, so that Cloudflare reports the trigger as failed. */
function failure(failed: readonly JobRunResult[]): unknown {
  const [first] = failed
  if (failed.length === 1) return first?.error
  return new AggregateError(
    failed.map(run => run.error),
    `${failed.length} jobs failed: ${failed.map(run => run.job).join(', ')}`,
  )
}
