/** What the compiler reports about caches (ZNIGHT090), and what it leaves alone. */
import type { ZnightOptions } from '@znight/compiler'

import { analyzeFiles, cleanupApps, render } from './helpers.ts'
import { afterAll, describe, expect, test as it } from 'bun:test'

afterAll(cleanupApps)

const TYPES = `import { Injectable, type Lazy } from '@znight/core'
import { Cacheable, CacheEvict, CacheManager, type CacheRef, createCache } from '@znight/cache'
import type { Readable } from 'node:stream'
import type { Missing } from './missing.ts'

export interface User { id: string; name?: string; age: number; address: { city: string }; tags: string[] }
export class Entity {
  constructor(readonly id: string, private readonly secret: string) {}
  full(): string { return this.id }
}
export class Dto { id!: string }
export class Child extends Entity { extra = 1 }
export interface Clock { now(): Date }
export interface Broken extends Missing { a: string }
export type Shape = { id: string } | { id: number; name: string }
export const UserById = createCache<[id: string], User | undefined>('users.by-id', { ttl: '5m' })
export const Pages = createCache<[category: string, page?: number], string[]>('users.pages', { ttl: '5m' })
`

/** Messages about `source`, without their code and location; warnings start with `warning: `. */
async function messages(source: string, options: ZnightOptions = {}): Promise<string[]> {
  const result = await analyzeFiles({ 'src/main.ts': `${TYPES}${source}` }, options)
  return render(result).map(entry =>
    (entry.split('\n')[0] as string)
      .replace(/^error (ZNIGHT\d+) \S+ /, '$1 ')
      .replace(/^warning (ZNIGHT\d+) \S+ /, 'warning $1 '),
  )
}

/** The method of a singleton. */
const inService = (method: string): string => `@Injectable()\nexport class Service {\n  ${method}\n}\n`

describe('createCache()', () => {
  const cache = (types: string, args: string): string => `export const Mine = createCache<${types}>(${args})\n`
  const plain = '[id: string], string'

  for (const [what, source, message] of [
    [
      'a name used twice',
      cache(plain, `'users.by-id', { ttl: '5m' }`),
      "Two caches are named 'users.by-id': Mine and UserById",
    ],
    [
      'an invalid name',
      cache(plain, `'my cache', { ttl: '5m' }`),
      `The name of the cache Mine is invalid ("my cache"): the name cannot contain spaces, '[', ']' nor '#'`,
    ],
    [
      'a name that is not static',
      cache(plain, `process.env['NAME']!, { ttl: '5m' }`),
      'The name of the cache Mine is not static',
    ],
    ['no time to live', cache(plain, `'mine', {} as never`), "The cache Mine: 'ttl' is required"],
    ['a time to live of zero', cache(plain, `'mine', { ttl: 0 }`), "The cache Mine: 'ttl' must be longer than 0"],
    [
      'an invalid time to live',
      cache(plain, `'mine', { ttl: '5 minutes' as never }`),
      "The cache Mine: 'ttl': '5 minutes' is not a duration: use '5m' (ms, s, m, h, d)",
    ],
    [
      'a time to live that is not static',
      cache(plain, `'mine', { ttl: Number(process.env['TTL']) }`),
      'The time to live of the cache Mine is not static',
    ],
    [
      'options that cannot be read',
      cache(plain, `'mine', JSON.parse('{}')`),
      'The time to live of the cache Mine cannot be read',
    ],
    [
      'an unknown option',
      cache(plain, `'mine', { ttl: '5m', nullsih: false } as never`),
      "The cache Mine: unknown option 'nullsih' (did you mean 'nullish'?)",
    ],
    [
      'an invalid nullish',
      cache(plain, `'mine', { ttl: '5m', nullish: 'no' as never }`),
      `The cache Mine: 'nullish' must be a boolean, got "no"`,
    ],
    [
      'a class with methods as value',
      cache('[id: string], Entity[]', `'mine', { ttl: '5m' }`),
      'The cache Mine holds an instance of Entity, which has methods (full()): a shared store cannot give it back',
    ],
    [
      'a class that inherits methods',
      cache('[id: string], Child', `'mine', { ttl: '5m' }`),
      'The cache Mine holds an instance of Child, which has methods (full()): a shared store cannot give it back',
    ],
    [
      'a value in a Map',
      cache('[id: string], Map<string, Clock>', `'mine', { ttl: '5m' }`),
      'The cache Mine holds a Clock, which has methods (now()): a shared store cannot give it back',
    ],
    [
      'a function behind an alias',
      `type Report = { lines: string[]; print: () => void }\n${cache('[id: string], Report', `'mine', { ttl: '5m' }`)}`,
      'The cache Mine holds a function: a shared store cannot give it back',
    ],
    [
      'a stream',
      cache('[id: string], Readable', `'mine', { ttl: '5m' }`),
      'The cache Mine holds a Readable: a shared store cannot give it back',
    ],
    [
      'a function',
      cache('[id: string], () => void', `'mine', { ttl: '5m' }`),
      'The cache Mine holds a function: a shared store cannot give it back',
    ],
    [
      'a key with a class instance',
      cache('[owner: Entity], string', `'mine', { ttl: '5m' }`),
      'Element 1 of the key of the cache Mine cannot be an instance of Entity, which has methods (full())',
    ],
    [
      'a key with a signal',
      cache('[id: string, signal?: AbortSignal], string', `'mine', { ttl: '5m' }`),
      'Element 2 of the key of the cache Mine cannot be an AbortSignal',
    ],
  ] as const) {
    it(`reports ${what}`, async () => {
      expect(await messages(source)).toEqual([`ZNIGHT090 ${message}`])
    })
  }

  it('accepts what a codec keeps, and what it cannot read', async () => {
    expect(
      await messages(`
const minutes = 5
const options = { ttl: \`\${minutes}m\`, nullish: false } as const
declare function json(): { encode(value: unknown): string; decode(text: string): never }
export const A = createCache<[id: string], Map<string, Set<Date>>>('a', options)
export const B = createCache<[id: string], Uint8Array | bigint | undefined>('b', { ttl: 60_000 })
export const C = createCache<[id: string], Entity>('c', { ttl: '5m', codec: json() })
export const D = createCache<[id: string], Dto>('d', { ttl: '5m', codec: undefined })
export const E = createCache<[filter: Dto | null, ...tags: string[]], unknown>('e', { ttl: '5m' })
export const F = createCache('f', { ttl: '5m' })
export const G = createCache<[id: Missing], Missing>('g', { ttl: '5m' })
const Local = createCache<[id: string], string>('local', { ttl: '5m' })
`),
    ).toEqual([])
  })
})

describe('@Cacheable and @CacheEvict', () => {
  const user = 'async find(user: User): Promise<User | undefined> { return user }'
  const text = 'async find(id: string): Promise<string> { return id }'

  for (const [what, method, message] of [
    [
      'a property written like a parameter',
      `@Cacheable(UserById, { key: ['userId'] }) ${user}`,
      "'userId' is not a parameter of the method (did you mean 'user.id'?)",
    ],
    [
      'a property without its parameter',
      `@Cacheable(UserById, { key: ['id'] }) ${user}`,
      "'id' is not a parameter of the method (did you mean 'user.id'?)",
    ],
    [
      'an unknown property',
      `@Cacheable(UserById, { key: ['user.idd'] }) ${user}`,
      "User has no property 'idd' (did you mean 'id'?), in the path 'user.idd'",
    ],
    [
      'an unknown nested property',
      `@Cacheable(UserById, { key: ['user.address.town'] }) ${user}`,
      "'user.address' has no property 'town', in the path 'user.address.town'",
    ],
    [
      'a property of a string',
      `@Cacheable({ ttl: '1m', key: ['id.x'] }) ${text}`,
      "a string has no property 'x', in the path 'id.x'",
    ],
    [
      'a method',
      `@Cacheable({ ttl: '1m', key: ['of.full'] }) async find(of: Entity): Promise<string> { return '' }`,
      "'full' is a method of Entity, in the path 'of.full'",
    ],
    [
      'a private property',
      `@Cacheable({ ttl: '1m', key: ['of.secret'] }) async find(of: Entity): Promise<string> { return '' }`,
      "'secret' is not public in Entity, in the path 'of.secret'",
    ],
    [
      'a destructured parameter',
      `@Cacheable({ ttl: '1m', key: ['id'] }) async find({ id }: User): Promise<string> { return id }`,
      "'id' is not a parameter of the method: parameter 1 is destructured",
    ],
    [
      'a path of another type',
      `@Cacheable(UserById, { key: ['user.age'] }) ${user}`,
      "'user.age' may be a number, and the key of UserById has a string there",
    ],
    [
      'a path that may be undefined',
      `@Cacheable(UserById, { key: ['user.name'] }) ${user}`,
      "'user.name' may be undefined, and the key of UserById has a string there",
    ],
    [
      'too many paths',
      `@Cacheable(UserById, { key: ['user.id', 'user.age'] }) ${user}`,
      "'key' has 2 paths, and the key of UserById has 1 element",
    ],
    [
      'too few paths',
      '@Cacheable(Pages, { key: [] }) async find(): Promise<string[]> { return [] }',
      "'key' has 0 paths, and the key of Pages has 1 to 2 elements",
    ],
    ['an invalid path', `@Cacheable(UserById, { key: ['user[0]'] }) ${user}`, `invalid path "user[0]" in 'key'`],
    [
      'a path without its array',
      `@Cacheable(UserById, { key: 'user.id' as never }) ${user}`,
      `'key' must be an array of paths, got "user.id"`,
    ],
    [
      'a path to something that is not a key',
      `@Cacheable({ ttl: '1m', key: ['clock'] }) async find(clock: Clock): Promise<string> { return '' }`,
      "'clock' cannot be part of a key: it is a Clock, which has methods (now())",
    ],
    [
      'a parameter that is not a key',
      `@Cacheable({ ttl: '1m' }) async find(id: string, signal?: AbortSignal): Promise<string> { return id }`,
      "the parameter 'signal' cannot be part of a key: it is an AbortSignal",
    ],
    [
      'a value that is not data',
      `@Cacheable({ ttl: '1m' }) async find(id: string): Promise<Entity> { return new Entity(id, '') }`,
      'the cache holds an instance of Entity, which has methods (full()): a shared store cannot give it back',
    ],
    [
      'a synchronous method',
      `@Cacheable({ ttl: '1m' }) find(id: string): string { return id }`,
      'the method is synchronous: a cache is asynchronous',
    ],
    [
      'a generator',
      `@Cacheable({ ttl: '1m' }) async *find(id: string): AsyncGenerator<string> { yield id }`,
      'the method is a generator: its values are read once',
    ],
    ['two caches', `@Cacheable({ ttl: '1m' }) @Cacheable({ ttl: '2m' }) ${text}`, 'a method has one cache'],
    [
      'an option of the cache',
      `@Cacheable(UserById, { ttl: '1m' } as never) ${user}`,
      "'ttl' is an option of createCache()",
    ],
    [
      'an unknown option',
      `@Cacheable({ ttl: '1m', keys: ['id'] } as never) ${text}`,
      "unknown option 'keys' (did you mean 'key'?)",
    ],
    [
      'a key apart from the options',
      `@Cacheable({ ttl: '1m' }, { key: ['id'] } as never) ${text}`,
      "'key' goes with the other options of the cache",
    ],
    ['a name', `@Cacheable('users' as never) ${text}`, 'expected a cache or options, got "users"'],
    ['nothing', `@Cacheable(...([] as never)) ${text}`, 'the cache is missing'],
  ] as const) {
    it(`reports ${what}`, async () => {
      expect(await messages(inService(method))).toEqual([`ZNIGHT090 @Cacheable on Service.find(): ${message}`])
    })
  }

  for (const [what, decorator, message] of [
    ['an eviction without declared cache', "@CacheEvict({ ttl: '1m' } as never)", 'expected a cache, got an object'],
    ['all: false', '@CacheEvict(Pages, { all: false } as never)', "'all' must be true, got false"],
    ['key with all', "@CacheEvict(Pages, { all: true, key: ['id'] } as never)", "'key' and 'all' exclude each other"],
    ['a condition', "@CacheEvict(Pages, { unless: '#id' } as never)", "unknown option 'unless'"],
  ] as const) {
    it(`reports ${what}`, async () => {
      const found = await messages(inService(`${decorator} async drop(id: string): Promise<void> {}`))
      expect(found).toEqual([`ZNIGHT090 @CacheEvict on Service.drop(): ${message}`])
    })
  }

  it('accepts the paths and the types that it can check, and those it cannot', async () => {
    expect(
      await messages(
        inService(`
  @Cacheable(UserById) async a(id: string): Promise<User | undefined> { return undefined }
  @Cacheable(UserById, { key: ['user.id'] }) async b(user: User): Promise<User | undefined> { return user }
  @Cacheable(Pages, { key: ['user.address.city', 'user.age'] }) async c(user: User): Promise<string[]> { return [] }
  @Cacheable({ ttl: '1m', key: ['input.a', 'input.b'] }) async d(input: Broken): Promise<string> { return '' }
  @Cacheable({ ttl: '1m', key: ['input.id', 'ids', 'ids.length'] }) async e(input: Shape, ...ids: string[]): Promise<string> { return '' }
  @Cacheable({ ttl: '1m', key: ['input.x.y'] }) async f(input: any): Promise<string> { return '' }
  @Cacheable({ ttl: '1m', key: ['input.x'] }) async g(input: Record<string, string>): Promise<string> { return '' }
  @Cacheable({ ttl: '1m', key: ['id'] }) async h<T extends string>(id: T, signal: AbortSignal): Promise<string> { return id }
  @Cacheable({ ttl: '1m' }) async i(dto: Dto, at: Date, user?: User) { return dto.id }
  @Cacheable({ ttl: '1m' }) j(id: string) { return this.a(id) }
  @Cacheable({ ttl: '1m', key: [] }) async k(clock: Clock): Promise<Date> { return clock.now() }
  @Cacheable({ ttl: '1m', codec: codec }) async l(id: string): Promise<Entity> { return new Entity(id, '') }
  @CacheEvict(UserById, { all: true }) @CacheEvict(Pages, { key: ['id'] }) async m(id: string): Promise<void> {}
`) +
          'export const codec = { encode: (value: unknown): string => String(value), decode: (text: string): never => text as never }\n',
      ),
    ).toEqual([])
  })
})

describe('the application', () => {
  it('reports @Cacheable on a class that lives in a request', async () => {
    expect(
      await messages(`
@Injectable({ scope: 'request' })
export class Session {
  @Cacheable({ ttl: '1m' }) async me(): Promise<string> { return '' }
  @CacheEvict(UserById) async drop(id: string): Promise<void> {}
}
@Injectable({ scope: 'transient' })
export class Cart {
  constructor(readonly session: Session) {}
  @Cacheable({ ttl: '1m' }) async total(): Promise<number> { return 1 }
}
@Injectable()
export class Reader {
  constructor(readonly session: Lazy<Session>, readonly caches: CacheManager) {}
  @Cacheable({ ttl: '1m' }) async read(): Promise<number> { return 1 }
}
`),
    ).toEqual([
      'ZNIGHT090 @Cacheable on Session.me(): Session is request-scoped, and its result would be served to other requests',
      'ZNIGHT090 @Cacheable on Cart.total(): Cart depends on Session, which is request-scoped, and its result would be served to other requests',
    ])
  })

  it('reports a name used twice once, whatever the number of uses', async () => {
    expect(
      await messages(`
export const First = createCache<[id: string], string>('same', { ttl: '5m' })
export const Second = createCache<[id: string], string>('same', { ttl: '5m' })
@Injectable()
export class Reader {
  @Cacheable(First) async one(id: string): Promise<string> { return id }
  @Cacheable(Second) async two(id: string): Promise<string> { return id }
  @CacheEvict(Second) async three(id: string): Promise<void> {}
}
`),
    ).toEqual(["ZNIGHT090 Two caches are named 'same': First and Second"])
  })

  it('reports the cache of a method that takes the name of another', async () => {
    const method = "@Cacheable({ ttl: '1m' }) async total(): Promise<number> { return 1 }"
    const result = await analyzeFiles({
      'src/a.ts': `import { Injectable } from '@znight/core'\nimport { Cacheable } from '@znight/cache'\n@Injectable()\nexport class Stats { ${method} }\n`,
      'src/b.ts': `import { Injectable } from '@znight/core'\nimport { Cacheable } from '@znight/cache'\n@Injectable()\nexport class Stats { ${method} }\n`,
    })
    expect(render(result)).toEqual([
      `error ZNIGHT090 src/b.ts:4:22 Two caches are named 'Stats.total': the one of Stats.total() and the one of Stats.total()
  = Declare the cache with a name of its own: createCache('...', { ttl: ... })
  - The other one (src/a.ts:4:22)`,
    ])
  })

  it('leaves the usual mistakes of decorators to ZNIGHT005', async () => {
    expect(
      await messages(`
const Local = createCache<[id: string], string>('local', { ttl: '5m' })
export class Orphan { @Cacheable({ ttl: '1m' }) async me(): Promise<string> { return '' } }
@Injectable()
export class Service {
  @Cacheable(Local) async a(id: string): Promise<string> { return id }
  @Cacheable({ ttl: '1m' }) static async b(id: string): Promise<string> { return id }
}
`),
    ).toEqual([
      'ZNIGHT005 @Cacheable has no effect: Orphan is not a provider',
      "ZNIGHT005 Invalid argument 1 of @Cacheable: 'Local' cannot be imported by the generated module ('Local' is not exported by src/main.ts)",
      'ZNIGHT005 Static method Service.b cannot be intercepted',
    ])
  })

  it('warns about the eviction of a cache that no method fills', async () => {
    const evict = inService('@CacheEvict(UserById) async drop(id: string): Promise<void> {}')
    const warning = 'warning ZNIGHT090 Service.drop() evicts UserById, which no method fills'
    expect(await messages(evict)).toEqual([warning])
    // CacheManager may fill any cache, and so may the application that uses a library
    const manager = '@Injectable()\nexport class Warm { constructor(readonly caches: CacheManager) {} }\n'
    expect(await messages(evict + manager)).toEqual([])
    expect((await messages(evict, { library: true })).filter(message => message.includes('no method fills'))).toEqual(
      [],
    )
  })
})
