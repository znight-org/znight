import type { NewProduct, Product } from '../src/products/product.js'

import { CacheManager } from '@znight/cache'
import { TestBed } from '@znight/testing'

import { metadata } from '../src/.znight/container.generated.js'
import { ProductById, ProductPages } from '../src/products/product.caches.js'
import { ProductRepository } from '../src/products/product.repository.js'
import { ProductService } from '../src/products/product.service.js'
import { describe, expect, test as it } from 'bun:test'

const whisk: NewProduct = { id: 'matcha-whisk', name: 'Matcha whisk', category: 'tea', priceCents: 1450, stock: 210 }
const saved: Product = { ...whisk, updatedAt: new Date('2026-12-30T10:00:00Z') }

/**
 * Unit tests: `TestBed` applies no interceptor, so the methods run each time and there is no cache to
 * empty between two tests. `CacheManager` is a dependency like another, auto-mocked.
 */
async function setup() {
  const { instance, mocks } = await TestBed.create(ProductService, { metadata })
  return { service: instance, repository: mocks.get(ProductRepository), caches: mocks.get(CacheManager) }
}

describe('ProductService', () => {
  it('reads the repository each time', async () => {
    const { service, repository } = await setup()
    repository.findById.mockResolvedValue(saved)

    expect(await service.findById('matcha-whisk')).toBe(saved)
    expect(await service.findById('matcha-whisk')).toBe(saved)

    expect(repository.findById).toHaveBeenCalledTimes(2)
  })

  it('evicts what an import has written', async () => {
    const { service, repository, caches } = await setup()
    repository.save.mockResolvedValue([saved])

    expect(await service.import([whisk])).toBe(1)

    expect(caches.clear).toHaveBeenCalledWith(ProductPages)
    expect(caches.evict).toHaveBeenCalledWith(ProductById, ['matcha-whisk'])
  })

  it('evicts nothing when an import fails', async () => {
    const { service, repository, caches } = await setup()
    repository.save.mockRejectedValue(new Error('the database is down'))

    await expect(service.import([whisk])).rejects.toThrow('the database is down')

    expect(caches.clear).not.toHaveBeenCalled()
    expect(caches.evict).not.toHaveBeenCalled()
  })
})
