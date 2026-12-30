/** What the types of the decorators accept: checked by `tsc -p test`, the runtime part only loads them. */
import type { CacheManager } from '../src/index.ts'

import { Cacheable, CacheEvict, createCache } from '../src/index.ts'
import { expect, test as it } from 'bun:test'

interface User {
  id: string
  name: string
  age: number
}

const UserById = createCache<[id: string], User | undefined>('users.by-id', { ttl: '5m' })
const Page = createCache<[category: string, page?: number], User[]>('users.page', { ttl: '5m' })
const Tagged = createCache<[category: string, page?: number, ...tags: string[]], number>('tagged', { ttl: '5m' })

class UserService {
  @Cacheable(UserById)
  findById(_id: string): Promise<User | undefined> {
    return Promise.resolve(undefined)
  }

  @Cacheable(UserById, { key: ['query.id'] })
  byQuery(_query: { id: string }): Promise<User | undefined> {
    return Promise.resolve(undefined)
  }

  @Cacheable(Page)
  page(_category: string, _page = 1): Promise<User[]> {
    return Promise.resolve([])
  }

  @Cacheable(Tagged)
  tagged(_category: string, _page?: number, ..._tags: string[]): Promise<number> {
    return Promise.resolve(1)
  }

  // @ts-expect-error the page is a number
  @Cacheable(Page)
  pageByName(_category: string, _page?: string): Promise<User[]> {
    return Promise.resolve([])
  }

  @Cacheable({ ttl: '1m' })
  top(_count: number): Promise<User[]> {
    return Promise.resolve([])
  }

  @Cacheable({ ttl: '1m', nullish: false, key: ['filter.page'] })
  list(_filter: { page: number }): Promise<User[]> {
    return Promise.resolve([])
  }

  @CacheEvict(UserById, { key: ['user.id'] })
  async save(_user: User): Promise<void> {}

  @CacheEvict(UserById)
  async remove(_id: string): Promise<void> {}

  @CacheEvict(UserById, { all: true })
  @CacheEvict(Page, { all: true })
  importAll(_users: User[]): Promise<number> {
    return Promise.resolve(1)
  }

  // @ts-expect-error the parameters are not the key
  @CacheEvict(UserById)
  async rename(_id: string, _name: string): Promise<void> {}

  // @ts-expect-error the key is a string
  @Cacheable(UserById)
  byNumber(_id: number): Promise<User | undefined> {
    return Promise.resolve(undefined)
  }

  // @ts-expect-error the cache may hold undefined
  @Cacheable(UserById)
  neverMissing(_id: string): Promise<User> {
    throw new Error('not found')
  }

  // @ts-expect-error the cache holds users
  @Cacheable(UserById, { key: ['query.id'] })
  name(_query: { id: string }): Promise<string> {
    return Promise.resolve('')
  }

  // @ts-expect-error a synchronous method
  @Cacheable({ ttl: '1m' })
  count(): number {
    return 1
  }

  // @ts-expect-error a time to live is required
  @Cacheable({ key: ['name'] })
  noTtl(_name: string): Promise<number> {
    return Promise.resolve(1)
  }

  // @ts-expect-error a cache of its own cannot be evicted: declare it
  @CacheEvict({ ttl: '1m' })
  async inline(_name: string): Promise<void> {}
}

async function manual(caches: CacheManager): Promise<User | undefined> {
  await caches.clear(UserById)
  await caches.evict(UserById, ['1'])
  const loaded: User | undefined = await caches.getOrLoad(UserById, ['1'], async () => undefined)
  const found: { readonly value: User | undefined } | undefined = await caches.get(UserById, ['1'])
  // @ts-expect-error the key is a string
  await caches.evict(UserById, [1])
  // @ts-expect-error the cache holds users
  await caches.set(UserById, ['1'], 'Ada')
  return loaded ?? found?.value
}

it('the decorators do nothing at runtime', async () => {
  expect(typeof manual).toBe('function')
  expect(await new UserService().findById('1')).toBeUndefined()
  expect(Object.getOwnPropertyDescriptor(UserService.prototype, 'findById')?.value).toBe(UserService.prototype.findById)
})
