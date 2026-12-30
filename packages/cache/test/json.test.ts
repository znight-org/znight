/** The default codec of the stores that keep strings (RFC 0017 §4.6). */
import { jsonCodec } from '../src/index.ts'
import { describe, expect, test as it } from 'bun:test'

const codec = jsonCodec()

function roundTrip(value: unknown): unknown {
  return codec.decode(codec.encode(value))
}

describe('jsonCodec()', () => {
  it('writes plain data as plain JSON', () => {
    const user = { id: '1', age: 36, admin: false, tags: ['a', 'b'], address: { city: 'Paris', zip: null } }
    expect(codec.encode(user)).toBe(JSON.stringify(user))
    expect(roundTrip(user)).toEqual(user)
    for (const value of [null, true, 0, 1.5, '', 'text', '~text', [], {}]) {
      expect(codec.encode(value)).toBe(JSON.stringify(value))
      expect(roundTrip(value)).toEqual(value)
    }
  })

  it('keeps what JSON loses', () => {
    const now = new Date('2026-12-30T10:00:00.123Z')
    const value = {
      at: now,
      total: 12_345_678_901_234_567_890n,
      missing: undefined,
      ratio: Number.NaN,
      limits: [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      list: [1, undefined, null],
      byId: new Map<unknown, unknown>([
        ['a', { at: now }],
        [{ id: 1 }, new Set([1n, 'two'])],
      ]),
      nested: { deep: [{ at: now }] },
    }
    const found = roundTrip(value) as typeof value
    expect(found).toStrictEqual(value)
    expect(Object.keys(found)).toEqual(Object.keys(value))
    expect(found.at).toBeInstanceOf(Date)
    expect(roundTrip(undefined)).toBeUndefined()
    expect((roundTrip(new Date(Number.NaN)) as Date).getTime()).toBeNaN()
  })

  it('does not change the value that it writes', () => {
    const value = { at: new Date(0), list: [1n, 2], same: { a: 1 } }
    const { list, same } = value
    codec.encode(value)
    expect(value).toStrictEqual({ at: new Date(0), list: [1n, 2], same: { a: 1 } })
    expect([value.list, value.same]).toEqual([list, same])
  })

  it('keeps binary data, with its type', () => {
    const memory = Uint8Array.from([0, 1, 2, 3, 250, 255, 7, 8])
    const views = [
      memory,
      memory.subarray(2, 5),
      Buffer.from('héllo'),
      new Float32Array([1.5, -2]),
      new BigInt64Array([-1n]),
      new DataView(memory.buffer, 1, 3),
    ]
    for (const view of views) {
      const found = roundTrip({ view }) as { view: typeof view }
      expect(found.view.constructor).toBe(view.constructor)
      expect(bytesOf(found.view)).toEqual(bytesOf(view))
    }
    const buffer = roundTrip(memory.buffer) as ArrayBuffer
    expect(buffer).toBeInstanceOf(ArrayBuffer)
    expect(new Uint8Array(buffer)).toEqual(memory)
  })

  it('keeps the objects that look like its own notation', () => {
    for (const value of [
      { $: ['date', 0] },
      { $: 1, at: new Date(0) },
      { list: [{ $: ['undefined'] }], $: { $: 2n } },
      JSON.parse('{"__proto__":{"admin":true},"at":1}'),
    ]) {
      const found = roundTrip(value) as object
      expect(found).toStrictEqual(value as object)
      expect(Object.keys(found)).toEqual(Object.keys(value as object))
      expect(Object.getPrototypeOf(found)).toBe(Object.prototype)
    }
    const hostile = { ...JSON.parse('{"__proto__":{"at":1}}'), when: new Date(0) } as Record<string, unknown>
    const found = roundTrip(hostile) as { admin?: unknown }
    expect(Object.getPrototypeOf(found)).toBe(Object.prototype)
  })

  it('gives an instance of a class without methods back as a plain object', () => {
    class Point {
      x = 1
      y = 2
    }
    class Point3 extends Point {
      z = 3n
    }
    expect(roundTrip([new Point(), new Point3()])).toStrictEqual([
      { x: 1, y: 2 },
      { x: 1, y: 2, z: 3n },
    ])
    expect(roundTrip(Object.assign(Object.create(null) as object, { a: 1 }))).toEqual({ a: 1 })
  })

  it('refuses what cannot be given back', () => {
    class Money {
      amount = 1
      format(): string {
        return `${this.amount}`
      }
    }
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    const cases: readonly [unknown, string][] = [
      [() => 1, 'a function'],
      [{ id: Symbol('id') }, 'a symbol'],
      [[new Money()], 'an instance of Money, which has methods'],
      [new (class extends Money {})(), 'an instance of a class, which has methods'],
      [new URL('https://znight.dev'), 'an instance of URL, which has methods'],
      [new Error('no'), 'an instance of Error, which has methods'],
      [Promise.resolve(1), 'an instance of Promise, which has methods'],
      [cyclic, 'an object nested too deeply, or cyclic'],
    ]
    for (const [value, what] of cases) {
      expect(() => codec.encode(value)).toThrow(`The value holds ${what}: it cannot be written as JSON and read back`)
    }
  })

  it('refuses a text that it did not write', () => {
    for (const text of ['', 'undefined', '~', '~{"$":["regexp","a"]}', '~{"$":["binary","Function","AA=="]}']) {
      expect(() => codec.decode(text)).toThrow()
    }
  })
})

function bytesOf(view: ArrayBufferView): number[] {
  return [...new Uint8Array(view.buffer, view.byteOffset, view.byteLength)]
}
