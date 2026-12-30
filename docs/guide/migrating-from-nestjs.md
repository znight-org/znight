---
description: Move a NestJS application to Znight - decorator mapping, modules to flat DI, forRootAsync to options computed from the container, ValidationPipe to schemas, Reflector to route decisions, Swagger and schedule.
---

# Migrating from NestJS

If you know NestJS, you already know most of Znight: controllers, providers, guards, interceptors and lifecycle hooks
work the same way. One thing is different: a **compiler** wires your classes at build time. So you delete your
modules, your tokens and `reflect-metadata`.

This page has three parts:

- [**What changes, in short**](#what-changes-in-short), then the [mapping of each decorator](#decorator-mapping);
- **how to move each feature**: [modules](#modules-to-flat-di), [`forRootAsync`](#forrootasync-to-plugin-options),
  [`ValidationPipe`](#validationpipe-schemas), [`Reflector`](#reflector-createroutedecorator),
  [`createParamDecorator`](#createparamdecorator), [`Logger`](#logger-to-getlogger),
  [GraphQL](#graphql-schema-first), [events](#application-events);
- the [**migration checklist**](#migration-checklist), to follow step by step.

## What changes, in short

| NestJS                                                   | Znight                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------- |
| `reflect-metadata`, `emitDecoratorMetadata`              | Removed: the compiler reads types from the source                       |
| Modules (`imports`, `providers`, `exports`)              | Removed: one flat container, providers discovered by scanning           |
| String/symbol tokens for interfaces                      | Inject the interface type directly                                      |
| `forwardRef()`                                           | `Lazy<T>`                                                               |
| `forRoot()` / `forRootAsync({ useFactory, inject })`     | `XxxPlugin.configure(options)` / `configure(container => options)`      |
| `ValidationPipe` + `class-validator` DTOs                | Schemas (Zod, Valibot...) passed to `@Body()` / `@Query()` / `@Param()` |
| `@SetMetadata()` + `Reflector`                           | `createRouteDecorator()` + `route.meta`, decisions checked at build     |
| Errors at boot (`Nest can't resolve dependencies of...`) | Errors at build time (`ZNIGHT001`...)                                   |

## Decorator mapping

### Dependency injection

| NestJS                                      | Znight                                                                               | Notes                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `@Injectable()`                             | `@Injectable()`                                                                      | From `@znight/core`. Options: `scope`, `name`, `primary`.           |
| `@Injectable({ scope: Scope.REQUEST })`     | `@Injectable({ scope: 'request' })`                                                  | Plain strings: `'singleton'`, `'request'`, `'transient'`.           |
| `@Inject(TOKEN)` with a string/symbol token | Inject by type; `@Inject('name')` + `@Named('name')` to choose among implementations | Qualifiers are names, not values.                                   |
| `@Optional()`                               | `@Optional()`, `param?: T`, `T \| undefined` or a default                            | All equivalent.                                                     |
| `forwardRef(() => X)`                       | `Lazy<X>`                                                                            | `this.x.get()` resolves it at call time.                            |
| `{ provide: X, useClass: Y }`               | `class Y implements X` (+ `@Primary()` if several)                                   | The compiler finds it through `implements` or `extends`.            |
| `{ provide: X, useFactory, inject }`        | `@Factory()` class with a `@Provides()` method                                       | Method parameters are injected; `Promise<T>` return type for async. |
| `{ provide: X, useValue }`                  | `Application.create({ providers: [[X, value]] })`                                    | Or a `@Provides()` method returning the value.                      |
| `{ provide: X, useExisting: Y }`            | `class Y implements X`, or a `@Provides()` method `(y: Y): X => y`                   |                                                                     |
| `@Global()`                                 | Not needed                                                                           | Everything is global.                                               |
| `ModuleRef.get(X)`                          | `container.get(X)`                                                                   | Inject `Container` from `@znight/core`.                             |

### HTTP

| NestJS                                             | Znight (`@znight/http`)                                       | Notes                                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `@Controller('users')`                             | `@Controller('/users')`                                       | Also `{ path, scope }`.                                                                  |
| `@Get() @Post() @Put() @Patch() @Delete()`         | Same                                                          | Plus `@Head()`, `@Options()`, `@All()`.                                                  |
| `@Param('id', ParseIntPipe) id: number`            | `@Param('id') id: number`                                     | Coerced from the declared type; invalid → `400`.                                         |
| `@Query()`, `@Body()`, `@Headers()`                | `@Query(name?, schema?)`, `@Body(schema?)`, `@Headers(name?)` | Schemas validate and transform.                                                          |
| `@Req()`, `@Res()`                                 | `@Req()`, `@Res()`                                            | They tie the route to one adapter. Prefer `@Ctx()` (`HttpContext`).                      |
| `@HttpCode(204)`, `@Header('x', 'y')`              | Same                                                          |                                                                                          |
| `@UseGuards(AuthGuard)`                            | `@UseGuard(AuthGuard)`                                        | Guards are providers implementing `CanActivate`, injected like any other.                |
| `@UseInterceptors(X)`                              | `@UseInterceptor(X)`                                          | Route-level. For any provider method: `@Intercept()` ([AOP](./aop)).                     |
| `@UsePipes(ValidationPipe)`                        | Schemas on parameters, or `@Validate(schema)`                 | See [validation](#validationpipe-schemas).                                               |
| `@UseFilters()` / `ExceptionFilter`                | `exceptionMappers` option of `HttpPlugin`                     | `HttpException(status, message, details?)` for expected errors.                          |
| `@SetMetadata('roles', [...])` + `Reflector`       | `createRouteDecorator<T>('roles')`                            | See [route metadata](#reflector-createroutedecorator).                                   |
| `createParamDecorator((data, ctx) => ...)`         | `createParamDecorator<T, D>({ http, graphql, messaging })`    | One resolver per transport, checked at build time. See [below](#createparamdecorator).   |
| `@UploadedFile()` + `FileInterceptor('file')`      | `@UploadedFile('file', { maxSize, mimeTypes })`               | No interceptor nor Multer: standard `File` objects, limits checked while reading.        |
| `cookie-parser` + `@Req() req.cookies`             | `@Cookie('name')`, `@SignedCookie('name')`, `ctx.cookies`     | Coerced like headers; signed cookies with key rotation ([cookies](/guide/http#cookies)). |
| `res.cookie()`                                     | `ctx.setCookie()` / `HttpResponse.withCookie()`               | Secure defaults: `Secure; HttpOnly; SameSite=Lax`.                                       |
| `@Sse()` returning `Observable<MessageEvent>`      | `@Sse()` returning an `AsyncIterable<SseEvent>`               | No RxJS; `EventChannel` instead of a `Subject`.                                          |
| `app.enableCors()`, `helmet()`                     | `cors` and `securityHeaders` options of `HttpPlugin`          | Handled by the plugin on every adapter ([Security](./security)).                         |
| `app.use(compression())`                           | `compression: true` of `HttpPlugin`                           | Gzip, on every adapter ([Compression](/packages/http#compression)).                      |
| `@nestjs/swagger` (`@ApiProperty`, `@ApiResponse`) | [`@znight/openapi`](/guide/openapi)                           | Schemas from TypeScript types and JSDoc, checked at build time; no `@ApiProperty`.       |

### Messaging, config, lifecycle, data

| NestJS                                               | Znight                                                                                                                                   |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `@MessagePattern()` / `@EventPattern()`              | `@Consumer('queue')` class + `@OnMessage(type?)` methods                                                                                 |
| `@Payload()`, `@Ctx()`                               | `@Message(schema?)`, `@Ctx()`                                                                                                            |
| `ConfigModule.forRoot()` + `ConfigService.get('X')`  | `@Config()` classes with `@Env('X')` properties                                                                                          |
| `OnModuleInit`                                       | `OnStart` (`onStart()`)                                                                                                                  |
| `OnApplicationBootstrap`                             | `OnReady` (`onReady()`)                                                                                                                  |
| `OnModuleDestroy`, `BeforeApplicationShutdown`       | `OnStop` (`onStop()`)                                                                                                                    |
| `OnApplicationShutdown`                              | `[Symbol.asyncDispose]()` or `@Provides({ dispose })`                                                                                    |
| `app.enableShutdownHooks()`                          | On by default (`SIGINT`, `SIGTERM`)                                                                                                      |
| `NestFactory.create(AppModule)` + `app.listen(3000)` | `createApplication({ plugins: [HttpPlugin.configure({ port: 3000 })] })` + `app.start()` ([below](#bootstrap))                           |
| `Test.createTestingModule({...}).compile()`          | `TestBed.create(Class, { metadata })` / `TestApp.create()`                                                                               |
| `.overrideProvider(X).useValue(fake)`                | `overrides: [[X, fake]]`                                                                                                                 |
| `new Logger(X.name)` (`@nestjs/common`)              | An injected `Logger`, or `getLogger(X.name)` outside DI ([below](#logger-to-getlogger))                                                  |
| `Logger.overrideLogger(false)` in specs              | `setFallbackLogger(new Logger({ level: 'silent' }))` once, in the test preload ([below](#logger-to-getlogger))                           |
| `ScheduleModule.forRoot()`, `@Cron()`, `@Interval()` | [`@znight/schedule`](/packages/schedule): `SchedulePlugin`, `@Cron()`, `@Interval('10s')`                                                |
| `@nestjs/cqrs` `EventBus`, `@EventsHandler(X)`       | [`@znight/events`](/packages/events): `EventPublisher.publish()`, `@OnEvent({ detached: true })` ([below](#application-events))          |
| `@nestjs/event-emitter` `@OnEvent('x.y')`            | `@OnEvent()` on a method typed with the event class; wildcards become base classes ([below](#application-events))                        |
| `TypeOrmModule`, `@InjectRepository(User)`           | A `@Factory()` providing the client, repositories behind interfaces ([Data access](./data-access))                                       |
| `CacheModule`, `CacheInterceptor`                    | [`@znight/cache`](/packages/cache): `@Cacheable()` and `@CacheEvict()` on the method of a provider, not on a route ([guide](./caching))  |
| `@WebSocketGateway()`                                | `@Gateway(path)` of [`@znight/websocket`](/packages/websocket) ([WebSockets guide](/guide/websockets))                                   |
| `@nestjs/graphql` (code first)                       | [`@znight/graphql`](/packages/graphql): the TypeScript types are the schema ([guide](/guide/graphql#nestjs))                             |
| `@nestjs/graphql` (schema first, `typePaths`)        | [`@znight/graphql`](/packages/graphql) schema-first: the same `.graphql` files, resolvers bound by name ([below](#graphql-schema-first)) |
| A Yoga/Envelop plugin turning exceptions into data   | `resultMappers` of `GraphQLPlugin`, per field ([errors as data](/guide/graphql#errors-as-data))                                          |
| `driver: YogaDriver`, `ApolloDriver`                 | `GraphQLPlugin.configure({ driver: yogaDriver() })` or `apolloDriver()` ([below](#graphql-drivers))                                      |
| `express-session`, `@Session()`                      | Not included: signed cookies, and cookie sessions in the [Security guide](./security#csrf)                                               |

## Modules → flat DI {#modules-to-flat-di}

NestJS modules group providers and control their visibility:

```ts
// NestJS
@Module({
  imports: [DatabaseModule, ConfigModule.forRoot()],
  controllers: [UserController],
  providers: [UserService, { provide: 'USER_REPOSITORY', useClass: PgUserRepository }],
  exports: [UserService],
})
export class UserModule {}
```

In Znight, delete the module. Every exported `@Injectable()` class under `src/` is a provider, and
interfaces are injected by type:

```ts
// Znight
@Injectable()
export class PgUserRepository implements UserRepository {}

@Injectable()
export class UserService {
  constructor(private readonly users: UserRepository) {} // no @Inject('USER_REPOSITORY')
}
```

Keep your feature folders, without their module file. Most parts of a module have no equivalent, because they are no
longer needed:

| NestJS                                            | Znight                                                                      |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| `providers: [X]`                                  | Nothing: an exported `@Injectable()` under `src/` is a provider             |
| `controllers: [X]`                                | Nothing: an exported `@Controller()` is found the same way                  |
| `imports` / `exports`                             | Nothing: one container, ES exports for visibility                           |
| `AppModule`                                       | `createApplication()`, written by the compiler; `src/main.ts` lists plugins |
| `@Global()`                                       | Not needed: every provider is visible everywhere                            |
| `{ provide: TOKEN, useClass }` + `@Inject(TOKEN)` | `implements` + the interface type                                           |
| `forwardRef()`                                    | Nothing between modules; `Lazy<T>` for a cycle between providers            |
| `forRoot` / `forRootAsync`                        | `XxxPlugin.configure(...)` ([below](#forrootasync-to-plugin-options))       |
| `forFeature`                                      | `@Factory()` / `@Provides()`                                                |
| Shared library module                             | A [provider library](./compiler#provider-libraries)                         |
| `Test.createTestingModule()`                      | `TestBed` / `TestApp`                                                       |
| `LazyModuleLoader`                                | No equivalent: the graph is fixed at build time                             |

Details: [Automatic wiring](./automatic-wiring#what-replaces-modules).

## `forRootAsync` → options as a function of the container {#forrootasync-to-plugin-options}

```ts
// NestJS
TypeOrmModule.forRootAsync({
  imports: [ConfigModule],
  inject: [ConfigService],
  useFactory: (config: ConfigService) => ({ url: config.get('DATABASE_URL') }),
})
```

Znight plugins accept their options, or a function that receives the container:

```ts
// Znight
const app = await createApplication({
  plugins: [ConfigPlugin.configure(), HttpPlugin.configure(container => ({ port: container.get(ServerConfig).port }))],
})
```

There is no `imports` nor `inject` array: call `container.get()` with what you need.

For your own objects, such as a database client or an SDK, write a `@Factory()`. See
[Data access](./data-access) for the complete pattern:

```ts
@Factory()
export class DatabaseFactory {
  @Provides({ dispose: 'end' })
  async createPool(config: DatabaseConfig): Promise<Pool> {
    return new Pool({ connectionString: config.url })
  }
}
```

## `ValidationPipe` → schemas {#validationpipe-schemas}

NestJS validates DTO classes, decorated with `class-validator`, in a global pipe:

```ts
// NestJS
export class CreateUserDto {
  @IsEmail() email: string
  @IsString() @MinLength(2) name: string
}

@Post()
create(@Body() dto: CreateUserDto) {}
```

In Znight, you give a **schema** to the parameter. The handler receives the validated value, and an invalid request
is answered with a `400` that lists the problems:

```ts
// Znight
import { z } from 'zod'

export const CreateUserSchema = z.object({
  email: z.email(),
  name: z.string().min(2),
})
export type CreateUser = z.infer<typeof CreateUserSchema>

@Post('/')
create(@Body(CreateUserSchema) input: CreateUser) {}
```

Export your schemas, since the generated code imports them. If you forget a schema on a `@Body()`, the compiler warns
you ([`ZNIGHT017`](/reference/error-codes#znight017)).

## `Reflector` → `createRouteDecorator` {#reflector-createroutedecorator}

```ts
// NestJS
export const Roles = (...roles: string[]) => SetMetadata('roles', roles)

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}
  canActivate(context: ExecutionContext) {
    const roles = this.reflector.get<string[]>('roles', context.getHandler())
    // ...
  }
}
```

In Znight, declare the decorator with `createRouteDecorator()`, and read its value in the guard with `Roles.get(ctx)`.

You can go further than NestJS. Give your access decorators the same `group`, and make it `required`: each route must
then have one of them, or the build fails ([`ZNIGHT023`](/reference/error-codes#znight023)). You cannot forget to
protect a route:

```ts
// Znight
import { Injectable, type Lazy } from '@znight/core'
import { type CanActivate, Controller, createRouteDecorator, Get, type HttpContext } from '@znight/http'

export const Public = createRouteDecorator('public', { group: 'access', required: true })
export const Roles = createRouteDecorator<readonly string[]>('roles', { group: 'access', required: true })

@Injectable()
export class AuthGuard implements CanActivate {
  static readonly enforces = [Public, Roles] // checked at boot: every decision has a guard

  constructor(
    private readonly authenticator: Authenticator,
    private readonly user: Lazy<CurrentUser>, // request-scoped, filled here, read by any provider
  ) {}

  async canActivate(ctx: HttpContext): Promise<boolean> {
    if (Public.get(ctx)) return true
    const principal = await this.authenticator.authenticate(ctx) // throws 401
    this.user.get().authenticate(principal)
    const roles = Roles.get(ctx) // the nearest decision: the route's, else the controller's
    return roles !== undefined && roles.some(role => principal.roles.includes(role))
  }
}

@Controller('/admin')
@Roles(['admin'])
export class AdminController {
  @Get('/stats')
  stats() {}

  @Get('/health')
  @Public() // replaces the controller's decision
  health() {}
}
```

Register the guard for the whole application with `HttpPlugin.configure({ guards: [AuthGuard] })`. It replaces
`APP_GUARD`.

The [Security guide](./security) has the complete recipes: JWT, API keys, policies, rate limiting, CSRF.

## `createParamDecorator` → one resolver per transport {#createparamdecorator}

In NestJS, the decorator receives an `ExecutionContext` and looks at its type. In Znight, you write one resolver per
transport, and each one receives a typed context. See [Custom parameter decorators](./custom-parameters).

| NestJS                                                                        | Znight                                                                                         |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `createParamDecorator((data, ctx) => ctx.switchToHttp().getRequest().user)`   | `createParamDecorator<User>({ http: ctx => ctx.state.get('user') as User })`                   |
| `GqlExecutionContext.create(ctx).getContext().req.user` in a second decorator | a `graphql` resolver in the same definition: `graphql: ctx => ctx.operation.state.get('user')` |
| `@CurrentUser()` and `@GqlCurrentUser()`                                      | one `@CurrentUser()`                                                                           |
| `request.user` set by a Passport guard                                        | `ctx.state.set('user', user)` in the guard ([Security](./security))                            |
| `data` argument, any runtime value                                            | `data` argument, static or an exported `const`                                                 |
| `createParamDecorator<string>` (types `data` only)                            | `createParamDecorator<User, string>`: `T` checked against each parameter at build time         |
| `@CurrentUser(new ValidationPipe({ validateCustomDecorators: true }))`        | `validate(S, value, label)` in the resolver, or the schema as data                             |
| `Reflector` reading handler metadata in the factory                           | route decorators: `Roles.get(ctx)`                                                             |
| A pipe class to reach providers                                               | a class resolver implementing `ParamResolver`, with constructor injection                      |
| `applyDecorators(...)`                                                        | not supported: apply the decorators directly                                                   |

## `new Logger(X.name)` → `getLogger()` {#logger-to-getlogger}

NestJS classes often create their logger in a field:

```ts
// NestJS
@Injectable()
export class AddAttendeeUseCase {
  private readonly logger = new Logger(AddAttendeeUseCase.name)
  constructor(private readonly events: EventRepository) {}
}
```

In Znight, we recommend to inject the [`Logger`](/guide/observability#logging) in the constructor. But this breaks
every test that calls `new AddAttendeeUseCase(...)`. To migrate step by step, keep the field with `getLogger()`:

```ts
// Znight
import { Injectable } from '@znight/core'
import { getLogger } from '@znight/observability'

@Injectable()
export class AddAttendeeUseCase {
  private readonly logger = getLogger(AddAttendeeUseCase.name)
  constructor(private readonly events: EventRepository) {}
}
```

Its entries go through the logger of the application, with a `logger` field that holds the name.

In tests, one line in the preload replaces the `Logger.overrideLogger(false)` calls:

```ts
import { Logger, setFallbackLogger } from '@znight/observability'

setFallbackLogger(new Logger({ level: 'silent' }))
```

A `TestApp` has its own logger: silence it with `logging: { level: 'silent' }` on `ObservabilityPlugin`.

## Interfaces without tokens

NestJS needs tokens because interfaces disappear at runtime:

```ts
// NestJS
export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY')
providers: [{ provide: PAYMENT_GATEWAY, useClass: StripeGateway }]
constructor(@Inject(PAYMENT_GATEWAY) private payments: PaymentGateway) {}
```

The Znight compiler sees the interface in the source and binds it:

```ts
// Znight
@Injectable()
export class StripeGateway implements PaymentGateway {}

constructor(private readonly payments: PaymentGateway) {}
```

With several implementations, mark one `@Primary()` or qualify them with `@Named()` / `@Inject()`
([details](./dependency-injection#several-implementations-primary)).

## GraphQL schema-first applications {#graphql-schema-first}

If your application uses `typePaths`, keep your `.graphql` files. The [schema-first mode](./graphql#schema-first)
reads them at build time, and finds the resolvers by name, like NestJS:

```ts [znight.config.ts]
import graphql from '@znight/graphql/compiler'
import type { ZnightOptions } from '@znight/compiler'

export default {
  extensions: [graphql.configure({ schema: 'src/**/*.graphql', sdl: 'schema.graphql' })],
} satisfies ZnightOptions
```

| NestJS schema first                                       | Znight                                                                     |
| --------------------------------------------------------- | -------------------------------------------------------------------------- |
| `typePaths` of `GraphQLModule`                            | `graphql.configure({ schema })` at build time                              |
| `@Resolver()`, `@Resolver('Event')`                       | the same (`@Resolver('Event', { scope: 'request' })` for a scope)          |
| `@Query()`, `@Mutation('name')`, `@ResolveField('owner')` | the same, from `@znight/graphql`                                           |
| `@Args('id')`, `@Args('input', new ZodPipe(Schema))`      | `@Args('id')`, `@Args('input', Schema)` (any Standard Schema)              |
| `@Parent()`, `@Context()`, `@Info()`                      | `@Parent()`, `@Ctx()` (the request-scoped `GraphQLContext`), `@Info()`     |
| loaders created in the context factory                    | `BatchLoad` providers injected with `@Loader()` (one batch per execution)  |
| custom scalars without implementation                     | `scalar<T>('EventId', { serialize, parseValue })`, `T` the codegen mapping |
| `__typename` set by mappers for unions                    | the same: unions and interfaces resolve from `__typename`                  |
| `@UseGuards()`, global `APP_GUARD`                        | `@UseGuard()`, `GraphQLPlugin.configure({ guards })`, route decorators     |
| unbound fields found at the first request                 | coverage and type conformance at build time (ZNIGHT067, ZNIGHT068)         |

The first build lists everything that does not match, at once:

- the root fields without resolver;
- the resolvers whose signature differs from the schema, such as `Promise<Event | undefined>` for an `Event!`;
- the fields that no resolver nor returned type provides.

The types of GraphQL Code Generator work as they are. Two things are not supported: custom directives, which are
ignored with a warning, and `__resolveType`, which you replace by a `__typename` on the objects.

## GraphQL drivers {#graphql-drivers}

In NestJS, the driver owns the server and the execution. In Znight, it only owns the transport. You get a built-in
one, over HTTP and SSE, GraphQL Yoga with [`yogaDriver()`](./graphql#yoga), or Apollo Server with
[`apolloDriver()`](./graphql#apollo).

| NestJS (`@nestjs/graphql`)                                        | Znight                                                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `GraphQLModule.forRoot<YogaDriverConfig>({ driver: YogaDriver })` | `GraphQLPlugin.configure({ driver: yogaDriver() })` (`@znight/graphql/yoga`)              |
| `driver: ApolloDriver`                                            | `GraphQLPlugin.configure({ driver: apolloDriver() })` (`@znight/graphql/apollo`)          |
| `driver: MercuriusDriver`                                         | The built-in transport on `fastifyAdapter()` (no Mercurius driver is planned)             |
| `ApolloFederationDriver`, `YogaFederationDriver`                  | Not supported, [considered](/roadmap#considered)                                          |
| `ApolloGatewayDriver`                                             | Not planned: run Apollo Router or Hive Gateway in front of Znight subgraphs               |
| `plugins: [...]` (Apollo Server, Envelop)                         | `apolloDriver({ plugins: [...] })`, `yogaDriver({ plugins: [...] })`                      |
| `@Plugin()` classes (`ApolloServerPlugin`)                        | Plain Apollo Server plugins, given to `apolloDriver()`                                    |
| `graphiql: true`, `playground`                                    | `graphiql: true` on `GraphQLPlugin` (the driver's IDE)                                    |
| `context: ({ req }) => ({ user: req.user })`                      | Request-scoped providers; `GraphQLContext.http`; `yogaContext(ctx)`, `apolloContext(ctx)` |
| `formatError`, `maskedErrors`                                     | `errorMappers` and `exposeErrors`; Apollo's `formatError` still runs, on masked errors    |
| `subscriptions: { 'graphql-ws': true }`                           | SSE only, and not with Apollo. `graphql-ws` is [considered](/roadmap#considered)          |
| `transformSchema`, `buildSchemaOptions`                           | Not supported: the engine owns the schema                                                 |
| `path`, `useGlobalPrefix`                                         | `path`; the `HttpPlugin` prefix always applies                                            |
| Mercurius `jit`, `loaders`                                        | No JIT (a Yoga plugin replacing the execution is refused); `@Loader()`                    |

## Application events {#application-events}

[`@znight/events`](/guide/events) replaces the events of `@nestjs/cqrs` and `@nestjs/event-emitter`. Events stay
classes. The type of the handler's parameter replaces the argument of the decorator:

| NestJS                                                             | Znight                                                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `CqrsModule.forRoot()`, `EventEmitterModule.forRoot()`             | `EventsPlugin.configure()` in `Application.create({ plugins })`             |
| `@EventsHandler(UserCreated)` + `implements IEventHandler<...>`    | Remove both; `@OnEvent({ detached: true })` on `handle(event: UserCreated)` |
| `@EventsHandler(A, B)` + `handle(event: A \| B)`                   | `@OnEvent({ detached: true }) handle(event: A \| B)`                        |
| `eventBus.publish(e)`                                              | `await events.publish(e)` (inject `EventPublisher`)                         |
| `publishAll([a, b])`                                               | `for (const e of [a, b]) await events.publish(e)`                           |
| `UnhandledExceptionBus`                                            | `EventsPlugin.configure({ onError })` or the `events:listener` hook         |
| `eventEmitter.emit('order.created', payload)`                      | `events.emit(new OrderCreated(...))`                                        |
| `emitAsync('order.created', payload)`                              | `await events.publish(new OrderCreated(...))`                               |
| `@OnEvent('order.created')` + `handle(payload: OrderCreatedEvent)` | `@OnEvent()` + `handle(event: OrderCreated)` (ZNIGHT070 hints it)           |
| `@OnEvent('order.*')`                                              | A base class (`OrderEvent`) as the parameter type                           |
| `{ async: true }`, `suppressErrors`                                | `{ detached: true }`                                                        |
| `prependListener: true`                                            | `{ order: -1 }`                                                             |
| `createMock<EventBus>()` in unit specs                             | `TestBed` auto-mocks `EventPublisher`                                       |

A `cqrs` handler becomes a **detached** listener, which keeps its behaviour: it runs after `publish()`, and its errors
do not reach the publisher. Remove `detached` when the operation must fail if the listener fails.

## Bootstrap

```ts
// NestJS
const app = await NestFactory.create(AppModule)
app.enableShutdownHooks()
await app.listen(3000)
```

```ts
// Znight
import { HttpPlugin } from '@znight/http'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ port: 3000 })],
})
await app.start()
```

`createApplication()` replaces `AppModule`. The compiler writes it in `src/.znight/container.generated.ts` from your
decorated classes. Shutdown hooks are on by default.

## Migration checklist

1. **Tooling.** Add `@znight/compiler` and Vite ([manual setup](./getting-started#manual-setup)). Remove
   `reflect-metadata` and `emitDecoratorMetadata`, and keep `experimentalDecorators`.
2. **Imports.** Replace `@nestjs/common` with `@znight/core` and `@znight/http`. Most `@Injectable()` classes need no
   other change.
3. **Modules.** Delete all the module files, `AppModule` included. Turn `useClass` into `implements`, and `useFactory`
   into a `@Factory()`.
4. **Tokens.** Replace `@Inject(TOKEN)` with the interface type. Keep a qualifier only when an interface has several
   implementations.
5. **Validation.** Convert the DTO classes to schemas.
6. **Guards, interceptors, filters.** Adapt their signatures to `HttpContext`, and move the filters to
   `exceptionMappers`.
7. **Lifecycle hooks.** Rename them: `onModuleInit` becomes `onStart`.
8. **Build**, and fix the errors. They list all the wiring problems at once, with hints.
9. **Tests.** Replace `Test.createTestingModule` with `TestBed` or `TestApp`, and `overrideProvider` with
   `overrides`.
