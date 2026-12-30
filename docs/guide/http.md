---
description: Build an HTTP API with @znight/http - controllers and routes, parameter coercion, request bodies, responses and status codes, errors and exception mappers, guards and interceptors, cookies, the request context and route tests.
---

# Controllers and routes

A controller is a class whose methods answer HTTP requests:

```ts
@Controller('/users')
export class UserController {
  constructor(private readonly users: UserService) {}

  @Get('/:id')
  get(@Param('id') id: number) {
    return this.users.findById(id)
  }
}
```

The compiler checks the routes at build time: a malformed path or a parameter of an unsupported type is a
build error. It then generates the code that reads, converts and validates the inputs.

This page shows how to write an API. The [package reference](/packages/http) lists every decorator, option
and adapter. [Validation](./validation), [Files and streaming](./files-and-streaming) and
[Security](./security) have their own guides.

## Set up the plugin {#setup}

```sh
npm install @znight/core @znight/http
npm install fastify     # optional: or express, or hono (+ @hono/node-server on Node.js)
```

```ts
import { HttpPlugin } from '@znight/http'
import { fastifyAdapter } from '@znight/http/fastify'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ adapter: fastifyAdapter(), port: 3000, prefix: '/api' })],
})
await app.start() // SIGINT / SIGTERM: stop accepting connections, drain in-flight requests, close
```

### Choose an adapter {#adapters}

Your routes behave the same on every adapter, so you can change your mind later.

- **Built-in `node:http`**, the default: no dependency, and enough for most APIs.
- **Fastify, Express**: when you have middleware, plugins or an instance to reuse.
- **Hono**: the same, and it runs on `Bun.serve()` on Bun.
- **Bun**: `bunAdapter()` serves with `Bun.serve()` directly, without dependency. The fastest choice when you only
  run on Bun.

The [adapters table](/packages/http#adapters) lists what each one adds.

## Controllers and routes {#controllers}

Export the class, and the compiler finds it. There is no list of controllers.

```ts
import { Body, Controller, Delete, Get, HttpResponse, NotFoundException, Param, Post, Query } from '@znight/http'

@Controller('/users')
export class UserController {
  constructor(private readonly users: UserService) {}

  @Get()
  list(@Query('page') page = 1, @Query('tag') tags: string[] = []) {
    return this.users.list({ page, tags })
  }

  @Get('/:id')
  async get(@Param('id') id: number) {
    const user = await this.users.findById(id)
    if (user === undefined) throw new NotFoundException(`User ${id} not found`)
    return user
  }

  @Post()
  async create(@Body(CreateUser) input: CreateUser) {
    const user = await this.users.create(input)
    return HttpResponse.created(user, `/users/${user.id}`) // 201 + location
  }

  @Delete('/:id')
  remove(@Param('id') id: number) {
    return this.users.remove(id) // undefined → 204 No Content
  }
}
```

### Paths {#paths}

A path is made of static segments, `:name` parameters and an optional `*` at the end. The most specific
route wins: static, then `:name`, then `*`.

The compiler rejects ([`ZNIGHT007`](/reference/error-codes#znight007)) a regular expression, an optional
segment, two routes with the same method and path, and a `:name` without its `@Param()`.

Constants work: ``@Controller(`${API_V1}/users`)`` is evaluated at build time.

::: details Trailing slashes, HEAD, OPTIONS, 404 and 405

- **Trailing slashes.** `/users/` is not `/users`. Change it with the `trailingSlash` option: `'ignore'`,
  or `'redirect'` (a `308`).
- **`HEAD`** is served for every `GET` route.
- **Unknown path**: `404`. **Known path, other method**: `405`, with the `allow` header.
- **`OPTIONS`** without a route: `204`.
  :::

::: warning Never build a file path from a parameter
Routes match the path as the client sent it: `/files/a/../b` gives `ctx.params['*'] = 'a/../b'`. Use the
`root` option of [`HttpResponse.file()`](./files-and-streaming#downloads), which refuses to leave its
directory.
:::

## Parameters and coercion {#parameters}

Path, query and header values arrive as strings. Znight converts them to the **declared type** of the
parameter:

```ts
@Get('/reports')
reports(
  @Query('from') from: Date, // 2024-01-02, 2024-01-02T10:00:00Z, or a millisecond timestamp
  @Query('status') status: 'open' | 'closed' = 'open', // anything else: 400
  @Query('limit') limit = 20, // number, from the default value
  @Headers('x-tenant') tenant?: string, // may be absent
) {}
```

- **Supported types**: `string`, `number`, `boolean`, `bigint`, `Date`, literal unions, enums, and arrays
  of those. An array also accepts a single value.
- **Invalid value**: `400 Bad Request`, naming the parameter.
- **Missing value**: accepted when the parameter has a default value, a `?` or `| undefined`. Otherwise,
  `400`.
- **Dates** must include their offset, because `2024-01-02T10:00:00` alone depends on the time zone of the
  server. `2024-02-30` is refused.
- **Objects** need a schema ([Validation](./validation)). An object on `@Param()` or `@Headers()` without
  one is a build error ([`ZNIGHT007`](/reference/error-codes#znight007)).

The [reference](/packages/http#parameters) lists every parameter decorator, including `@Cookie()`,
`@UploadedFile()` and `@Ctx()`. To write your own, such as `@CurrentUser()`, see
[Custom parameter decorators](./custom-parameters).

## Request bodies {#request-bodies}

With `@Body()` or an upload parameter, Znight parses the body for you, from its `content-type`: JSON,
text, URL-encoded or multipart. Anything else arrives as bytes
([table](/packages/http#request-bodies)).

Guards run before the body is read, so an unauthenticated client never makes the server parse a large one.

To read the body yourself, use the request context:

```ts
@Post('/webhooks/payments')
async payment(@Ctx() ctx: HttpContext) {
  const bytes = await ctx.rawBody() // the exact bytes, to check a signature
  this.signatures.verify(bytes, ctx.header('x-signature'))
  const event = JSON.parse(new TextDecoder().decode(bytes))
  // ...
}
```

| Method             | Gives you                                                                             |
| ------------------ | ------------------------------------------------------------------------------------- |
| `ctx.rawBody()`    | The exact bytes, for a [webhook signature](./security#webhooks)                       |
| `ctx.parseBody()`  | The parsed body, on demand                                                            |
| `ctx.bodyStream()` | A Web stream, without buffering, for [large files](./files-and-streaming#large-files) |

**Size limit.** A body above 1 MiB is answered with `413`. Change the limit for the application with the
`bodyLimit` option, or for a route or a controller with `@BodyLimit('10mb')`.

**Compressed bodies** are refused with `415`.

## Responses and status codes {#responses}

Return a value, and Znight serialises it:

| You return            | The client receives        |
| --------------------- | -------------------------- |
| An object or an array | JSON                       |
| A string              | `text/plain`               |
| Bytes                 | `application/octet-stream` |
| `undefined`           | `204`, without a body      |

Streams and Web `Response` objects work too ([full table](/packages/http#responses)). The status is `201`
for a `POST`, `204` without a body, and `200` otherwise.

Use `HttpResponse` when the status or the headers depend on the outcome:

```ts
import { Header, HttpCode, HttpResponse } from '@znight/http'

@Post()
async create(@Body(CreateUser) input: CreateUser) {
  const user = await this.users.create(input)
  return HttpResponse.created(user, `/users/${user.id}`) // 201 + location
}

@Post('/:id/archive')
@HttpCode(202) // the status of every response of this route
@Header('cache-control', 'no-store')
archive(@Param('id') id: number) {
  return this.users.archive(id)
}
```

When several of them set the same thing, the first of these wins:

- **status**: `@HttpCode()`, `HttpResponse`, the default;
- **a header**: `HttpResponse`, `ctx.setHeader()`, `@Header()`.

### Compress the responses {#compression}

If nothing in front of your server compresses, turn it on in the plugin:

```ts
HttpPlugin.configure({ compression: true })
```

JSON and text of 1 KiB and more are sent with gzip to the clients that accept it, on every adapter. Streams and files are
left as they are. Read [when to exclude a route](/packages/http#compression) if your users sign in with a cookie.

## Errors {#errors}

For an expected failure, throw an `HttpException` or one of its subclasses, such as `NotFoundException`
or `ConflictException`:

```ts
import { HttpException, NotFoundException } from '@znight/http'

if (user === undefined) throw new NotFoundException(`User ${id} not found`)
throw new HttpException(409, 'Email already used', { field: 'email' })
```

```json
{ "statusCode": 409, "error": "Conflict", "message": "Email already used", "details": { "field": "email" } }
```

Any other error is answered with `{ "statusCode": 500, "error": "Internal Server Error" }`. The client
never sees its message, unless you set `exposeErrors: true` in development. The error is logged, and sent to
your [error reporter](./plugins#report-errors-error-report) if you have one.

### Map domain errors {#exception-mappers}

Services should not know about HTTP. Let them throw domain errors, and turn those into responses in one
place: an **exception mapper**.

A mapper is a provider with a `map(error, ctx)` method. It returns an `HttpException` or a response, or
`undefined` to leave the error to the next mapper. From the `rest-api` example:

<!-- sample: examples/rest-api/src/shared/domain-error.mapper.ts -->

```ts
import { Injectable } from '@znight/core'
import {
  ConflictException,
  type ExceptionMapper,
  type ExceptionMapperResult,
  NotFoundException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@znight/http'

import {
  BookNotFoundError,
  CoverChangedError,
  CoverNotFoundError,
  DuplicateIsbnError,
  UnsupportedCoverError,
} from '../books/book.js'

/**
 * Turns the domain errors into HTTP errors, so that services throw meaningful errors without
 * knowing about HTTP. Registered in `src/app.ts` (`exceptionMappers`); mappers are tried in order for
 * every error and the first one returning something wins. `undefined` lets the default rendering
 * apply (`HttpException`s keep their status, anything else is a 500).
 */
@Injectable()
export class DomainErrorMapper implements ExceptionMapper {
  map(error: unknown): ExceptionMapperResult {
    if (error instanceof BookNotFoundError || error instanceof CoverNotFoundError) {
      return new NotFoundException(error.message)
    }
    if (error instanceof DuplicateIsbnError) return new ConflictException(error.message, { isbn: error.isbn })
    if (error instanceof UnsupportedCoverError) return new UnsupportedMediaTypeException(error.message)
    if (error instanceof CoverChangedError) {
      return new ServiceUnavailableException(error.message, undefined, { headers: { 'retry-after': '1' } })
    }
    return undefined
  }
}
```

Register it with `HttpPlugin.configure({ exceptionMappers: [DomainErrorMapper] })`. Mappers see every
error, including those thrown by guards and the `404` of an unknown path.

## Guards and interceptors {#guards-and-interceptors}

### Guards {#guards}

A **guard** decides whether a request may proceed. `canActivate(ctx)` returns `true` to let it through.
Anything else is answered with `403`; throw an `HttpException` for another status.

```ts
import { type CanActivate, type HttpContext, UseGuard } from '@znight/http'

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly config: SecurityConfig) {}

  canActivate(ctx: HttpContext): boolean {
    return ctx.header('x-api-key') === this.config.apiKey
  }
}

@Controller('/admin')
@UseGuard(ApiKeyGuard)
export class AdminController {}
```

Apply a guard to a route or a controller with `@UseGuard()`, or to every route with the `guards` option of
the plugin. Global guards run first, then those of the controller, then those of the route.

A guard is a provider: it can inject services and config classes.

::: tip For access control, use route decisions
Scattered guards are easy to forget. Declare an access decision on every route instead, such as
`@Public()` or `@Roles('admin')`: a route without one fails the build. See
[Security](./security#route-decisions).
:::

### Interceptors {#interceptors}

An **interceptor** wraps the handler, after the guards. `next()` gives the result of the handler, before
it is serialised:

```ts
import type { CallHandler, HttpContext, HttpInterceptor } from '@znight/http'

@Injectable()
export class TimingInterceptor implements HttpInterceptor {
  async intercept(ctx: HttpContext, next: CallHandler) {
    const started = performance.now()
    try {
      return await next() // or transform the result, or return something else without calling next()
    } finally {
      ctx.setHeader('server-timing', `app;dur=${(performance.now() - started).toFixed(1)}`)
    }
  }
}
```

Apply it with `@UseInterceptor(TimingInterceptor)`, or to every route with the `interceptors` option.

HTTP interceptors see the request: one can run
[a whole request in a transaction](./data-access#transactions). For retries or logging on any method of a
provider, use a [method interceptor](./aop) instead. To keep the results of a method, see [Caching](./caching).

## Cookies {#cookies}

Cookies are built in, on every adapter. You do not need `cookie-parser` or `@fastify/cookie`.

```ts
import { Body, Controller, Cookie, Ctx, Get, type HttpContext, HttpResponse, Post } from '@znight/http'
import { z } from 'zod'

export const ThemeInput = z.object({ theme: z.enum(['light', 'dark']) })
export type ThemeInput = z.output<typeof ThemeInput>
// a stale or forged value falls back instead of answering 400 until the cookie expires
export const ThemeCookie = z.enum(['light', 'dark']).catch('light')

@Controller('/prefs')
export class PrefsController {
  @Get()
  read(@Cookie('theme', ThemeCookie) theme: 'light' | 'dark', @Cookie('visits') visits = 0) {
    return { theme, visits }
  }

  @Post('/theme')
  setTheme(@Body(ThemeInput) input: ThemeInput, @Ctx() ctx: HttpContext) {
    ctx.setCookie('theme', input.theme, { maxAge: 365 * 86_400, httpOnly: false }) // readable by the front-end
    return HttpResponse.noContent()
  }
}
```

**Read** a cookie with `@Cookie('name')`, converted to the type of the parameter like a header. A cookie
outlives your deployments: give it a schema with a fallback, as above, so that an old value does not
answer `400` until it expires.

**Set** a cookie with one of these:

- `ctx.setCookie()` and `ctx.clearCookie()` apply to whatever the response is, errors included. A guard can
  clear a cookie, then throw a `401`.
- `HttpResponse.ok(body).withCookie(...)` and `.withoutCookie(...)` apply to this response only.

**The defaults are safe**: `Path=/; Secure; HttpOnly; SameSite=Lax`. Change them per cookie, or for the
application with the `cookies.defaults` option ([options](/packages/http#setting-cookies)).

**Mistakes throw at once.** A browser silently drops a cookie of more than 4096 bytes, or a
`SameSite=None` cookie without `Secure`. `setCookie()` throws instead.

### Signed cookies {#signed-cookies}

Sign a cookie when the client must not be able to change it, such as a user id:

```ts
HttpPlugin.configure(c => ({ cookies: { secrets: c.get(AppConfig).cookieSecrets } })) // the first signs, all verify

return HttpResponse.ok({ id: user.id }).withCookie('__Host-uid', user.id, { signed: true, maxAge: 8 * 3600 })
```

Read it with `@SignedCookie('__Host-uid')` or `ctx.signedCookie('__Host-uid')`. A tampered value reads as
absent.

- **Signing does not hide the value.** The client can still read it.
- **Secrets** need at least 32 bytes each. Load them with `@Secret`.
- **To rotate**, deploy `[next, current]`, then `[next]` once the last cookie signed with `current` has
  expired.

To authenticate users with cookies, follow the [cookie session and CSRF](./security#csrf) recipes. The
[signing rules](/packages/http#signed-cookies) are in the reference.

### Testing cookies {#testing-cookies}

`inject()` sends the `cookies` you give it, signs those in `signedCookies`, and returns the cookies of the
response by name:

```ts
const login = await app.inject({ method: 'POST', url: '/auth/login', body: { email, password } })
expect(login.cookies['__Host-uid']).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax' })

const me = await app.inject({
  method: 'GET',
  url: '/auth/me',
  cookies: { '__Host-uid': login.cookies['__Host-uid'].value },
})
const signed = await app.inject({ method: 'GET', url: '/auth/me', signedCookies: { '__Host-uid': 'u-1' } })
```

## The request context {#request-context}

Each request runs in its own [request scope](./scopes#request-scopes). Two values can be injected there:

- **`HttpContext`**: the request and the response, the same on every adapter. It has `params`, `query`,
  `headers`, `body`, `cookies`, `ip`, `state`, `signal`, `setHeader()`, `setCookie()`...
- **`RequestId`**: the incoming `x-request-id` when it is valid, a new UUID otherwise.

```ts
import { Injectable, type Lazy } from '@znight/core'
import type { HttpContext } from '@znight/http'

@Injectable({ scope: 'request' })
export class CurrentTenant {
  constructor(private readonly ctx: HttpContext) {}

  get id(): string | undefined {
    return this.ctx.header('x-tenant')
  }
}

@Injectable() // a singleton reaches the request through Lazy
export class AuditService {
  constructor(private readonly ctx: Lazy<HttpContext>) {}
}
```

A singleton cannot inject `HttpContext` directly ([`ZNIGHT003`](/reference/error-codes#znight003)). Use
`Lazy<HttpContext>`, or make the provider request-scoped. Request-scoped instances are disposed once the
whole response has been sent.

## The request pipeline {#pipeline}

![HTTP request pipeline: in a request scope (HttpContext, RequestId) and inside the http:request hook, a CORS preflight is answered directly (204, 403, 404); otherwise guards, body parsing, interceptors around the invocation (extract, coerce, validate, handler) and serialisation run, anything thrown becoming an error response; then cookies, request id, CORS and security headers are added and the scope closes once the body has been sent](/diagrams/http-pipeline.svg)

Plugins can observe the pipeline through the `http:request` hook. That is how `@znight/observability` logs,
measures and traces every request ([Observability](./observability)).

CORS, security headers and trusted proxies are options of the plugin: see
[Security](./security#cors-headers-and-proxies).

## Testing routes {#testing}

`TestApp` starts the application in memory, and `inject()` sends requests without a network:

```ts
import { HttpPlugin } from '@znight/http'
import { TestApp } from '@znight/testing'
import { metadata } from '../src/.znight/container.generated.js'

test('GET /users/:id', async () => {
  await using app = await TestApp.create({ metadata, plugins: [HttpPlugin.configure({ port: 0 })] })

  const response = await app.inject({ method: 'GET', url: '/users/1' })
  expect(response.status).toBe(200)
  expect(response.json()).toMatchObject({ id: 1 })

  expect((await app.inject({ url: '/users/abc' })).status).toBe(400) // coercion
})
```

The [Testing guide](./testing) shows how to replace a provider with `overrides` and how to run your
production plugins. [Files and streaming](./files-and-streaming) covers uploads, downloads and event
streams.
