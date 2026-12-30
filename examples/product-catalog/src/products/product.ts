/** A product. The caches keep it as it is, dates included. */
export interface Product {
  readonly id: string
  readonly name: string
  readonly category: string
  readonly priceCents: number
  readonly stock: number
  readonly updatedAt: Date
}

/** A product before it is written. */
export type NewProduct = Omit<Product, 'updatedAt'>

export interface ProductFilter {
  readonly category?: string | undefined
  readonly search?: string | undefined
  /** From 1. */
  readonly page: number
}

export interface ProductPage {
  readonly items: readonly Product[]
  readonly total: number
  readonly page: number
}

export interface CategorySummary {
  readonly category: string
  readonly products: number
  /** Price of everything in stock. */
  readonly stockValueCents: number
}
