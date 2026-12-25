---
description: Providers, constructor injection by class and interface, qualifiers, @Primary, multi, optional and lazy dependencies, factories with @Provides and externals.
---

# Dependency injection

Declare what a class needs in its constructor. The compiler reads the **type** of each parameter, finds
the provider that matches, and generates the code that creates everything in the right order.

This page covers the everyday cases first: injecting classes, interfaces and lists. Factories, runtime
values and the exact binding rules come after.

## No registration, no modules {#no-modules}

You never register a provider. There is one container for the whole application, and any provider can
inject any other. [Automatic wiring](./automatic-wiring) explains what replaces NestJS modules.

## Providers

A provider is a class the container instantiates. Declare it with `@Injectable()` and export it:

```ts
import { Injectable } from '@znight/core'

@Injectable()
export class PasswordHasher {
  hash(password: string): Promise<string> {
    // ...
  }
}
```

`@Injectable()` accepts static options:

| Option    | Default       | Description                                                                   |
| --------- | ------------- | ----------------------------------------------------------------------------- |
| `scope`   | `'singleton'` | `'singleton'`, `'request'` or `'transient'` (see [Scopes](./scopes))          |
| `name`    | —             | A qualifier, same as [`@Named()`](#qualifiers-named-and-inject)               |
| `primary` | `false`       | Preferred candidate, same as [`@Primary()`](#several-implementations-primary) |

Other decorators also declare providers:

| Decorator                                       | For                               |
| ----------------------------------------------- | --------------------------------- |
| [`@Controller()`](/guide/http)                  | HTTP routes                       |
| [`@Resolver()`](/guide/graphql)                 | GraphQL fields                    |
| [`@Gateway()`](/guide/websockets)               | WebSocket events                  |
| [`@Consumer()`](/guide/messaging)               | Broker messages                   |
| [`@Config()`](/guide/configuration)             | Typed configuration               |
| [`@Factory()`](#factories-factory-and-provides) | Objects that are not your classes |

::: info Arguments must be static
The compiler reads decorators, it does not run them. An option such as `scope` or `name` must be a
literal, a `const` (even imported) or a simple expression. `@Injectable({ scope: process.env.SCOPE })`
is rejected with [`ZNIGHT005`](/reference/error-codes#znight005).
:::

## Constructor injection

Each constructor parameter is a dependency. Parameter properties or plain parameters both work:

```ts
@Injectable()
export class SignupService {
  readonly #mailer: Mailer

  constructor(
    private readonly users: UserRepository, // parameter property
    private readonly hasher: PasswordHasher,
    mailer: Mailer, // plain parameter
  ) {
    this.#mailer = mailer
  }
}
```

Rules worth knowing:

- Every parameter **needs a type annotation** that names a class or an interface. A function type, an
  object literal type or `typeof x` is rejected ([`ZNIGHT010`](/reference/error-codes#znight010)).
- `import type` is fine: only the generated module imports values.
- A class without a constructor **inherits** the one of its parent class. Type arguments are followed,
  as in `class UserRepo extends Repository<User>`.
- `extends Mixin(Base)` cannot be analysed. Declare a constructor in the class.

## Tokens

Inside the container, a **token** identifies each provider: the file or package that declares it, then
its name.

| Provider                        | Token                                       |
| ------------------------------- | ------------------------------------------- |
| Class in your application       | `src/users/user.service.ts#UserService`     |
| Class exported by a package     | `@acme/auth#JwtService`                     |
| `@Provides` method              | `src/db/db.factory.ts#DbFactory.createPool` |
| Provided at runtime by a plugin | `@znight/observability#Logger`              |

Two classes named `UserService` in different files never collide. You rarely write a token yourself:
you use classes. Error messages show the part after `#`, the **display name**.

## Injecting interfaces and base classes

Use an interface or an abstract class as the type of a parameter. The compiler binds it to the provider
that `implements` or `extends` it, directly or through a parent:

```ts
export interface PaymentGateway {
  charge(cents: number, card: string): Promise<string>
}

@Injectable()
export class StripeGateway implements PaymentGateway {
  async charge(cents: number, card: string): Promise<string> {
    // ...
  }
}

@Injectable()
export class CheckoutService {
  constructor(private readonly payments: PaymentGateway) {} // → StripeGateway
}
```

Type arguments count: `Repository<User>` and `Repository<Order>` are two different types.

```ts
export abstract class Repository<T> {
  abstract findById(id: string): Promise<T | undefined>
}

@Injectable()
export class UserRepository extends Repository<User> {
  /* ... */
}

@Injectable()
export class AuditService {
  constructor(private readonly users: Repository<User>) {} // → UserRepository
}
```

::: tip Write the `implements` clause
A class that has the right methods but no `implements PaymentGateway` clause is not a candidate. When
the compiler finds such a class, the `ZNIGHT001` message says so.
:::

## Several implementations: `@Primary()`

When several providers match an interface, the injection is ambiguous
([`ZNIGHT008`](/reference/error-codes#znight008)). Mark the default one with `@Primary()`:

```ts
@Injectable()
@Primary()
export class StripeGateway implements PaymentGateway {}

@Injectable()
export class PaypalGateway implements PaymentGateway {}

@Injectable()
export class CheckoutService {
  constructor(private readonly payments: PaymentGateway) {} // → StripeGateway
}
```

You can still inject `PaypalGateway` by its class: an **exact** match wins over classes that only
implement the type.

## Qualifiers: `@Named()` and `@Inject()`

Name providers with `@Named()` (or the `name` option) and select one at the injection point with
`@Inject()`:

```ts
@Injectable()
@Named('stripe')
export class StripeGateway implements PaymentGateway {}

@Injectable()
@Named('paypal')
export class PaypalGateway implements PaymentGateway {}

@Injectable()
export class RefundService {
  constructor(@Inject('paypal') private readonly payments: PaymentGateway) {}
}
```

The declared type still counts: `@Inject('paypal') payments: PaymentGateway` only considers the
`PaymentGateway` providers named `paypal`.

## Primitives and values

A `string` or a `number` does not say _which_ value you want, so it always needs a qualifier. Provide
the value with a named `@Provides` method:

```ts
@Factory()
export class ApiFactory {
  @Provides({ name: 'apiBaseUrl' })
  apiBaseUrl(): string {
    return 'https://api.example.com/v2'
  }
}

@Injectable()
export class ApiClient {
  constructor(@Inject('apiBaseUrl') private readonly baseUrl: string) {}
}
```

For configuration, prefer a [`@Config()` class](/guide/configuration): it is injected by type and
validated at boot.

## Multi injection

A parameter typed as an array receives **every** matching provider:

```ts
export interface HealthIndicator {
  check(): Promise<{ name: string; healthy: boolean }>
}

@Injectable()
export class DatabaseHealth implements HealthIndicator {}

@Injectable()
export class CacheHealth implements HealthIndicator {}

@Injectable()
export class HealthService {
  constructor(private readonly indicators: HealthIndicator[]) {} // [CacheHealth, DatabaseHealth]

  async report() {
    return Promise.all(this.indicators.map(indicator => indicator.check()))
  }
}
```

- With no provider, you get an empty array: multi injection never fails.
- Providers are ordered by token, so by file path. Sort them yourself if the order matters.
- A qualifier filters the list: `@Inject('x') indicators: HealthIndicator[]`.

## Optional dependencies

Without a provider, an optional dependency receives `undefined` instead of failing the build. A
dependency is optional when it has a `?`, a default value, a type with `| undefined` or `| null`, or the
`@Optional()` decorator:

```ts
@Injectable()
export class ReportService {
  constructor(
    private readonly db: Database,
    @Optional() private readonly tracer: Tracer | undefined,
    private readonly cache?: Cache, // undefined when no Cache provider exists
  ) {}
}
```

## Lazy dependencies

`Lazy<T>` injects a handle instead of the instance. The dependency is resolved when you call `get()`:

```ts
import { Injectable, type Lazy } from '@znight/core'

@Injectable()
export class OrderService {
  constructor(private readonly payments: Lazy<PaymentService>) {}

  async place(order: Order) {
    await this.payments.get().charge(order) // resolved now, not at construction
  }
}
```

Use it for the two situations that the compiler otherwise rejects:

- **A cycle** ([`ZNIGHT002`](/reference/error-codes#znight002)). `A → B → A` is accepted when one side
  is lazy.
- **A singleton that needs a request value** ([`ZNIGHT003`](/reference/error-codes#znight003)).
  `Lazy<CurrentUser>` gives the instance of the request being handled ([Scopes](./scopes)).

Call `get()` in a method or in `onStart()`, never in a constructor or a factory.

## Factories: `@Factory()` and `@Provides()`

Some objects are not your classes, such as a database pool or an SDK client. Others need setup code.
Build them in the `@Provides()` methods of a `@Factory()` class:

```ts
import { Factory, Provides } from '@znight/core'
import { Pool } from 'pg'

@Factory()
export class DatabaseFactory {
  constructor(private readonly config: DatabaseConfig) {}

  @Provides({ dispose: 'end' })
  async createPool(): Promise<Pool> {
    const pool = new Pool({ connectionString: this.config.url })
    await pool.query('select 1') // fail fast at boot
    return pool
  }
}

@Injectable()
export class PgUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {} // the resolved Pool, not a promise
}
```

**What is provided.** The return type of the method, so always write it.

**Async setup.** With `Promise<T>`, the container awaits the method during startup and consumers receive
`T`. Independent async factories run concurrently: a database pool and a Redis client connect in
parallel. Only singletons can be async ([`ZNIGHT014`](/reference/error-codes#znight014)).

**Dependencies.** The parameters of the method are injected like those of a constructor.

**Cleanup.** `dispose` names the method to call on shutdown: `'end'`, `'close'`, `'quit'`... Without it,
the container calls `[Symbol.asyncDispose]()` or `[Symbol.dispose]()` when the object has one.

**Other options.** `@Provides()` also accepts `scope`, `name` and `primary`, like `@Injectable()`.

## Values supplied at runtime (externals)

Some values only exist at runtime: the `Logger` of `@znight/observability`, the `HttpContext` of a
request, the `MessageBroker`. A plugin supplies them. Inject them like anything else:

```ts
import { Logger } from '@znight/observability'

@Injectable()
export class UserService {
  constructor(private readonly logger: Logger) {} // supplied by ObservabilityPlugin
}
```

Znight calls these values **externals**. If you forget the plugin, the application fails to boot with a
[`ZNIGHT001`](/reference/error-codes#znight001) that names it.

You can also supply or replace a value yourself when you create the application:

```ts
const app = await createApplication({
  providers: [[Clock, systemClock]], // keys: classes or tokens
})
```

When your own plugin supplies a type, declare it to the compiler with the `externals` option:
`znight({ externals: ['src/clock.ts#Clock'] })` ([Plugins](./plugins)).

## Resolving from the container

You rarely need the container outside `main.ts`, plugins and tests. When you do:

```ts
const container = app.container

container.get(UserService) // by class
container.get(Repository) // abstract class → its only (or primary) implementation
container.get('PaymentGateway') // interface or class, by unique display name (or full token)
container.getOptional(Cache) // undefined when there is no provider
container.has(Cache)
container.tokenOf(UserService) // 'src/users/user.service.ts#UserService'
```

A provider can inject `Container`, `Application`, `Hooks` and `CoreLogger` (the application logger) from
`@znight/core`.

## How a dependency is bound

This section is the exact algorithm. You only need it when a binding surprises you.

![How a dependency is bound: collect the candidates (providers of T and of its subtypes, only those named q with a qualifier). T[]: all of them, ordered by token. No candidate: a runtime-provided type binds to the external, an optional dependency to undefined, otherwise ZNIGHT001. One or more: the unique exact candidate, else the unique @Primary(), else the single candidate is bound; otherwise ZNIGHT004 (duplicate) or ZNIGHT008 (ambiguous)](/diagrams/binding.svg)

For a parameter of type `T`:

1. **Collect the candidates**: the providers of exactly `T`, plus those that extend or implement it.
2. **Apply the qualifier**: `@Inject('q')` keeps only the candidates named `q`.
3. **For an array `T[]`**, inject every candidate, ordered by token.
4. **For a single value**, take the first rule that applies:
   - one exact candidate: it is bound;
   - one candidate marked `@Primary()`: it is bound;
   - one candidate in total: it is bound;
   - several providers of the same type: [`ZNIGHT004`](/reference/error-codes#znight004);
   - several implementations: [`ZNIGHT008`](/reference/error-codes#znight008).
5. **With no candidate**, a value supplied by a plugin is bound as an external, and an optional
   dependency receives `undefined`. Anything else is
   [`ZNIGHT001`](/reference/error-codes#znight001), with hints about near misses.

`Lazy<T>` follows the same rules as `T`. A primitive without a qualifier is
[`ZNIGHT010`](/reference/error-codes#znight010).

The [architecture specification](/contributing/architecture) has the full rules.
