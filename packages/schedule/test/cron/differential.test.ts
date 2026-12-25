/**
 * Differential test of the built-in engine against croner (RFC 0004 §8, §12.2): fast-check generates
 * expressions (without `W`, years or `?`, in croner's OR mode), zones and instants; `next()` must equal
 * croner's `nextRun()`. One class of divergences is known, checked and counted, never silenced:
 *
 * - `dst-gap`: the engine fires the occurrences of a spring gap once, when the gap ends (RFC 0004
 *   §4.4); croner does so only for "fixed-time" patterns (single second, minute and hour) and skips
 *   them for the others. Checked: the engine's answer is the end of a gap.
 *
 * Anything else fails the test. `ZNIGHT_DIFFERENTIAL_RUNS` raises the number of generated expressions
 * (default 1500, 20 instants each); `ZNIGHT_DIFFERENTIAL_SEED` changes the seed.
 */
import type { TimeZone } from '../../src/cron/zone.ts'

import { Cron } from 'croner'
import * as fc from 'fast-check'

import { neverFires } from '../../src/cron/analysis.ts'
import { parseCronSpec } from '../../src/cron/parse.ts'
import { compileCron } from '../../src/cron/schedule.ts'
import { resolveTimeZone } from '../../src/cron/zone.ts'
import { describe, expect, test as it } from 'bun:test'

const ZONES = [
  'UTC',
  'Europe/Paris',
  'Europe/London',
  'America/New_York',
  'America/Sao_Paulo',
  'America/Santiago',
  'Australia/Lord_Howe',
  'Australia/Sydney',
  'Asia/Kathmandu',
  'Asia/Tokyo',
  'Pacific/Chatham',
  '+05:30',
] as const

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

/** One item of a numeric field: value, range, step, range with step, start with step. */
function item(min: number, max: number, names?: readonly string[]): fc.Arbitrary<string> {
  const number = fc.integer({ min, max }).map(String)
  const value =
    names === undefined
      ? number
      : fc.oneof(
          number,
          fc.integer({ min, max }).map(n => names[n - min] as string),
        )
  const size = max - min + 1
  const pair = fc
    .tuple(fc.integer({ min, max }), fc.integer({ min, max }))
    .map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as const)
  return fc.oneof(
    { weight: 2, arbitrary: value },
    { weight: 2, arbitrary: pair.map(([a, b]) => `${a}-${b}`) },
    { weight: 2, arbitrary: fc.integer({ min: 1, max: size }).map(step => `*/${step}`) },
    {
      weight: 1,
      arbitrary: fc.tuple(pair, fc.integer({ min: 1, max: size })).map(([[a, b], step]) => `${a}-${b}/${step}`),
    },
    {
      weight: 1,
      arbitrary: fc
        .tuple(fc.integer({ min, max }), fc.integer({ min: 1, max: size }))
        .map(([a, step]) => `${a}/${step}`),
    },
  )
}

function field(items: fc.Arbitrary<string>, star: number): fc.Arbitrary<string> {
  return fc.oneof(
    { weight: star, arbitrary: fc.constant('*') },
    { weight: 6, arbitrary: fc.array(items, { minLength: 1, maxLength: 3 }).map(list => list.join(',')) },
  )
}

const dayOfWeekItem: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 7 }).map(String) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: 6 }).map(day => DAYS[day] as string) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(fc.integer({ min: 0, max: 6 }), fc.integer({ min: 0, max: 6 }))
      .map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`),
  },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 7 }).map(step => `*/${step}`) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: 6 }).map(day => `${day}L`) },
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.integer({ min: 0, max: 6 }), fc.integer({ min: 1, max: 5 }))
      .map(([day, n]) => `${day}#${n}`),
  },
)

const dayOfMonthItem: fc.Arbitrary<string> = fc.oneof(
  { weight: 8, arbitrary: item(1, 31) },
  { weight: 1, arbitrary: fc.constant('L') },
)

const expression: fc.Arbitrary<string> = fc
  .record({
    second: fc.oneof({ weight: 3, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: field(item(0, 59), 1) }),
    minute: field(item(0, 59), 1),
    hour: field(item(0, 23), 3),
    dayOfMonth: field(dayOfMonthItem, 5),
    month: field(item(1, 12, MONTHS), 6),
    dayOfWeek: field(dayOfWeekItem, 5),
  })
  .map(fields =>
    [fields.second, fields.minute, fields.hour, fields.dayOfMonth, fields.month, fields.dayOfWeek]
      .filter(part => part !== undefined)
      .join(' '),
  )

const instant: fc.Arbitrary<number> = fc.integer({
  min: Date.parse('2000-01-01T00:00:00Z'),
  max: Date.parse('2040-01-01T00:00:00Z'),
})

const RUNS = Number(process.env['ZNIGHT_DIFFERENTIAL_RUNS'] ?? 1500)
const SEED = Number(process.env['ZNIGHT_DIFFERENTIAL_SEED'] ?? 20_261_027)

interface Divergence {
  readonly expression: string
  readonly zone: string
  readonly after: string
  readonly engine: string | undefined
  readonly croner: string | undefined
}

type DivergenceClass = 'dst-gap'

function offsetMinutes(zone: string): number | undefined {
  if (!/^[+-]\d{2}:\d{2}$/.test(zone)) return undefined
  return (zone.startsWith('-') ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)))
}

function cronerNext(pattern: string, timeZone: string, after: number): number | undefined {
  const offset = offsetMinutes(timeZone)
  const options = offset === undefined ? { timezone: timeZone } : { utcOffset: offset }
  const next = new Cron(pattern, { ...options, paused: true, sloppyRanges: true, mode: '5-or-6-parts' }).nextRun(
    new Date(after),
  )
  return next === null ? undefined : next.getTime()
}

function classify(zone: TimeZone, ours: number | undefined, theirs: number | undefined): DivergenceClass | undefined {
  if (ours === undefined || (theirs !== undefined && theirs < ours)) return undefined
  const transition = zone.firstTransition(ours - 1, ours)
  if (transition !== undefined && transition.at === ours && transition.after > transition.before) return 'dst-gap'
  return undefined
}

describe('differential test against croner', () => {
  it(`agrees with croner on ${RUNS} expressions × 20 instants, but for the listed class`, async () => {
    const unexplained: Divergence[] = []
    const explained: Record<DivergenceClass, number> = { 'dst-gap': 0 }
    let compared = 0
    await fc.assert(
      fc.property(
        expression,
        fc.constantFrom(...ZONES),
        fc.array(instant, { minLength: 20, maxLength: 20 }),
        (pattern, zoneName, instants) => {
          const parsed = parseCronSpec(pattern)
          if (!parsed.ok) throw new Error(`generated an invalid expression '${pattern}': ${parsed.issue.message}`)
          if (neverFires(parsed.spec) !== undefined) return
          const resolved = resolveTimeZone(zoneName)
          if (!resolved.ok) throw new Error(resolved.message)
          const engine = compileCron(parsed.spec, resolved.zone)
          for (const after of instants) {
            compared++
            const ours = engine.next(after)
            const theirs = cronerNext(pattern, zoneName, after)
            if (ours === theirs) continue
            const found = classify(resolved.zone, ours, theirs)
            if (found !== undefined) {
              explained[found]++
              continue
            }
            unexplained.push({
              expression: pattern,
              zone: zoneName,
              after: new Date(after).toISOString(),
              engine: ours === undefined ? undefined : new Date(ours).toISOString(),
              croner: theirs === undefined ? undefined : new Date(theirs).toISOString(),
            })
          }
        },
      ),
      { numRuns: RUNS, seed: SEED },
    )
    expect(unexplained.slice(0, 10)).toEqual([])
    expect(compared).toBeGreaterThan(RUNS * 15)
    // rare: transitions only
    expect(explained['dst-gap']).toBeLessThan(compared / 200)
  }, 300_000)

  it('dst-gap: the engine fires a gap occurrence when the gap ends, croner skips it (not a fixed time)', () => {
    const parsed = parseCronSpec('9/9 * 4 * *')
    const zone = resolveTimeZone('America/Sao_Paulo')
    if (!parsed.ok || !zone.ok) throw new Error('invalid')
    const after = Date.parse('2018-10-19T12:36:44Z')
    // 2018-11-04 00:00 did not exist in Sao Paulo: 00:09 fires at 01:00 -02:00 (03:00Z)
    expect(new Date(compileCron(parsed.spec, zone.zone).next(after) ?? 0).toISOString()).toBe(
      '2018-11-04T03:00:00.000Z',
    )
    expect(new Date(cronerNext('9/9 * 4 * *', 'America/Sao_Paulo', after) ?? 0).toISOString()).toBe(
      '2018-11-04T03:09:00.000Z',
    )
  })

  it('agrees with croner on the DST rules of RFC 0004 §4.4 (Europe/Paris)', () => {
    for (const [pattern, from] of [
      ['30 2 * * *', '2027-03-27T00:00:00Z'],
      ['*/30 * * * *', '2027-03-27T23:45:00Z'],
      ['30 2 * * *', '2026-10-24T00:00:00Z'],
      ['*/30 * * * *', '2026-10-24T23:45:00Z'],
    ] as const) {
      const parsed = parseCronSpec(pattern)
      const zone = resolveTimeZone('Europe/Paris')
      if (!parsed.ok || !zone.ok) throw new Error('invalid')
      const engine = compileCron(parsed.spec, zone.zone)
      let ours = Date.parse(from)
      let theirs = ours
      for (let index = 0; index < 6; index++) {
        ours = engine.next(ours) ?? 0
        theirs = cronerNext(pattern, 'Europe/Paris', theirs) ?? 0
        expect(new Date(ours).toISOString()).toBe(new Date(theirs).toISOString())
      }
    }
  })
})
