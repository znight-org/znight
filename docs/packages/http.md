---
description: "@znight/http - controllers, routing, parameter coercion, schema validation, file uploads and downloads, streaming, cookies, Server-Sent Events, guards, access decisions, CORS, compression and error handling on Node.js, Bun, Fastify, Express or Hono."
---

# @znight/http <Badge type="tip" text="since 0.1.0" />

HTTP controllers for Znight. The compiler analyses your routes, and the adapter of your choice serves
them: the built-in `node:http` server, `Bun.serve()`, Fastify, Express or Hono. Every adapter behaves the
same, on Node.js 24+ and Bun 1.3+.

```sh
npm install @znight/core @znight/http zod
npm install fastify     # optional: or express, or hono (+ @hono/node-server on Node.js)
```

::: code-group

```ts [src/main.ts]
import { HttpPlugin } from '@znight/http'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ port: 3000, prefix: '/api' })], // built-in node:http adapter
})
await app.start() // SIGINT / SIGTERM: stop accepting connections, drain, close
```

```ts [with Fastify]
import { HttpPlugin } from '@znight/http'
import { fastifyAdapter } from '@znight/http/fastify'

HttpPlugin.configure({ adapter: fastifyAdapter(), port: 3000, trustProxy: 1 }) // one load balancer in front
```

:::

::: tip Guide
This page is the reference. To learn how to build an API, read the guides:
[Controllers and routes](/guide/http), [Validation](/guide/validation),
[Files and streaming](/guide/files-and-streaming) and [Security](/guide/security).

The [package README](../../packages/http/README.md) goes further: the compiler contract, every member
of `HttpContext`, how to write an adapter.
:::

## Entry points

| Import                 | What it provides                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `@znight/http`         | Decorators, `HttpPlugin`, `HttpResponse`, exceptions, `nodeAdapter()` (built-in server) |
| `@znight/http/bun`     | `bunAdapter()` (Bun only, no dependency)                                                |
| `@znight/http/fastify` | `fastifyAdapter()` (peer: `fastify`)                                                    |
| `@znight/http/express` | `expressAdapter()` (peer: `express`)                                                    |
| `@znight/http/hono`    | `honoAdapter()` (peers: `hono`, `@hono/node-server` on Node.js)                         |

## Controllers and routes

How to write controllers: [Controllers and routes](/guide/http#controllers).

| Decorator                                                                 | Target        | Purpose                                             |
| ------------------------------------------------------------------------- | ------------- | --------------------------------------------------- |
| `@Controller(path?)`, `@Controller({ path?, scope? })`                    | class         | A provider whose decorated methods are routes       |
| `@Get`, `@Post`, `@Put`, `@Patch`, `@Delete`, `@Head`, `@Options`, `@All` | method        | A route                                             |
| `@HttpCode(status)`, `@Header(name, value)`                               | method        | Status and headers of the response                  |
| `@Validate(schema)`                                                       | method        | Validates several inputs with one schema            |
| `@UseGuard(...)`, `@UseInterceptor(...)`                                  | class, method | [Guards](#guards) and [interceptors](#interceptors) |
| `@BodyLimit(size)`                                                        | class, method | Maximum size of the [body](#request-bodies)         |

### Paths {#paths}

- **Grammar.** Static segments, `:name` parameters and a trailing `*` wildcard. There are no regular
  expressions and no optional segments. The most specific route wins: static, then `:param`, then `*`.
- **Constants.** ``@Controller(`${API_V1}/users`)`` is evaluated at build time.
- **Checks.** An invalid path, two routes with the same method and path, and a `:param` without a
  matching `@Param()` are build errors ([`ZNIGHT007`](/reference/error-codes#znight007)).

::: warning Routes match the raw path
Dot segments are not resolved: `/files/a/../b` gives `ctx.params['*'] = 'a/../b'`. Never build a file
path from a parameter without the `root` option of `HttpResponse.file()`. Two exceptions route the
normalised URL: the Bun and Hono adapters on Bun, and the Hono adapter on Node.js when your `app` has
middleware or routes of its own.

A request target holding a `#` is answered with a `400`.
:::

### What is answered without a route

| Request                   | Answer                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| `HEAD` on a `GET` route   | The headers of the `GET`                                                                   |
| Unknown path              | `404`                                                                                      |
| Known path, other method  | `405`, with the methods in `allow`                                                         |
| `OPTIONS` without a route | `204`, with the same `allow`                                                               |
| Trailing slash            | `404` by default; `trailingSlash: 'ignore'` serves it, `'redirect'` redirects to the route |

## Parameters

| Decorator                    | Injects                                                              |
| ---------------------------- | -------------------------------------------------------------------- |
| `@Param(name?, schema?)`     | A path parameter (or all of them without `name`)                     |
| `@Query(name?, schema?)`     | A query parameter (or the whole query object)                        |
| `@Body(schema?)`             | The parsed request body                                              |
| `@Headers(name?)`            | A header (lower-cased name) or all headers                           |
| `@Cookie(name?, schema?)`    | A request cookie (or all of them), coerced like a header             |
| `@SignedCookie(name, s?)`    | The verified value of a [signed cookie](#signed-cookies)             |
| `@UploadedFile(field?, o?)`  | An uploaded `File` of a multipart body ([uploads](#uploads))         |
| `@UploadedFiles(field?, o?)` | The uploaded files of a field (`File[]`)                             |
| `@Ctx()`                     | The adapter-neutral `HttpContext`                                    |
| `@Req()` / `@Res()`          | The native adapter request / response (escape hatch; `@Res()` warns) |

### Coercion {#coercion}

Path, query, header and cookie values are strings. The generated code converts them to the **declared
type of the parameter**:

| Declared type                           | Accepted                                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `string`, `number`, `boolean`, `bigint` | the matching text                                                                              |
| a literal union, an enum                | one of the listed values                                                                       |
| a branded primitive                     | like the primitive                                                                             |
| `Date`                                  | `2024-01-02`, a date-time **with** an offset (`2024-01-02T10:00:00Z`), a millisecond timestamp |
| `T[]` of any of these                   | repeated values, or a single one                                                               |

- An invalid value answers `400` and names the parameter. Impossible dates, and date-times without an
  offset, are invalid.
- A parameter with a default value, `?` or `| undefined` may be absent. The others are required.
- A type that cannot come from a string is a build error for `@Param` and `@Headers`
  ([`ZNIGHT007`](/reference/error-codes#znight007)).

## Validation

See the [Validation guide](/guide/validation): the schema libraries, the error format, and
[`ZNIGHT017`](/reference/error-codes#znight017) for unvalidated inputs.

## Request bodies

Znight parses the body of a route that declares `@Body()` or an upload parameter, after the guards and
before the interceptors. Other routes read it on demand, with `ctx.parseBody()`, `ctx.rawBody()` or
`ctx.bodyStream()` ([how](/guide/http#request-bodies)).

| `content-type`                      | Body                                                                  |
| ----------------------------------- | --------------------------------------------------------------------- |
| (empty body)                        | `undefined`                                                           |
| `application/json`, `*/*+json`      | parsed JSON (`400` when malformed)                                    |
| `text/*`                            | string (charset honoured)                                             |
| `application/x-www-form-urlencoded` | record, repeated keys as arrays                                       |
| `multipart/form-data`               | record of the text fields; files in `ctx.files` ([uploads](#uploads)) |
| anything else / none                | `Uint8Array`                                                          |

- A body above the limit answers `413`. The limit is the plugin's `bodyLimit` (1 MiB by default), or
  `@BodyLimit('10mb')` on a route or a controller.
- A compressed body (`content-encoding` other than `identity`) answers `415`.

## Responses

| Handler returns                                 | Response                                                       |
| ----------------------------------------------- | -------------------------------------------------------------- |
| Object / array / number / boolean / `null`      | JSON                                                           |
| `string`                                        | `text/plain; charset=utf-8`                                    |
| `Uint8Array` / `ArrayBuffer`                    | `application/octet-stream`                                     |
| `ReadableStream` / Node.js `Readable`           | streamed `application/octet-stream`                            |
| `Blob` / `File`                                 | its bytes, with its type and size                              |
| `HttpResponse.file()` / `HttpResponse.stream()` | a file or a stream ([Files](/guide/files-and-streaming#files)) |
| `HttpResponse`                                  | its body, status and headers                                   |
| Web `Response`                                  | sent as is                                                     |
| `undefined`                                     | empty body, `204` (`201` for `POST`)                           |

**Status.** `@HttpCode(status)` wins over `HttpResponse.status`, which wins over the default: `201` for
`POST`, `204` without a body, `200` otherwise.

**Headers.** From the weakest to the strongest: the inferred content type, `@Header`,
`ctx.setHeader()`, the headers of the `HttpResponse`.

## Files

[Files and streaming](/guide/files-and-streaming#files) explains uploads, downloads and streams. The
options and limits are here.

### Upload options {#uploads}

`@UploadedFile(field?, options?)` and `@UploadedFiles(field?, options?)`; without a field, they take
the files of any field.

| Option      | Default                                  | Description                                                  |
| ----------- | ---------------------------------------- | ------------------------------------------------------------ |
| `required`  | `true`, unless the parameter is optional | `400` when no file is sent                                   |
| `maxSize`   | `uploads.maxFileSize` (10 MiB)           | Maximum size of each file (`5_000_000`, `'5mb'`, `Infinity`) |
| `maxFiles`  | `uploads.maxFiles` (10)                  | `@UploadedFiles`: maximum number of files                    |
| `mimeTypes` | any                                      | Accepted types: `'image/png'`, `'image/*'`, `'*/*'`          |

Znight parses `multipart/form-data` **as it arrives**, and rejects an invalid upload as soon as the
offending part shows up:

| Status | When                                                                                                  |
| ------ | ----------------------------------------------------------------------------------------------------- |
| `400`  | A required file is missing, or a field holds text instead of a file                                   |
| `400`  | A second file for `@UploadedFile`, a file in an undeclared field, a malformed body                    |
| `413`  | A file above `maxSize`, more files than `maxFiles`, too many parts, a field or a body above its limit |
| `415`  | A refused media type, or a body that is not `multipart/form-data`                                     |

Limits for the whole application: `HttpPlugin.configure({ uploads })`.

| `uploads` option | Default | Limits                      |
| ---------------- | ------- | --------------------------- |
| `maxFileSize`    | 10 MiB  | The size of each file       |
| `maxFiles`       | 10      | The files of one parameter  |
| `maxParts`       | 1000    | The parts of the body       |
| `maxFieldSize`   | 1 MiB   | The size of each text field |

The body limit of an upload route is what its upload parameters accept, plus `bodyLimit`.
`@BodyLimit(size)` caps it.

### Downloads

`HttpResponse.file(source, options?)` sends a path, a `URL`, a `Blob` or a
[lazy file](/guide/files-and-streaming#lazy-files). Options: `root`, `dotfiles`, `filename`,
`disposition` and `contentType`. See [Downloads](/guide/files-and-streaming#downloads).

### Streaming responses

`HttpResponse.stream(source, options?)`: see
[Streaming responses](/guide/files-and-streaming#streaming-responses).

### Large files

See [Large files](/guide/files-and-streaming#large-files).

### Security {#security}

See [File security](/guide/files-and-streaming#file-security): client file names and types, `root`,
where to store uploads.

## Errors

See [Errors](/guide/http#errors): `HttpException` and its subclasses, the error body, `exposeErrors`
and exception mappers. The [package README](../../packages/http/README.md) lists every exception class.

## Guards

A guard is a provider implementing `CanActivate`. Its `canActivate(ctx)` lets the request through by
returning `true`; anything else answers `403`.

- Apply it with `@UseGuard()` on a controller or a route, or globally with the `guards` option.
- Guards run in this order: global, controller, route.
- A guard that enforces [route decisions](#route-metadata-and-decisions) lists them in a static
  `enforces` array, checked at boot.

How to write one: [Guards and interceptors](/guide/http#guards-and-interceptors).

## Route metadata and decisions

`createRouteDecorator` creates a decorator that attaches a value to a route. Guards and interceptors
read it from the generated route definition, without reflection:

```ts
import { createRouteDecorator } from '@znight/http'

export const Public = createRouteDecorator('public', { group: 'access', required: true }) // flag: @Public()
export const Roles = createRouteDecorator<readonly string[]>('roles', { group: 'access', required: true })

@Controller('/stats')
@Roles(['analyst']) // default decision of the controller's routes
export class StatsController {
  @Get('/summary')
  @Roles(['admin']) // the nearest decision wins
  summary() {}
}

// in a guard
const roles = Roles.get(ctx) // the effective value: ['admin'] on /stats/summary
```

**Groups.** Decorators of the same `group` are alternatives: a route or a controller takes one of them
([`ZNIGHT005`](/reference/error-codes#znight005) otherwise). The decision of a route replaces the one of
its controller. Without `group`, each decorator is its own group.

**Required decisions.** With `required: true`, every route must carry a decision, its own or its
controller's. A route without one fails the build
([`ZNIGHT023`](/reference/error-codes#znight023)).

**Enforcement.** A guard lists the decorators it enforces: `static enforces = [Public, Roles]`. At boot,
Znight checks that every route with a decision has such a guard in its chain. Otherwise the application
does not start (`ZNIGHT023`), or warns with `enforcement: 'warn'`.

**Review.** `HttpPlugin.routes` lists the effective `meta` and the guard chain of every route. Snapshot
it in a test to review access changes.

::: details The exact rules

- The boot check covers the required groups, and the groups that any guard class of the application
  enforces. A guard registered in no chain counts too, so a forgotten `RateLimitGuard` is caught.
- Without `group`, any non-empty key is valid (`'auth:public'`). An explicit `group` is made of letters,
  digits, `_`, `.` and `-`, and starts with a letter.
  :::

The [Security guide](/guide/security) builds authentication and authorization on these rules.

## Interceptors

`@UseInterceptor()` wraps the execution of a route. The order is global, controller, route, and the
first one is the outermost. See [Guards and interceptors](/guide/http#guards-and-interceptors).

To wrap any method of any provider instead, use [`@Intercept()`](/guide/aop).

## CORS

```ts
HttpPlugin.configure({
  cors: {
    origin: ['https://app.example.com', /^https:\/\/[a-z0-9-]+\.preview\.example\.com$/],
    credentials: true,
  },
})
```

| Option          | Default                      | Description                                                           |
| --------------- | ---------------------------- | --------------------------------------------------------------------- |
| `origin`        | required                     | `'*'`, an origin, an anchored `RegExp`, a list of them, or a function |
| `credentials`   | `false`                      | Lets the browser send cookies and credentials                         |
| `methods`       | the methods of the path      | Allowed methods                                                       |
| `allowHeaders`  | the headers the browser asks | Allowed request headers, or `'*'`                                     |
| `exposeHeaders` | the request id header        | Response headers a page may read                                      |
| `maxAge`        | `600`                        | How long browsers cache a preflight, in seconds                       |

The policy works the same way on every adapter:

- **Preflights** are answered before routing and guards, so they never get the `401` of an
  authentication guard. The answer is `204` with the CORS headers, `403` for a denied origin and `404`
  for a path without a route.
- **Replies to an allowed origin** get the CORS headers, errors and redirects included.
- **A denied origin** is served normally, without CORS headers. CORS decides what a page may read: it is
  not access control.

::: warning One CORS policy, not two
With Fastify, Express or Hono, use this option or their CORS middleware, never both.
:::

::: details What is checked at boot, and what is cached
These options fail the boot with [`ZNIGHT005`](/reference/error-codes#znight005):

- an origin written with a path or a trailing slash;
- a `RegExp` that is not anchored;
- `'*'` in any option together with `credentials`.

`allowHeaders: '*'` never covers `Authorization`, by specification. Znight names it in the preflight
answer when the browser asks for it.

Every reply carries `vary: origin`, so caches keep one copy per origin. With `origin: '*'`, every reply
carries `access-control-allow-origin: *` instead, and one cached copy serves everybody.
:::

## Security headers

Every reply gets them, except the raw replies of `@Res()`:

| Header                         | Default                                      |
| ------------------------------ | -------------------------------------------- |
| `content-security-policy`      | `default-src 'none'; frame-ancestors 'none'` |
| `x-frame-options`              | `DENY`                                       |
| `x-content-type-options`       | `nosniff`                                    |
| `referrer-policy`              | `no-referrer`                                |
| `strict-transport-security`    | opt-in: `hsts`                               |
| `cross-origin-resource-policy` | opt-in                                       |
| `cache-control`                | opt-in: `cacheControl`                       |

```ts
HttpPlugin.configure({ securityHeaders: { hsts: true, cacheControl: 'no-store' } }) // merged over the defaults
HttpPlugin.configure({ securityHeaders: false }) // none
```

A header set by your code always wins, whether it comes from the handler, an interceptor, an exception
or a hook. A route serving an HTML page sets its own `content-security-policy`, for instance.

## Compression

```ts
HttpPlugin.configure({ compression: true }) // gzip, from 1 KiB
HttpPlugin.configure({ compression: { threshold: '4kb' } }) // from another size
```

Since 0.9.5. Off by default, because a reverse proxy or a CDN often compresses already. Turned on, it works the same
on every adapter, for the clients that accept gzip:

| Reply                                                                  | Compressed              |
| ---------------------------------------------------------------------- | ----------------------- |
| JSON and text, errors and GraphQL answers included                     | Yes, from the threshold |
| Bytes with a textual `content-type`                                    | Yes, from the threshold |
| Streams, event streams, files, Web `Response` objects, raw replies     | Never                   |
| Replies with a `content-encoding` or `content-range` header            | Never                   |
| Replies with `cache-control: no-transform`: the way to exclude a route | Never                   |

Caches keep both versions, thanks to `vary: accept-encoding`. A strong `etag` becomes weak on a compressed reply
(`"v1"` → `W/"v1"`): accept both forms when you compare `if-none-match` yourself.

::: warning A secret next to user input
When a reply holds a secret **and** repeats something from the request, its compressed size can reveal the secret to
an attacker who makes the browser of a signed-in user send requests (the BREACH attack). Exclude such a route with
`@Header('cache-control', 'no-store, no-transform')`.
:::

On [Cloudflare Workers](/guide/cloudflare-workers), leave it off: Cloudflare compresses text by itself, and your Worker
would pay for the CPU time.

## Behind a proxy

```ts
HttpPlugin.configure({ trustProxy: 1 }) // one load balancer in front of the server
HttpPlugin.configure({ trustProxy: ['loopback', '10.0.0.0/8'] }) // the addresses of the proxies
```

`trustProxy` puts the real client address in `ctx.ip` and the original protocol in `ctx.protocol`. They
are read from `x-forwarded-for` and `x-forwarded-proto`, only when a trusted proxy sent them.

It takes a number of hops, or a list of IPv4 and IPv6 addresses, CIDR ranges and aliases
(`'loopback'`, `'private'`, `'linklocal'`). The default, `false`, trusts nobody.

`true` is refused at boot: trusting every hop lets any client choose its `ctx.ip`. Fastify's
`trustProxy: true`, and an Express `trust proxy` that trusts any address, are refused too. Set the option
of `HttpPlugin` instead: `ctx.ip` then follows it and ignores the framework's address.

## Cookies

How to read, set, sign and test cookies: [Cookies](/guide/http#cookies).

### Reading cookies

| Decorator / member          | Injects                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| `@Cookie('name') v: T`      | The decoded cookie, coerced to `T` like a header; absent and required: 400 `Missing cookie`  |
| `@Cookie('name', schema)`   | The decoded value (or `undefined`) validated with a Standard Schema (its output is injected) |
| `@Cookie()` / `@Cookie(S)`  | Every cookie (`Record<string, string>`), validated by `S` when given                         |
| `@SignedCookie('name', S?)` | The verified value of a [signed cookie](#signed-cookies): tampered or unsigned means absent  |
| `ctx.cookies`               | Every request cookie (a frozen record without prototype, parsed on first access)             |
| `ctx.signedCookie(name)`    | The verified value, or `undefined`                                                           |

### Cookie options {#setting-cookies}

`ctx.setCookie(name, value, options?)`, `ctx.clearCookie(name, options?)` and
`HttpResponse.withCookie(name, value, options?)` / `withoutCookie(name, options?)`:

| Option                    | Default | Description                                                                |
| ------------------------- | ------- | -------------------------------------------------------------------------- |
| `maxAge`, `expires`       | —       | Lifetime in seconds, or an absolute `Date`. Default: a session cookie      |
| `domain`, `path`          | —, `/`  | Default: a host-only cookie for the whole site (`domain: null`: host-only) |
| `secure`                  | `true`  | Sent over HTTPS only (and `http://localhost`)                              |
| `httpOnly`                | `true`  | Not readable from JavaScript                                               |
| `sameSite`                | `'lax'` | `'strict'`, `'lax'` or `'none'` (requires `secure`)                        |
| `partitioned`, `priority` | —       | CHIPS partitioned cookie (requires `secure`), Chromium `Priority`          |
| `signed`                  | `false` | Signs the value with the first secret of `cookies.secrets`                 |

**Defaults.** Change them for the whole application with the plugin option `cookies.defaults`, or per
cookie. A `__Host-` cookie never takes the default `domain` or `path`.

**Which cookies are sent.** Cookies set through `ctx` go with every response of the request, errors and
redirects included: a guard can clear a cookie, then throw a 401. A cookie of the `HttpResponse` replaces
the one with the same name, domain and path.

**Invalid cookies throw.** A cookie that browsers would drop silently throws where you set it:

- a name that is not a token, or more than 4096 bytes;
- `SameSite=None` or `partitioned` without `secure`;
- a `__Secure-`, `__Host-`, `__Http-` or `__Host-Http-` cookie that breaks the rules of its prefix;
- an `expires` outside the years 1601 to 9999.

::: details Edge cases

- `ctx.setCookie()` checks everything at once. `withCookie()` checks what depends on the plugin
  (defaults, signing) when the response is sent: a violation is then a logged `500`.
- Cookies that a middleware set before the Znight route (Express `res.cookie()`, a Fastify hook, Hono
  `setCookie()`) are kept, and sent first.
- A `@Res()` handler writes its own response, so no cookie is added.
- Setting a cookie once an event stream has started throws.
  :::

`serializeCookie()`, `serializeClearCookie()`, `parseCookieHeader()` and `parseSetCookie()` are exported
for gateways and tests.

### Signed cookies

`{ signed: true }`, `@SignedCookie` and `ctx.signedCookie()` use an HMAC-SHA256 bound to the cookie name
and checked in constant time. A tampered value, or one signed with a retired key, reads as absent.
Signing proves that the value is yours. It does not hide it.

- **Secrets** go in `cookies.secrets`. Each one is at least 32 bytes:
  `crypto.randomBytes(32).toString('base64url')`, loaded with `@Secret`.
- **Rotation**: deploy `[next, current]`, then `[next]` once the longest cookie lifetime has passed.
- **Checks at boot**: a short or duplicated secret is
  [`ZNIGHT005`](/reference/error-codes#znight005). A route reading `@SignedCookie` without
  `cookies.secrets` is [`ZNIGHT006`](/reference/error-codes#znight006).
- `plugin.signCookie(name, value)` returns the signed value.

Sessions and encrypted cookies are not included. Use `__Host-` names for authentication cookies, and
read the [CSRF recipe](/guide/security#csrf) before you authenticate with one.

### Testing cookies

See [Testing cookies](/guide/http#testing-cookies).

## Server-Sent Events

[Files and streaming](/guide/files-and-streaming#server-sent-events) explains `@Sse()`, the event
sources and `EventChannel`. The options of `@Sse(path?, options?)` and
`HttpResponse.sse(source, options?)`:

| Option        | Default                           | Description                                                                    |
| ------------- | --------------------------------- | ------------------------------------------------------------------------------ |
| `heartbeat`   | plugin `sse.heartbeat` (8 000 ms) | Keep-alive comment after this many ms without an event, or `false`             |
| `retry`       | plugin `sse.retry` (none)         | Client reconnection delay, sent first                                          |
| `maxDuration` | none                              | Ends the stream gracefully after this many ms, to rebalance or re-authenticate |

`heartbeat` and `maxDuration` go from 1 000 to 2^31 − 1 ms (about 24.8 days).

`encodeSseEvent()` and `parseSseStream()` (a `ReadableStream` to its events) are exported.

### Stream lifecycle

See [Stream lifecycle](/guide/files-and-streaming#stream-lifecycle): backpressure, client disconnects,
errors, `maxDuration` and shutdown.

### Testing event streams

See [Testing event streams](/guide/files-and-streaming#testing-event-streams): `injectSse()` and
`injectStream()`, on the plugin and on `TestApp`.

## Request context

`HttpContext` (the adapter-neutral request and response) and `RequestId` are request-scoped
externals: inject them in request-scoped providers, or through `Lazy<HttpContext>` in singletons.
[The request context](/guide/http#request-context) shows how; the
[package README](../../packages/http/README.md) lists every member of `HttpContext`.

## The request pipeline

See [The request pipeline](/guide/http#pipeline): what runs before and after your handler, in order.

## Plugin options

`HttpPlugin.configure(options)`, or `HttpPlugin.configure(container => options)`:

| Option              | Default               | Description                                                                                 |
| ------------------- | --------------------- | ------------------------------------------------------------------------------------------- |
| `adapter`           | `nodeAdapter()`       | `bunAdapter()`, `fastifyAdapter()`, `expressAdapter()`, `honoAdapter()`...                  |
| `port`, `host`      | `3000`, `0.0.0.0`     | Listening address (`port: 0`: a free port)                                                  |
| `prefix`            | —                     | Path prefix for every route (`/api`)                                                        |
| `guards`            | `[]`                  | Global guards (classes or instances)                                                        |
| `interceptors`      | `[]`                  | Global interceptors                                                                         |
| `exceptionMappers`  | `[]`                  | Map error types to responses                                                                |
| `trailingSlash`     | `'strict'`            | `'strict'`, `'ignore'` or `'redirect'`                                                      |
| `exposeErrors`      | `false`               | Include messages of unexpected errors in `500` responses                                    |
| `bodyLimit`         | 1 MiB                 | Maximum request body size (bytes or `'10mb'`)                                               |
| `uploads`           | see [Files](#uploads) | `{ maxFileSize, maxFiles, maxParts, maxFieldSize }`                                         |
| `requestIdHeader`   | `x-request-id`        | Header read and echoed (`false`: always generate)                                           |
| `generateRequestId` | `crypto.randomUUID()` | Request id generator, used when the header is absent, invalid or `requestIdHeader: false`   |
| `drainTimeoutMs`    | `4000`                | Maximum wait for in-flight requests on shutdown (`Infinity`: no limit)                      |
| `cors`              | off                   | [CORS](#cors) policy: `{ origin, credentials?, methods?, ... }`                             |
| `securityHeaders`   | `true`                | [Security headers](#security-headers): `true`, `false` or settings                          |
| `compression`       | `false`               | [Compression](#compression) with gzip: `true` or `{ threshold }`                            |
| `trustProxy`        | `false`               | [Trusted proxies](#behind-a-proxy): a hop count or addresses / CIDRs                        |
| `enforcement`       | `'error'`             | Unenforced [route decisions](#route-metadata-and-decisions): fail or warn                   |
| `cookies`           | —                     | `{ secrets?, defaults? }`: [signing keys](#signed-cookies) and [defaults](#setting-cookies) |
| `sse`               | —                     | `{ heartbeat?, retry?, shutdownGraceMs? }` of [event streams](#server-sent-events)          |

## Plugin routes

Another plugin can serve routes through `HttpPlugin`: that is how the OpenAPI document is served. It
implements `PluginHttpRoutes`, whose `httpRoutes({ prefix, container })` returns the routes:

| Field                               | Description                                                             |
| ----------------------------------- | ----------------------------------------------------------------------- |
| `method`, `path`, `name`, `handler` | The route                                                               |
| `meta`                              | Its [route decisions](#route-metadata-and-decisions): `[Public.meta()]` |
| `guards`                            | Its guards, after the global ones                                       |
| `bodyLimit`                         | Replaces the plugin's `bodyLimit` for this route                        |

- These routes go through the same pipeline as your controllers, on every adapter.
- `HttpPlugin.routes` lists them with the plugin name as `source`.
- An invalid route, or a path already taken, is [`ZNIGHT007`](/reference/error-codes#znight007) and names
  the plugin.
- `onHttpDrain()`, optional, is called when `HttpPlugin` starts draining. End your long-lived streams
  there, so that the shutdown does not wait for them.

## Adapters

| Adapter                                     | Peer dependencies           | Notes                                                       |
| ------------------------------------------- | --------------------------- | ----------------------------------------------------------- |
| `nodeAdapter()` (`@znight/http`)            | none                        | The built-in `node:http` server; also works on Bun          |
| `bunAdapter()` (`@znight/http/bun`)         | none                        | `Bun.serve()` directly; Bun only, no `@Res()` (since 0.9.4) |
| `fastifyAdapter()` (`@znight/http/fastify`) | `fastify`                   | Takes [your own instance](#fastify-instance)                |
| `expressAdapter()` (`@znight/http/express`) | `express`                   | Your middleware runs before the Znight routes               |
| `honoAdapter()` (`@znight/http/hono`)       | `hono`, `@hono/node-server` | `Bun.serve()` on Bun, `@hono/node-server` on Node.js        |

- **One application per adapter.** To create several applications from the same options, use the function
  form: `HttpPlugin.configure(() => ({ adapter: fastifyAdapter() }))`. A reused adapter is
  [`ZNIGHT021`](/reference/error-codes#znight021).
- **One running application per plugin.** Tests of a file can share a `HttpPlugin.configure()` one after
  the other. Two running applications cannot ([`ZNIGHT004`](/reference/error-codes#znight004)).
- **Options of `Bun.serve()`.** `bunAdapter({ serveOptions })` passes them on, such as `tls`. Znight sets the port, the
  hostname and the handler itself.
- **Slow handlers on Bun.** `Bun.serve()` cuts a request that has no answer after 10 s. `bunAdapter()` and `honoAdapter()`
  lift this limit while your code works (since 0.9.6), so a slow handler answers like on the other adapters. It still
  closes unused connections and requests whose body stops coming: `serveOptions: { idleTimeout: 60 }` changes it, in
  seconds.
- **Fetch platforms.** `honoAdapter().fetch` serves the application without a server, on
  [Cloudflare Workers](/guide/cloudflare-workers) for example.
- **In-memory requests.** Every adapter implements `inject(request)`, which
  [`TestApp`](/guide/testing#testapp-end-to-end-tests) uses. The `node` and `express` adapters need
  `light-my-request` for it.

### Your own Fastify instance {#fastify-instance}

`fastifyAdapter({ instance })` registers the Znight routes in your Fastify application. The one thing to
decide is who answers unknown URLs, since Fastify allows a single not-found handler:

| `notFound`   | Unknown URLs                                                     |
| ------------ | ---------------------------------------------------------------- |
| not set      | Your handler when the instance already has one, Znight otherwise |
| `'instance'` | Your handler, even when it is set later                          |
| `'znight'`   | Znight; an instance that already has a handler is refused        |

The paths of Znight routes always keep Znight's `405`, `OPTIONS` answers and CORS preflights.

```ts
import { HttpPlugin } from '@znight/http'
import { fastifyAdapter } from '@znight/http/fastify'
import Fastify from 'fastify'

const instance = Fastify()
instance.setNotFoundHandler((request, reply) => {
  reply.code(404).send({ message: `No route for ${request.url}` })
})

HttpPlugin.configure({ adapter: fastifyAdapter({ instance, notFound: 'instance' }) })
```
