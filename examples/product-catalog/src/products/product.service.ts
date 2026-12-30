import type { CacheManager } from '@znight/cache'
import type { CategorySummary, NewProduct, Product, ProductFilter, ProductPage } from './product.js'
import type { ProductRepository } from './product.repository.js'

import { Cacheable, CacheEvict } from '@znight/cache'
import { Injectable } from '@znight/core'

import { ProductById, ProductPages } from './product.caches.js'

/**
 * The products, read through the caches. Evictions run once a method has succeeded, so after the
 * statement is committed, and a read that started before one never puts the old product back, even on
 * another instance.
 */
@Injectable()
export class ProductService {
  constructor(
    private readonly products: ProductRepository,
    private readonly caches: CacheManager,
  ) {}

  /** The key is the parameters: `[id]`. */
  @Cacheable(ProductById)
  findById(id: string): Promise<Product | undefined> {
    return this.products.findById(id)
  }

  /** Requests for the same page that arrive together share one query. */
  @Cacheable(ProductPages)
  list(filter: ProductFilter): Promise<ProductPage> {
    return this.products.list(filter)
  }

  /** A cache of its own, that nothing evicts: these figures may be 30 seconds late. */
  @Cacheable({ ttl: '30s' })
  summarize(): Promise<CategorySummary[]> {
    return this.products.summarize()
  }

  /** `product.id` is checked at build time: it must exist, and be what `ProductById` expects. */
  @CacheEvict(ProductById, { key: ['product.id'] })
  @CacheEvict(ProductPages, { all: true })
  async save(product: NewProduct): Promise<Product> {
    const [saved] = await this.products.save([product])
    return saved as Product
  }

  @CacheEvict(ProductById)
  @CacheEvict(ProductPages, { all: true })
  remove(id: string): Promise<boolean> {
    return this.products.remove(id)
  }

  /** A decorator evicts one key or all of them. For a list of keys, `CacheManager` does the same by hand. */
  async import(products: readonly NewProduct[]): Promise<number> {
    const saved = await this.products.save(products)
    await Promise.all([
      this.caches.clear(ProductPages),
      ...saved.map(product => this.caches.evict(ProductById, [product.id])),
    ])
    return saved.length
  }
}
