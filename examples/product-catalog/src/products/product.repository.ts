import type { Database, Row } from '../db/database.js'
import type { CategorySummary, NewProduct, Product, ProductFilter, ProductPage } from './product.js'

import { Injectable } from '@znight/core'

export const PAGE_SIZE = 20

const COLUMNS = 'id, name, category, price_cents, stock, updated_at'

interface ProductRow extends Row {
  id: string
  name: string
  category: string
  price_cents: number
  stock: number
  updated_at: Date
}

/** The SQL of the products. It knows nothing of the cache: every method reads or writes the database. */
@Injectable()
export class ProductRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<Product | undefined> {
    const [row] = await this.db.query<ProductRow>(`SELECT ${COLUMNS} FROM products WHERE id = $1`, [id])
    return row && toProduct(row)
  }

  async list({ category, search, page }: ProductFilter): Promise<ProductPage> {
    const rows = await this.db.query<ProductRow & { total: number }>(
      `SELECT ${COLUMNS}, count(*) OVER ()::integer AS total FROM products
       WHERE ($1::text IS NULL OR category = $1) AND ($2::text IS NULL OR strpos(lower(name), lower($2)) > 0)
       ORDER BY name, id LIMIT ${PAGE_SIZE} OFFSET $3`,
      [category ?? null, search ?? null, (page - 1) * PAGE_SIZE],
    )
    return { items: rows.map(toProduct), total: rows[0]?.total ?? 0, page }
  }

  async summarize(): Promise<CategorySummary[]> {
    const rows = await this.db.query<{ category: string; products: number; value: number }>(
      `SELECT category, count(*)::integer AS products, sum(price_cents::float8 * stock) AS value
       FROM products GROUP BY category ORDER BY category`,
    )
    return rows.map(row => ({ category: row.category, products: row.products, stockValueCents: row.value }))
  }

  /** Creates or replaces products. One statement: all of them are written, or none. */
  async save(products: readonly NewProduct[]): Promise<Product[]> {
    const rows = await this.db.query<ProductRow>(
      `INSERT INTO products (id, name, category, price_cents, stock)
       SELECT id, name, category, price_cents, stock
       FROM jsonb_to_recordset($1::jsonb) AS p (id text, name text, category text, price_cents integer, stock integer)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category,
         price_cents = EXCLUDED.price_cents, stock = EXCLUDED.stock, updated_at = now()
       RETURNING ${COLUMNS}`,
      [JSON.stringify(products.map(({ priceCents, ...product }) => ({ ...product, price_cents: priceCents })))],
    )
    return rows.map(toProduct)
  }

  /** `false` when there is no such product. */
  async remove(id: string): Promise<boolean> {
    return (await this.db.query('DELETE FROM products WHERE id = $1 RETURNING id', [id])).length > 0
  }
}

function toProduct(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    priceCents: row.price_cents,
    stock: row.stock,
    updatedAt: row.updated_at,
  }
}
