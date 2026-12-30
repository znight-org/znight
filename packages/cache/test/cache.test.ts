import { createCache } from '../src/index.ts'
import { describe, expect, test as it } from 'bun:test'

describe('createCache()', () => {
  it('returns a frozen reference', () => {
    const cache = createCache<[id: string], string>('users.by-id', { ttl: '5m' })
    expect(cache).toEqual({ name: 'users.by-id', options: { ttl: '5m' } })
    expect(Object.isFrozen(cache) && Object.isFrozen(cache.options)).toBe(true)
  })

  it('refuses invalid names', () => {
    for (const name of ['', ' ', 'a b', 'a\nb', 'a[0]', 'a#b', 'x'.repeat(500), 12 as never, undefined as never]) {
      expect(() => createCache(name, { ttl: '5m' })).toThrow(/ZNIGHT090.*createCache\(/)
    }
    for (const name of ['users', 'users.by-id', 'UserService.findById', 'shop:users/by_id']) {
      expect(createCache(name, { ttl: 1 }).name).toBe(name)
    }
  })

  it('refuses invalid options', () => {
    const invalid: readonly [unknown, RegExp][] = [
      [undefined, /options must be an object, got undefined/],
      [{}, /'ttl' is required/],
      [{ ttl: 0 }, /'ttl' must be longer than 0/],
      [{ ttl: '5 minutes' }, /'ttl': /],
      [{ ttl: '5m', max: 3 }, /unknown option 'max'/],
      [{ ttl: '5m', nullish: 'no' }, /'nullish' must be a boolean, got "no"/],
      [{ ttl: '5m', codec: {} }, /'codec' must have the methods/],
      [{ ttl: '5m', codec: null }, /'codec' must have the methods/],
    ]
    for (const [options, message] of invalid) {
      expect(() => createCache('users', options as never)).toThrow(/ZNIGHT090/)
      expect(() => createCache('users', options as never)).toThrow(message)
    }
  })
})
