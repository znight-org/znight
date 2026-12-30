import { encodeKey } from '../src/key.ts'
import { describe, expect, test as it } from 'bun:test'

const encode = (...parts: unknown[]): string => encodeKey(parts, 'users')

describe('keys', () => {
  it('keeps the types apart', () => {
    const date = new Date('2026-01-01T00:00:00Z')
    const values: unknown[] = [
      1,
      '1',
      1n,
      true,
      'true',
      null,
      'null',
      '',
      [],
      [1],
      ['1'],
      [[1]],
      {},
      { a: 1 },
      { a: '1' },
      date,
      date.toISOString(),
      date.getTime(),
      Number.NaN,
      'NaN',
      Number.POSITIVE_INFINITY,
      0.5,
      { a: [1] },
      { a: { b: 1 } },
      [undefined, 1],
      [null, 1],
      [1, null],
    ]
    const keys = values.map(value => encode(value))
    expect(new Set(keys).size).toBe(values.length)
  })

  it('does not depend on where a string ends', () => {
    expect(encode('a', 'b')).not.toBe(encode('a,b'))
    expect(encode('a","b')).not.toBe(encode('a', 'b'))
    expect(encode(['a'], 'b')).not.toBe(encode(['a', 'b']))
    expect(encode({ a: 'x', b: 'y' })).not.toBe(encode({ a: 'x,b:y' }))
  })

  it('sorts the properties of objects', () => {
    expect(encode({ page: 1, filter: { b: 1, a: 2 } })).toBe(encode({ filter: { a: 2, b: 1 }, page: 1 }))
  })

  it('ignores undefined properties and trailing parameters', () => {
    expect(encode({ page: 1, q: undefined })).toBe(encode({ page: 1 }))
    expect(encode('a', undefined)).toBe(encode('a'))
    expect(encode(undefined, 'a')).not.toBe(encode('a'))
  })

  it('reads -0 as 0', () => {
    expect(encode(-0)).toBe(encode(0))
  })

  it('replaces a long key by its SHA-256', () => {
    const long = encode('x'.repeat(500))
    expect(long).toMatch(/^#[\w-]{43,64}$/)
    expect(long).not.toBe(encode('x'.repeat(501)))
    expect(encode('x'.repeat(500))).toBe(long)
  })

  it('refuses what is not a plain value, naming the cache', () => {
    class User {
      id = '1'
    }
    for (const [value, what] of [
      [new User(), 'User'],
      [new Map(), 'Map'],
      [() => 1, 'function'],
      [Symbol('a'), 'symbol'],
      [new AbortController().signal, 'AbortSignal'],
    ] as const) {
      expect(() => encode(value)).toThrow(/ZNIGHT090/)
      expect(() => encode(value)).toThrow("'users'")
      expect(() => encode({ nested: [value] })).toThrow(new RegExp(what, 'i'))
    }
  })

  it('accepts objects without prototype', () => {
    const value: Record<string, unknown> = Object.create(null)
    value['a'] = 1
    expect(encode(value)).toBe(encode({ a: 1 }))
  })

  it('refuses a cycle', () => {
    const value: Record<string, unknown> = {}
    value['self'] = value
    expect(() => encode(value)).toThrow(/ZNIGHT090/)
  })
})
