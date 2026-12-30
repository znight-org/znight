/** `SchedulerRegistry.runDue()` (RFC 0016 §4.2): jobs run by an external scheduler. */
import type { JobContext } from '../src/context.ts'

import { memoryLockStore } from '../src/index.ts'
import { boot, metadataWith } from './helpers.ts'
import { describe, expect, it } from 'bun:test'

const at = (iso: string): Date => new Date(iso)

/** The names and outcomes of a call. */
const summary = (results: readonly { job: string; outcome: string }[]): string[] =>
  results.map(result => `${result.job}: ${result.outcome}`)

describe('SchedulerRegistry.runDue()', () => {
  it('runs the cron jobs due in the minute, without starting the application', async () => {
    const seen: JobContext[] = []
    const run = (ctx: JobContext): unknown => seen.push(ctx)
    await using app = await boot({
      start: false,
      metadata: metadataWith([
        { name: 'closing', kind: 'cron', cron: '0 17 * * MON-FRI', run },
        { name: 'audit', kind: 'cron', cron: '*/30 * * * *', run },
        { name: 'morning', kind: 'cron', cron: '0 8 * * *', run },
        { name: 'poll', kind: 'interval', every: 60_000, run },
        { name: 'warmup', kind: 'timeout', delay: 0, run },
      ]),
    })
    // a trigger fires some time after its minute started
    const results = await app.registry.runDue(at('2027-01-04T17:00:42.500Z'))
    expect(summary(results)).toEqual(['audit: completed', 'closing: completed'])
    expect(seen.map(ctx => [ctx.job, ctx.trigger, ctx.scheduledAt.toISOString()])).toEqual([
      ['audit', 'schedule', '2027-01-04T17:00:00.000Z'],
      ['closing', 'schedule', '2027-01-04T17:00:00.000Z'],
    ])
    expect(app.registry.get('closing')?.lastRun).toBe(results[1])
    expect(await app.registry.runDue(at('2027-01-04T17:01:00Z').getTime())).toEqual([])
  })

  it('follows the time zone of the job: two UTC triggers, one run a day all year long', async () => {
    const runs: string[] = []
    await using app = await boot({
      start: false,
      metadata: metadataWith([
        {
          name: 'closing',
          kind: 'cron',
          cron: '0 18 * * MON-FRI',
          timeZone: 'Europe/Paris',
          run: ctx => runs.push(ctx.scheduledAt.toISOString()),
        },
      ]),
    })
    // the Monday after each DST change, and the Sunday between them
    for (const day of ['2027-03-26', '2027-03-28', '2027-03-29', '2027-10-29', '2027-10-31', '2027-11-01']) {
      await app.registry.runDue(at(`${day}T16:00:00Z`))
      await app.registry.runDue(at(`${day}T17:00:00Z`))
    }
    expect(runs).toEqual([
      '2027-03-26T17:00:00.000Z',
      '2027-03-29T16:00:00.000Z',
      '2027-10-29T16:00:00.000Z',
      '2027-11-01T17:00:00.000Z',
    ])
  })

  it('runs a job with a seconds field once a minute', async () => {
    const runs: string[] = []
    await using app = await boot({
      start: false,
      metadata: metadataWith([
        { name: 'often', kind: 'cron', cron: '20,40 * * * * *', run: ctx => runs.push(ctx.scheduledAt.toISOString()) },
      ]),
    })
    await app.registry.runDue(at('2027-01-04T17:00:00Z'))
    expect(runs).toEqual(['2027-01-04T17:00:20.000Z'])
  })

  it('returns the failures, whole pipeline included, and never rejects for them', async () => {
    const failure = new Error('no quotes')
    await using app = await boot({
      start: false,
      metadata: metadataWith([
        {
          name: 'broken',
          kind: 'cron',
          cron: '* * * * *',
          run: () => {
            throw failure
          },
        },
        { name: 'fine', kind: 'cron', cron: '* * * * *' },
      ]),
    })
    const events: unknown[] = []
    app.app.hooks.on('schedule:run', event => events.push([event.job, event.outcome]))
    const results = await app.registry.runDue(at('2027-01-04T17:00:00Z'))
    expect(summary(results)).toEqual(['broken: failed', 'fine: completed'])
    expect(results[0]?.error).toBe(failure)
    expect(events).toContainEqual(['broken', 'failed'])
    expect(events).toContainEqual(['fine', 'completed'])
  })

  it('leaves out paused and disabled jobs', async () => {
    await using app = await boot({
      start: false,
      metadata: metadataWith([
        { name: 'disabled', kind: 'cron', cron: '* * * * *', enabled: false },
        { name: 'paused', kind: 'cron', cron: '* * * * *' },
        { name: 'running', kind: 'cron', cron: '* * * * *' },
      ]),
    })
    app.registry.get('paused')?.pause()
    expect(summary(await app.registry.runDue(at('2027-01-04T17:00:00Z')))).toEqual(['running: completed'])
  })

  it('never runs an occurrence twice in a process, nor one older than the last', async () => {
    let runs = 0
    await using app = await boot({
      start: false,
      metadata: metadataWith([{ name: 'closing', kind: 'cron', cron: '* * * * *', run: () => runs++ }]),
    })
    expect(summary(await app.registry.runDue(at('2027-01-04T17:01:00Z')))).toEqual(['closing: completed'])
    expect(summary(await app.registry.runDue(at('2027-01-04T17:01:59Z')))).toEqual(['closing: skipped'])
    expect(summary(await app.registry.runDue(at('2027-01-04T17:00:00Z')))).toEqual(['closing: skipped'])
    expect(summary(await app.registry.runDue(at('2027-01-04T17:02:00Z')))).toEqual(['closing: completed'])
    expect(runs).toBe(2)
  })

  it('shares its occurrences with the timer of a started scheduler', async () => {
    const runs: string[] = []
    await using app = await boot({
      metadata: metadataWith([
        { name: 'closing', kind: 'cron', cron: '* * * * *', run: ctx => runs.push(ctx.scheduledAt.toISOString()) },
      ]),
    })
    await app.registry.runDue(at('2026-01-01T00:01:00Z')) // the clock is at 00:00
    await app.clock.advance('2m')
    expect(runs).toEqual(['2026-01-01T00:01:00.000Z', '2026-01-01T00:02:00.000Z'])
  })

  it('claims the occurrence in the lock store: one run for two processes', async () => {
    const store = memoryLockStore()
    let runs = 0
    const process = () =>
      boot({
        start: false,
        schedule: { lock: store },
        metadata: metadataWith([{ name: 'closing', kind: 'cron', cron: '0 17 * * *', run: () => runs++ }]),
      })
    await using first = await process()
    await using second = await process()
    const minute = at('2027-01-04T17:00:00Z')
    expect(summary(await first.registry.runDue(minute))).toEqual(['closing: completed'])
    expect(summary(await second.registry.runDue(minute))).toEqual(['closing: not-acquired'])
    expect(runs).toBe(1)
  })

  it('works with enabled: false', async () => {
    await using app = await boot({
      schedule: { enabled: false },
      metadata: metadataWith([{ name: 'closing', kind: 'cron', cron: '0 17 * * *' }]),
    })
    expect(summary(await app.registry.runDue(at('2027-01-04T17:00:00Z')))).toEqual(['closing: completed'])
  })

  it('rejects an invalid date (ZNIGHT040) and a stopped scheduler (ZNIGHT021)', async () => {
    const app = await boot({ start: false, metadata: metadataWith([]) })
    expect(app.registry.runDue(Number.NaN)).rejects.toMatchObject({ code: 'ZNIGHT040' })
    await app.app.stop()
    expect(app.registry.runDue(at('2027-01-04T17:00:00Z'))).rejects.toMatchObject({ code: 'ZNIGHT021' })
  })
})
