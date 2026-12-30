/**
 * The Apollo driver (`@znight/graphql/apollo`, RFC 0009 §5.2): its options (what the engine owns is
 * refused), Apollo Server's context (`apolloContext()`), the engine behind its gateway executor
 * (limits, introspection, masking once), its plugins (field hooks, cache control, persisted
 * queries), `formatError`, the landing pages, CSRF prevention and `GET`, `POST` bodies, chunked
 * responses, aborted requests, and its lifecycle (`server.stop()`). The scenarios shared with the
 * other drivers are in `drivers/conformance.test.ts`.
 */
import type { ApolloServerPlugin, GraphQLRequestListener } from '@apollo/server'
import type { GraphQLOperationEvent, ZnightError } from '@znight/core'
import type { ValidationContext } from 'graphql'
import type { GraphQLContext, GraphQLPluginOptions } from '../src/index.ts'

import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { HeaderMap } from '@apollo/server'
import { HttpPlugin } from '@znight/http'
import { TestApp } from '@znight/testing'
import { GraphQLError } from 'graphql'

import { type ApolloServerContext, apolloContext, apolloDriver } from '../src/apollo.ts'
import { GraphQLException, GraphQLPlugin } from '../src/index.ts'
import { resolveGraphQLOptions } from '../src/options.ts'
import { executeOperation, subscribeOperation } from '../src/testing.ts'
import { yogaDriver } from '../src/yoga.ts'
import { bind, captureLogger, field, graphqlMetadata } from './support/app.ts'
import { HTTP_EXTERNALS, observed, startLibrary } from './support/library.ts'
import { describe, expect, it } from 'bun:test'

const seen: GraphQLContext[] = []

class Library {
  hello(args: { name?: string | null }, _parent: unknown, ctx: GraphQLContext): string {
    seen.push(ctx)
    return `Hello ${args.name ?? 'world'}`
  }
  fail(): string {
    throw new Error('postgres://secret')
  }
  teapot(): string {
    throw new GraphQLException('Short and stout', { code: 'TEAPOT', extensions: { http: { status: 418 } } })
  }
  cached(
    _args: unknown,
    _parent: unknown,
    _ctx: unknown,
    info: { cacheControl: { setCacheHint(hint: object): void } },
  ) {
    info.cacheControl.setCacheHint({ maxAge: 60 })
    return 'cached'
  }
  rename(args: { name: string }, _parent: unknown, ctx: GraphQLContext): string {
    seen.push(ctx)
    return args.name
  }
  async *ticks(): AsyncGenerator<number> {
    for (let n = 1; n <= 2; n++) yield await Promise.resolve(n)
  }
}

function metadata() {
  const name = [{ name: 'name', type: 'String' }]
  return graphqlMetadata({
    providers: [Library],
    types: [
      {
        kind: 'object',
        name: 'Query',
        fields: [
          field('hello', 'String!', bind(Library, 'hello'), { args: name }),
          field('fail', 'String', bind(Library, 'fail')),
          field('teapot', 'String', bind(Library, 'teapot')),
          field('cached', 'String!', bind(Library, 'cached')),
        ],
      },
      {
        kind: 'object',
        name: 'Mutation',
        fields: [field('rename', 'String!', bind(Library, 'rename', { operation: 'mutation' }), { args: name })],
      },
      {
        kind: 'object',
        name: 'Subscription',
        fields: [field('ticks', 'Int!', bind(Library, 'ticks', { operation: 'subscription' }))],
      },
    ],
    externals: HTTP_EXTERNALS,
  })
}

function create(options: GraphQLPluginOptions, logger = captureLogger()): Promise<TestApp> {
  return TestApp.create({
    metadata: metadata(),
    plugins: [HttpPlugin.configure({ port: 0 }), GraphQLPlugin.configure(options)],
    logger,
  })
}

function send(app: TestApp, body: unknown, headers: Record<string, string> = {}) {
  return app.inject({
    method: 'POST',
    url: '/graphql',
    headers: { 'content-type': 'application/json', accept: 'application/graphql-response+json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function post(app: TestApp, query: string, headers: Record<string, string> = {}) {
  return send(app, { query }, headers)
}

function listener(hooks: GraphQLRequestListener<ApolloServerContext>): ApolloServerPlugin<ApolloServerContext> {
  return { requestDidStart: () => Promise.resolve(hooks) }
}

function thrown(run: () => unknown): ZnightError {
  try {
    run()
  } catch (error) {
    return error as ZnightError
  }
  throw new Error('did not throw')
}

async function rejection(run: Promise<unknown>): Promise<ZnightError> {
  try {
    await run
  } catch (error) {
    return error as ZnightError
  }
  throw new Error('did not reject')
}

const MASKED = { message: 'Unexpected error.', extensions: { code: 'INTERNAL_SERVER_ERROR' } }

describe('apolloDriver()', () => {
  it('is a driver for the driver option', () => {
    const driver = apolloDriver()
    expect(driver.name).toBe('apollo')
    expect(driver.apollo).toBeUndefined()
    expect(resolveGraphQLOptions({ driver }, {}).driver).toBe(driver)
  })

  it('refuses the options the engine, GraphQLPlugin or the application own (ZNIGHT066)', () => {
    for (const [key, hint] of [
      ['schema', 'the engine serves the schema GraphQLPlugin built'],
      ['typeDefs', 'the engine serves the schema GraphQLPlugin built'],
      ['resolvers', 'write @Resolver() classes: the engine runs them'],
      [
        'gateway',
        'the driver runs the engine through it; put a router (Apollo Router, Hive Gateway) in front of the application',
      ],
      ['rootValue', 'root fields are methods of @Resolver() classes'],
      ['fieldResolver', 'the engine resolves the fields without a resolver'],
      ['executionOptions', 'the engine executes the operations'],
      ['parseOptions', 'set limits.maxTokens of GraphQLPlugin'],
      ['introspection', 'set the introspection option of GraphQLPlugin'],
      ['dangerouslyDisableValidation', 'the engine only executes validated documents'],
      ['includeStacktraceInErrorResponses', 'the engine masks errors once (exposeErrors, errorMappers)'],
      [
        'allowBatchedHttpRequests',
        'Send one operation per request: the operations of a batch would share the request scope and its GraphQLContext',
      ],
      ['stopOnTerminationSignals', 'the application stops Apollo Server once HttpPlugin drained its requests'],
      ['nodeEnv', 'the options of GraphQLPlugin decide what it would (introspection, graphiql, exposeErrors)'],
    ] as const) {
      const error = thrown(() => apolloDriver({ [key]: true } as never))
      expect(error.message).toBe(
        `ZNIGHT066: apolloDriver(): the ${key} option of Apollo Server is not available with Znight`,
      )
      expect(error.hints).toEqual([hint])
    }
    // a type error for typed callers
    // @ts-expect-error introspection is not an ApolloDriverOptions option
    expect(() => apolloDriver({ introspection: true })).toThrow('the introspection option of Apollo Server')
    expect(thrown(() => apolloDriver({ plugins: {} } as never)).message).toContain('plugins must be an array')
    expect(thrown(() => apolloDriver({ validationRules: {} } as never)).message).toContain('must be an array')
    expect(thrown(() => apolloDriver({ formatError: true } as never)).message).toContain('must be a function')
    expect(thrown(() => apolloDriver(null as never)).message).toContain('expected an options object')
  })

  it('serves one application at a time, and another once stopped', async () => {
    const plugins: ApolloServerPlugin<ApolloServerContext>[] = []
    const driver = apolloDriver({ plugins })
    const first = await create({ driver })
    expect(driver.apollo).toBeDefined()
    // Apollo Server adds its default plugins to an array of its own
    expect(plugins).toEqual([])
    const error = await rejection(create({ driver }))
    expect(error.message).toBe('ZNIGHT066: GraphQLPlugin: the apollo driver failed to start')
    expect((error.cause as Error).message).toContain('this driver already serves an application')
    await first.close()
    expect(driver.apollo).toBeUndefined()
    await using second = await create({ driver })
    expect((await executeOperation(second, { query: '{ hello }' })).data).toEqual({ hello: 'Hello world' })
  })

  it('fails the boot when Apollo Server does not start, and can then be started again', async () => {
    let broken = true
    const driver = apolloDriver({
      plugins: [
        {
          serverWillStart: () =>
            broken ? Promise.reject(new Error('no graph ref')) : Promise.resolve(undefined as undefined),
        },
      ],
    })
    const error = await rejection(create({ driver }))
    expect(error.message).toBe('ZNIGHT066: GraphQLPlugin: the apollo driver failed to start')
    expect((error.cause as Error).message).toBe('no graph ref')
    expect(driver.apollo).toBeUndefined()
    broken = false
    await using app = await create({ driver })
    expect((await post(app, '{ hello }')).status).toBe(200)
  })
})

describe('the Apollo driver', () => {
  it("executes on the engine: GraphQLContext in resolvers, Apollo Server's context as serverContext", async () => {
    const tenant: ApolloServerPlugin<ApolloServerContext> = listener({
      didResolveOperation: ({ contextValue }) => {
        Object.assign(contextValue, { tenant: contextValue.znight.header('x-tenant') })
        return Promise.resolve()
      },
    })
    await using app = await create({ driver: apolloDriver({ plugins: [tenant] }) })
    seen.length = 0
    const res = await send(
      app,
      {
        query: 'query Hi($name: String) { hello(name: $name) } query Other { hello }',
        operationName: 'Hi',
        variables: { name: 'Ada' },
      },
      { 'x-request-id': 'req-42', 'x-tenant': 'acme' },
    )
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/graphql-response+json; charset=utf-8')
    expect(res.json()).toEqual({ data: { hello: 'Hello Ada' } })
    const ctx = seen[0] as GraphQLContext
    expect(ctx.transport).toBe('http')
    expect(ctx.operationName).toBe('Hi')
    expect(ctx.requestId).toBe('req-42')
    const apollo = apolloContext<{ tenant: string }>(ctx)
    expect(apollo.znight).toBe(ctx.http as never)
    expect(apollo.tenant).toBe('acme')
  })

  it('masks errors once (the engine): formatError only sees masked ones', async () => {
    const formatted: unknown[] = []
    const logs = captureLogger()
    await using masked = await create(
      {
        driver: apolloDriver({
          formatError: (shown, error) => {
            formatted.push([shown.message, (error as Error).message, (error as GraphQLError).originalError])
            return { ...shown, extensions: { ...shown.extensions, documentation: 'https://example.com/errors' } }
          },
        }),
      },
      logs,
    )
    const response = await post(masked, '{ fail }')
    expect(response.status).toBe(200)
    expect(response.json()).toEqual({
      data: { fail: null },
      errors: [
        {
          message: 'Unexpected error.',
          locations: [{ line: 1, column: 3 }],
          path: ['fail'],
          extensions: { code: 'INTERNAL_SERVER_ERROR', documentation: 'https://example.com/errors' },
        },
      ],
    })
    expect(formatted).toEqual([['Unexpected error.', 'Unexpected error.', undefined]])
    // logged once, by the engine
    expect(logs.messages('error')).toHaveLength(1)
    await using exposed = await create({ driver: apolloDriver(), exposeErrors: true })
    expect((await post(exposed, '{ fail }')).json()).toMatchObject({ errors: [{ message: 'postgres://secret' }] })
    // Apollo Server's convention: extensions.http is the response's, never sent
    const teapot = await post(exposed, '{ teapot }')
    expect(teapot.status).toBe(418)
    expect(teapot.json()).toMatchObject({ errors: [{ message: 'Short and stout', extensions: { code: 'TEAPOT' } }] })
    expect(teapot.body).not.toContain('http')
  })

  it('masks errors thrown outside the engine (a plugin), logged once; exposes them with exposeErrors', async () => {
    const leaking = listener({
      didResolveOperation: ({ source }) => {
        if (source.includes('leak')) throw new Error('connect ECONNREFUSED redis://admin:pw@10.0.0.5')
        if (source.includes('text')) throw 'redis://admin:pw@10.0.0.5' as unknown as Error
        if (source.includes('coded')) throw new GraphQLError('Slow down', { extensions: { code: 'RATE_LIMITED' } })
        if (source.includes('plain')) throw new GraphQLError('Not today')
        return Promise.resolve()
      },
      willSendResponse: ({ source }) =>
        source?.includes('late') ? Promise.reject(new Error('redis://admin:pw@10.0.0.5')) : Promise.resolve(),
    })
    const logs = captureLogger()
    await using masked = await create({ driver: apolloDriver({ plugins: [leaking] }) }, logs)
    for (const alias of ['leak', 'text']) {
      logs.entries.length = 0
      const response = await post(masked, `{ ${alias}: hello }`)
      expect(response.status).toBe(500)
      expect(response.json()).toEqual({ errors: [MASKED] })
      expect(logs.messages('error')).toEqual([
        'GraphQL: an error was thrown outside the engine (by Apollo Server or a plugin)',
      ])
      expect(String(logs.entries.at(-1)?.context?.['err'])).toContain('redis://admin:pw@10.0.0.5')
    }
    // a hook Apollo Server does not expect to fail: logged by Apollo Server, on the application logger
    logs.entries.length = 0
    const late = await post(masked, '{ late: hello }')
    expect(late.status).toBe(500)
    expect(late.json()).toEqual({ errors: [MASKED] })
    expect(logs.messages('error')).toEqual([
      'Apollo Server: Unexpected error processing request: Error: redis://admin:pw@10.0.0.5',
    ])
    // a GraphQLError thrown on purpose is the plugin's answer: kept
    expect((await post(masked, '{ coded: hello }')).json()).toEqual({
      errors: [{ message: 'Slow down', extensions: { code: 'RATE_LIMITED' } }],
    })
    expect((await post(masked, '{ plain: hello }')).json()).toMatchObject({ errors: [{ message: 'Not today' }] })
    await using exposed = await create({ driver: apolloDriver({ plugins: [leaking] }), exposeErrors: true })
    expect((await post(exposed, '{ leak: hello }')).json()).toMatchObject({
      errors: [{ message: 'connect ECONNREFUSED redis://admin:pw@10.0.0.5' }],
    })
  })

  it('masks and logs the failure of a formatError', async () => {
    const logs = captureLogger()
    await using app = await create(
      {
        driver: apolloDriver({
          formatError: () => {
            throw new Error('formatter down')
          },
        }),
      },
      logs,
    )
    const response = await post(app, '{ nope }')
    expect(response.status).toBe(400)
    expect(response.json()).toEqual({ errors: [MASKED] })
    expect(logs.messages('error')).toHaveLength(1)
  })

  it("validates with the engine's rules, then the application's: limits, introspection, suggestions", async () => {
    const noOther = (context: ValidationContext) => ({
      OperationDefinition: (node: { name?: { value: string } | undefined }) => {
        if (node.name?.value === 'Forbidden') context.reportError(new GraphQLError('Not this one'))
      },
    })
    await using app = await create({
      driver: apolloDriver({ validationRules: [noOther] }),
      introspection: false,
      limits: { maxAliases: 2, maxTokens: 20 },
    })
    const errors = async (query: string): Promise<unknown> => {
      const response = await post(app, query)
      expect(response.status).toBe(400)
      return (response.json() as { errors: { message: string; extensions: { code: string } }[] }).errors.map(error => [
        error.extensions.code,
        error.message,
      ])
    }
    // the code of the engine's rule, not Apollo Server's
    expect(await errors('{ a: hello b: hello c: hello }')).toEqual([
      ['QUERY_TOO_COMPLEX', expect.stringContaining('alias')],
    ])
    // reported once, by the engine's rule
    expect(await errors('{ __schema { description } }')).toEqual([
      ['GRAPHQL_VALIDATION_FAILED', expect.stringContaining('introspection')],
    ])
    // no suggestion ("Did you mean ...") when introspection is off
    expect(await errors('{ helo }')).toEqual([
      ['GRAPHQL_VALIDATION_FAILED', 'Cannot query field "helo" on type "Query".'],
    ])
    expect(await errors('query Forbidden { hello }')).toEqual([['GRAPHQL_VALIDATION_FAILED', 'Not this one']])
    expect(await errors(`{ ${'hello '.repeat(30)} }`)).toEqual([
      ['GRAPHQL_PARSE_FAILED', expect.stringContaining('tokens')],
    ])
    await using open = await create({ driver: apolloDriver(), introspection: true })
    expect((await post(open, '{ __schema { queryType { name } } }')).json()).toEqual({
      data: { __schema: { queryType: { name: 'Query' } } },
    })
    expect((await post(open, '{ helo }')).body).toContain('Did you mean')
  })

  it('refuses invalid variables and unknown operations (400), without executing', async () => {
    await using app = await create({ driver: apolloDriver() })
    seen.length = 0
    const variables = await send(app, {
      query: 'query Hi($name: String) { hello(name: $name) }',
      variables: { name: { nested: true } },
    })
    expect(variables.status).toBe(400)
    expect(variables.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    const operation = await send(app, { query: 'query Hi { hello }', operationName: 'Bye' })
    expect(operation.status).toBe(400)
    expect(operation.json()).toMatchObject({ errors: [{ extensions: { code: 'OPERATION_RESOLUTION_FAILURE' } }] })
    expect(seen).toEqual([])
  })

  it('reports operations to the hook with driver apollo, and refuses subscriptions (400)', async () => {
    await using app = await create({ driver: apolloDriver() })
    const events: GraphQLOperationEvent[] = []
    app.app.hooks.on('graphql:operation', event => events.push(event))
    await post(app, 'query Hi { hello }')
    const refused = await post(app, 'subscription Ticks { ticks }')
    expect(refused.status).toBe(400)
    expect(refused.json()).toEqual({
      errors: [
        {
          message: 'Subscriptions are not available over HTTP on this endpoint',
          extensions: { code: 'BAD_REQUEST' },
        },
      ],
    })
    expect(events.map(event => [event.operationName, event.driver, event.transport, event.outcome])).toEqual([
      ['Hi', 'apollo', 'http', 'success'],
      ['Ticks', 'apollo', 'http', 'rejected'],
    ])
  })

  it('subscribeOperation() falls back to GraphQLPlugin.subscribe(): Apollo Server has no event stream', async () => {
    await using app = await create({ driver: apolloDriver() })
    await using stream = await subscribeOperation(app, { query: 'subscription Ticks { ticks }' })
    expect([(await stream.next()).value, (await stream.next()).value, (await stream.next()).done]).toEqual([
      { data: { ticks: 1 } },
      { data: { ticks: 2 } },
      true,
    ])
    // Apollo Server ran the mutation before refusing the media type: never sent twice
    seen.length = 0
    const mutation = await subscribeOperation(app, { query: 'mutation { rename(name: "Ada") }' })
    expect(mutation.status).toBe(406)
    expect(seen).toHaveLength(1)
  })

  it("keeps Apollo Server's CSRF prevention on GET, answers 405 when http.get is off", async () => {
    await using app = await create({ driver: apolloDriver() })
    const get = (target: TestApp, query: string, headers: Record<string, string> = {}, method = 'GET') =>
      target.inject({ method, url: '/graphql', query: { query }, headers })
    const blocked = await get(app, '{ hello }')
    expect(blocked.status).toBe(400)
    expect(blocked.body).toContain('Cross-Site Request Forgery')
    const preflighted = { 'apollo-require-preflight': 'true' }
    expect((await get(app, '{ hello }', preflighted)).json()).toEqual({ data: { hello: 'Hello world' } })
    const head = await get(app, '{ hello }', preflighted, 'HEAD')
    expect([head.status, head.body]).toEqual([200, ''])
    const mutation = await get(app, 'mutation { rename(name: "Ada") }', preflighted)
    expect([mutation.status, mutation.headers['allow']]).toEqual([405, 'POST'])

    await using open = await create({ driver: apolloDriver({ csrfPrevention: false }) })
    expect((await get(open, '{ hello }')).status).toBe(200)

    await using closed = await create({ driver: apolloDriver(), http: { get: false } })
    const refused = await get(closed, '{ hello }', preflighted)
    expect([refused.status, refused.headers['allow']]).toEqual([405, 'POST'])
  })

  it('serves Apollo Sandbox with the graphiql option, and the landing page of a plugin', async () => {
    const page = (target: TestApp, accept = 'text/html') =>
      target.inject({ method: 'GET', url: '/graphql', query: { query: '{ hello }' }, headers: { accept } })
    await using app = await create({ driver: apolloDriver(), graphiql: true })
    const sandbox = await page(app)
    expect(sandbox.status).toBe(200)
    expect(sandbox.headers['content-type']).toContain('text/html')
    expect(sandbox.body).toContain('embeddable-sandbox.cdn.apollographql.com')
    // its own policy (a <meta> tag) applies, not the default-src 'none' of HttpPlugin
    expect(sandbox.headers['content-security-policy']).toBe("frame-ancestors 'none'")
    expect(sandbox.body).toContain('http-equiv="Content-Security-Policy"')

    await using none = await create({ driver: apolloDriver(), graphiql: false })
    expect((await page(none)).status).toBe(400)

    const custom: ApolloServerPlugin = {
      serverWillStart: () =>
        Promise.resolve({ renderLandingPage: () => Promise.resolve({ html: '<h1>Our graph</h1>' }) }),
    }
    await using own = await create({ driver: apolloDriver({ plugins: [custom] }), graphiql: false })
    expect((await page(own)).body).toBe('<h1>Our graph</h1>')

    await using ideOnly = await create({ driver: apolloDriver(), graphiql: true, http: { get: false } })
    expect((await page(ideOnly)).status).toBe(200)
    expect((await page(ideOnly, 'application/json')).status).toBe(405)
    // JSON preferred to the page: the query is not executed
    seen.length = 0
    expect((await page(ideOnly, 'application/json, text/html;q=0.5')).status).toBe(400)
    expect(seen).toEqual([])
  })

  it('reads the body under http.bodyLimit, and refuses the bodies it cannot read', async () => {
    await using app = await create({ driver: apolloDriver(), http: { bodyLimit: '1kb' } })
    const status = async (body: string | Uint8Array, headers: Record<string, string> = {}) => {
      const response = await app.inject({
        method: 'POST',
        url: '/graphql',
        headers: { 'content-type': 'application/json', ...headers },
        body: body as string,
      })
      const code = (response.json() as { errors: { extensions: { code: string } }[] }).errors[0]?.extensions.code
      return [response.status, code]
    }
    expect(await status(JSON.stringify({ query: `{ hello(name: "${'x'.repeat(2_000)}") }` }))).toEqual([
      413,
      'BAD_REQUEST',
    ])
    expect(await status('{ "query": ')).toEqual([400, 'BAD_REQUEST'])
    expect(await status('')).toEqual([400, 'BAD_REQUEST'])
    expect(await status(gzipSync('{ "query": "{ hello }" }'), { 'content-encoding': 'gzip' })).toEqual([
      415,
      'BAD_REQUEST',
    ])
    expect(await status(JSON.stringify([{ query: '{ hello }' }]))).toEqual([400, 'BAD_REQUEST'])
  })

  it('keeps automatic persisted queries', async () => {
    await using app = await create({ driver: apolloDriver() })
    const query = '{ hello(name: "APQ") }'
    const extensions = { persistedQuery: { version: 1, sha256Hash: createHash('sha256').update(query).digest('hex') } }
    expect((await send(app, { extensions })).json()).toMatchObject({
      errors: [{ message: 'PersistedQueryNotFound', extensions: { code: 'PERSISTED_QUERY_NOT_FOUND' } }],
    })
    expect((await send(app, { query, extensions })).json()).toEqual({ data: { hello: 'Hello APQ' } })
    expect((await send(app, { extensions })).json()).toEqual({ data: { hello: 'Hello APQ' } })
  })

  it('calls the field hooks of the plugins (willResolveField), cache control included', async () => {
    const fields: unknown[] = []
    const tracing = listener({
      executionDidStart: () =>
        Promise.resolve({
          willResolveField: ({ info }) => {
            const path = `${info.parentType.name}.${info.fieldName}`
            return (error, result) => fields.push([path, error, result])
          },
        }),
    })
    await using app = await create({ driver: apolloDriver({ plugins: [tracing] }) })
    expect((await post(app, '{ cached }')).headers['cache-control']).toBe('max-age=60, public')
    expect((await post(app, '{ cached hello }')).headers['cache-control']).toBe('no-store')
    expect(fields).toEqual([
      ['Query.cached', null, 'cached'],
      ['Query.cached', null, 'cached'],
      ['Query.hello', null, 'Hello world'],
    ])
    // an operation executed on the plugin is not Apollo Server's
    fields.length = 0
    const plugin = app.app.getPlugin<GraphQLPlugin>('graphql') as GraphQLPlugin
    expect(await plugin.execute({ query: '{ hello }' })).toEqual({ data: { hello: 'Hello world' } })
    expect(fields).toEqual([])
  })

  it('streams a chunked response (a plugin answering incrementally), and ends it when the client leaves', async () => {
    const ended: string[] = []
    async function* later() {
      try {
        yield { hasNext: true as const, incremental: [{ id: '0', data: { hello: 'later' } }] }
        yield await Promise.resolve({ hasNext: false as const, completed: [{ id: '0' }] })
      } finally {
        ended.push('later')
      }
    }
    const incremental = listener({
      responseForOperation: () =>
        Promise.resolve({
          http: { status: 200, headers: new HeaderMap([['x-incremental', 'yes']]) },
          body: {
            kind: 'incremental' as const,
            initialResult: { data: {}, hasNext: true as const, pending: [{ id: '0', path: [] }] },
            subsequentResults: later() as never,
          },
        }),
    })
    await using app = await create({ driver: apolloDriver({ plugins: [incremental] }) })
    const accept = 'multipart/mixed; incrementalSpec=v0.2'
    const response = await post(app, '{ hello }', { accept })
    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toStartWith('multipart/mixed; boundary="-"')
    expect(response.headers['x-incremental']).toBe('yes')
    // the initial result, then the two later ones
    expect(response.body.match(/content-type: application\/json/g)).toHaveLength(3)
    expect(response.body).toEndWith('{"hasNext":false,"completed":[{"id":"0"}]}\r\n-----\r\n')
    expect(ended).toEqual(['later'])
    const left = await app.injectStream({
      method: 'POST',
      url: '/graphql',
      headers: { 'content-type': 'application/json', accept },
      body: JSON.stringify({ query: '{ hello }' }),
    })
    const reader = left.body.getReader()
    await reader.read()
    await reader.read()
    await reader.cancel()
    await Bun.sleep(5)
    expect(ended).toEqual(['later', 'later'])
  })

  it('aborts the execution when the client leaves, without logging an error', async () => {
    const codes: unknown[] = []
    const plugin = listener({
      didEncounterErrors: ({ errors }) => {
        codes.push(...errors.map(error => error.extensions['code']))
        return Promise.resolve()
      },
    })
    const app = await startLibrary({ graphql: { driver: apolloDriver({ plugins: [plugin] }) } })
    try {
      observed.aborts.length = 0
      const abort = new AbortController()
      const request = fetch(app.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ slow(ms: 5000) }' }),
        signal: abort.signal,
      }).catch((error: unknown) => error)
      await Bun.sleep(50)
      abort.abort()
      await request
      for (let attempt = 0; attempt < 200 && codes.length === 0; attempt++) await Bun.sleep(5)
      expect(observed.aborts).toHaveLength(1)
      expect(codes).toEqual(['REQUEST_ABORTED'])
      expect(app.logs.messages('error')).toEqual([])
    } finally {
      await app.stop()
    }
  })

  for (const graphqlFirst of [false, true]) {
    const order = graphqlFirst ? 'GraphQLPlugin before HttpPlugin' : 'HttpPlugin before GraphQLPlugin'
    it(`serves the requests of the drain, then stops Apollo Server (${order})`, async () => {
      const steps: unknown[] = []
      const http = HttpPlugin.configure({ port: 0 })
      // stops between GraphQLPlugin and HttpPlugin, whatever their order
      const probe = {
        name: 'probe',
        onStop: async () => {
          // the request a keep-alive client sends while the application stops (TestApp.inject() refuses it)
          const response = await http.inject({
            method: 'POST',
            url: '/graphql',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: '{ hello }' }),
          })
          steps.push(JSON.parse(response.body))
        },
      }
      const stopping: ApolloServerPlugin = {
        serverWillStart: () =>
          Promise.resolve({
            drainServer: () => Promise.resolve(void steps.push('drainServer')),
            serverWillStop: () => Promise.resolve(void steps.push('serverWillStop')),
          }),
      }
      const driver = apolloDriver({ plugins: [stopping] })
      const graphql = GraphQLPlugin.configure({ driver })
      const app = await TestApp.create({
        metadata: metadata(),
        plugins: graphqlFirst ? [graphql, probe, http] : [http, probe, graphql],
        logger: captureLogger(),
      })
      await app.close()
      expect(steps).toEqual([{ data: { hello: 'Hello world' } }, 'drainServer', 'serverWillStop'])
      expect(driver.apollo).toBeUndefined()
    })
  }

  it('answers 503 once stopped (a request reaching the stopped driver)', async () => {
    const driver = apolloDriver()
    const app = await create({ driver })
    const routes = driver.routes?.({ path: '/graphql', endpoint: '/graphql' }) ?? []
    await app.close()
    for (const route of routes) {
      const ctx = { method: route.method, url: '/graphql', headers: { 'content-type': 'application/json' } }
      const response = (await route.handler(ctx as never)) as Response
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({
        errors: [{ message: 'The server is shutting down, retry later', extensions: { code: 'SERVICE_UNAVAILABLE' } }],
      })
    }
    expect(routes).toHaveLength(2)
  })

  it('leaves the termination signals to the application', async () => {
    const before = [process.listenerCount('SIGTERM'), process.listenerCount('SIGINT')]
    await using _app = await create({ driver: apolloDriver() })
    expect([process.listenerCount('SIGTERM'), process.listenerCount('SIGINT')]).toEqual(before)
  })

  it('apolloContext() refuses an operation the Apollo driver did not receive', async () => {
    for (const options of [{}, { driver: yogaDriver() }]) {
      await using app = await create(options)
      seen.length = 0
      await post(app, '{ hello }')
      expect(thrown(() => apolloContext(seen[0] as GraphQLContext)).message).toBe(
        'ZNIGHT066: apolloContext(): the operation was not received by the Apollo driver',
      )
    }
    // a context built by a unit test
    const znight = {} as ApolloServerContext['znight']
    expect(apolloContext({ serverContext: { znight } } as unknown as GraphQLContext).znight).toBe(znight)
  })
})
