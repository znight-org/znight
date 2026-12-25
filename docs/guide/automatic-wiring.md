---
description: Znight has no modules. Providers are discovered by scanning your sources, interfaces are bound through implements, and the whole graph is checked at build time. What replaces NestJS modules.
---

# Automatic wiring

Znight has **no modules**. Write a class, export it, and inject it by type anywhere. The compiler finds
it, wires it, and tells you at build time when it cannot.

## Side by side {#side-by-side}

The same feature in both frameworks: a repository behind an interface, a service and a controller.

::: code-group

```ts [NestJS]
// users/users.module.ts
@Module({
  imports: [DatabaseModule],
  controllers: [UserController],
  providers: [UserService, { provide: USER_REPOSITORY, useClass: PgUserRepository }],
  exports: [UserService],
})
export class UsersModule {}

// app.module.ts
@Module({ imports: [DatabaseModule, UsersModule, OrdersModule] })
export class AppModule {}

// users/user.service.ts
@Injectable()
export class UserService {
  constructor(@Inject(USER_REPOSITORY) private readonly users: UserRepository) {}
}

// main.ts
const app = await NestFactory.create(AppModule)
```

```ts [Znight]
// users/pg-user.repository.ts
import { Injectable } from '@znight/core'

@Injectable()
export class PgUserRepository implements UserRepository {
  // ...
}

// users/user.service.ts
@Injectable()
export class UserService {
  constructor(private readonly users: UserRepository) {} // → PgUserRepository
}

// users/user.controller.ts
import { Controller } from '@znight/http'

@Controller('/users')
export class UserController {
  constructor(private readonly users: UserService) {}
}

// main.ts: createApplication() is written by the compiler from the classes above
const app = await createApplication({ plugins: [HttpPlugin.configure({ port: 3000 })] })

// That is all: no users.module.ts, no app.module.ts, no token.
```

:::

An `OrderService` in another folder injects `UserService` directly. There is nothing to export from a
module, and nothing to import.

NestJS starts from the `AppModule` that you maintain. Znight starts from `createApplication()`, which
the compiler rewrites on every build, in `src/.znight/container.generated.ts`.

## What the compiler does for you {#what-the-compiler-does}

**1. Discover.** It scans `src/` and keeps every exported class with a provider decorator:
`@Injectable`, `@Controller`, `@Consumer`, `@Config`, `@Factory`, `@Resolver`, `@Gateway`. Some classes
need no decorator of their own: those with `@Cron` jobs or `@OnEvent` listeners, and the guards and
interceptors you reference with `@UseGuard()` or `@Intercept()`.
See [What the compiler scans](/guide/project-structure#what-the-compiler-scans).

**2. Bind.** The type of each constructor parameter selects a provider: the class itself, or the class
that `implements` or `extends` it. `@Primary()` and `@Named()` choose between several candidates, and
`T[]` takes them all.
See [How a dependency is bound](/guide/dependency-injection#how-a-dependency-is-bound).

**3. Order.** It computes the creation order once. At boot, the factories run in that order, and
independent async singletons start concurrently.
See [Lifecycle](/guide/lifecycle).

**4. Check.** Any problem fails the build with a location and a hint:

| Problem                                          | Error                                           |
| ------------------------------------------------ | ----------------------------------------------- |
| Nothing provides a dependency                    | [`ZNIGHT001`](/reference/error-codes#znight001) |
| Providers depend on each other in a cycle        | [`ZNIGHT002`](/reference/error-codes#znight002) |
| A singleton depends on a request-scoped provider | [`ZNIGHT003`](/reference/error-codes#znight003) |
| Two providers supply the same type               | [`ZNIGHT004`](/reference/error-codes#znight004) |
| Several classes implement the injected interface | [`ZNIGHT008`](/reference/error-codes#znight008) |

Routes, consumers and jobs are checked too: see the [error codes](/reference/error-codes).

**5. Generate.** It writes the graph and `createApplication()` as plain TypeScript that you can read and
step through.
See [The generated module](/guide/compiler#the-generated-module).

## Adding a feature is adding files {#adding-files}

Create `src/invoices/invoice.service.ts` with an exported `@Injectable()` class, and inject it in a
controller. `znight dev` rebuilds, binds it and restarts.

Remove a provider, and every class that still needs it fails the build at its constructor:

```txt
✗ ZNIGHT001: Missing provider for 'InvoiceService' required by InvoiceController
  --> src/invoices/invoice.controller.ts:8:31
```

The only thing you list by hand is the **plugins**, in `createApplication({ plugins })`. They add
runtime features such as an HTTP server, a broker connection or a scheduler.

## What modules gave you, and what replaces them {#what-replaces-modules}

| You used modules for               | In Znight                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| Encapsulation (`exports`)          | [What a file or a package exports](#flat-container)                                     |
| `forRoot()`, `forRootAsync()`      | [Plugin options](/guide/plugins#options-computed-from-the-container)                    |
| Integrations (`TypeOrmModule`...)  | A [`@Factory()`](/guide/data-access#factory) with `@Provides()` methods                 |
| One implementation per environment | [A factory that reads the configuration](#choosing-an-implementation)                   |
| `@Global()`                        | Nothing: every provider is visible everywhere                                           |
| `forwardRef()` between modules     | Nothing: there are no modules to form a cycle                                           |
| `forwardRef()` between providers   | [`Lazy<T>`](/guide/dependency-injection#lazy-dependencies)                              |
| `Test.createTestingModule()`       | [`TestBed` and `TestApp`](/guide/testing)                                               |
| Splitting a large application      | One entry per application, and [provider libraries](/guide/compiler#provider-libraries) |

To find dead code in a large application, turn on the `reportUnused` or `prune`
[compiler options](/guide/compiler#options).

### Choosing an implementation from the configuration {#choosing-an-implementation}

Use a factory method:

```ts
import { Config } from '@znight/config'
import { Factory, Provides } from '@znight/core'

@Config('mail')
export class MailConfig {
  smtpUrl?: string // MAIL_SMTP_URL
}

@Factory()
export class MailerFactory {
  @Provides()
  mailer(config: MailConfig): Mailer {
    return config.smtpUrl === undefined ? new ConsoleMailer() : new SmtpMailer(config.smtpUrl)
  }
}
```

The implementation is chosen at boot, and every class that injects `Mailer` receives it. The compiler
has already checked that `MailConfig` exists and that nothing else provides a `Mailer`.

## Is a flat container a big ball of mud? {#flat-container}

It does not have to be. Boundaries live where TypeScript already enforces them:

- **In a file**: do not export what is internal.
- **In a package**: move a feature that must stay private to a workspace package with a narrow entry,
  and use it as a [provider library](/guide/compiler#provider-libraries). Applications can only import
  what the entry exports.

The graph itself is never hidden. Each dependency is a constructor parameter, and the whole wiring is
written out in `container.generated.ts`.

## Next steps

- [Dependency injection](./dependency-injection): the binding rules in detail.
- [Project structure](./project-structure): the recommended layout.
- [Migrating from NestJS](./migrating-from-nestjs#modules-to-flat-di): every module feature, mapped to
  Znight.
