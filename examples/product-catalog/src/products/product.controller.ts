import type { CategorySummary, Product, ProductPage } from './product.js'
import type { ProductService } from './product.service.js'

import { Body, Controller, Delete, Get, NotFoundException, Param, Post, Put, Query } from '@znight/http'

import { ProductId, ProductImport, ProductInput, ProductQuery } from './product.schemas.js'

/** Nothing here mentions the cache: it belongs to the methods of the service. */
@Controller()
export class ProductController {
  constructor(private readonly products: ProductService) {}

  /** GET /products?category=tea&search=whisk&page=1 */
  @Get('/products')
  list(@Query(ProductQuery) query: ProductQuery): Promise<ProductPage> {
    return this.products.list(query)
  }

  @Get('/products/:id')
  async get(@Param('id', ProductId) id: string): Promise<Product> {
    const product = await this.products.findById(id)
    if (product === undefined) throw new NotFoundException(`No product '${id}'`)
    return product
  }

  @Put('/products/:id')
  save(@Param('id', ProductId) id: string, @Body(ProductInput) input: ProductInput): Promise<Product> {
    return this.products.save({ id, ...input })
  }

  @Delete('/products/:id')
  async remove(@Param('id', ProductId) id: string): Promise<void> {
    if (!(await this.products.remove(id))) throw new NotFoundException(`No product '${id}'`)
  }

  @Post('/products/import')
  async import(@Body(ProductImport) products: ProductImport): Promise<{ imported: number }> {
    return { imported: await this.products.import(products) }
  }

  @Get('/categories')
  categories(): Promise<CategorySummary[]> {
    return this.products.summarize()
  }
}
