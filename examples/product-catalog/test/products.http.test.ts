import type { CacheStore } from '@znight/cache'
import type { TestApp } from '@znight/testing'
import type { ProductPage } from '../src/products/product.js'

import { openDatabase } from '../src/db/database.js'
import { createTestApp, type ObservedDatabase, observe, type ProductJson } from './support/app.js'
import { afterEach, beforeEach, describe, expect, test as it } from 'bun:test'

const gongfu = { name: 'Gongfu tray', category: 'tea', priceCents: 7900, stock: 12 }

/**
 * The application over HTTP, as `src/main.ts` wires it, with the cache in memory. What the tests
 * observe is the database: an answer that comes from the cache runs no statement.
 */
describe('products', () => {
  let app: TestApp
  let database: ObservedDatabase

  async function start(store?: CacheStore): Promise<void> {
    database = observe(await openDatabase(undefined))
    app = await createTestApp({ database, ...(store === undefined ? {} : { store }) })
  }

  async function read<T = ProductJson>(url: string): Promise<T> {
    const response = await app.inject({ url })
    expect(response.status).toBe(200)
    return response.json<T>()
  }

  const put = (id: string, body: object) => app.inject({ method: 'PUT', url: `/products/${id}`, body })

  beforeEach(() => start())
  afterEach(async () => {
    await app.close()
    await database.close()
  })

  it('reads a product once, and gives the same answer', async () => {
    const first = await read('/products/aeropress')
    expect(first).toMatchObject({ id: 'aeropress', name: 'AeroPress', category: 'coffee', priceCents: 3990 })
    expect(database.taken()).toEqual(['SELECT'])

    expect(await read('/products/aeropress')).toEqual(first)
    expect(database.taken()).toEqual([])
  })

  it('runs one query for the requests that arrive together', async () => {
    const pages = await Promise.all(Array.from({ length: 20 }, () => read<ProductPage>('/products?category=tea')))

    expect(new Set(pages.map(page => page.total))).toEqual(new Set([2]))
    expect(database.taken()).toEqual(['SELECT'])
  })

  it('shares the page of two queries that mean the same', async () => {
    await read('/products?category=tea&search=Whisk')
    await read('/products?search=%20whisk&category=TEA&page=1&utm_source=mail')
    expect(database.taken()).toEqual(['SELECT'])

    await read('/products?category=tea&search=whisk&page=2')
    expect(database.taken()).toEqual(['SELECT'])
  })

  it('remembers that a product does not exist, until it does', async () => {
    for (let request = 0; request < 3; request++) {
      expect((await app.inject({ url: '/products/gongfu-tray' })).status).toBe(404)
    }
    expect(database.taken()).toEqual(['SELECT'])

    expect((await put('gongfu-tray', gongfu)).status).toBe(200)
    expect(await read('/products/gongfu-tray')).toMatchObject(gongfu)
  })

  it('gives the new product and the new pages after a write', async () => {
    await read('/products/aeropress')
    await read('/products/matcha-whisk')
    await read<ProductPage>('/products')
    database.taken()

    await put('aeropress', { name: 'AeroPress Go', category: 'coffee', priceCents: 4490, stock: 60 })

    expect(await read('/products/aeropress')).toMatchObject({ name: 'AeroPress Go', priceCents: 4490 })
    expect((await read<ProductPage>('/products')).items[0]?.name).toBe('AeroPress Go')
    expect(database.taken()).toEqual(['INSERT', 'SELECT', 'SELECT'])

    // the other products keep their entry
    await read('/products/matcha-whisk')
    expect(database.taken()).toEqual([])
  })

  it('removes a product', async () => {
    await read('/products/aeropress')

    expect((await app.inject({ method: 'DELETE', url: '/products/aeropress' })).status).toBe(204)

    expect((await app.inject({ url: '/products/aeropress' })).status).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: '/products/aeropress' })).status).toBe(404)
    expect((await read<ProductPage>('/products')).total).toBe(4)
  })

  it('imports products in one statement, and evicts each of them', async () => {
    await read('/products/aeropress')
    await read<ProductPage>('/products')
    database.taken()

    const response = await app.inject({
      method: 'POST',
      url: '/products/import',
      body: [
        { id: 'gongfu-tray', ...gongfu },
        { id: 'aeropress', name: 'AeroPress', category: 'coffee', priceCents: 3490, stock: 120 },
      ],
    })

    expect(response.json()).toEqual({ imported: 2 })
    expect((await read('/products/aeropress')).priceCents).toBe(3490)
    expect((await read<ProductPage>('/products')).total).toBe(6)
    expect(database.taken()).toEqual(['INSERT', 'SELECT', 'SELECT'])
  })

  it('refuses an invalid request before the cache', async () => {
    for (const request of [
      { url: '/products?page=0' },
      { url: '/products/Not%20an%20id' },
      { method: 'PUT', url: '/products/aeropress', body: { ...gongfu, priceCents: -1 } },
      { method: 'POST', url: '/products/import', body: Array(2).fill({ id: 'twice', ...gongfu }) },
    ] as const) {
      expect((await app.inject(request)).status).toBe(400)
    }
    expect(database.taken()).toEqual([])
  })

  it('accepts figures that are late', async () => {
    const before = await read<object[]>('/categories')
    expect(before).toEqual([
      { category: 'coffee', products: 3, stockValueCents: 3990 * 120 + 8900 * 35 + 6450 * 18 },
      { category: 'tea', products: 2, stockValueCents: 4200 * 40 + 1450 * 210 },
    ])
    await put('gongfu-tray', gongfu)
    // nothing evicts them: they are 30 seconds old at most
    expect(await read<object[]>('/categories')).toEqual(before)
  })

  it('answers without the store', async () => {
    await app.close()
    await database.close()
    const down = (): never => {
      throw new Error('Redis is not connected')
    }
    await start({ name: 'redis', format: 'string', read: down, write: down, evict: down, invalidate: down })

    await read('/products/aeropress')
    expect((await put('aeropress', { ...gongfu, name: 'AeroPress Go' })).status).toBe(200)
    expect((await read('/products/aeropress')).name).toBe('AeroPress Go')
    expect(database.taken()).toEqual(['SELECT', 'INSERT', 'SELECT'])
    expect((await app.inject({ url: '/health' })).status).toBe(200)
  })
})
