/**
 * The "Serve the schema with Apollo Server" recipe (`apollo.plugins.ts`): the library application of
 * the compiler end-to-end test plus the plugins of the recipe (the Apollo driver), compiled, booted
 * and queried through Apollo Server on the endpoint. Guards (and their `ctx.http`), the singleton and
 * the request-scoped loaders, Standard Schema validation, error codes and the `graphql:operation`
 * hook keep working, because the engine executes every operation.
 */
import type { GraphQLOperationEvent, Plugin, ZnightMetadata } from '@znight/core'
import type { TempApp } from '../compiler/helpers.ts'

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { TestApp } from '@znight/testing'

import { subscribeOperation } from '../../src/testing.ts'
import { LIBRARY } from '../compiler/e2e-app.ts'
import { cleanupApps, compileApp, GRAPHQL_ROOT, render, tempApp } from '../compiler/helpers.ts'
import { captureLogger } from '../support/app.ts'
import { afterAll, beforeAll, describe, expect, test as it } from 'bun:test'

/**
 * The recipe, on a free port for the tests. The access guard of the library is a GraphQL guard: no
 * HTTP guard enforces its group on the endpoint, hence `enforcement: 'warn'`.
 */
const PLUGINS = fs
  .readFileSync(path.join(import.meta.dir, 'apollo.plugins.ts'), 'utf8')
  .replace('HttpPlugin.configure()', "HttpPlugin.configure({ port: 0, host: '127.0.0.1', enforcement: 'warn' })")
const STORE = 'src/catalog/catalog.store.ts#CatalogStore'
const EDITOR = { 'x-role': 'editor' }
const READER = { 'x-role': 'reader' }
const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/graphql-response+json' }
const ADD_BOOK = 'mutation Add($input: NewBookInput!) { addBook(input: $input) { id title author { name } } }'

interface Store {
  readonly authorBatches: (readonly string[])[]
  readonly reviewLoaders: number
}

interface Result {
  readonly data?: Record<string, unknown> | null
  readonly errors?: readonly { readonly message: string; readonly extensions?: Record<string, unknown> }[]
}

describe('the Apollo recipe', () => {
  let app: TempApp
  let server: TestApp
  let store: Store
  const operations: GraphQLOperationEvent[] = []

  function post(body: unknown, headers: Record<string, string> = {}) {
    return server.inject({ method: 'POST', url: '/graphql', headers: { ...JSON_HEADERS, ...headers }, body })
  }

  beforeAll(async () => {
    app = tempApp({ ...LIBRARY, 'src/graphql/apollo.plugins.ts': PLUGINS })
    fs.mkdirSync(path.join(app.root, 'node_modules/@apollo'), { recursive: true })
    fs.symlinkSync(
      fs.realpathSync.native(path.join(GRAPHQL_ROOT, 'node_modules/@apollo/server')),
      path.join(app.root, 'node_modules/@apollo/server'),
      'dir',
    )
    const result = await compileApp(app.root, { mode: 'build' })
    expect(render({ root: app.root, diagnostics: result.diagnostics })).toEqual([])
    fs.mkdirSync(path.dirname(result.outFile), { recursive: true })
    fs.writeFileSync(result.outFile, result.code)
    const generated = (await import(pathToFileURL(result.outFile).href)) as { metadata: ZnightMetadata }
    const recipe = (await import(pathToFileURL(path.join(app.root, 'src/graphql/apollo.plugins.ts')).href)) as {
      plugins(): Plugin[]
    }
    server = await TestApp.create({
      metadata: generated.metadata,
      plugins: recipe.plugins(),
      logger: captureLogger(),
    })
    server.app.hooks.on('graphql:operation', event => {
      operations.push(event)
    })
    store = server.get(STORE) as Store
  }, 60_000)

  afterAll(async () => {
    await server?.close()
    cleanupApps()
  })

  it('serves queries through Apollo Server, batching with the singleton and the request-scoped loaders', async () => {
    const authorBatches = store.authorBatches.length
    const reviewLoaders = store.reviewLoaders
    const res = await post({ query: '{ books(limit: 2) { items { title author { name } reviews { stars } } } }' })

    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('application/graphql-response+json')
    // the Apollo Server plugin of the recipe ran
    expect(res.headers['x-graphql-server']).toBe('apollo')
    expect(res.json<Result>()).toEqual({
      data: {
        books: {
          items: [
            { title: 'A Wizard of Earthsea', author: { name: 'Ursula K. Le Guin' }, reviews: [{ stars: 5 }] },
            { title: 'Children of Dune', author: { name: 'Frank Herbert' }, reviews: [] },
          ],
        },
      },
    })
    expect(store.authorBatches.slice(authorBatches)).toEqual([['a2', 'a1']])
    expect(store.reviewLoaders - reviewLoaders).toBe(1)
  })

  it('serves queries over GET with a header of the CSRF prevention', async () => {
    const query = encodeURIComponent('query One($id: ID!) { book(id: $id) { title } }')
    const variables = encodeURIComponent(JSON.stringify({ id: 'b1' }))
    const url = `/graphql?query=${query}&operationName=One&variables=${variables}`
    const res = await server.inject({ url, headers: { 'apollo-require-preflight': 'true' } })

    expect(res.status).toBe(200)
    expect(res.json<Result>()).toEqual({ data: { book: { title: 'Dune' } } })
    expect((await server.inject({ url })).status).toBe(400)
  })

  it('runs the GraphQL guards, which see the HTTP request of the route', async () => {
    const anonymous = await post({ query: '{ whoami }' })
    const reader = await post({ query: '{ whoami }' }, READER)

    expect(anonymous.json<Result>().errors?.map(error => [error.message, error.extensions?.['code']])).toEqual([
      ['Sign in first', 'UNAUTHENTICATED'],
    ])
    expect(reader.json<Result>()).toEqual({ data: { whoami: 'reader' } })
  })

  it('validates arguments and reports error codes as GraphQLPlugin formats them', async () => {
    const input = { title: '', isbn: '9780593098233', authorId: 'a1', genre: 'Fantasy' }
    const invalid = await post({ query: ADD_BOOK, variables: { input } }, EDITOR)
    const forbidden = await post({ query: ADD_BOOK, variables: { input: { ...input, title: 'Dune Messiah' } } }, READER)

    expect(invalid.json<Result>().errors?.map(error => error.extensions?.['code'])).toEqual(['BAD_USER_INPUT'])
    expect(forbidden.json<Result>().errors?.map(error => error.extensions?.['code'])).toEqual(['FORBIDDEN'])
  })

  it('emits the graphql:operation hook of every execution, not of the documents Apollo Server rejects', async () => {
    const before = operations.length
    const syntax = await post({ query: '{ books {' })
    const unknown = await post({ query: '{ nope }' })
    await post({ query: 'query Titles { books { total } }' })

    expect(syntax.status).toBe(400)
    expect(unknown.status).toBe(400)
    expect(unknown.json<Result>().errors?.[0]?.message).toContain('Cannot query field "nope"')
    expect(operations.slice(before)).toEqual([
      expect.objectContaining({ operationType: 'query', operationName: 'Titles', transport: 'http', driver: 'apollo' }),
    ])
  })

  it('leaves subscriptions to GraphQLPlugin.subscribe(), which subscribeOperation() falls back to', async () => {
    await using events = await subscribeOperation(server, {
      query: 'subscription { bookAdded(genre: Fantasy) { title } }',
    })
    const input = { title: 'Tehanu', isbn: '9781481465779', authorId: 'a2', genre: 'Fantasy' }
    const added = await post({ query: ADD_BOOK, variables: { input } }, EDITOR)

    expect(added.json<Result>().errors).toBeUndefined()
    expect((await events.next()).value).toEqual({ data: { bookAdded: { title: 'Tehanu' } } })
  })
})
