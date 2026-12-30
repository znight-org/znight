/**
 * The caches that several methods use, declared once: a name, the type of the key, the type of the
 * values and how long an entry lives. Everything else follows. The compiler checks that the key of each
 * `@Cacheable` and `@CacheEvict` fits, and TypeScript that `CacheManager` gets the right values.
 */
import type { Product, ProductFilter, ProductPage } from './product.js'

import { createCache } from '@znight/cache'

/**
 * One product. `undefined` is a value like another: an id that does not exist is remembered too, so a
 * client that asks for it again and again does not reach the database.
 */
export const ProductById = createCache<[id: string], Product | undefined>('products.by-id', { ttl: '5m' })

/**
 * The pages of the list. A write may change any of them, so they leave together. The filter is the key:
 * two filters with the same properties are the same entry, whatever their order.
 */
export const ProductPages = createCache<[filter: ProductFilter], ProductPage>('products.pages', { ttl: '1m' })
