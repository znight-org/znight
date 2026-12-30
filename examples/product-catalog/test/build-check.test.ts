import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from '@znight/compiler'

import options from '../znight.config.js'
import { afterAll, describe, expect, test as it } from 'bun:test'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const copies: string[] = []

afterAll(() => {
  for (const copy of copies) rmSync(copy, { recursive: true, force: true })
})

/** The errors of `znight build` on a copy of the application, once `find` is replaced in `file`. */
async function errorsAfter(file: string, find: string, replace: string): Promise<string[]> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'product-catalog-build-')))
  copies.push(root)
  cpSync(join(ROOT, 'src'), join(root, 'src'), { recursive: true, filter: source => !source.includes('.znight') })
  for (const name of ['package.json', 'tsconfig.json']) cpSync(join(ROOT, name), join(root, name))
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'), 'dir')
  const source = readFileSync(join(root, file), 'utf8')
  expect(source).toContain(find)
  writeFileSync(join(root, file), source.replace(find, replace))
  // in-repo: the @znight/* packages are analysed from their TypeScript sources
  const { diagnostics } = await compile({ ...options, root, conditions: ['@znight/source'] })
  return diagnostics.filter(found => found.severity === 'error').map(found => `${found.code} ${found.message}`)
}

/** The section "Try breaking it" of the README. */
describe('build-time checks of the caches', () => {
  for (const [what, file, find, replace, message] of [
    [
      'a path that does not exist',
      'src/products/product.service.ts',
      "['product.id']",
      "['product.sku']",
      "ZNIGHT090 @CacheEvict on ProductService.save(): NewProduct has no property 'sku', in the path 'product.sku'",
    ],
    [
      'a path of another type',
      'src/products/product.service.ts',
      "['product.id']",
      "['product.stock']",
      "ZNIGHT090 @CacheEvict on ProductService.save(): 'product.stock' may be a number, and the key of ProductById has a string there",
    ],
    [
      'a time to live that is not one',
      'src/products/product.service.ts',
      "'30s'",
      "'30 sec'",
      "ZNIGHT090 @Cacheable on ProductService.summarize(): 'ttl': '30 sec' is not a duration: use '30s' (ms, s, m, h, d)",
    ],
    [
      'two caches with the same name',
      'src/products/product.caches.ts',
      "'products.pages'",
      "'products.by-id'",
      "ZNIGHT090 Two caches are named 'products.by-id': ProductById and ProductPages",
    ],
    [
      'a value that cannot come back from a store',
      'src/products/product.ts',
      'readonly page: number\n}\n\nexport interface CategorySummary',
      'readonly page: number\n  next(): ProductPage\n}\n\nexport interface CategorySummary',
      'ZNIGHT090 The cache ProductPages holds a ProductPage, which has methods (next()): a shared store cannot give it back',
    ],
  ] as const) {
    it(`reports ${what}`, async () => {
      expect(await errorsAfter(file, find, replace)).toEqual([message])
    })
  }
})
