---
description: Every Znight decorator by package, with its target and how the compiler evaluates its arguments.
---

# Decorators

Every Znight decorator, by package. They are **markers**: they do nothing at runtime, and the build strips them
from the bundle. The compiler reads them from your source code.

| Package                                          | Decorators for                            |
| ------------------------------------------------ | ----------------------------------------- |
| [`@znight/core`](#znight-core)                   | Providers, injection, method interceptors |
| [`@znight/http`](#znight-http)                   | Controllers, routes, parameters, guards   |
| [`@znight/openapi`](#znight-openapi)             | The OpenAPI document                      |
| [`@znight/graphql`](#znight-graphql)             | Resolvers, arguments, loaders             |
| [`@znight/websocket`](#znight-websocket)         | Gateways and their messages               |
| [`@znight/messaging`](#znight-messaging)         | Consumers, retries                        |
| [`@znight/events`](#znight-events)               | Listeners of application events           |
| [`@znight/schedule`](#znight-schedule)           | Scheduled jobs                            |
| [`@znight/cache`](#znight-cache)                 | Results kept in a cache, evictions        |
| [`@znight/config`](#znight-config)               | Configuration classes                     |
| [`@znight/observability`](#znight-observability) | Logs, spans and metrics around a method   |

## How arguments are read {#arguments}

The compiler never runs your code, so arguments come in two kinds:

| Kind       | Rule                                                                                                      | Examples                                             |
| ---------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **static** | Evaluated at build time: literals, `const` references across files, template literals, arithmetic         | Paths, names, scopes, queues, retry policies, limits |
| **value**  | Evaluated when possible, otherwise a reference to an **exported** binding that the generated code imports | Schemas, guards, interceptors and their options      |

Anything else is [`ZNIGHT005`](/reference/error-codes#znight005), with the fix: extract it to
`export const X = ...`.

### Aliases and shorthands {#aliases}

| You write                                          | Result                                                                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `import { Injectable as Service }`                 | Works                                                                                                            |
| `export { Injectable as Service } from '...'`      | Works                                                                                                            |
| `export const Service = Injectable`                | Ignored, with a `ZNIGHT005` warning                                                                              |
| `const Timed = () => Intercept(TimingInterceptor)` | Ignored, with a `ZNIGHT005` warning; declare a [shorthand](/guide/aop#shorthand-decorators-in-your-own-packages) |

The [route decorators](#route-decorators) you create are stricter. `export const RequireRoles = Roles` works,
but `const AdminOnly = () => Roles(['admin'])` is an **error**: ignoring an access decision would leave the route
with the weaker one of its controller.

## `@znight/core`

| Decorator                           | Target                              | Arguments                                                     |
| ----------------------------------- | ----------------------------------- | ------------------------------------------------------------- |
| `@Injectable(options?)`             | class                               | static `{ scope?, name?, primary? }`                          |
| `@Factory()`                        | class                               | none; a singleton whose `@Provides` methods produce providers |
| `@Provides(options?)`               | method of a `@Factory`              | static `{ scope?, name?, primary?, dispose? }`                |
| `@Inject(name)`                     | constructor / `@Provides` parameter | static qualifier                                              |
| `@Optional()`                       | constructor / `@Provides` parameter | none                                                          |
| `@Named(name)`                      | class / `@Provides` method          | static qualifier                                              |
| `@Primary()`                        | class / `@Provides` method          | none                                                          |
| `@Intercept(Interceptor, options?)` | instance method of a provider       | values: a provider class, and its options                     |

- **`@Provides`** needs an explicit return type: it is the type it provides. `Promise<T>` provides an async `T`,
  for singletons only. Its parameters are injected.
- **`@Intercept`**: the top-most interceptor is the outermost. `options` is required unless the interceptor
  accepts `undefined`. Interceptions are inherited from base classes the compiler can analyse. Static, `#private`
  and computed-name methods are refused.
- **Shorthands** such as `@Logged()` are declared by a package (`package.json#znight.interceptors`) and work like
  `@Intercept(LoggedInterceptor, options)`. See
  [Shorthand decorators](/guide/aop#shorthand-decorators-in-your-own-packages).

### Your own parameter decorators {#param-decorators}

`createParamDecorator<T, D>(resolvers)` defines a decorator such as `@CurrentUser()`, for HTTP routes, GraphQL
fields and message handlers:

```ts
import { createParamDecorator } from '@znight/core'
import type { User } from './user.js'

export const CurrentUser = createParamDecorator<User>({
  http: ctx => ctx.state.get('user') as User,
})

// @Get('/me') me(@CurrentUser() user: User) { ... }
```

| Part        | Rule                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| Definition  | An exported, top-level `const`                                                                         |
| `T`         | The injected type, required                                                                            |
| `D`         | The type of the data argument; none by default, and required at each use when it excludes `undefined`  |
| `resolvers` | An object literal with one entry per transport: `http`, `graphql`, `messaging`                         |
| A resolver  | A function `(ctx, data) => T`, async or not, or a provider class implementing `ParamResolver<C, T, D>` |

A wrong use is [`ZNIGHT005`](/reference/error-codes#znight005): a decorator that is not called, on a constructor or
rest parameter, next to another parameter decorator, on a transport without resolver, or on a parameter that does
not accept `T`. Guide: [Custom parameter decorators](/guide/custom-parameters).

### Types and methods the compiler reads {#core-types}

- **`Lazy<T>`** is a handle resolved when you call `get()`, in the current scope. It breaks cycles and lets a
  singleton use a request-scoped provider ([`ZNIGHT003`](/reference/error-codes#znight003)).
- **Lifecycle methods** are found by name on a provider or its base classes: `onStart()`, `onReady()`, `onStop()`,
  `[Symbol.asyncDispose]()` and `[Symbol.dispose]()`. The interfaces `OnStart`, `OnReady` and `OnStop` are
  optional; the signatures are checked ([`ZNIGHT009`](/reference/error-codes#znight009)).

Guides: [Dependency injection](/guide/dependency-injection) · [Scopes](/guide/scopes) · [AOP](/guide/aop) ·
[Lifecycle](/guide/lifecycle)

## `@znight/http`

### Classes and methods {#http-methods}

| Decorator                                                          | Target              | Arguments                                                                           |
| ------------------------------------------------------------------ | ------------------- | ----------------------------------------------------------------------------------- |
| `@Controller(path?)`, `@Controller({ path?, scope? })`             | class               | static; a provider, singleton by default                                            |
| `@Get` `@Post` `@Put` `@Patch` `@Delete` `@Head` `@Options` `@All` | method              | static path; a method can carry several                                             |
| `@Sse(path?, options?)`                                            | method              | static `{ heartbeat?, retry?, maxDuration? }`; a `GET` route serving [events](#sse) |
| `@HttpCode(status)`                                                | method              | static, 100 to 599; the status of successful responses                              |
| `@Header(name, value)`                                             | method (repeatable) | static; a header of successful responses                                            |
| `@BodyLimit(size)`                                                 | class / method      | static: bytes, `'10mb'` or `Infinity`; the method wins                              |
| `@Validate(schema)`                                                | method              | value; sugar for `@Body(schema)`, not both                                          |
| `@UseGuard(...guards)`                                             | class / method      | values: guard classes                                                               |
| `@UseInterceptor(...interceptors)`                                 | class / method      | values: interceptor classes                                                         |

A path is made of static segments, `:params` and a trailing `*`.

### Parameters {#http-parameters}

Names are static, schemas are values. Forms without a name take everything at once.

| Decorator                                    | Injects                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| `@Param(name, schema?)`, `@Param(schema?)`   | A route parameter, or all of them                                          |
| `@Query(name, schema?)`, `@Query(schema?)`   | A query parameter, or the whole query; `T[]` accepts one value or several  |
| `@Headers(name?)`                            | A header (case-insensitive), or all of them                                |
| `@Cookie(name, schema?)`, `@Cookie(schema?)` | A cookie, or all of them                                                   |
| `@SignedCookie(name, schema?)`               | The verified value of a signed cookie; needs the option `cookies.secrets`  |
| `@Body(schema?)`                             | The body, or the output of the schema; on an upload route, the text fields |
| `@UploadedFile(field?, options?)`            | The `File` of a field; without a field, the single file of the body        |
| `@UploadedFiles(field?, options?)`           | The `File[]` of a field; without a field, every file of the body           |
| `@Ctx()`                                     | The `HttpContext`                                                          |
| `@Req()`, `@Res()`                           | The raw request and response of the adapter (escape hatch)                 |
| Your own, with an `http` resolver            | What the resolver returns; it runs after the guards and the interceptors   |

- Values are [coerced](/packages/http#coercion) to the declared type of the parameter: `number`, `boolean`,
  `Date`, literal unions...
- `@Res()` is a warning, because the handler then writes the native response itself. With `bunAdapter()`, which has
  none, it is an error at boot.
- A body, a whole query or every cookie injected without schema into a structured type is
  [`ZNIGHT017`](/reference/error-codes#znight017): a warning, or an error with `strictValidation`.
- Other mistakes are [`ZNIGHT005`](/reference/error-codes#znight005).

### Uploads {#upload-options}

| Option      | Default                                  | Description                                                       |
| ----------- | ---------------------------------------- | ----------------------------------------------------------------- |
| `required`  | `true`, unless the parameter is optional | `400` when no file is sent                                        |
| `maxSize`   | plugin `uploads.maxFileSize` (10 MiB)    | Maximum size of **each** file: bytes, `'5mb'`, `Infinity` (`413`) |
| `maxFiles`  | plugin `uploads.maxFiles` (10)           | `@UploadedFiles` only: maximum number of files (`413`)            |
| `mimeTypes` | any                                      | Accepted media types: `'image/png'`, `'image/*'` (`415`)          |

```ts
@Post('/avatar')
@BodyLimit('3mb')
avatar(
  @UploadedFile('avatar', { maxSize: '2mb', mimeTypes: ['image/png', 'image/jpeg'] }) avatar: File,
  @Body(AvatarForm) form: z.output<typeof AvatarForm>,
) {}
```

- One upload parameter reads each field. A parameter without a field cannot be combined with others.
- Upload routes accept `multipart/form-data` only (`415` otherwise).
- On `GET`, `HEAD`, `DELETE` and `OPTIONS`, an upload parameter is a warning.

### Server-Sent Events {#sse}

The options of `@Sse` are in milliseconds. `heartbeat` and `maxDuration` are at least 1000, and
`heartbeat: false` turns heartbeats off.

`@Sse` does not combine with another route decorator, `@HttpCode`, `@Header('content-type')`, `@Res()` or a
primitive return type. A request body is a warning.

### Your own route decorators {#route-decorators}

`createRouteDecorator<T>(key, { group?, required? })` creates a decorator that stores a value in the metadata of a
route, for guards and interceptors to read:

```ts
export const Public = createRouteDecorator('public', { group: 'access', required: true })
export const Roles = createRouteDecorator<readonly Role[]>('roles', { group: 'access', required: true })
```

- **The argument** is a value, `true` when omitted. The decision of a method replaces the one of its class.
- **`group`**: decorators of the same group are alternatives, one per class or method.
- **`required`**: every route needs a decision of the group
  ([`ZNIGHT023`](/reference/error-codes#znight023)). The rule applies as soon as the group is defined in the
  analysed sources, even if no route uses it.
- **Guards** list what they enforce in a static `enforces` array, checked at boot
  ([exact rules](/packages/http#route-metadata-and-decisions)).
- **The definition** is a `const` in analysed sources. The compiler cannot read a key from a `.d.ts` file, and
  reports it.

At runtime, `Decorator.get(ctx)` returns the effective value. `ctx` is the `HttpContext`, or any object with a
`route: { meta }`. `Decorator.meta(value?)` returns the metadata as data, for
[plugin routes](/packages/http#plugin-routes).

Compiler extensions read these decorators with `readRouteMeta`, `effectiveRouteMeta` and `requiredRouteGroups`
([reference](../../packages/http/README.md#route-metadata-in-other-extensions)).

Guides: [Controllers and routes](/guide/http) · [Validation](/guide/validation) ·
[Files](/guide/files-and-streaming#files) · [Security](/guide/security)

## `@znight/messaging`

| Decorator                                | Target    | Arguments                                                                             |
| ---------------------------------------- | --------- | ------------------------------------------------------------------------------------- |
| `@Consumer(queue)`, `@Consumer(options)` | class     | static `{ queue, scope?, concurrency?, deadLetter? }`, plus the options of the driver |
| `@OnMessage(type?)`                      | method    | static; exact or a pattern (`'order.*'`); none: the default handler                   |
| `@Retry(policy)`                         | method    | static `{ attempts, backoff?, delay?, maxDelay? }`                                    |
| `@OnError()`                             | method    | none; `(error, message) => void \| 'ack'`                                             |
| `@Message(schema?)`                      | parameter | value; the payload                                                                    |
| `@Headers(name?)`                        | parameter | static; a header (`string \| undefined`), or all of them                              |
| `@Ctx()`                                 | parameter | none; the `InboundMessage`                                                            |
| Your own, with a `messaging` resolver    | parameter | what it throws fails the delivery, like an error of the handler                       |

- Every required parameter of a handler has exactly one decorator: none is
  [`ZNIGHT011`](/reference/error-codes#znight011), several is [`ZNIGHT005`](/reference/error-codes#znight005).
- `Headers` and `Ctx` exist in `@znight/http` too. Importing the wrong one is `ZNIGHT005`.
- `@Message()` without schema on a structured type is [`ZNIGHT017`](/reference/error-codes#znight017).
- Handlers and `@OnError` are inherited from base classes the compiler can analyse.

Guide: [Messaging](/guide/messaging) · Reference: [`@znight/messaging`](/packages/messaging)

## `@znight/openapi`

| Decorator                           | Target              | Arguments                                                                                |
| ----------------------------------- | ------------------- | ---------------------------------------------------------------------------------------- |
| `@OpenApiDocument(options?)`        | class               | value; the options of the document, one per application                                  |
| `@ApiOperation(options)`            | method              | static `{ summary?, description?, operationId?, deprecated?, ... }`; overrides the JSDoc |
| `@ApiTags(...names)`                | class / method      | static; the tags of the class come first                                                 |
| `@ApiResponse<T>(status, options?)` | method (repeatable) | static `{ description?, schema?, contentType?, headers?, example? }`                     |
| `@ApiBody<T>(options?)`             | method              | static; a body the handler reads itself                                                  |
| `@ApiQuery<T>(name, options?)`      | method              | static; a query parameter read outside the signature                                     |
| `@ApiHeader<T>(name, options?)`     | class / method      | static; a header read outside the signature                                              |
| `@ApiSecurity(...requirements)`     | class / method      | values: `securityScheme()` constants; none: public                                       |
| `@ApiExclude()`                     | class / method      | none; left out of the document                                                           |

- The compiler reads the type argument: `@ApiResponse<Book[]>(200)`. A `schema` option is a value and replaces it.
- `status` is a code, a range (`'2XX'`) or `'default'`.
- `securityScheme(name, definition)` declares a security scheme, evaluated at build time.
- What a [custom parameter decorator](/guide/custom-parameters) reads is not documented. Describe it with
  `@ApiHeader` or `@ApiSecurity`.

Guide: [OpenAPI](/guide/openapi) · Reference: [`@znight/openapi`](/packages/openapi)

## `@znight/schedule`

| Decorator                     | Target | Arguments                                              |
| ----------------------------- | ------ | ------------------------------------------------------ |
| `@Cron(expression, options?)` | method | static; 5 or 6 fields, names, `L`, `#`, nicknames      |
| `@Interval(every, options?)`  | method | static duration (`'30s'`, or milliseconds)             |
| `@Timeout(delay, options?)`   | method | static duration; runs once after the scheduler started |

All of them take `name`, `enabled`, `lock` and `maxDuration`. `@Cron` and `@Interval` add `overlap` and
`runOnStart`, and `@Cron` adds `timeZone` ([options](/packages/schedule#jobs)).

- **Host**: any provider. A class with jobs that nothing else registers becomes a singleton provider.
- **Method**: public, declared by the class itself, with no parameter or one `ctx: JobContext`. Inherited methods
  are not jobs.
- **Several triggers** on one method each need their own `name`. Names are unique across the application and its
  libraries ([`ZNIGHT041`](/reference/error-codes#znight041)).
- **Refused** ([`ZNIGHT005`](/reference/error-codes#znight005)): jobs on an abstract or generic class, and a
  method that is also a route or a message handler.
- **Invalid values** are [`ZNIGHT040`](/reference/error-codes#znight040), with the faulty field underlined.

Guide: [Scheduling](/guide/scheduling) · Reference: [`@znight/schedule`](/packages/schedule)

## `@znight/graphql`

| Decorator                                                   | Target                          | Arguments                                                                  |
| ----------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------- |
| `@Resolver(options?)`, `@Resolver(type, options?)`          | class                           | static `{ scope? }`; `type` is for schema-first                            |
| `@Query(name?)`, `@Mutation(name?)`, `@Subscription(name?)` | method                          | static; a root field, named after the method by default                    |
| `@ResolveField(name?)`                                      | method                          | static; a field of an object type, named after the method by default       |
| `@Args(name?, schema?)`, `@Args(schema)`                    | parameter                       | static name, value schema; without a name, every argument                  |
| `@Parent()`                                                 | parameter                       | none; the parent object, in field resolvers                                |
| `@Loader()`                                                 | parameter                       | none; typed `Loader<L>`, `L` a provider implementing `BatchLoad<K, V>`     |
| `@Ctx()`, `@Info()`                                         | parameter                       | none; the `GraphQLContext`, the `GraphQLResolveInfo` of graphql-js         |
| Your own, with a `graphql` resolver                         | parameter                       | receives the `ResolverContext`, after the guards; never a GraphQL argument |
| `@UseGuard(...guards)`                                      | class / method of a `@Resolver` | values: `GraphQLGuard` classes, run after the global guards                |
| [Route decorators](#route-decorators) of `@znight/http`     | class / method of a `@Resolver` | field decisions, read with `Decorator.get(ctx)`                            |

`scalar<T>(name, definition)`, an exported `const`, declares a custom scalar for `T`.

### Code-first and schema-first {#graphql-modes}

|                 | Code-first                                                                                         | [Schema-first](/guide/graphql#schema-first)                                                      |
| --------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Root fields     | The explicit return type is the type of the field                                                  | Bound to the SDL field of the same name                                                          |
| `@Subscription` | Returns an `AsyncIterable<T>`                                                                      | The same                                                                                         |
| `@ResolveField` | Adds or replaces a field of the type of `@Parent()`, which is required                             | Bound to a field of the type named by `@Resolver('Book')`                                        |
| `scalar()`      | Maps `T` wherever it appears                                                                       | Bound to the SDL scalar of the same name                                                         |
| Descriptions    | JSDoc, `@param`, `@deprecated`, `@default`, `@gqlHidden`, `@gqlName`                               | The SDL only                                                                                     |
| Diagnostics     | [`ZNIGHT060`](/reference/error-codes#znight060) to [`ZNIGHT065`](/reference/error-codes#znight065) | [`ZNIGHT067`](/reference/error-codes#znight067), [`ZNIGHT068`](/reference/error-codes#znight068) |

- Every parameter of a field method has exactly one decorator. A failed `@Args` schema is a `BAD_USER_INPUT` error.
- `Ctx`, `Query`, `Param`, `Body` and `UseGuard` exist in `@znight/http` too. Importing the wrong one is
  [`ZNIGHT005`](/reference/error-codes#znight005), with the import to use.
- Field methods are not inherited. A `@Resolver` is not a `@Controller`.

Guide: [GraphQL](/guide/graphql) · Reference: [`@znight/graphql`](/packages/graphql)

## `@znight/websocket`

| Decorator                                               | Target        | Arguments                                                                       |
| ------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------- |
| `@Gateway(path?)`, `@Gateway(options)`                  | class         | static path (`'/docs/:docId'`), or [options](/packages/websocket)               |
| `@OnConnect()`                                          | method        | none; before any message; throwing closes the connection                        |
| `@OnMessage(event?)`                                    | method        | static event name; none: the default handler, or every frame of a `raw` gateway |
| `@OnDisconnect()`                                       | method        | none; after the running handlers                                                |
| `@Payload(schema?)`                                     | parameter     | value; the `data` of the message, or the raw frame                              |
| `@Conn()`                                               | parameter     | none; the `WsConnection`                                                        |
| `@Ctx()`                                                | parameter     | none; the `WsMessageContext`, in `@OnMessage` handlers                          |
| `@UseHandshakeGuard(...guards)`                         | class         | values: HTTP guards of the handshake, after the global ones                     |
| `@UseMessageGuard(...guards)`                           | class, method | values: `WsGuard`s, run before each handler                                     |
| [Route decorators](#route-decorators) of `@znight/http` | class, method | class: the handshake and the messages; method: the messages of that handler     |

- A gateway is a provider. With `scope: 'request'`, there is one instance per connection.
- It has at most one `@OnConnect` and one `@OnDisconnect` method, which take `@Conn()` only.
- Handlers are inherited from base classes. Event names starting with `$` are reserved.
- **Diagnostics**: [`ZNIGHT050`](/reference/error-codes#znight050) for an invalid gateway,
  [`ZNIGHT007`](/reference/error-codes#znight007) for a path,
  [`ZNIGHT017`](/reference/error-codes#znight017) for a structured `@Payload()` without schema, and
  [`ZNIGHT023`](/reference/error-codes#znight023) for a missing decision.

Guide: [WebSockets](/guide/websockets) · Reference: [`@znight/websocket`](/packages/websocket)

## `@znight/events`

| Decorator            | Target | Arguments                                                                                 |
| -------------------- | ------ | ----------------------------------------------------------------------------------------- |
| `@OnEvent(options?)` | method | static `{ order?, detached? }`; the event is the type of the only parameter of the method |

- **The parameter** is typed with the event class, a union of classes, or a base class, whose subclasses are
  delivered too.
- **`order`** is ascending, `0` by default. **`detached: true`** runs the listener after the publication, in a
  fresh scope; its errors are reported instead of thrown.
- **Host**: any provider. A class with listeners that nothing else registers becomes a singleton provider.
- **Inheritance**: listeners of an abstract class run on each concrete provider extending it. Redeclaring the
  method replaces the inherited listener.
- **Refused**: a string event name, an interface, a type alias, a primitive or an optional parameter
  ([`ZNIGHT070`](/reference/error-codes#znight070)). The method must be a plain public instance method
  ([`ZNIGHT005`](/reference/error-codes#znight005)).

Guide: [Application events](/guide/events) · Reference: [`@znight/events`](/packages/events)

## `@znight/cache`

| Decorator                      | Target | Arguments                                                                                     |
| ------------------------------ | ------ | --------------------------------------------------------------------------------------------- |
| `@Cacheable(cache, options?)`  | method | value `cache` (a `createCache()` constant); static `{ key }`                                  |
| `@Cacheable(options)`          | method | static `{ ttl, nullish?, key? }`, value `codec`; a cache of its own, named `<Class>.<method>` |
| `@CacheEvict(cache, options?)` | method | value `cache`; static `{ key }` or `{ all: true }`                                            |

- **`key`** lists parameters (`'id'`) or their properties (`'user.id'`). Without it, every parameter is part of the key.
- **The method** is async, and public or not. A class that lives in a request cannot have `@Cacheable` methods.
- **Order**: they are [method interceptors](/guide/aop), and the first decorator is the outermost.
- **Diagnostics**: [`ZNIGHT090`](/reference/error-codes#znight090) for the cache, the key and the values,
  [`ZNIGHT005`](/reference/error-codes#znight005) for a misplaced decorator or a cache that is not exported.

Guide: [Caching](/guide/caching) · Reference: [`@znight/cache`](/packages/cache)

## `@znight/config`

| Decorator          | Target   | Arguments                                                                        |
| ------------------ | -------- | -------------------------------------------------------------------------------- |
| `@Config(prefix?)` | class    | static; `prefix` namespaces the default names                                    |
| `@Env(name)`       | property | static; the environment name (default: `CONSTANT_CASE` of `<prefix>_<property>`) |
| `@Secret(name?)`   | property | static; like `@Env`, and masks the value in logs, serialisation and errors       |
| `@Default(value)`  | property | static; checked against the type of the property                                 |
| `@Key(path)`       | property | static; the key in structured sources (default: `<prefix>.<property>`)           |

- **Fields**: every instance property, decorated or not, base classes included. Methods, accessors, static,
  `#private` and computed members are ignored.
- **Required** unless the property is optional, or has a `@Default` or an initializer.
- **No injection**: a config class is created with `new Class()`.
- **Diagnostics**: [`ZNIGHT012`](/reference/error-codes#znight012) for a field, its type or its names,
  [`ZNIGHT005`](/reference/error-codes#znight005) for a misplaced decorator.

Guide: [Configuration](/guide/configuration) · Reference: [`@znight/config`](/packages/config)

## `@znight/observability`

| Decorator           | Effect                                     | Options                                            |
| ------------------- | ------------------------------------------ | -------------------------------------------------- |
| `@Logged(options?)` | One log entry per call: duration, or error | `level`, `errorLevel`, `args`, `result`, `message` |
| `@Traced(options?)` | A span per call                            | `name`, `attributes`, `kind`                       |
| `@Metric(options?)` | A duration histogram, or a call counter    | `type`, `name`, `help`, `labels`, `buckets`        |

They are [interceptor shorthands](#znight-core): put them on any provider method, including routes, message handlers
and jobs. The top-most one runs first. Options are literals or exported constants. An invalid one fails the boot
with [`ZNIGHT005`](/reference/error-codes#znight005).

Guide: [Observability](/guide/observability) · Reference: [`@znight/observability`](/packages/observability)
