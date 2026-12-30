/** Validation schemas of the requests: any Standard Schema library works (Zod, Valibot, ArkType...). */
import { z } from 'zod'

export const ProductId = z
  .string()
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Expected words of a-z and 0-9, joined by "-"')

/** Body of `PUT /products/:id`. */
export const ProductInput = z.object({
  name: z.string().trim().min(1).max(200),
  category: z.string().trim().toLowerCase().min(1).max(50),
  priceCents: z.int().min(0).max(100_000_000),
  stock: z.int().min(0).max(1_000_000),
})
export type ProductInput = z.output<typeof ProductInput>

/** Body of `POST /products/import`: an id cannot come twice in the statement that writes them. */
export const ProductImport = z
  .array(ProductInput.extend({ id: ProductId }))
  .min(1)
  .max(1000)
  .refine(products => new Set(products.map(product => product.id)).size === products.length, 'Expected distinct ids')
export type ProductImport = z.output<typeof ProductImport>

/**
 * Query of `GET /products`. It is also the key of the pages, so it is normalised here: `?search=Tea` and
 * `?search=tea` are the same entry, and an unknown parameter does not make another one.
 */
export const ProductQuery = z.object({
  category: z.string().trim().toLowerCase().min(1).optional(),
  search: z.string().trim().toLowerCase().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
})
export type ProductQuery = z.output<typeof ProductQuery>
