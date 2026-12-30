/** `createWorker()`: the handlers of an application, and the setups that cannot run on Workers. */
import type { ZnightError } from '@znight/core'
import type { JobContext } from '@znight/schedule'

import { HttpPlugin } from '@znight/http'
import { honoAdapter } from '@znight/http/hono'
import { nodeAdapter } from '@znight/http/node'
import { SchedulePlugin, SchedulerRegistry } from '@znight/schedule'

import { createWorker } from '../src/index.ts'
import { captureLogger, caught, createApp, executionContext, trigger } from './helpers.ts'
import { describe, expect, it } from 'bun:test'

const http = (): HttpPlugin => HttpPlugin.configure({ adapter: honoAdapter() })

describe('createWorker()', () => {
  it('only returns the handlers of the plugins of the application', async () => {
    const both = await createApp({ plugins: [SchedulePlugin.configure(), http()] })
    expect(Object.keys(createWorker(both))).toEqual(['fetch', 'scheduled'])
    const api = await createApp({ plugins: [http()] })
    expect(Object.keys(createWorker(api))).toEqual(['fetch'])
    const jobs = await createApp({ plugins: [SchedulePlugin.configure()] })
    expect(Object.keys(createWorker(jobs))).toEqual(['scheduled'])
  })

  it('needs HttpPlugin or SchedulePlugin', async () => {
    const app = await createApp({})
    const error = (await caught(() => createWorker(app))) as ZnightError
    expect(error.code).toBe('ZNIGHT080')
    expect(error.message).toContain('neither HttpPlugin nor SchedulePlugin')
  })

  it('names honoAdapter() when the adapter has no fetch()', async () => {
    const app = await createApp({ plugins: [HttpPlugin.configure({ adapter: nodeAdapter() })] })
    const error = (await caught(() => createWorker(app))) as ZnightError
    expect(error.code).toBe('ZNIGHT080')
    expect(error.message).toContain('the "node" HTTP adapter cannot answer the requests of a Worker')
    expect(error.message).toContain('honoAdapter()')
  })
})

describe('fetch', () => {
  it('gives Hono the bindings and the execution context, and the address of Cloudflare', async () => {
    const adapter = honoAdapter()
    adapter.app.get('/raw', c => {
      c.executionCtx.waitUntil(Promise.resolve())
      return c.json(c.env as object)
    })
    const app = await createApp({ plugins: [HttpPlugin.configure({ adapter })] })
    const context = executionContext()
    const response = await createWorker(app).fetch?.(new Request('http://worker/raw'), { API_URL: 'x' }, context)
    expect(await response?.json()).toEqual({ API_URL: 'x' })
    expect(await context.settled()).toBeGreaterThanOrEqual(1)
  })
})

describe('scheduled', () => {
  it('runs the jobs due at the time of the trigger, in their own time zone', async () => {
    const logger = captureLogger()
    const app = await createApp({ plugins: [SchedulePlugin.configure()], logger })
    const runs: string[] = []
    const run = (ctx: JobContext): unknown => runs.push(`${ctx.job} ${ctx.scheduledAt.toISOString()}`)
    const registry = app.get(SchedulerRegistry)
    registry.addCron('closing', '0 18 * * MON-FRI', run, { timeZone: 'Europe/Paris' })
    registry.addCron('hourly', '0 * * * *', run)
    const { scheduled } = createWorker(app)

    await scheduled?.(trigger('2027-01-04T17:00:00.000Z', '0 16,17 * * MON-FRI'))
    expect(runs).toEqual(['closing 2027-01-04T17:00:00.000Z', 'hourly 2027-01-04T17:00:00.000Z'])
    expect(logger.entries).toEqual([])

    await scheduled?.(trigger('2027-01-04T17:01:00.000Z', '1 17 * * *'))
    expect(runs).toHaveLength(2)
    expect(logger.entries).toEqual([
      {
        level: 'debug',
        message: 'Cloudflare: no job is due at 2027-01-04T17:01:00.000Z',
        context: { trigger: '1 17 * * *' },
      },
    ])
  })

  it('rejects with the error of the failed job, once every job is over', async () => {
    const app = await createApp({ plugins: [SchedulePlugin.configure()] })
    const registry = app.get(SchedulerRegistry)
    const failure = new Error('no database')
    const done: string[] = []
    registry.addCron('a', '* * * * *', () => Promise.reject(failure))
    registry.addCron('b', '* * * * *', async () => {
      await Bun.sleep(5)
      done.push('b')
    })
    const { scheduled } = createWorker(app)
    expect(await caught(() => scheduled?.(trigger('2027-01-04T17:00:00Z')))).toBe(failure)
    expect(done).toEqual(['b'])

    registry.addCron('c', '* * * * *', () => Promise.reject(new Error('no mail')))
    const several = await caught(() => scheduled?.(trigger('2027-01-04T17:01:00Z')))
    expect(several).toBeInstanceOf(AggregateError)
    expect((several as AggregateError).message).toBe('2 jobs failed: a, c')
    expect((several as AggregateError).errors.map(String)).toEqual(['Error: no database', 'Error: no mail'])
  })
})
