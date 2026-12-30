/**
 * `@znight/graphql/apollo`: the Apollo Server driver (RFC 0009 §5.2). Apollo Server 6 serves the
 * schema of `GraphQLPlugin` (its protocol, plugins, persisted queries, CSRF prevention, landing
 * pages, usage reporting) and hands every operation to Znight's engine through its `gateway`
 * option, the way Apollo Server runs a schema executed elsewhere. Apollo Server parses and validates
 * the documents itself, with the engine's limits and rules; the engine executes them, with the
 * application's guards, loaders, request scope, error masking and hook. Mounted as plugin routes of
 * `HttpPlugin`: the HTTP pipeline (request scope, hooks, guards, CORS, security headers, drain)
 * wraps every request, on every adapter, on Node.js and Bun, without an Apollo integration package.
 *
 * Needs `@apollo/server` (an optional peer dependency of `@znight/graphql`), only loaded by this entry.
 */
import type { ApolloServerOptionsWithGateway, BaseContext, HTTPGraphQLResponse } from '@apollo/server'
import type { CoreLogger } from '@znight/core'
import type { HttpContext } from '@znight/http'
import type { ExecutionArgs, ExecutionResult, GraphQLFormattedError } from 'graphql'
import type { GraphQLDriver, GraphQLDriverContext, GraphQLDriverRoute, GraphQLDriverRoutesContext } from './driver.ts'
import type { GraphQLEngine } from './engine.ts'
import type { GraphQLContext } from './types.ts'

import { ApolloServer, HeaderMap } from '@apollo/server'
import { ApolloServerPluginLandingPageDisabled } from '@apollo/server/plugin/disabled'
import { ErrorCode, ZnightError } from '@znight/core'
import { HttpResponse } from '@znight/http'
import { AbortedGraphQLExecutionError, GraphQLError } from 'graphql'

import { GraphQLErrorCode } from './errors.ts'
import { MASKED_MESSAGE } from './format.ts'
import {
  acceptsHtml,
  getNotAllowed,
  isOriginalGraphQLError,
  jsonMedia,
  maskOutsideError,
  shuttingDown,
} from './transport/driver.ts'
import { isJsonRequest, notJson, readJsonBody } from './transport/http.ts'

/** Apollo Server's context value (`contextValue`) of an operation: the `HttpContext` of the route, as `znight`. */
export interface ApolloServerContext extends BaseContext {
  readonly znight: HttpContext
}

/** Options of Apollo Server the engine or `GraphQLPlugin` own (RFC 0009 §4.6): refused by {@link apolloDriver}. */
const OWNED = [
  'schema',
  'typeDefs',
  'resolvers',
  'gateway',
  'rootValue',
  'fieldResolver',
  'executionOptions',
  'parseOptions',
  'introspection',
  'dangerouslyDisableValidation',
  'includeStacktraceInErrorResponses',
  'allowBatchedHttpRequests',
  'stopOnTerminationSignals',
  'nodeEnv',
] as const

/** Where each owned option comes from, for the ZNIGHT066 hint. */
const OWNER: Readonly<Record<(typeof OWNED)[number], string>> = {
  schema: 'the engine serves the schema GraphQLPlugin built',
  typeDefs: 'the engine serves the schema GraphQLPlugin built',
  resolvers: 'write @Resolver() classes: the engine runs them',
  gateway:
    'the driver runs the engine through it; put a router (Apollo Router, Hive Gateway) in front of the application',
  rootValue: 'root fields are methods of @Resolver() classes',
  fieldResolver: 'the engine resolves the fields without a resolver',
  executionOptions: 'the engine executes the operations',
  parseOptions: 'set limits.maxTokens of GraphQLPlugin',
  introspection: 'set the introspection option of GraphQLPlugin',
  dangerouslyDisableValidation: 'the engine only executes validated documents',
  includeStacktraceInErrorResponses: 'the engine masks errors once (exposeErrors, errorMappers)',
  allowBatchedHttpRequests:
    'Send one operation per request: the operations of a batch would share the request scope and its GraphQLContext',
  stopOnTerminationSignals: 'the application stops Apollo Server once HttpPlugin drained its requests',
  nodeEnv: 'the options of GraphQLPlugin decide what it would (introspection, graphiql, exposeErrors)',
}

/**
 * Options of {@link apolloDriver}: Apollo Server's own (`plugins`, `formatError`, `cache`,
 * `persistedQueries`, `csrfPrevention`, `documentStore`, `validationRules`, `apollo`...), except
 * those the engine, `GraphQLPlugin` or the application own: the schema and its execution,
 * introspection (`introspection`), stack traces (`exposeErrors`), the parser's limits
 * (`limits.maxTokens`), termination signals and `nodeEnv`; and the one the driver refuses:
 * `allowBatchedHttpRequests` (one operation per request scope).
 *
 * `formatError` runs on the errors the engine masked. `validationRules` are added to the engine's.
 * Apollo Server logs through the application logger unless `logger` is set.
 */
export type ApolloDriverOptions = Omit<ApolloServerOptionsWithGateway<ApolloServerContext>, (typeof OWNED)[number]>

/** An Apollo Server driver: `GraphQLPlugin.configure({ driver: apolloDriver() })`. */
export interface ApolloDriver extends GraphQLDriver {
  readonly name: 'apollo'
  /** The Apollo Server, once started (`undefined` before `start()` and after `stop()`). */
  readonly apollo: ApolloServer<ApolloServerContext> | undefined
}

/**
 * The Apollo Server driver (RFC 0009 §5.2): `GraphQLPlugin.configure({ driver: apolloDriver({ plugins }) })`.
 * Apollo Server handles the protocol, its plugins, parsing and validation (with the engine's limits
 * and introspection rule); the engine executes (guards, loaders, request scope, masking, the
 * `graphql:operation` hook).
 *
 * - A `POST` body is `application/json` only (415 otherwise), like the built-in transport. Queries
 *   over `GET` also need one of the headers of Apollo Server's CSRF prevention
 *   (`apollo-require-preflight`, `x-apollo-operation-name`, or `content-type: application/json`).
 * - The `graphiql` option of `GraphQLPlugin` serves Apollo Sandbox. A landing page plugin of
 *   `plugins` is served whatever the option says.
 * - Apollo Server has no subscriptions over HTTP: a subscription is refused (400).
 * - Errors thrown outside the engine (by Apollo Server or a plugin) are masked like the engine's
 *   (`Unexpected error.` unless `exposeErrors`) and logged; a `GraphQLError` thrown on purpose is
 *   sent as it is.
 *
 * A response cache hit (`@apollo/server-plugin-response-cache`) answers without the engine: guards,
 * loaders, error mappers and the `graphql:operation` hook do not run. Give guarded data the
 * `PRIVATE` scope and key the cache by the credential your guards authenticate (`sessionId`): a
 * `PUBLIC` response is shared by every client, with or without a `sessionId`.
 *
 * ```ts
 * GraphQLPlugin.configure({
 *   guards: [AccessGuard],
 *   driver: apolloDriver({ plugins: [ApolloServerPluginUsageReporting()] }),
 * })
 * ```
 */
export function apolloDriver(options: ApolloDriverOptions = {}): ApolloDriver {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw invalid('apolloDriver(): expected an options object', ['apolloDriver({ plugins: [...] })'])
  }
  for (const key of OWNED) {
    if ((options as Record<string, unknown>)[key] !== undefined) {
      throw invalid(`apolloDriver(): the ${key} option of Apollo Server is not available with Znight`, [OWNER[key]])
    }
  }
  if (options.plugins !== undefined && !Array.isArray(options.plugins)) {
    throw invalid('apolloDriver(): plugins must be an array of Apollo Server plugins', [])
  }
  if (options.validationRules !== undefined && !Array.isArray(options.validationRules)) {
    throw invalid('apolloDriver(): validationRules must be an array of graphql-js validation rules', [])
  }
  if (options.formatError !== undefined && typeof options.formatError !== 'function') {
    throw invalid('apolloDriver(): formatError must be a function', ['formatError: (formatted, error) => formatted'])
  }
  return new Driver(options)
}

/**
 * Apollo Server's context value of an operation received by the Apollo driver (RFC 0009 Q2):
 * `GraphQLContext.serverContext`, typed. For the rare resolver that needs what an Apollo Server
 * plugin added to it; the HTTP request is `ctx.http`, the user a request-scoped provider.
 *
 * @throws ZnightError (ZNIGHT066) when the operation did not come through the Apollo driver.
 */
export function apolloContext<TContext extends object = Record<string, unknown>>(
  ctx: GraphQLContext,
): ApolloServerContext & TContext {
  const server = ctx?.serverContext as Partial<ApolloServerContext> | undefined
  // the Yoga driver has a `znight` too; a context built by a unit test has no driver
  const driver = (ctx as { readonly driver?: string } | undefined)?.driver ?? 'apollo'
  if (driver !== 'apollo' || server === null || typeof server !== 'object' || server.znight === undefined) {
    throw invalid('apolloContext(): the operation was not received by the Apollo driver', [
      'apolloContext() reads GraphQLContext.serverContext of operations served by apolloDriver()',
    ])
  }
  return server as ApolloServerContext & TContext
}

// ------------------------------------------------------------------------------------------------

type Apollo = ApolloServer<ApolloServerContext>
type ApolloOptions = ApolloServerOptionsWithGateway<ApolloServerContext>
type Gateway = ApolloOptions['gateway']
type GatewayExecutor = NonNullable<Awaited<ReturnType<Gateway['load']>>['executor']>
type GatewayRequest = Parameters<GatewayExecutor>[0]
type ApolloLogger = NonNullable<ApolloOptions['logger']>
type FormatError = NonNullable<ApolloOptions['formatError']>

/**
 * The policy of an HTML page of Apollo Server. The landing pages carry their own policy in a
 * `<meta>` tag (their nonces, Apollo's CDN); the default one of `HttpPlugin` (`default-src 'none'`)
 * would apply on top of it and block them. `frame-ancestors` only exists as a header.
 */
const PAGE_CSP = "frame-ancestors 'none'"

class Driver implements ApolloDriver {
  readonly name = 'apollo' as const
  readonly #options: ApolloDriverOptions
  #apollo: Apollo | undefined
  /** Stopped: the application stops, requests that still reach the driver get a 503. */
  #stopped = false
  #get = true
  #ide = false

  constructor(options: ApolloDriverOptions) {
    this.#options = options
  }

  get apollo(): Apollo | undefined {
    return this.#apollo
  }

  /** `GET` and `POST` on the path (`GET` answers 405 when neither queries over `GET` nor the landing page apply). */
  routes(context: GraphQLDriverRoutesContext): readonly GraphQLDriverRoute[] {
    return [
      { method: 'GET', path: context.path, name: 'apollo', handler: this.#getHandler },
      { method: 'POST', path: context.path, name: 'apollo', handler: this.#postHandler },
    ]
  }

  async start(engine: GraphQLEngine, context: GraphQLDriverContext): Promise<void> {
    if (this.#apollo !== undefined) {
      throw invalid('apolloDriver(): this driver already serves an application', [
        'Create one driver per application: GraphQLPlugin.configure({ driver: apolloDriver() })',
      ])
    }
    const { introspection, ide, exposeErrors, maxTokens, http } = engine.settings
    this.#get = http !== false && http.get
    this.#ide = ide
    const { plugins = [], validationRules = [], validationOptions, formatError, logger, ...rest } = this.#options
    const apollo = new ApolloServer<ApolloServerContext>({
      ...rest,
      gateway: gatewayOf(engine),
      logger: logger ?? loggerOf(context.logger),
      // Apollo Server adds its default plugins to the array it receives
      plugins: ide ? [...plugins] : [...plugins, ApolloServerPluginLandingPageDisabled()],
      // the engine's rules: the limits, and introspection when it is off (Apollo Server's own rule
      // would report the same field a second time)
      validationRules: [...engine.rules, ...validationRules],
      introspection: true,
      validationOptions: introspection ? (validationOptions ?? {}) : { ...validationOptions, hideSuggestions: true },
      parseOptions: maxTokens === undefined ? {} : { maxTokens },
      // the engine masked its errors (kept as they are); those thrown outside of it are masked here
      formatError: errorFormatter(exposeErrors, context.logger, formatError),
      includeStacktraceInErrorResponses: false,
      allowBatchedHttpRequests: false,
      stopOnTerminationSignals: false,
      // only read for the defaults set above, and for the default landing page: Sandbox in development
      nodeEnv: ide ? 'development' : 'production',
    })
    this.#apollo = apollo
    try {
      await apollo.start()
    } catch (error) {
      this.#apollo = undefined
      throw error
    }
    this.#stopped = false
  }

  /** Called once `HttpPlugin` drained the requests (`GraphQLPlugin.onDispose`). */
  async stop(): Promise<void> {
    const apollo = this.#apollo
    this.#apollo = undefined
    this.#stopped = true
    await apollo?.stop()
  }

  readonly #handle = (
    ctx: HttpContext,
    method: 'GET' | 'POST',
    search: string,
    body: unknown,
  ): Response | Promise<HttpResponse<unknown>> => {
    const apollo = this.#apollo
    if (apollo === undefined) {
      if (this.#stopped) return shuttingDown()
      throw notStarted()
    }
    return apollo
      .executeHTTPGraphQLRequest({
        httpGraphQLRequest: { method, headers: headerMap(ctx), search, body, signal: ctx.signal },
        context: () => Promise.resolve({ znight: ctx }),
      })
      .then(httpReply)
  }

  /** `POST`: JSON bodies only (the 415 of the built-in transport otherwise), read under the route's limit. */
  readonly #postHandler = (ctx: HttpContext): unknown => {
    if (this.#stopped) return shuttingDown()
    const headers = ctx.headers
    const media = jsonMedia(headers['accept'])
    if (!isJsonRequest(headers['content-type'])) return notJson(media)
    return readJsonBody(ctx, media).then((read): unknown =>
      read instanceof HttpResponse ? read : this.#handle(ctx, 'POST', searchOf(ctx.url), read.body),
    )
  }

  /**
   * `GET` (and `HEAD`, whose body `HttpPlugin` drops): Apollo Server's. With queries over `GET`
   * off, only the landing page: the query string is not handed over.
   */
  readonly #getHandler = (ctx: HttpContext): unknown => {
    if (this.#get) return this.#handle(ctx, 'GET', searchOf(ctx.url), undefined)
    if (this.#ide && acceptsHtml(ctx)) return this.#handle(ctx, 'GET', '', undefined)
    return getNotAllowed()
  }
}

/** The headers of a request as Apollo Server's `HeaderMap`. */
function headerMap(ctx: HttpContext): HeaderMap {
  const headers = new HeaderMap()
  const source = ctx.headers
  for (const name in source) {
    const value = source[name]
    if (value !== undefined) headers.set(name, value)
  }
  return headers
}

/** The query string of a request target, `?` included (`''` without one). */
function searchOf(url: string): string {
  const mark = url.indexOf('?')
  return mark === -1 ? '' : url.slice(mark)
}

/**
 * What `HttpPlugin` sends for a response of Apollo Server: its complete body as text (a
 * `content-length`, never streamed), or a chunked one (incremental delivery) read as the client
 * receives it and ended when the client leaves.
 */
function httpReply(response: HTTPGraphQLResponse): HttpResponse<unknown> {
  const headers: Record<string, string> = Object.fromEntries(response.headers)
  const status = response.status ?? 200
  const body = response.body
  if (body.kind === 'chunked') {
    return new HttpResponse(HttpResponse.stream(body.asyncIterator).body, { status, headers })
  }
  if (headers['content-type']?.startsWith('text/html') === true) headers['content-security-policy'] ??= PAGE_CSP
  return new HttpResponse(body.string, { status, headers })
}

/**
 * The engine as the gateway of Apollo Server (`GatewayInterface`), the option it has for a schema
 * executed elsewhere: `load()` gives it the engine's schema and an executor that calls
 * `engine.execute()` with the document Apollo Server parsed and validated.
 */
function gatewayOf(engine: GraphQLEngine): Gateway {
  type SchemaContext = Parameters<Parameters<Gateway['onSchemaLoadOrUpdate']>[0]>[0]
  // no supergraph SDL: Apollo Server's schema reporting then prints the schema itself
  const loaded = { apiSchema: engine.schema } as SchemaContext
  const callbacks = new Set<(context: SchemaContext) => void>()
  return {
    onSchemaLoadOrUpdate(callback) {
      callbacks.add(callback)
      return () => callbacks.delete(callback)
    },
    load() {
      for (const callback of callbacks) callback(loaded)
      return Promise.resolve({ executor: executorOf(engine) })
    },
    stop() {
      callbacks.clear()
      return Promise.resolve()
    },
  }
}

const NO_SUBSCRIPTIONS = 'Subscriptions are not available over HTTP on this endpoint'

function executorOf(engine: GraphQLEngine): GatewayExecutor {
  return async request => {
    const args: ExecutionArgs = {
      schema: engine.schema,
      document: request.document,
      contextValue: request.context,
      variableValues: request.request.variables,
      operationName: request.request.operationName,
    }
    let result: ExecutionResult
    try {
      result = await engine.execute(args)
    } catch (error) {
      throw aborted(request, error)
    }
    // refused by the engine (and observed by its hook), in the words of the endpoint
    if (request.operation?.operation === 'subscription') {
      result = { errors: [new GraphQLError(NO_SUBSCRIPTIONS, { extensions: { code: GraphQLErrorCode.BadRequest } })] }
    }
    return result as Awaited<ReturnType<GatewayExecutor>>
  }
}

/** The failure of an execution: the client left (what Apollo Server expects then), or another error. */
function aborted(request: GatewayRequest, error: unknown): unknown {
  const http = (request.context as Partial<ApolloServerContext>).znight
  if (http === undefined || !http.signal.aborted || error !== http.signal.reason) return error
  return new AbortedGraphQLExecutionError(error, { data: null })
}

/**
 * Apollo Server's `formatError`: the errors of the engine (masked already), those of Apollo Server
 * and the `GraphQLError`s thrown on purpose (by a plugin) are kept; any other error, thrown outside
 * the engine, is logged and masked like the engine masks it. Then the application's `formatError`,
 * whose failure is logged (Apollo Server would only answer an internal error).
 */
function errorFormatter(expose: boolean, logger: CoreLogger, format: FormatError | undefined): FormatError {
  const mask = (error: unknown, log: boolean): GraphQLError =>
    maskOutsideError(error, {
      expose,
      message: MASKED_MESSAGE,
      by: 'Apollo Server or a plugin',
      ...(log ? { logger } : {}),
    })
  const shown = (formatted: GraphQLFormattedError, error: unknown): [GraphQLFormattedError, unknown] => {
    let masked: GraphQLError
    if (!(error instanceof GraphQLError)) {
      // a hook failed: Apollo Server logged its error, and gives this generic one
      masked = mask(error, false)
    } else if (error.extensions['code'] !== undefined) {
      return [withRuleCode(formatted, error), error]
    } else if (isOriginalGraphQLError(error) && !error.message.startsWith(UNEXPECTED_VALUE)) {
      return [formatted, error]
    } else {
      masked = mask(error.originalError ?? error, true)
    }
    return [masked.toJSON(), masked]
  }
  return (formatted, error) => {
    const [kept, original] = shown(formatted, error)
    if (format === undefined) return kept
    try {
      return format(kept, original)
    } catch (failure) {
      return mask(failure, true).toJSON()
    }
  }
}

/** How Apollo Server words a thrown value that is not an `Error`. */
const UNEXPECTED_VALUE = 'Unexpected error value: '

/**
 * Apollo Server gives every validation error the code `GRAPHQL_VALIDATION_FAILED`: the code a rule
 * set (`QUERY_TOO_COMPLEX`, the limits of the engine) is put back.
 */
function withRuleCode(formatted: GraphQLFormattedError, error: GraphQLError): GraphQLFormattedError {
  if (error.extensions['code'] !== GraphQLErrorCode.ValidationFailed) return formatted
  const cause = error.cause
  const code = cause instanceof GraphQLError ? cause.extensions['code'] : undefined
  return code === undefined ? formatted : { ...formatted, extensions: { ...formatted.extensions, code } }
}

/** The application logger as Apollo Server's. */
function loggerOf(logger: CoreLogger): ApolloLogger {
  const write =
    (level: 'debug' | 'info' | 'warn' | 'error') =>
    (message?: unknown): void => {
      if (message instanceof Error) logger[level](`Apollo Server: ${message.message}`, { err: message })
      else logger[level](`Apollo Server: ${String(message)}`)
    }
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') }
}

function notStarted(): ZnightError {
  return new ZnightError(ErrorCode.LifecycleFailed, 'The Apollo driver is not started yet', {
    hints: ['GraphQLPlugin starts its driver in onBootstrap'],
  })
}

function invalid(message: string, hints: readonly string[]): ZnightError {
  return new ZnightError(ErrorCode.InvalidGraphQLSetup, message, { hints: [...hints] })
}
