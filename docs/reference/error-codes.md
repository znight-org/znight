---
description: Every Znight error code (ZNIGHT001 to ZNIGHT090) with its meaning, an example that triggers it and how to fix it.
outline: [ 2, 2 ]
---

# Error codes

Every problem Znight can detect has a stable code, the same at build time and at runtime. Find yours in the
table: its section explains what it means, shows an example and tells you how to fix it.

Each package owns a block of codes, so the numbering has gaps:

| Block                     | Package                                                |
| ------------------------- | ------------------------------------------------------ |
| `ZNIGHT001` – `ZNIGHT029` | core, compiler, http, messaging, config, observability |
| `ZNIGHT030` – `ZNIGHT039` | [`@znight/openapi`](/packages/openapi)                 |
| `ZNIGHT040` – `ZNIGHT049` | [`@znight/schedule`](/packages/schedule)               |
| `ZNIGHT050` – `ZNIGHT059` | [`@znight/websocket`](/packages/websocket)             |
| `ZNIGHT060` – `ZNIGHT069` | [`@znight/graphql`](/packages/graphql)                 |
| `ZNIGHT070` – `ZNIGHT079` | [`@znight/events`](/packages/events)                   |
| `ZNIGHT080` – `ZNIGHT089` | [`@znight/cloudflare`](/packages/cloudflare)           |
| `ZNIGHT090` – `ZNIGHT099` | [`@znight/cache`](/packages/cache)                     |

## All codes {#all-codes}

| Code                    | Meaning                                             | Severity                                             | Reported                   |
| ----------------------- | --------------------------------------------------- | ---------------------------------------------------- | -------------------------- |
| [ZNIGHT001](#znight001) | Missing provider                                    | error                                                | build, startup             |
| [ZNIGHT002](#znight002) | Circular dependency                                 | error                                                | build, startup             |
| [ZNIGHT003](#znight003) | Scope mismatch (singleton → request)                | error                                                | build, startup             |
| [ZNIGHT004](#znight004) | Duplicate provider                                  | error                                                | build, startup             |
| [ZNIGHT005](#znight005) | Invalid decorator usage                             | error / warning                                      | build, runtime             |
| [ZNIGHT006](#znight006) | Missing required configuration value                | error                                                | startup                    |
| [ZNIGHT007](#znight007) | Invalid route                                       | error                                                | build, startup             |
| [ZNIGHT008](#znight008) | Ambiguous injection                                 | error                                                | build, runtime             |
| [ZNIGHT009](#znight009) | Invalid lifecycle hook                              | error / warning                                      | build                      |
| [ZNIGHT010](#znight010) | Unresolvable injection type                         | error / warning                                      | build                      |
| [ZNIGHT011](#znight011) | Invalid message consumer                            | error                                                | build, startup, runtime    |
| [ZNIGHT012](#znight012) | Invalid config property                             | error                                                | build, startup             |
| [ZNIGHT013](#znight013) | Request-scoped provider outside of a request scope  | error                                                | runtime                    |
| [ZNIGHT014](#znight014) | Async factory on a non-singleton provider           | error                                                | build, startup             |
| [ZNIGHT015](#znight015) | Provider instantiation failed                       | error                                                | startup, runtime           |
| [ZNIGHT016](#znight016) | Container sealed                                    | error                                                | runtime                    |
| [ZNIGHT017](#znight017) | Unvalidated input                                   | warning (error with `strictValidation`)              | build                      |
| [ZNIGHT018](#znight018) | Version mismatch                                    | error / warning                                      | build, startup             |
| [ZNIGHT019](#znight019) | Unused provider                                     | warning (with `reportUnused`)                        | build                      |
| [ZNIGHT020](#znight020) | Generated module imported by a provider module      | error                                                | build                      |
| [ZNIGHT021](#znight021) | Lifecycle hook or shutdown step failed or timed out | error                                                | startup, runtime, shutdown |
| [ZNIGHT022](#znight022) | Syntax error in a source file                       | error                                                | build                      |
| [ZNIGHT023](#znight023) | Missing route decision                              | error (a warning at boot with `enforcement: 'warn'`) | build, startup             |
| [ZNIGHT030](#znight030) | Invalid OpenAPI definition                          | error / warning                                      | build, startup             |
| [ZNIGHT031](#znight031) | Undocumented response                               | warning (error with `strict`)                        | build                      |
| [ZNIGHT032](#znight032) | Unrepresentable type                                | warning / error (error with `strict`)                | build                      |
| [ZNIGHT033](#znight033) | Duplicate operation id                              | error                                                | build                      |
| [ZNIGHT034](#znight034) | Schema name conflict                                | error                                                | build, startup, runtime    |
| [ZNIGHT035](#znight035) | Inconsistent operation                              | error / warning                                      | build, startup, runtime    |
| [ZNIGHT036](#znight036) | Invalid security requirement                        | error / warning                                      | build                      |
| [ZNIGHT037](#znight037) | Schema conversion failed                            | error (warning with `unrepresentable: 'warn'`)       | build, startup, runtime    |
| [ZNIGHT040](#znight040) | Invalid schedule                                    | error / warning                                      | build, startup, runtime    |
| [ZNIGHT041](#znight041) | Duplicate job                                       | error                                                | build, startup, runtime    |
| [ZNIGHT042](#znight042) | Unknown job                                         | error                                                | startup, runtime           |
| [ZNIGHT043](#znight043) | Missing lock store                                  | error                                                | startup, runtime           |
| [ZNIGHT044](#znight044) | Job aborted                                         | error value (never thrown)                           | runtime                    |
| [ZNIGHT050](#znight050) | Invalid gateway                                     | error, warning                                       | build, startup             |
| [ZNIGHT051](#znight051) | WebSocket transport unavailable                     | error                                                | startup                    |
| [ZNIGHT060](#znight060) | Invalid GraphQL type                                | error                                                | build                      |
| [ZNIGHT061](#znight061) | GraphQL name conflict                               | error                                                | build                      |
| [ZNIGHT062](#znight062) | Invalid resolver                                    | error / warning                                      | build                      |
| [ZNIGHT063](#znight063) | Invalid GraphQL input                               | error                                                | build                      |
| [ZNIGHT064](#znight064) | Unresolvable abstract type                          | error                                                | build                      |
| [ZNIGHT065](#znight065) | Invalid loader                                      | error                                                | build, runtime             |
| [ZNIGHT066](#znight066) | Invalid GraphQL setup                               | error                                                | startup, runtime           |
| [ZNIGHT067](#znight067) | Invalid GraphQL SDL                                 | error, warning                                       | build                      |
| [ZNIGHT068](#znight068) | GraphQL schema mismatch                             | error                                                | build                      |
| [ZNIGHT070](#znight070) | Invalid event listener                              | error / warning                                      | build                      |
| [ZNIGHT080](#znight080) | Invalid Cloudflare Workers setup                    | error                                                | startup                    |
| [ZNIGHT090](#znight090) | Invalid cache                                       | error, warning                                       | build, startup, runtime    |

## Reading an error

**Build-time diagnostics** have a code, a message, a location with a code frame, hints and sometimes
related locations:

```txt
✗ ZNIGHT001: Missing provider for 'EmailService' required by NotificationService
  --> src/notification/notification.service.ts:12:29
   |
12 |     private readonly email: EmailService,
   |                             ^^^^^^^^^^^^
   = hint: EmailService (src/email/email.service.ts:3) is not a provider: add @Injectable()
```

**Runtime errors** are `ZnightError` instances: `error.code` (`'ZNIGHT001'`), `error.hints`, and
`error.cause` when they wrap another error. Errors raised while cleaning up after a failure are
attached to the original error: read them with `getSuppressedErrors(error)`.

```ts
import { ErrorCode, ZnightError } from '@znight/core'
import { createApplication } from './.znight/container.generated.js'

try {
  await createApplication({ plugins })
} catch (error) {
  if (error instanceof ZnightError && error.code === ErrorCode.MissingProvider) {
    console.error(error.message, error.hints)
  }
  throw error
}
```

::: info
Messages on this page illustrate the format; the exact wording of build-time diagnostics may evolve.
Codes never change meaning.
:::

## ZNIGHT001: Missing provider {#znight001}

A dependency is required but nothing provides it.

**At build time**, the compiler found no candidate for a constructor or `@Provides` parameter:

```ts
export class EmailService {} // no @Injectable()

@Injectable()
export class NotificationService {
  constructor(private readonly email: EmailService) {}
}
```

```txt
✗ ZNIGHT001: Missing provider for 'EmailService' required by NotificationService
  --> src/notification/notification.service.ts:3:39
   = hint: EmailService (src/email/email.service.ts:1) is not a provider: add @Injectable()
```

The hint points to the **near misses**:

- a class with the same name in another file, with both import paths;
- a class without decorator, or excluded by `include` or `exclude`;
- a class with the right name but no `implements` clause;
- candidates that a qualifier removed.

**At startup**, a value expected from a plugin or from `providers` was not supplied:

```txt
ZNIGHT001: A required provider is missing:
  - Logger (@znight/observability#Logger), provided by ObservabilityPlugin, required by UserService
  hint: Add ObservabilityPlugin to Application.create({ plugins })
```

**How to fix**

- Decorate the class (`@Injectable()`, `@Controller()`...) and export it.
- Check that its file is matched by `include` and not by `exclude`.
- For an interface, make sure an implementation declares `implements TheInterface`.
- For a plugin-provided type, add the plugin; for your own runtime values, list the identity in the
  compiler's `externals` option and supply it in a plugin or in `Application.create({ providers })`.
- If the dependency is genuinely optional, mark it optional (`?`, `| undefined` or `@Optional()`).

## ZNIGHT002: Circular dependency {#znight002}

Providers depend on each other in a cycle, so none of them can be created first.

```ts
@Injectable()
export class OrderService {
  constructor(private readonly payments: PaymentService) {}
}

@Injectable()
export class PaymentService {
  constructor(private readonly orders: OrderService) {}
}
```

```txt
✗ ZNIGHT002: Circular dependency: OrderService -> PaymentService -> OrderService
  --> src/orders/order.service.ts:3:40
   = hint: Inject one of these dependencies as Lazy<T> and call get() when needed
```

At runtime, the same code is used when runtime definitions form a cycle, or when `Lazy<T>.get()` is
called from a constructor or factory while that provider is being created.

**How to fix**

- Break one edge with `Lazy<T>`:
  `constructor(private readonly orders: Lazy<OrderService>) {}`, then `this.orders.get()` in a method.
- Often better: extract the shared logic into a third provider both depend on, or decouple with
  events.
- Never call `Lazy.get()` in a constructor: call it later (in a method or `onStart()`).

## ZNIGHT003: Scope mismatch {#znight003}

A singleton depends on a request-scoped provider (directly, or through transients, arrays, guards,
interceptors or plugin-provided values). A singleton lives for the whole application and cannot hold
the instance of one request.

```ts
@Injectable({ scope: 'request' })
export class CurrentUser {}

@Injectable() // singleton
export class AuditService {
  constructor(private readonly user: CurrentUser) {}
}
```

```txt
✗ ZNIGHT003: Scope mismatch: singleton AuditService depends on request-scoped CurrentUser
  --> src/audit/audit.service.ts:3:39
   = hint: Inject it as Lazy<T> and call get() inside the request, or make AuditService request-scoped
```

**How to fix**

- Inject `Lazy<CurrentUser>` and call `get()` while handling the request.
- Or make the dependent request-scoped (its own dependents must then follow).
- Or pass the value as a method argument.

Singleton → transient is allowed: the singleton owns its transient instance. See
[Scopes](/guide/scopes#rules-between-scopes).

## ZNIGHT004: Duplicate provider {#znight004}

Several providers provide the **exact same type** and nothing tells the compiler which one to inject.

```ts
@Factory()
export class DatabaseFactory {
  @Provides()
  primary(): Pool {
    return new Pool({ connectionString: process.env.DATABASE_URL })
  }

  @Provides()
  replica(): Pool {
    return new Pool({ connectionString: process.env.REPLICA_URL })
  }
}

@Injectable()
export class ReportRepository {
  constructor(private readonly pool: Pool) {} // which one?
}
```

**How to fix**

- Name them (`@Provides({ name: 'replica' })`) and select with `@Inject('replica')`.
- Or mark the default one `@Primary()` (`@Provides({ primary: true })`).

**At runtime**, the same code reports conflicting registrations:

- two plugins register the same token, or the same plugin is added twice;
- `registerValue()` targets a compiled provider: use `override()`;
- a second application uses a `HttpPlugin.configure()` instance while the first one still runs: call
  `configure()` once per application.

## ZNIGHT005: Invalid decorator usage {#znight005}

A decorator is used where it is not allowed, or with arguments the compiler cannot use. Common cases:

| Situation                                                                                            | Fix                                                                       |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Provider class not exported (or anonymous default export)                                            | `export class X`                                                          |
| A type name in `@Resolver('Book')` in code-first mode                                                | Remove it, or switch to schema-first (`graphql.configure({ schema })`)    |
| Static argument not evaluable: `@Controller(process.env.X)`                                          | Use a literal or `export const X = '...'`                                 |
| Inline value argument not evaluable: `@Body(z.object({...}))`                                        | Extract it: `export const Schema = z.object({...})`, then `@Body(Schema)` |
| `@Provides()` outside a `@Factory()` class                                                           | Move it to a `@Factory()` class                                           |
| `@Provides()` without an explicit return type                                                        | Annotate the return type: it is what the method provides                  |
| Private, `#private` or static handler / `@Provides` method                                           | Make it a public instance method                                          |
| `@Injectable()` on an abstract class                                                                 | Decorate the concrete subclasses                                          |
| `@Injectable()` on a class with unbound type parameters                                              | Subclass with concrete type arguments, or use `@Provides`                 |
| Class registered by several provider decorators                                                      | Keep one (`@Injectable()` **or** `@Controller()`...)                      |
| Provider exported as a type only (`export type { X }`)                                               | Export it as a value: `export { X }` or `export class X`                  |
| Parameter decorator imported from another package (`Headers` of `@znight/http` on a message handler) | Import it from the package of the handler (`@znight/messaging` here)      |
| `@Validate()` and `@Body()` on the same route                                                        | Use one of them                                                           |
| Composite decorator or `const` alias of a decorator (warning)                                        | See below                                                                 |

A **composite decorator** is a function of yours returning a Znight decorator:

```ts
export const Timed = () => Intercept(TimingInterceptor) // ⚠ ZNIGHT005 (warning)
```

The compiler reads decorators from the source and never runs your code, so it cannot see through
this function. Use `@Intercept(TimingInterceptor)` directly, or declare a shorthand in a package
manifest ([AOP](/guide/aop#shorthand-decorators-in-your-own-packages)).

A `const` alias is not followed either (`export const Service = Injectable`: classes decorated with
`@Service()` are **not** providers). Re-export the decorator under another name instead, which the
compiler follows:

```ts
export const Service = Injectable // ⚠ ZNIGHT005 (warning): @Service() is ignored

// instead: a re-export, followed by the compiler
export { Injectable as Service } from '@znight/core'
```

**At runtime**, the same code reports invalid inputs:

- a plugin without a `name`, or an invalid provider definition passed to `register()`;
- an interceptor without an `intercept()` method, or one that returns a promise for a synchronous method
  (in development);
- a negative or `NaN` shutdown budget: use `Infinity` for no limit;
- invalid options of the observability interceptors and metrics;
- a route injecting `@Res()` with `bunAdapter()`: `Bun.serve()` has no response object. Return a `Response` or an
  `HttpResponse`.

## ZNIGHT006: Missing required configuration value {#znight006}

A `@Config()` class has required properties with no value in any configured source. The
`ConfigPlugin` validates every config class when it registers and reports all problems at once.

```ts
@Config('mail')
export class MailConfig {
  @Secret('MAIL_API_KEY')
  apiKey!: string // required: no default, not optional
}
```

```txt
ZNIGHT006: Missing required configuration values:
  - MailConfig.apiKey (env MAIL_API_KEY)
```

**How to fix**

- Provide the value (environment, `.env` file, config file or secret store, depending on your
  loaders).
- Or give it a default (`@Default(...)` or an initializer), or make it optional (`apiKey?: string`).

## ZNIGHT007: Invalid route {#znight007}

A route cannot be served as declared.

```ts
@Controller('/users')
export class UserController {
  @Get('/:id(\\d+)') // ✗ regular expressions are not part of the path grammar
  get(@Param('id') id: number) {}

  @Get('/:id') // ✗ duplicate GET /users/:id
  other(@Param('id') id: string) {}

  @Get('/:id/posts/:postId') // ✗ :postId has no @Param()
  posts(@Param('id') id: number) {}

  @Get('/by-date/:date')
  byDate(@Param('date') date: Date) {} // ✗ Date cannot be coerced from a path segment
}
```

**How to fix**

- Paths use static segments, `:name` parameters and a trailing `*` only. Validate formats with a
  schema instead: `@Param('id', IdSchema)`.
- Remove or rename duplicate method + path pairs.
- Declare a `@Param()` for every `:name` of the path.
- Type path and query parameters as `string`, `number`, `boolean`, literal unions or arrays of those,
  or use a schema to transform the value.

At build time, the `@znight/websocket` compiler extension reports invalid `@Gateway` paths and
gateways sharing a path shape with this code. At startup, `HttpPlugin` rejects malformed
`extensions.http` metadata and invalid or colliding plugin routes, gateway upgrade routes included,
with the same code.

## ZNIGHT008: Ambiguous injection {#znight008}

Several providers implement or extend the requested type, none is an exact match, and none is
`@Primary()`.

```ts
@Injectable()
export class StripeGateway implements PaymentGateway {}

@Injectable()
export class PaypalGateway implements PaymentGateway {}

@Injectable()
export class CheckoutService {
  constructor(private readonly payments: PaymentGateway) {} // ✗ Stripe or PayPal?
}
```

**How to fix**

- Mark the default implementation `@Primary()`.
- Or qualify: `@Named('paypal')` on the class, `@Inject('paypal')` on the parameter.
- Or inject the concrete class, or all of them with `PaymentGateway[]`.

**At runtime**, `container.get()` reports the same code when several providers match:

- `container.get('UserService')`: several providers share this display name. Use the class or the full
  token.
- `container.get(PaymentGateway)`, for an abstract class without alias: several providers of its class
  hierarchy share its name ([how it is looked up](/packages/core#container)).

## ZNIGHT009: Invalid lifecycle hook {#znight009}

A lifecycle method (`onStart`, `onReady`, `onStop`) cannot be called by the container.

```ts
@Injectable()
export class Scheduler {
  onStart(config: SchedulerConfig) {} // ✗ hooks receive no arguments
  static onStop() {} // ✗ must be an instance method
}

@Injectable({ scope: 'request' })
export class RequestCache {
  onStart() {} // ⚠ warning: never called on request-scoped or transient providers
}
```

**How to fix**: inject what the hook needs through the constructor, make hooks instance methods
without required parameters, and only rely on hooks in singletons (use `[Symbol.asyncDispose]()` for
request-scoped cleanup).

## ZNIGHT010: Unresolvable injection type {#znight010}

The compiler cannot turn a parameter type into something it can bind.

```ts
@Injectable()
export class Notifier {
  constructor(
    private readonly send: (to: string) => Promise<void>, // ✗ function type: opaque
    private readonly options: { retries: number }, // ✗ object literal type: opaque
    private readonly region: string, // ✗ primitive without a qualifier
    private readonly client, // ✗ no type annotation
  ) {}
}
```

Other causes: an import that does not resolve, or a class inheriting its constructor from something
that cannot be analysed (`class X extends Mixin(Base)`). An import whose casing differs from the file
on disk is reported as a warning.

**How to fix**

- Give every parameter a named type: a class, an interface or a type alias of one.
- Qualify primitives: `@Inject('region') region: string`, provided by
  `@Provides({ name: 'region' })`, or use a `@Config()` class.
- Declare an explicit constructor in classes extending mixins.
- Fix the import path or its casing.

## ZNIGHT011: Invalid message consumer {#znight011}

A `@Consumer()` cannot be subscribed as declared.

```ts
@Consumer('orders')
export class OrderConsumer {} // ✗ no @OnMessage() handler

@Consumer('payments')
export class PaymentConsumer {
  @OnMessage('payment.done') a() {}
  @OnMessage('payment.done') b() {} // ✗ two handlers for the same type

  @OnMessage('payment.failed')
  @Retry({ attempts: 0 }) // ✗ invalid retry options
  c() {}
}
```

**How to fix**: give each consumer at least one handler, make handler types unique (one default
handler without type at most), and use positive `attempts`, `delay` and `maxDelay` values.

**At startup**, `MessagingPlugin` reports with the same code what only the runtime knows, and
`Application.create()` (or `app.start()` for the subscriptions) fails:

- invalid plugin options: a `driver` that is not a messaging driver, a `defaults.concurrency` that
  is not a positive integer, a `defaults.deadLetter` that is neither a function nor `false`...;
- a `@Retry` policy the driver cannot honour (a delay longer than its native delayed redelivery,
  such as Kafka's `maxRetryDelayMs`);
- a topology the driver cannot use when it subscribes: a queue that does not exist (SQS, RabbitMQ
  with `assertTopology: false`), a queue RabbitMQ refuses to declare, a Kafka consumer group shared
  by two topics.

**At runtime**, the first delayed publication of a RabbitMQ connection rejects with ZNIGHT011 when
the shared delay levels (`znight.delays.*`) cannot be declared, e.g. because they exist with other
arguments (another `queueType`): set `rabbitmq({ delayLevelPrefix })`.

## ZNIGHT012: Invalid config property {#znight012}

A configuration property cannot be loaded.

```ts
@Config('cache')
export class CacheConfig {
  @Env('CACHE_EXPIRES_AT')
  expiresAt!: Date // ✗ unsupported type
}

@Injectable()
export class Mailer {
  @Env('SMTP_HOST') // ✗ @Env outside a @Config class
  host!: string
}
```

**How to fix**: use a supported type (`string`, `number`, `boolean`, `string[]`, `number[]`, `URL`,
literal unions, JSON) and parse richer values in your code, and keep `@Env` / `@Secret` / `@Key` /
`@Default` inside `@Config()` classes.

**At startup**, the same code reports invalid runtime inputs of `@znight/config`: invalid
`ConfigPlugin.configure()` options, invalid loader options (`vault({ kvVersion: 3 })`...) and config
metadata that is not what the compiler generates (hand-written or corrupted). Missing or invalid
**values** are [`ZNIGHT006`](#znight006).

## ZNIGHT013: Request-scoped provider outside of a request scope {#znight013}

A request-scoped provider (or request-scoped value such as `HttpContext`) was resolved where no
request scope is active.

```ts
const app = await createApplication({ plugins })
app.get(CurrentUser) // ✗ no request is being handled
```

```txt
ZNIGHT013: CurrentUser (src/auth/current-user.ts#CurrentUser) is request-scoped and was resolved outside of a request scope
  hint: Resolve it inside container.runInScope()
  hint: In singletons, inject it as Lazy<T> and call get() during the request
```

Variants: the scope was already closed (work started by a request kept running after the response),
or a request-scoped external was never seeded in the scope.

**How to fix**

- Resolve it inside `container.runInScope(fn, values)`, or while handling a request/message.
- In singletons, inject `Lazy<T>` and call `get()` during the request.
- Await everything a request starts inside the scope; pass plain values to background work.

## ZNIGHT014: Async factory on a non-singleton provider {#znight014}

Async factories are awaited once during startup, so they are only allowed for singletons.

```ts
@Factory()
export class TxFactory {
  @Provides({ scope: 'request' })
  async begin(pool: Pool): Promise<Transaction> {
    // ✗ async + request scope
    return pool.begin()
  }
}
```

**How to fix**: make it a singleton, or provide a synchronous object with async methods (a
`TransactionManager` whose `run(fn)` opens the transaction) and await inside the consumer.

## ZNIGHT015: Provider instantiation failed {#znight015}

A constructor or factory threw (or rejected). The error is an `InstantiationError` carrying the
failing `token`, the dependency `path`, the `source` location when known, and the original error as
`cause`.

```txt
ZNIGHT015: Failed to instantiate DatabaseFactory.createPool: connect ECONNREFUSED 127.0.0.1:5432
  token: src/db/db.factory.ts#DatabaseFactory.createPool
  at: src/db/db.factory.ts:8:3
  dependency path: UserController -> UserService -> PgUserRepository -> DatabaseFactory.createPool
```

Instances created before the failure are disposed in reverse order; cleanup failures are attached
(`getSuppressedErrors(error)`). The same code is used when resolving from a container that is not
initialised, failed to initialise or was disposed.

**How to fix**: read `error.cause` (the real failure: network, configuration, a bug in the
constructor). Keep constructors cheap; move I/O to async factories or `onStart()`.

On Cloudflare Workers, `Disallowed operation called within global scope` means that a singleton opened a connection,
set a timer or read a random value while the Worker was loading. Make this provider
[request-scoped](/guide/cloudflare-workers#database).

## ZNIGHT016: Container sealed {#znight016}

A registration (`register`, `registerValue`, `provide`, `override`, `registerExternal`) happened after
`container.init()`: the graph is validated and frozen at that point.

```ts
const app = await createApplication()
app.container.registerValue(ClockToken, fakeClock) // ✗ too late
```

**How to fix**: pass values to `Application.create({ providers, overrides })`, or register them in a
plugin's `register()` hook.

## ZNIGHT017: Unvalidated input {#znight017}

An input has a structured type but no schema. Its type is only a promise: nothing checks what clients actually
send. The rule covers `@Body()`, `@Query()` for the whole query, `@Message()` and the WebSocket `@Payload()`.
`@Cookie()` for every cookie needs a schema too, unless its type is `Record<string, string>`.

```ts
@Post('/')
create(@Body() input: CreateUserDto) {} // ⚠ ZNIGHT017
```

**How to fix**: pass a schema and derive the type from it:

```ts
export const CreateUserSchema = z.object({ email: z.email(), name: z.string() })

@Post('/')
create(@Body(CreateUserSchema) input: z.infer<typeof CreateUserSchema>) {}
```

It is a warning by default; enable the compiler's `strictValidation` option to make it an error.

## ZNIGHT018: Version mismatch {#znight018}

Incompatible versions were combined:

- the metadata format version is not supported by `@znight/core` (metadata generated by another
  compiler version);
- `@znight/*` packages with different minor versions (they are released in lockstep);
- a compiler extension or a package manifest with an unsupported `apiVersion`, or two extensions with
  the same name.

The same code reports broken contracts between packages, which usually come from a version skew
too:

- a malformed `package.json#znight` manifest entry, or a malformed entry of a compiled provider
  library (`dist/znight.providers.json` of another version): the entry is skipped and the compile
  goes on;
- a compiler extension that fails to load, throws or produces invalid code (the message names it);
- an extra file emitted by an extension (`ctx.emitFile()`) at a refused path: outside the project
  root, the generated module, `dist/znight.providers.json`, `node_modules`, a source file, or a path
  emitted twice;
- a third-party compiler extension that is not listed in `trustedExtensions` (a warning: the
  extension is not loaded).

```txt
ZNIGHT018: Unsupported metadata version 2 (generated by @znight/compiler 0.2.0): @znight/core expects version 1
  hint: Regenerate the metadata (znight generate) with a @znight/compiler version matching @znight/core
```

**How to fix**: align every `@znight/*` package on the same version, reinstall, rebuild provider
libraries with the same compiler, and regenerate the container.

## ZNIGHT019: Unused provider {#znight019}

With `reportUnused: true`, the compiler warns about providers that are not reachable from any
**root**. Roots are:

- providers registered by compiler extensions: controllers (with their guards and interceptors),
  consumers, config classes...;
- providers with an `onStart`, `onReady` or `onStop` hook;
- providers referenced as a **value** in your code, outside of types, imports, decorators and
  `extends` (`app.get(UserService)`, an `overrides` entry...); referencing an abstract class or an
  interface counts for the provider it is aliased to.

Everything a root depends on (constructor parameters, `@Provides` parameters, multi, lazy,
interceptors, guards...) is used.

```ts
@Injectable()
export class LegacyExporter {} // ⚠ ZNIGHT019 when nothing injects it
```

String lookups (`container.get('LegacyExporter')`) are not seen by the compiler: reference the class
instead, or keep `reportUnused` off.

**How to fix**: delete dead code, or keep it on purpose. Providers that do work on their own through
lifecycle hooks may legitimately have no dependents. `prune: true` drops unreachable providers from
the generated module instead of warning.

## ZNIGHT020: Generated module imported by a provider module {#znight020}

A provider module imports the generated container, directly or through another module (often
`main.ts`). The generated module imports every provider module, so this creates an ESM cycle: some
classes are still uninitialised when they are used (`Cannot access 'UserService' before
initialization`).

```ts
// src/users/user.service.ts
import { metadata } from '../.znight/container.generated.js' // ✗
```

**How to fix**: import the generated module only from entry points (`main.ts`, tests, scripts). A
provider that needs the container injects `Container` from `@znight/core`. `metadata` and
`createApplication` are short names: when the import is unexpected, check that your editor did not
add it as an auto-import in place of the binding you meant.

The check works on a fresh checkout, before the generated file exists. It recognises relative imports, and
imports through the alias of a directory (`@/.znight/container.generated.js`). An alias pointing at the generated
file itself is recognised only once the file exists.

## ZNIGHT021: Lifecycle hook or shutdown step failed or timed out {#znight021}

A provider hook (`onStart`, `onReady`, `onStop`), a plugin hook or a disposal threw or exceeded its
timeout.

- During **start**, the first failure stops what was started, disposes everything and is rethrown
  (`app.state === 'failed'`).
- During **stop**, every step is still attempted; failures are collected into a
  `ZnightAggregateError` whose `errors` lists each failed step.

```txt
ZNIGHT021: The application stopped with 2 error(s)
  1. ZNIGHT021: Plugin "messaging" onStop() timed out after 5000ms
  2. ZNIGHT021: Disposing DatabaseFactory.createPool failed: Connection terminated
```

**How to fix**: inspect `error.errors` (and each `cause`). For timeouts, make hooks finish faster or
raise `shutdown.hookTimeoutMs` / `shutdown.timeoutMs`, keeping them below your platform's grace period
([Deployment](/guide/deployment#graceful-shutdown-in-orchestrators)); `Infinity` disables a budget.

The same code reports lifecycle misuse:

- an HTTP adapter instance bootstrapped by a second application: create one per application, e.g.
  `HttpPlugin.configure(() => ({ adapter: fastifyAdapter() }))`;
- **at runtime**, an operation on something already stopped (`MessageBroker.publish()` once the
  messaging plugin is disposed, `inject()` on a stopped `HttpPlugin`) and a failing disposal of a
  request-scoped instance.

## ZNIGHT022: Syntax error in a source file {#znight022}

A file matched by `include` (or a provider library file) could not be parsed. The compiler reports
it before any other diagnostic and skips the file, so its providers are missing from the graph —
which usually causes ZNIGHT001 errors elsewhere. Fix the syntax error first.

```txt
✗ ZNIGHT022: Unexpected token, expected ";"
  --> src/users/user.service.ts:14:12
```

**How to fix**: correct the syntax error (your editor or `tsc --noEmit` shows the same location),
or exclude the file with the compiler `exclude` option if it is not application code.

## ZNIGHT023: Missing route decision {#znight023}

A route decorator group declared `required` must have a decision on every route, and a guard must
enforce it. Decorators of one group are alternatives: one decision per route, the route's decision
replacing the controller's.

```ts
export const Public = createRouteDecorator('public', { group: 'access', required: true })
export const Roles = createRouteDecorator<readonly Role[]>('roles', { group: 'access', required: true })

@Controller('/books')
export class BookController {
  @Get() @Public() list() {}
  @Delete('/:id') remove() {} // ✗ ZNIGHT023: no "access" decision
}
```

```txt
✗ ZNIGHT023: Route DELETE /books/:id (BookController.remove) has no "access" decision
  --> src/books/book.controller.ts:8:3
   |
  ::: src/auth/access.ts:1:14
   = hint: Add @Public() or @Roles(...) to the route or to BookController
```

The related locations point to the definition of the group (`The "access" group is required`) and
to the controller.

**At startup**, `HttpPlugin` checks the routes again, those of other plugins included:

- every route needs a decision of every required group;
- a guard of its chain must enforce each decision, by listing its decorator in its static `enforces`.

This catches a forgotten `guards: [AuthGuard]` in an entrypoint or a test. A group that is not required,
such as `@RateLimit()`, is checked as soon as a guard class of the application enforces it, even if that
guard is registered nowhere. All routes are reported in one error:

```txt
ZNIGHT023: HttpPlugin: No guard enforces the required "access" group on 9 routes: GET /books (BookController.list), POST /books (BookController.create), ...
  hint: Register a guard declaring `static enforces` with the decorators of the "access" group (public, roles), e.g. HttpPlugin.configure({ guards: [AuthGuard] })
  hint: Guards of the application enforcing the "access" group: AuthGuard
  hint: Tests that deliberately run without guards can set enforcement: 'warn'
```

**How to fix**

- Add a decision of the group to the route, or to its controller for every route at once.
- Register a guard that enforces the group, usually a global one
  (`HttpPlugin.configure({ guards: [AuthGuard] })`), and declare what it enforces:
  `static readonly enforces = [Public, Roles]`.
- A test that runs without guards on purpose turns the boot check into a warning:
  `HttpPlugin.configure({ enforcement: 'warn' })`.

Two decisions of one group on the same target, or decorators of a group disagreeing on `required`,
are [`ZNIGHT005`](#znight005).

WebSocket gateways need a decision too, on the gateway class: it is the access decision of the
handshake, an HTTP request, enforced by the HTTP guards. Decisions on message handlers are enforced by
message guards (`@UseMessageGuard`) and do not count for this check. Checked at build time like
routes.

## ZNIGHT030: Invalid OpenAPI definition {#znight030}

The catch-all code of `@znight/openapi`: a documentation decorator or option the compiler or the
plugin cannot use. Common cases:

| Situation                                                                                                               | Fix                                            |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `@ApiResponse`, `@ApiQuery`... on a class that is not a `@Controller()`, or on a method that is not a route handler     | Move it to a route handler (or its controller) |
| A second `@OpenApiDocument()` class                                                                                     | Keep one per application                       |
| Invalid `@OpenApiDocument()` options (unknown key, wrong type, a value that is not static)                              | Use the documented options with literal values |
| An invalid static value: status code, media type, tag, header name, operation id, `x-` key, a `$znight` key in a schema | Use a valid value                              |
| A malformed `securityScheme()` definition                                                                               | Follow the OpenAPI Security Scheme Object      |

```ts
@OpenApiDocument({ info: { title: 'Bookshelf' } })
export class BookshelfApi {}

@OpenApiDocument({ info: { title: 'Admin' } }) // ✗ ZNIGHT030: An application has one @OpenApiDocument: AdminApi and BookshelfApi both declare one
export class AdminApi {}

@Controller('/books')
export class BookController {
  @Get()
  @ApiOperation({ operationId: 'list books' }) // ✗ ZNIGHT030: Invalid operation id "list books": it must match /^[A-Za-z_][\w.-]*$/
  list() {}
}
```

**At startup**, `OpenApiPlugin` reports the same code:

| Message or situation                                                          | Fix                                                       |
| ----------------------------------------------------------------------------- | --------------------------------------------------------- |
| `Invalid OpenApiPlugin option "ui": expected ...`                             | Correct the option                                        |
| `OpenApiPlugin serves its routes through HttpPlugin, which is not registered` | Add `HttpPlugin`                                          |
| `The metadata has no OpenAPI section (metadata.extensions.openapi)`           | Import `@znight/openapi` in a scanned file and regenerate |
| A prebuilt `document: { file }` that is not an OpenAPI 3.1 document           | Emit it again with `znight openapi`                       |
| `yaml` or `assets: 'local'` without the optional package they need            | Install the package                                       |

And these warnings, about `servers` and prebuilt documents:

- relative `servers` do not end with the HTTP prefix;
- the prebuilt document comes from another build of the application;
- the prebuilt document has no `servers`, and the application has an HTTP prefix. It is served correctly, but
  clients generated from the file would call the wrong paths. Emit it with `znight openapi --prefix /api`, or
  `znight build --openapi --openapi-prefix /api`.

## ZNIGHT031: Undocumented response {#znight031}

The success response of an operation comes from the annotated return type of its handler. The
compiler cannot document it when the return type is missing, `any`, `unknown`, an `HttpResponse`
without type argument or a Web `Response`, or when the handler writes the reply itself (`@Res()`).

```ts
@Post()
async create(@Body(CreateBook) input: CreateBook): Promise<HttpResponse> {} // ⚠ ZNIGHT031
```

```txt
⚠ ZNIGHT031: The 201 response of POST /books (BookController.create) cannot be documented: HttpResponse has no body type
  --> src/books/book.controller.ts:96:54
   = hint: Give the body type: Promise<HttpResponse<BookResponse>>
   = hint: Or declare it: @ApiResponse<BookResponse>(201)
```

**How to fix**: annotate the body type (`Promise<HttpResponse<BookResponse>>`), or declare the
response with `@ApiResponse<BookResponse>(201)` (the only way for a Web `Response`). It is a warning
by default; `@OpenApiDocument({ strict: true })` makes it an error.

## ZNIGHT032: Unrepresentable type {#znight032}

A documented type has no JSON Schema, or the JSON the route sends is not what the type says.

| Type                                                                                                     | Severity                                                 |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `bigint` in a JSON response                                                                              | error: `JSON.stringify` throws, so the route answers 500 |
| `bigint` in a JSON request body or parameter                                                             | warning: JSON has no bigint                              |
| `Map`, `Set`, `WeakMap`, `RegExp`, `Error`, typed arrays inside JSON                                     | warning: serialised as `{}` or with numeric keys         |
| Mapped and conditional types other than `Partial`, `Required`, `Readonly`, `Pick`, `Omit`, `NonNullable` | warning                                                  |
| A class with a `toJSON()` method whose return type is not annotated                                      | warning                                                  |
| Functions, symbols, unbound type parameters, opaque types                                                | warning, documented as `{}`                              |
| A JSDoc tag with an invalid value (`@minimum ten`)                                                       | warning, at the tag                                      |

```ts
export interface ShelfStats {
  readonly total: bigint // ✗ ZNIGHT032
}
```

```txt
✗ ZNIGHT032: ShelfStats.total is a bigint: JSON.stringify throws on bigint, so GET /books/stats (BookController.stats) would answer 500
  --> src/books/book.ts:58:19
   |
  ::: src/books/book.controller.ts:140:12
   = hint: Return a number or a string (String(total)), or give the type a toJSON() method
```

Other types are warnings, documented as any value:
`index (Map<string, number>) is not serialised as declared by JSON.stringify: it is documented as any value (GET /books/index (BookController.index))`.

**How to fix**: send JSON-friendly types (numbers, strings, plain objects and arrays), give classes
a `toJSON(): X` method with an annotated return type, or document the response with a schema
(`@ApiResponse(200, { schema })`). With `strict: true`, the warnings are errors.

## ZNIGHT033: Duplicate operation id {#znight033}

Two operations have the same `operationId`. Ids name the functions of generated clients, so they
must be unique. By default an id is `<controller>.<handler>` (`book.list`): two controllers with
the same name in different folders collide.

```txt
✗ ZNIGHT033: Duplicate operation id "book.list": GET /admin/books (BookController.list) and GET /books (BookController.list)
  --> src/catalog/book.controller.ts:22:3
   |
  ::: src/admin/book.controller.ts:14:3
   = hint: Rename one controller, or set an id: @ApiOperation({ operationId: '...' })
```

**How to fix**: rename one controller or handler, set an explicit id with
`@ApiOperation({ operationId })`, or pick another naming strategy
(`@OpenApiDocument({ operationIds })`).

## ZNIGHT034: Schema name conflict {#znight034}

Two different schemas would get the same name in `components.schemas`.

**At build time**, two declarations have the same name, such as two `Book` interfaces in different modules, or a
declaration is named like an exported schema. One exception:
`export interface User extends z.infer<typeof User> {}` is documented by the schema `User`.

**When the document is assembled**, a name taken from a converted schema clashes with another component: a
definition with an id (`.meta({ id: 'Address' })`), or the `XInput` variant of a schema.

```ts
// src/catalog/book.ts
export interface Book {
  readonly id: number
  readonly title: string
}

// src/admin/book.ts
export interface Book {
  readonly id: number
  readonly archived: boolean // ✗ ZNIGHT034 when both are documented
}
```

```txt
✗ ZNIGHT034: Two declarations are named "Book" in the OpenAPI document: src/admin/book.ts#Book and src/catalog/book.ts#Book
  --> src/admin/book.ts:2:18
   = hint: Rename one of them: component names come from declaration names
```

When the document is assembled, the message reads `Two different schemas are named "Book" in the
OpenAPI document (...)`.

**How to fix**: rename one of the declarations (`AdminBook`). For converted schemas, rename the
schema export or the definition it names in its `$defs`. `HttpErrorBody` and `ValidationErrorBody`
are reserved while standard error responses are on.

## ZNIGHT035: Inconsistent operation {#znight035}

The documentation contradicts what the route does.

| Situation                                                                                     | Severity |
| --------------------------------------------------------------------------------------------- | -------- |
| A response body declared on 204 or 304 (`@ApiResponse<T>(204)`)                               | error    |
| A handler returning a body with `@HttpCode(204)` or `@HttpCode(304)` (the body is never sent) | error    |
| A success status other than the route's (`@HttpCode`, else 201 for POST and 200 otherwise)    | error    |
| `@ApiQuery('x')` next to `@Query('x')`, `@ApiBody` next to `@Body(S)`                         | error    |
| `@ApiHeader('Accept')`, `'Content-Type'` or `'Authorization'`                                 | error    |
| A handler parameter reading one of these headers (`@Headers('authorization')`)                | warning  |
| `@ApiBody` on a GET or HEAD route                                                             | warning  |
| `@ApiExclude()` together with other `@Api*` decorators                                        | warning  |
| Routes of one path that name its parameters differently (`/:id`, `/:bookId`): one template    | warning  |
| A whole-object `@Query(S)` property that another parameter already documents (assembly)       | warning  |

```ts
@Delete('/:id')
@ApiResponse<BookResponse>(204) // ✗ ZNIGHT035: @ApiResponse(204) on DELETE /books/:id (BookController.remove) declares a body: 204 responses have none
remove(@Param('id') id: number): Promise<void> {}
```

**How to fix**: let the signature speak (parameters, `@Body(S)`, the return type) and keep the
`@Api*` decorators for what it cannot say. Document authentication with a security scheme
(`securityScheme()`, `@ApiSecurity`) instead of an `authorization` header.

## ZNIGHT036: Invalid security requirement {#znight036}

A security requirement or a security decision cannot be documented:

- a requirement that is not a `securityScheme()`;
- scopes on a scheme other than `oauth2` and `openIdConnect`, or scopes no flow of the scheme
  declares;
- one scheme name for two different definitions;
- a `decisions[].when` that is not a route decorator, or `scopes: 'value'` on a decorator whose
  value is not a static string array;
- a decision that no route uses (warning).

```ts
export const OAuth = securityScheme('oauth2', {
  type: 'oauth2',
  flows: { clientCredentials: { tokenUrl: 'https://id.example.com/token', scopes: { reader: 'Read books' } } },
})

@Post()
@ApiSecurity({ scheme: OAuth, scopes: ['admin'] }) // ✗ ZNIGHT036: The scope "admin" is not declared by the flows of "oauth2"
create() {}
```

**How to fix**: declare every scope in the flows of the scheme, give each scheme a unique name, and
point `decisions` at the route decorators your routes use.

## ZNIGHT037: Schema conversion failed {#znight037}

A schema of the application (`@Body(S)`, `@Query(S)`, `@ApiResponse(200, { schema })`...) could not be
converted to JSON Schema. The document is assembled at boot, when `znight openapi` writes the file, or in a
test. The message names the schema, its library, the direction (input or output) and its source location.

The causes:

- No converter answers: the library implements neither Standard JSON Schema nor a built-in
  fallback.
- A converter throws (a Zod `.transform()` has no JSON Schema), or returns something other than an
  object.
- A whole-object `@Query(S)`, `@Param(S)` or `@Cookie(S)` schema is not an object schema, so it
  cannot be split into parameters.

Every failure is listed in one error:

```txt
ZNIGHT037: Cannot convert 2 schemas to JSON Schema:
  - Transform (src/schemas.ts:1:14), zod schema, output: the converter "standard-json-schema" failed: Transforms cannot be represented in JSON Schema
  - Legacy (src/schemas.ts:9:14), mystery schema, output: no converter supports it (the library implements no Standard JSON Schema)
```

**How to fix**: use a schema library that implements Standard JSON Schema (Zod, for example) or has a
built-in fallback (Valibot, with the optional `@valibot/to-json-schema`), or pass a converter:
`OpenApiPlugin.configure({ converters: [myConverter] })`. With `unrepresentable: 'warn'`, a schema
that cannot be converted is documented as `{}` with a warning instead of failing.

## ZNIGHT040: Invalid schedule {#znight040}

The catch-all code of `@znight/schedule`: a job whose schedule or options cannot be used. The
compiler checks every literal it can read, and reports the field at fault.

| Situation                                                                                         | Example message                                                                           |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Cron syntax: field count, unknown token, value out of range, step 0, reversed range               | `Invalid cron expression for job 'digest.daily': hour 24 is out of range (0-23)`          |
| A cron expression that never fires                                                                | `Cron expression '0 0 30 2 *' of job 'billing.close' never fires: February has no day 30` |
| `@reboot` (hint: `Use runOnStart: true or @Timeout(0)`)                                           | `Invalid cron expression for job 'Jobs.run': @reboot is not supported`                    |
| A wildcard minute under a fixed hour (warning)                                                    | `Cron expression '* 9 * * *' of job 'Jobs.run' fires every minute from 09:00 to 09:59`    |
| An invalid duration: unit, negative, fractional ms, over 366 days, `@Interval(0)`                 | `@Interval of job 'Jobs.run': '5 min' is not a duration: use '5m' (ms, s, m, h, d)`       |
| A bare number below 100 for `@Interval` or `maxDuration` (warning)                                | `@Interval(5) runs every 5 ms: did you mean '5s'?`                                        |
| An unknown time zone                                                                              | `@Cron: Unknown time zone 'Europe/Pari' (did you mean 'Europe/Paris'?)`                   |
| An unknown option, a wrong option type, an invalid job name, `lock: true` with `overlap: 'allow'` | `@Cron: unknown option 'timezone' (did you mean 'timeZone'?)`                             |
| A job method with parameters other than `ctx: JobContext`                                         | `OutboxJobs.flush(batch: Batch) is called with (ctx: JobContext)`                         |
| Several triggers on one method without a `name` each                                              | `Jobs.remind() has 2 triggers: each one needs its own name`                               |
| A request-scoped host depending on an HTTP or messaging request value (warning)                   | `CatalogImport depends on HttpContext, which does not exist during a scheduled run`       |

```ts
export class DigestJobs {
  @Cron('0 25 * * *', { name: 'digest.daily' }) // ✗ ZNIGHT040: hour 25 is out of range (0-23)
  sendDaily() {}
}
```

```txt
✗ ZNIGHT040: Invalid cron expression for job 'digest.daily': hour 25 is out of range (0-23)
 --> src/digest/digest.jobs.ts:2:12
  |
2 |   @Cron('0 25 * * *', { name: 'digest.daily' })
  |            ^^
  = hint: Fields: [second] minute hour day-of-month month day-of-week
```

**At startup**, `SchedulePlugin` reports the same code for what only the runtime knows: invalid plugin options or
`jobs` overrides (`{ 'digest.daily': { cron: '...' } }`), and a time zone that the runtime's `Intl` does not know. **At runtime**, `parseCron`,
`parseDuration`, `registry.addCron` / `addInterval` / `addTimeout` and `reschedule` throw it for
invalid values (an `InvalidScheduleError` with `field`, `start` and `end`).

**How to fix**: follow the message and the hint. What is valid:

- **Cron expressions** have 5 fields, or 6 with seconds first.
- **Durations** are milliseconds, or a number with a unit: `'500ms'`, `'30s'`, `'5m'`, `'1h'`, `'1d'`.
- **Time zones** are IANA names (`'Europe/Paris'`), `'UTC'`, `'local'`, or an offset (`'+02:00'`).

## ZNIGHT041: Duplicate job {#znight041}

Two jobs share a name. Names identify jobs in the registry, in overrides, in locks and in
metrics, so they are unique across the application and its libraries. The default name is
`<Class>.<method>`; a method with several triggers needs a name for each.

```ts
export class ReportJobs {
  @Cron('0 8 * * *', { name: 'sync' })
  daily() {}

  @Interval('1h', { name: 'sync' }) // ✗ ZNIGHT041: Job name 'sync' is used twice
  hourly() {}
}
```

The hint reads `Job names must be unique (logs, metrics, lock keys): rename one of them`.

**How to fix**: give each job its own `name`. At runtime, `registry.addCron()` (and the other `add*`
methods) throw it for a name already taken: `remove()` the job first, or use `reschedule()`.

## ZNIGHT042: Unknown job {#znight042}

No job has this name: a key of the `jobs` overrides of `SchedulePlugin.configure()` (at startup,
with a did-you-mean hint), or the name given to `registry.trigger()` or `registry.remove()`.

```ts
SchedulePlugin.configure({ jobs: { 'digest.dialy': { enabled: false } } }) // ✗ ZNIGHT042
```

```txt
ZNIGHT042: SchedulePlugin option 'jobs': no job named 'digest.dialy' (did you mean 'digest.daily'?)
```

`registry.trigger()` and `registry.remove()` throw `No job named 'monitor.2'`, with the hint
`registry.jobs() lists the jobs of the application`.

**How to fix**: use the job's name: its `name` option, else `<Class>.<method>`.
`registry.jobs()` lists every job, dynamic ones included.

## ZNIGHT043: Missing lock store {#znight043}

A job requires a lock (`lock: true`: one runner per occurrence across instances), but
`SchedulePlugin` has no lock store. Running the job on every replica would break the guarantee it
asks for, so the application does not start.

```ts
@Cron('0 2 * * *', { name: 'invoices.send', lock: true }) // ✗ ZNIGHT043 without a lock store
send() {}
```

```txt
ZNIGHT043: Job 'invoices.send' requires a lock (lock: true) but SchedulePlugin has no lock store
  hint: Configure one: SchedulePlugin.configure({ lock: myLockStore }) (memoryLockStore() for a single process)
  hint: Or remove lock: true to run the job on every instance
```

It is reported at startup, and by `registry.addCron()` (and the other `add*` methods) for a dynamic
job declaring `lock: true`.

**How to fix**

- With several instances, configure a store they share:
  `SchedulePlugin.configure({ lock: { store: new PostgresLockStore(db) } })`. The guide has tested
  [Postgres](/guide/scheduling#postgres-lock-store) and [Redis](/guide/scheduling#redis-lock-store) recipes.
- With a single instance, and in tests, use `memoryLockStore()`.
- If every instance may run the job, remove `lock: true`.

## ZNIGHT044: Job aborted {#znight044}

The code of `JobAbortedError`, the `reason` of `ctx.signal` when a run is aborted. The framework
never throws it: a job sees it through its signal, and stops at its next checkpoint.

| `reason`    | When                                                                        |
| ----------- | --------------------------------------------------------------------------- |
| `timeout`   | The run exceeded its `maxDuration`                                          |
| `lock-lost` | The lease of a locked job could not be renewed: another instance may run it |
| `removed`   | The job was removed from the registry while it ran                          |
| `shutdown`  | The application stops: running runs are aborted at once, then drained       |

```ts
@Cron('*/10 * * * * *', { name: 'outbox.flush', maxDuration: '30s' })
async flush(ctx: JobContext): Promise<void> {
  for (const batch of await this.outbox.pendingBatches()) {
    ctx.signal.throwIfAborted() // Run <runId> of job 'outbox.flush' was aborted: it exceeded its maxDuration
    await this.broker.publishAll(batch)
  }
}
```

**How to fix**: nothing is wrong with the scheduler.

- Check `ctx.signal` between steps, and pass it to the APIs that accept one, so that an aborted run stops
  quickly.
- Raise `maxDuration` if your runs are legitimately slower.
- Keep the `ttl` of the lock well above the time a heartbeat may be delayed.

## ZNIGHT050: Invalid gateway {#znight050}

A WebSocket gateway of `@znight/websocket` is invalid: an unknown or invalid `@Gateway` option, an
event handled twice, a reserved (`$`) event name, several `@OnConnect` or `@OnDisconnect` methods, a
handler parameter without a decorator. At boot, the same code reports invalid `WebSocketPlugin`
options or a malformed `metadata.extensions.websocket`.

```txt
ZNIGHT050: ChatGateway handles "message.send" twice: ChatGateway.send and ChatGateway.post
```

**How to fix**: give each event a single handler, rename events starting with `$` and decorate every
required handler parameter.

## ZNIGHT051: WebSocket transport unavailable {#znight051}

Gateways exist, but the HTTP server cannot serve them:

- the application has no `HttpPlugin`, or its adapter does not support upgrades;
- the `ws` package is missing on Node.js;
- the transport does not match the server;
- upgrade routes were added after the server started listening.

```txt
ZNIGHT051: WebSocketPlugin needs HttpPlugin: gateways are served by the HTTP server
```

**How to fix**: add `HttpPlugin` (without controllers for a WebSocket-only service), install `ws` on
Node.js, and pick the transport that matches the server.

## ZNIGHT060: Invalid GraphQL type {#znight060}

`@znight/graphql` derives the schema from the TypeScript types reachable from the resolvers. A type
it cannot map to a GraphQL type is reported where it is written, with the path from the root field
that reaches it. `Out.value` below stands for the schema coordinate of the field or argument.

| Situation                                                                 | Message                                                                                  |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Bytes: `Uint8Array`, `Blob`, `File`                                       | `Cannot map binary data to a GraphQL type (Book.cover)`                                  |
| `URL` without a `scalar<URL>()`                                           | `Cannot map 'URL' to a GraphQL type (Out.value)`                                         |
| `Record` or an index signature (hint: `JSONValue`)                        | `Cannot map a record or an index signature to a GraphQL type (Out.value)`                |
| `Map`, `Promise` outside a return type, another non-data type             | `Cannot map 'Map<string, Int>' to a GraphQL type (Out.value)`                            |
| `any`, `unknown` (hint: `JSONValue`)                                      | `Cannot map 'unknown' or 'any' to a GraphQL type (Out.value)`                            |
| `never`, `null`, `symbol`                                                 | `Cannot map 'never' to a GraphQL type (Out.value)`                                       |
| A tuple                                                                   | `Cannot map a tuple to a GraphQL type (Out.value)`                                       |
| A union of scalars, or of scalars and objects                             | `Cannot map the union Int \| string to a GraphQL type (Out.value)`                       |
| An anonymous object type or intersection (hint: name it)                  | `Cannot map an anonymous object type to a GraphQL type (Out.value)`                      |
| An anonymous union (hint: name it; a union of string literals is an enum) | `Cannot map the anonymous union 'a' \| 'b' to a GraphQL type (Out.value)`                |
| A resolver without return type annotation (the compiler does not infer)   | `R.ping has no return type annotation (Query.ping)`                                      |
| A field returning `void` (hint: a payload type or a boolean)              | `R.touch returns void: GraphQL fields must return a value (Mutation.touch)`              |
| An async iterable outside a `@Subscription`                               | `R.ping returns an async iterable: only @Subscription fields stream values (Query.ping)` |
| An alias cycle with no object type in between (`type Nested = Nested[]`)  | `'Nested' is a recursive type alias with no object type in between (Out.value)`          |

```ts
export interface Book {
  readonly id: ID
  readonly title: string
  readonly cover: Uint8Array | null // ✗ ZNIGHT060, as soon as a resolver returns a Book
}
```

```txt
✗ ZNIGHT060: Cannot map binary data to a GraphQL type (Book.cover)
  --> src/catalog/book.ts:14:19
   |
14 |   readonly cover: Uint8Array | null
   |                   ^^^^^^^^^^^^^^^^^
   |
  ::: src/catalog/book.resolver.ts:13:3
   |
13 |   book(@Args('id') id: ID): Promise<Book | null> {
   |   ---- reached from Query.book → Book
   = hint: Expose a URL (coverUrl: string), hide the property with /** @gqlHidden */, or declare a scalar: export const Base64 = scalar<Uint8Array>('Base64', { ... })
```

**How to fix**: follow the hint.

- Hide what clients must not see with `/** @gqlHidden */`.
- Name anonymous types.
- Use `Int`, `Float`, `ID` or `JSONValue` of `@znight/graphql` where a plain type is not precise enough.
- Declare a `scalar<T>()` for a type with its own wire format.
- Annotate the return type of every resolver method.

## ZNIGHT061: GraphQL name conflict {#znight061}

GraphQL names are global and never converted. The compiler reports, with every location:

| Situation                                                                   | Message                                                                                                          |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Two declarations (two identities) with one GraphQL name                     | `Two types are named 'Review' in the GraphQL schema: src/shop/review.ts#Review and src/catalog/review.ts#Review` |
| Two root fields with one name, across resolver classes                      | `Two root fields are named Query.ping: B.check and A.check`                                                      |
| A user type named `Query`, `Mutation` or `Subscription`                     | `'Query' is the name of a root operation type (src/types.ts#Query)`                                              |
| A user type named like a specified scalar                                   | `'String' is the name of a specified GraphQL scalar (src/types.ts#Text)`                                         |
| An invalid type, field, argument or enum value name (`__*`, `true`, dashes) | `'kebab-case' is not a valid GraphQL field name (Holder.kebab-case)`                                             |
| A field resolver replacing a property with another type                     | `@ResolveField R.stars returns String!, but the property Book.rating is Float!`                                  |
| Two field resolvers adding one field                                        | `Two field resolvers add Book.author: R.author and S.author`                                                     |
| Two arguments with one name (`@Args()` and `@Args('x')` mixed)              | `Argument 'limit' of Query.books is declared twice`                                                              |

```ts
// src/catalog/review.ts
export interface Review {
  readonly rating: Int
}

// src/shop/review.ts
// ✗ ZNIGHT061 when both are reachable from the schema
export interface Review {
  readonly stars: Int
}
```

```txt
✗ ZNIGHT061: Two types are named 'Review' in the GraphQL schema: src/shop/review.ts#Review and src/catalog/review.ts#Review
  --> src/shop/review.ts:2:18
   = hint: Rename one of them, or name one with /** @gqlName OtherName */
```

Hand-written metadata with a name declared twice is reported at startup as
[ZNIGHT066](#znight066).

**How to fix**: rename one of the declarations or root fields (`@Query('otherName')`), or set a
type's GraphQL name with the `@gqlName` JSDoc tag.

## ZNIGHT062: Invalid resolver {#znight062}

A resolver class or method is structured in a way GraphQL cannot serve.

| Situation                                                                    | Message                                                                                                                     |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A `@ResolveField` without `@Parent()` parameter                              | `@ResolveField BookResolver.author has no @Parent() parameter`                                                              |
| Schema-first: a `@ResolveField` in a `@Resolver()` without type name         | `@ResolveField R.title needs the type it resolves a field of: name it in @Resolver (schema-first)`                          |
| Several `@Parent()` parameters, or `@Parent()` on a root field               | `R.twice has several @Parent() parameters`                                                                                  |
| A `@Subscription` that does not return an async iterable                     | `@Subscription BookResolver.bookAdded must return an async iterable, not Book`                                              |
| Resolvers, but no `@Query` in the application (GraphQL needs a query root)   | `The application has GraphQL resolvers but no @Query field: GraphQL requires a query root type`                             |
| A field decorator on a class without `@Resolver` (methods are not inherited) | `@Query Base.shared is declared on a class that is not a @Resolver`                                                         |
| A resolver in a compiled provider library (the schema needs the sources)     | `R is a @Resolver in a compiled provider library: the schema is derived from the sources`                                   |
| A field resolver whose parent type no root field reaches (warning)           | `@ResolveField R.extra adds a field to Orphan, which no root field reaches as an output type: it is not part of the schema` |

```ts
@Resolver()
export class BookResolver {
  @ResolveField() // ✗ ZNIGHT062: the parent object comes first
  author(@Loader() authors: Loader<AuthorsById>): Promise<Author> {
    // ...
  }
}
```

```txt
✗ ZNIGHT062: @ResolveField BookResolver.author has no @Parent() parameter
  --> src/catalog/book.resolver.ts:17:3
   |
17 |   @ResolveField()
   |   ^^^^^^^^^^^^^^^
   = hint: Declare the parent object first: author(@Parent() parent: ParentType, ...)
```

**How to fix**: follow the message. The rules are:

- a field resolver declares the object it extends with `@Parent()`;
- a subscription is an `async *` generator, or returns `pubsub.subscribe(...)`;
- every decorated method is declared on the `@Resolver()` class itself; it may call methods of a base class;
- a package exposing resolvers is published as a source library.

## ZNIGHT063: Invalid GraphQL input {#znight063}

Arguments and the fields of input types follow stricter rules than outputs.

| Situation                                                       | Message                                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A declaration used as an output type and as an input type       | `'Money' is used as an output type (Book.price) and as an input type (NewBookInput.price)`                 |
| A getter in an input type                                       | `Thing.label is a getter: input values are plain data`                                                     |
| A union in an input position                                    | `Input.value is the union AorB: unions cannot be input values`                                             |
| A `Set` or another iterable in an input position                | `In.value is a Set: input lists are arrays`                                                                |
| A cycle of non-null input fields (GraphQL forbids it)           | `The input types Node → Link → Node reference each other through non-null fields: no value can be written` |
| A default (`@default`, parameter default) not matching its type | `Invalid default value "many" for Query.list(limit:) (Int): expected a 32-bit integer`                     |
| A required argument or input field marked `@deprecated`         | `Query.find(id:) is required and cannot be deprecated`                                                     |

```ts
export interface Money {
  readonly amount: Int
  readonly currency: string
}

export interface Book {
  readonly price: Money // output
}

export interface NewBookInput {
  readonly price: Money // ✗ ZNIGHT063: Money is already an output type
}
```

```txt
✗ ZNIGHT063: 'Money' is used as an output type (Book.price) and as an input type (NewBookInput.price)
  --> src/shared/money.ts:3:18
   |
 3 | export interface Money {
   |                  ^^^^^
   |
  ::: src/catalog/book.ts:5:19
   |
 5 |   readonly price: Money
   |                   ----- used as output: Book.price
   |
  ::: src/catalog/book.ts:10:19
   |
10 |   readonly price: Money
   |                   ----- used as input: NewBookInput.price
   = hint: GraphQL needs two types: declare `export interface MoneyInput extends Money {}` and use it in NewBookInput
```

**How to fix**

- Declare a separate input type. `interface MoneyInput extends Money {}` keeps the fields in one place.
- Keep inputs to plain data: no getters, no unions, arrays for lists.
- Make one field of a cycle nullable.
- Write defaults of the argument's type, and deprecate only optional arguments.

## ZNIGHT064: Unresolvable abstract type {#znight064}

A union's members must be told apart at runtime to answer `__typename`. The compiler uses
`instanceof` when every member is an exported class, otherwise `__typename` or a property whose
literal type differs in every member (`kind`). When neither exists, the union is reported.

```ts
export interface Book {
  readonly title: string
}

export interface Author {
  readonly name: string
}

export type SearchResult = Book | Author // ✗ ZNIGHT064
```

```txt
✗ ZNIGHT064: The members of union SearchResult cannot be told apart at runtime: Author and Book have no common literal property
  --> src/catalog/book.ts:43:13
   |
43 | export type SearchResult = Book | Author
   |             ^^^^^^^^^^^^
   = hint: Add a literal property to each member (readonly kind: 'author' / readonly kind: 'book'), or make the members classes
```

When every member is a class but some are not exported, the message ends with `are classes that
are not all exported`: the generated module imports them for `instanceof`.

**How to fix**: add a discriminant property with a different literal type in each member
(`readonly kind: 'book'`), or make every member an exported class.

In [schema-first mode](/guide/graphql#schema-first), the members of a union or the
implementations of an interface come from the SDL, and the compiler checks the TypeScript types
the resolvers return for it: each one must be an exported class (told apart with `instanceof`) or
declare `__typename`. graphql-codegen declares it optional: that passes the check, but the returned
objects must carry it at runtime.

```txt
✗ ZNIGHT064: Book cannot be told apart among the members of Result at runtime: it declares no __typename and is not an exported class
 --> src/search.resolver.ts:7:13
  |
7 |   search(): (Book | Author)[] {
  |             ^^^^^^^^^^^^^^^^^
  |
 ::: src/book.ts:1:18
  |
1 | export interface Book {
  |                  ---- Book is declared here
  = hint: Return objects carrying __typename (declare __typename: 'Book' in the TypeScript type; graphql-codegen declares it), or return exported class instances
```

## ZNIGHT065: Invalid loader {#znight065}

A `@Loader()` parameter is typed `Loader<L>`, where `L` is a provider implementing
`BatchLoad<K, V>`. **At build time**, another parameter type, or an `L` that does not implement
`BatchLoad`, is reported (an `L` that is not a provider is [ZNIGHT001](#znight001)).

```ts
@ResolveField()
author(@Parent() book: Book, @Loader() authors: AuthorsById): Promise<Author> {
  // ✗ ZNIGHT065: the parameter is the loader of AuthorsById, typed Loader<AuthorsById>
  return authors.load(book.authorId)
}
```

```txt
✗ ZNIGHT065: @Loader() parameter 'authors' of BookResolver.author must be typed Loader<L>, with L a loader class
  --> src/catalog/book.resolver.ts:45:42
   = hint: authors: Loader<AuthorsById>, where AuthorsById is a provider implementing BatchLoad<K, V> (import type { Loader } from '@znight/graphql')
```

A class that is not a loader gives `NotALoader is not a loader: Loader<NotALoader> needs a provider
implementing BatchLoad<K, V> (R.d)`.

**At runtime**, a batch function that returns another number of values than it received keys fails
every key of that batch with this code (an `Error` returned for one key fails that key only), and
so do invalid `options` of a loader class (`maxBatchSize`, `cache`, `cacheKeyFn`):

```txt
ZNIGHT065: The loader src/catalog/authors-by-id.loader.ts#AuthorsById returned 2 values for 3 keys
  hint: load(keys) returns one value (or Error) per key, in the order of the keys: use orderByKeys()
```

**How to fix**: type the parameter `Loader<L>`, implement `BatchLoad<K, V>` on the loader class, and
return one value (or one `Error`) per key, in the order of the keys (`orderByKeys` does it).

## ZNIGHT066: Invalid GraphQL setup {#znight066}

The catch-all code of `@znight/graphql`, at startup: `GraphQLPlugin` cannot build or serve the
schema.

| Situation                                                           | Message                                                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| No `HttpPlugin` while the HTTP transport is on                      | `GraphQLPlugin serves its endpoint through HttpPlugin, which is not registered`                                                             |
| Invalid `GraphQLPlugin` options (unknown keys included)             | `GraphQLPlugin: invalid option limits.maxDepth: expected a positive integer (received 0)`                                                   |
| No `extensions.graphql` in the metadata                             | `GraphQLPlugin: the metadata has no GraphQL schema (metadata.extensions.graphql)`                                                           |
| Malformed or version-skewed metadata, a graphql-js schema error     | `GraphQLPlugin: invalid GraphQL schema (metadata.extensions.graphql), 1 problem:` and the list                                              |
| A graphql-js scalar whose name differs from `scalar<T>(name)`       | a problem of the list: `the scalar URL is implemented by the graphql-js scalar Url (names must match)`                                      |
| A guard of a field without `canResolve()`                           | `GraphQLPlugin: the guard (AuthGuard) has no canResolve() method`                                                                           |
| A `driver` that is not one (no `name` or `start()`, `builtin`)      | `GraphQLPlugin: invalid option driver: expected a GraphQL driver (...) with a start() method`                                               |
| `subscriptions.heartbeat` or `.maxDuration` with a `driver`         | `GraphQLPlugin: subscriptions.heartbeat configures the built-in SSE transport, not the yoga driver`                                         |
| A driver serving routes with `http: false`                          | `GraphQLPlugin: the yoga driver serves routes, which http: false turns off`                                                                 |
| A driver whose `start()` throws or rejects (original as `cause`)    | `GraphQLPlugin: the yoga driver failed to start`                                                                                            |
| `GraphQLEngine.execute()` given another schema than the engine's    | `GraphQLEngine: the operation targets another schema than the engine's (ExecutionArgs.schema)` (runtime)                                    |
| `yogaDriver()` given an option Znight owns                          | `yogaDriver(): the maskedErrors option of Yoga is not available with Znight`                                                                |
| A Yoga plugin executing an operation instead of the engine          | `GraphQLPlugin: a Yoga plugin executed the operation instead of the Znight engine (useGraphQlJit?)` (runtime, an error result, logged once) |
| `yogaContext(ctx)` for an operation the Yoga driver did not receive | `yogaContext(): the operation was not received by the Yoga driver` (runtime)                                                                |
| `apolloDriver()` given an option Znight owns                        | `apolloDriver(): the introspection option of Apollo Server is not available with Znight`                                                    |
| `apolloContext(ctx)` for an operation Apollo Server did not receive | `apolloContext(): the operation was not received by the Apollo driver` (runtime)                                                            |

Metadata problems are collected and reported together, one per line (version, roots, type names
and kinds, type references and positions, resolver bindings, union discriminators, scalars,
groups, then graphql-js schema validation):

```txt
ZNIGHT066: GraphQLPlugin: invalid GraphQL schema (metadata.extensions.graphql), 1 problem:
  - unsupported version 2: this @znight/graphql reads version 1 (rebuild the application with the same @znight/graphql version)
  hint: Regenerate the metadata with the @znight/graphql version the application runs (znight generate)
```

```txt
ZNIGHT066: GraphQLPlugin serves its endpoint through HttpPlugin, which is not registered
  hint: Add HttpPlugin.configure() to the plugins of the application
  hint: Or set http: false to use the schema and execute() only
```

**How to fix**: follow the message. Register `HttpPlugin` (or set `http: false`), fix the option it
names, regenerate the container module after upgrading `@znight/*` packages, and declare at least
one `@Resolver()` with a `@Query()` when the application registers `GraphQLPlugin`. With a
[driver](/guide/graphql#drivers), configure keep-alives with the driver's own options, read the
`cause` of a failed start, and give the GraphQL server `engine.schema`.

## ZNIGHT067: Invalid GraphQL SDL {#znight067}

In [schema-first mode](/guide/graphql#schema-first) (`graphql.configure({ schema })`,
[RFC 0007](../../rfcs/0007-graphql-schema-first.md)), the `.graphql` files cannot be read, parsed
or validated. Every problem is located in the `.graphql` file.

| Situation                                                                                                                             | Severity |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| No file matches the `schema` globs (relative to the project root)                                                                     | error    |
| A syntax error                                                                                                                        | error    |
| A type defined twice, a field, enum value or argument declared twice (extensions included)                                            | error    |
| An unknown type or directive (with a suggestion), an extension of a missing type                                                      | error    |
| A directive where it does not apply, applied twice, with an unknown or a missing argument; two types for one operation in `schema {}` | error    |
| An error of graphql-js schema validation (interfaces not implemented, union members...)                                               | error    |
| A scalar without `scalar<T>()` declaration of its name (other than `DateTime`, `BigInt`, `JSON`)                                      | error    |
| A `@oneOf` input object (not supported yet)                                                                                           | error    |
| A custom directive not listed in `ignoredDirectives` (left out of the served schema)                                                  | warning  |
| A description or another `@specifiedBy` on the built-in `DateTime`, `BigInt` or `JSON`                                                | warning  |

```graphql
type Query {
  books: [Bok!]! # ✗ ZNIGHT067
}
```

```txt
✗ ZNIGHT067: Unknown type Bok (Query.books)
 --> src/schema.graphql:2:11
  |
2 |   books: [Bok!]!
  |           ^^^
  = hint: Did you mean Book?
```

```txt
✗ ZNIGHT067: scalar EventId has no implementation: declare it with scalar<T>('EventId', ...)
 --> src/schema.graphql:9:8
  |
9 | scalar EventId
  |        ^^^^^^^
  = hint: export const EventIdScalar = scalar<EventId>('EventId', { serialize: value => value as EventId, parseValue: value => value as EventId }), with EventId the TypeScript type of its values (the one graphql-codegen maps it to)
```

**How to fix**: follow the message and fix the SDL. Declare every custom scalar with
`scalar<T>('Name', definition)` in TypeScript, `T` being the type graphql-codegen maps it to.

## ZNIGHT068: GraphQL schema mismatch {#znight068}

In [schema-first mode](/guide/graphql#schema-first), the resolvers do not match the SDL: the
coverage of the schema, or the types of their signatures.

| Situation                                                                                          | Located on                |
| -------------------------------------------------------------------------------------------------- | ------------------------- |
| A root field (`Query`, `Mutation`, `Subscription`) without resolver                                | the SDL field             |
| `@Query('x')` (or the method name) naming no field of the root type (with a suggestion)            | the decorator             |
| `@Resolver('X')` naming no type, an interface, a non-object type, a root type with field resolvers | the `@Resolver` argument  |
| `@ResolveField('x')` naming no field of the type, `@Args('x')` naming no argument                  | the decorator             |
| An object field without resolver that the TypeScript type returned for its parent lacks            | the SDL field             |
| A return, parent or argument type that does not conform to the SDL type                            | the TypeScript annotation |

```graphql
type Book {
  id: ID!
  title: String!
}

type Query {
  book(id: ID!): Book!
}
```

```ts
@Resolver()
export class BookResolver {
  @Query()
  book(@Args('id') id: string): Promise<Book | null> {
    // ✗ ZNIGHT068
    return Promise.resolve(id === '' ? null : { id, title: 'Dune' })
  }
}
```

```txt
✗ ZNIGHT068: BookResolver.book returns Book | null, which may be null, but Query.book is Book! (non-null)
 --> src/book.resolver.ts:7:33
  |
7 |   book(@Args('id') id: string): Promise<Book | null> {
  |                                 ^^^^^^^^^^^^^^^^^^^^
  |
 ::: src/schema.graphql:7:3
  |
7 |   book(id: ID!): Book!
  |   ---- Query.book is declared here
  = hint: Return a value in every case, or make Query.book nullable in the SDL (Book)
```

**What is checked**

- **Outputs** (return types, the properties of returned objects, `@Parent()` types) must be assignable to the
  SDL type.
- **Inputs** (`@Args` parameters, input objects) must accept every value graphql-js passes. A nullable argument
  may be omitted (`undefined`), and one with a default may be `null`.
- `any`, `unknown`, missing annotations and arguments validated by a Standard Schema are not checked.

**How to fix**: change the TypeScript type (graphql-codegen's types conform), or the SDL when the
TypeScript type is right. Add the missing resolver or property the message names.

## ZNIGHT070: Invalid event listener {#znight070}

An [`@OnEvent`](/packages/events) method cannot be wired at build time: nothing at runtime could
match its parameter to a published event, or its options are invalid. Events are matched by class
(`event.constructor` and its prototype chain), so the parameter type must name a class.

| Situation                                                                                                                                      | Severity |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| No parameter, several parameters, a rest parameter or a parameter decorator                                                                    | error    |
| A parameter typed with an interface, a type alias of an object type, a primitive, `object`, `unknown`, `any`, an inline type, or not annotated | error    |
| A class with type arguments (`EntityCreated<User>`: type arguments are erased)                                                                 | error    |
| An optional or nullable event (`event?: UserCreated`, `UserCreated \| undefined`)                                                              | error    |
| An event class the generated module cannot import (not exported)                                                                               | error    |
| Options that are not an object literal, unknown options, `order` not a finite integer, `detached` not a boolean                                | error    |
| A string argument (`@OnEvent('user.created')`, the `@nestjs/event-emitter` form)                                                               | error    |
| A detached listener whose host depends on `HttpContext`, `RequestId`, `InboundMessage` or `JobContext`                                         | error    |
| A union whose members overlap by inheritance (`A \| Base` with `A extends Base`): registered once                                              | warning  |
| `@OnEvent` on an abstract class that no concrete provider extends: it never runs                                                               | warning  |

```ts
export interface UserCreated {
  readonly userId: string
}

export class WelcomeMail {
  @OnEvent({ detached: true })
  send(event: UserCreated): Promise<void> {
    // ✗ ZNIGHT070
    return this.mail.welcome(event.userId)
  }
}
```

```txt
✗ ZNIGHT070: WelcomeMail.send() listens to UserCreated, which is an interface: nothing at runtime identifies it
 --> src/mail/welcome-mail.ts:4:15
  |
4 |   send(event: UserCreated): Promise<void> {
  |               ^^^^^^^^^^^
  = hint: Listen to a class: declare `export class UserCreated { constructor(readonly userId: string) {} }`
```

A detached listener runs after the publication, in a fresh scope, once the request may be over: the
request values of the publisher (`HttpContext`, `InboundMessage`, `JobContext`) do not exist there.

**How to fix**

- Declare the event as an exported class, and a family of events as subclasses of a base class.
- Give the method exactly one parameter, typed with that class.
- Pass what a detached listener needs in the event.

Coming from `@nestjs/event-emitter`? Replace the string name with the class, as the
[migration guide](/guide/migrating-from-nestjs#application-events) shows.

## ZNIGHT080: Invalid Cloudflare Workers setup {#znight080}

The application cannot run on [Cloudflare Workers](/guide/cloudflare-workers) as it is set up. The error is raised
while the Worker loads, so a deployment fails instead of losing requests or jobs.

| Situation                                                                              | Fix                                                                          |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `CloudflarePlugin.configure()` on Node.js or Bun, where `cloudflare:workers` is absent | In a test, give the bindings: `CloudflarePlugin.configure({ env: { ... } })` |
| `createWorker(app)` without `HttpPlugin` nor `SchedulePlugin`                          | Add the plugin of what the Worker serves                                     |
| An HTTP adapter without `fetch`: `node:http`, Fastify, Express                         | Use `honoAdapter()` of `@znight/http/hono`                                   |
| `@Interval()` or `@Timeout()` jobs: no timer runs between two requests                 | Make it a `@Cron()` job with a Cron Trigger, or disable it for the Worker    |

```txt
ZNIGHT080: createWorker(): 'cache.refresh' (every 1m) would never run: Cloudflare Workers has no timer between two requests
  hint: Make it a @Cron() job, run by a Cron Trigger of wrangler.jsonc (every minute at most)
  hint: Or disable it there: SchedulePlugin.configure({ jobs: { 'cache.refresh': { enabled: false } } })
```

## ZNIGHT090: Invalid cache {#znight090}

A cache of [`@znight/cache`](/packages/cache), or a method that uses it, is not valid.

| Situation                                                                                      | Severity |
| ---------------------------------------------------------------------------------------------- | -------- |
| Two caches with the same name: their entries would mix                                         | error    |
| `createCache()` whose name or `ttl` is missing, invalid or not static                          | error    |
| A `key` path that is not a parameter nor a property of it, or that may be empty                | error    |
| A path or a parameter whose type does not fit the key of the cache                             | error    |
| A parameter that cannot be a key, such as an `AbortSignal` or a class instance, without `key`  | error    |
| Values that a shared store cannot keep (class with methods, function, stream), without `codec` | error    |
| `@Cacheable` or `@CacheEvict` on a synchronous method or a generator                           | error    |
| `@Cacheable` on a class that lives in a request: its result would go to other requests         | error    |
| `@CacheEvict` of a cache that no method fills                                                  | warning  |
| At startup: an invalid option of `CachePlugin`, or settings for a cache that does not exist    | error    |
| At runtime: a key that contains a class instance, a function or a symbol                       | error    |

```ts
@Injectable()
export class UserService {
  @CacheEvict(UserById, { key: ['userId'] }) // ✗ ZNIGHT090
  async save(user: User): Promise<void> {
    await this.users.save(user)
  }
}
```

```txt
✗ ZNIGHT090: @CacheEvict on UserService.save(): 'userId' is not a parameter of the method (did you mean 'user.id'?)
 --> src/users/user.service.ts:8:33
  |
8 |   @CacheEvict(UserById, { key: ['userId'] })
  |                                 ^^^^^^^^
  = hint: Parameters: user
```

**How to fix**

- Name a parameter of the method, or a property of it: `key: ['user.id']`. A destructured parameter needs a name.
- Move a method of a request-scoped class to a singleton, and pass what it needs as parameters.
- For a value that depends on the environment, use the `caches` option of the plugin:
  `CachePlugin.configure({ caches: { 'users.by-id': { ttl: config.userTtl } } })`.

The [caching guide](/guide/caching) explains keys, evictions and scopes.
