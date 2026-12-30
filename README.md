<p align="center">
  <img src="./docs/public/logo.svg" alt="Znight" width="380" />
</p>

<p align="center">
  <strong>The TypeScript backend framework whose dependency injection is compiled, not reflected.</strong>
</p>

<p align="center">
  Write services and controllers the NestJS way. A compiler checks the wiring at build time and
  generates the container: no <code>reflect-metadata</code>, <strong>no modules to maintain</strong>, no wiring
  surprises at boot.
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-3E7BFA" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2024-339933?logo=nodedotjs&logoColor=white" alt="Node.js 24 or later" />
  <img src="https://img.shields.io/badge/Bun-%E2%89%A5%201.3-000000?logo=bun&logoColor=white" alt="Bun 1.3 or later" />
  <img src="https://img.shields.io/badge/TypeScript-ESM%20only-3178C6?logo=typescript&logoColor=white" alt="TypeScript, ESM only" />
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#a-30-second-tour">Tour</a> ·
  <a href="#features">Features</a> ·
  <a href="#packages">Packages</a> ·
  <a href="#examples">Examples</a> ·
  <a href="./docs/benchmarks.md">Benchmarks</a> ·
  <a href="https://znight-org.github.io/znight/">Documentation</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a>
</p>

---

Znight is a backend framework for TypeScript, in the spirit of NestJS and Spring Boot. Services,
controllers, message consumers and scheduled jobs are classes, and a container wires them together.

The difference is _when_ the wiring happens. A compiler reads your sources, binds every constructor
parameter, checks the whole graph and generates a plain TypeScript module. At runtime, the container only
calls the generated factories. It is the approach of [Micronaut](https://micronaut.io) and
[Dagger](https://dagger.dev), brought to TypeScript.

<p align="center">
  <a href="./docs/benchmarks.md"><img src="./docs/public/benchmarks/highlights.svg" alt="2.0× faster cold start than NestJS (150 ms vs 302 ms to the first response); 26% less memory than NestJS (89 MiB vs 122 MiB resident at idle); 3.4× faster DI container than NestJS (11 ms vs 36 ms to create 1,000 providers)." width="880" /></a>
</p>

<p align="center">
  <sub>Medians of 30 runs on an Apple M5 with Node.js 24, HTTP applications on Fastify. Under load, Znight serves at
  least as many requests per second as NestJS on Fastify and Express, on Node.js and Bun: the
  <a href="./docs/benchmarks.md">benchmarks page</a> has every result and how to reproduce them.</sub>
</p>

## Quick start

```sh
npx @znight/cli new my-service   # or: pnpm dlx, yarn dlx, bunx
cd my-service
npm run dev                      # rebuilds and restarts on every change
```

The CLI asks for the HTTP adapter and the features, then creates a small API with its tests.

<details>
<summary>Or add Znight to an existing project</summary>

```sh
npm install @znight/core @znight/http
npm install -D @znight/compiler @znight/cli vite typescript @types/node
```

Then:

1. enable `experimentalDecorators` in `tsconfig.json` (no `emitDecoratorMetadata`, no `reflect-metadata`);
2. add `znight()` from `@znight/compiler` to the `plugins` of `vite.config.ts`;
3. ignore the generated `.znight` folder in git.

</details>

The [getting started guide](./docs/guide/getting-started.md) walks through both, file by file.

> [!NOTE]
> Before 1.0, minor versions may still change APIs. The [roadmap](./docs/roadmap.md) tells what each release
> brought and what comes next.

## Why compile-time DI?

A runtime container discovers the dependency graph while the application boots, by reflection. Every wiring
mistake becomes a crash at startup, or on the first request that needs the broken provider. Znight does that
work once, in the compiler.

|                         | Runtime DI (NestJS, InversifyJS, tsyringe)       | Znight                                                   |
| ----------------------- | ------------------------------------------------ | -------------------------------------------------------- |
| Dependency resolution   | Reflection at boot (`reflect-metadata`)          | Static analysis at build time                            |
| Wiring mistakes         | Crash at startup, or on first use                | Build error with a code, a location and a hint           |
| Interfaces              | Erased at runtime: string tokens and `@Inject()` | Injected by type, bound to their implementation          |
| Structure               | Modules with `imports`, `exports`, `forwardRef`  | One flat container, providers discovered by scanning     |
| What runs in production | Decorators, metadata maps, resolution logic      | Generated factories, called in a precomputed order       |
| Debugging the wiring    | Framework internals                              | A readable `container.generated.ts` you can step through |

You keep what makes these frameworks productive: decorators, constructor injection, scopes, lifecycle hooks,
guards, interceptors and tests with auto-mocks. Coming from NestJS? Read the
[migration guide](./docs/guide/migrating-from-nestjs.md).

## A 30-second tour

**1. Bootstrap.** `main.ts` creates the application from the container the compiler generates
(`src/.znight/container.generated.ts`), with its plugins.

```ts
// src/main.ts
import { HttpPlugin } from '@znight/http'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ port: 3000 })], // the built-in node:http server
})

await app.start() // SIGINT and SIGTERM stop it gracefully
```

**2. Add a controller.** A controller is a provider whose methods serve routes. `id` arrives as a
`number`, and `GET /users/abc` is answered with `400 Bad Request`.

```ts
// src/users/user.controller.ts
import { Controller, Get, NotFoundException, Param } from '@znight/http'
import type { User } from './user.repository.js'
import { UserService } from './user.service.js'

@Controller('/users')
export class UserController {
  constructor(private readonly users: UserService) {}

  @Get('/:id')
  async getUser(@Param('id') id: number): Promise<User> {
    const user = await this.users.findById(id)
    if (user === undefined) throw new NotFoundException(`User ${id} not found`)
    return user
  }
}
```

**3. Write classes.** The controller's `UserService` is a provider too: a class marked
`@Injectable()`, whose dependencies are its constructor parameters. Interfaces work as well:
`implements` is all the compiler needs to bind one.

```ts
// src/users/user.service.ts
import { Injectable } from '@znight/core'
import type { User, UserRepository } from './user.repository.js'

@Injectable()
export class UserService {
  // An interface: the compiler binds it to InMemoryUserRepository, its only implementation
  constructor(private readonly users: UserRepository) {}

  findById(id: number): Promise<User | undefined> {
    return this.users.findById(id)
  }
}
```

```ts
// src/users/user.repository.ts
import { Injectable } from '@znight/core'

export interface User {
  id: number
  name: string
}

export interface UserRepository {
  findById(id: number): Promise<User | undefined>
}

@Injectable()
export class InMemoryUserRepository implements UserRepository {
  readonly #users = new Map<number, User>([[1, { id: 1, name: 'Ada Lovelace' }]])

  async findById(id: number): Promise<User | undefined> {
    return this.#users.get(id)
  }
}
```

**4. Build and run.** The compiler runs inside `vite build`, then Vite bundles the application.

```sh
npx vite build      # compiles the container, then bundles to dist/
node dist/main.js   # or: bun dist/main.js

curl http://localhost:3000/users/1
# {"id":1,"name":"Ada Lovelace"}
```

The generated container is plain TypeScript you can read and step through:
[see what the compiler writes](./docs/guide/compiler.md#the-generated-module).

**5. Break it.** Comment out `@Injectable()` on `InMemoryUserRepository`, and the build fails
before anything is deployed:

```txt
$ npx znight generate

✗ ZNIGHT001: Missing provider for 'UserRepository' required by UserService
 --> src/users/user.service.ts:7:39
  |
7 |   constructor(private readonly users: UserRepository) {}
  |                                       ^^^^^^^^^^^^^^
  = hint: InMemoryUserRepository (src/users/user.repository.ts:13) implements UserRepository but is not a provider: add @Injectable()

✗ Generation failed with 1 error
```

Missing providers, cycles, scope mismatches, ambiguous injections, invalid routes, consumers or
cron expressions: every diagnostic has a stable `ZNIGHTxxx` code, explained in the
[error reference](./docs/reference/error-codes.md).

## Features

| Feature                                                      | What you get                                                                                               |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| [Dependency injection](./docs/guide/dependency-injection.md) | Classes and interfaces injected by type, factories, qualifiers, three scopes, lifecycle hooks              |
| [HTTP](./docs/guide/http.md)                                 | Controllers, validation by any [Standard Schema](https://standardschema.dev) library, guards, interceptors |
| [Files and streams](./docs/guide/files-and-streaming.md)     | Uploads parsed as they arrive, downloads with ranges, Server-Sent Events                                   |
| [Security](./docs/guide/security.md)                         | Require an access decision, and a route without one fails the build; CORS, security headers                |
| [OpenAPI](./docs/guide/openapi.md)                           | An OpenAPI 3.1 document built from your code, checked at build time, with Scalar or Swagger UI             |
| [GraphQL](./docs/guide/graphql.md)                           | Code-first from your TypeScript types, or schema-first, checked at build time                              |
| [WebSockets](./docs/guide/websockets.md)                     | Gateways on the HTTP server: validated events, replies, rooms, backpressure                                |
| [Messaging](./docs/guide/messaging.md)                       | Consumers with retries and dead letters, on RabbitMQ, SQS, Kafka, Pub/Sub, NATS, Service Bus, Redis        |
| [Application events](./docs/guide/events.md)                 | In-process `@OnEvent` listeners, wired at build time                                                       |
| [Scheduling](./docs/guide/scheduling.md)                     | Cron, interval and timeout jobs, with one runner across instances                                          |
| [Configuration](./docs/guide/configuration.md)               | Typed classes from the environment, files, Vault and cloud secret managers                                 |
| [Caching](./docs/guide/caching.md)                           | `@Cacheable` and `@CacheEvict` on any provider method, with typed keys checked at build time               |
| [Cloudflare Workers](./docs/guide/cloudflare-workers.md)     | The same application on Workers, with its bindings, one database client per request and Cron Triggers      |
| [Observability](./docs/guide/observability.md)               | Logs, metrics and traces for every request, message and job                                                |
| [Method interceptors](./docs/guide/aop.md)                   | Transactions, retries or timing around any provider method                                                 |
| [Testing](./docs/guide/testing.md)                           | `TestBed` mocks the dependencies of a class, `TestApp` runs the application in memory                      |

Each feature is a package with a plugin. Plugins start in order, and stop in reverse:

```ts
// src/main.ts
import { ConfigPlugin } from '@znight/config'
import { HttpPlugin } from '@znight/http'
import { fastifyAdapter } from '@znight/http/fastify'
import { MessagingPlugin } from '@znight/messaging'
import { rabbitmq } from '@znight/messaging/rabbitmq'
import { ObservabilityPlugin } from '@znight/observability'
import { OpenApiPlugin } from '@znight/openapi'
import { SchedulePlugin } from '@znight/schedule'
import { createApplication } from './.znight/container.generated.js'
import { AmqpConfig } from './config/amqp.config.js'

const app = await createApplication({
  plugins: [
    ObservabilityPlugin.configure(), // first: its hooks wrap every request, message and job
    ConfigPlugin.configure(), // loads and validates every @Config class before anything is created
    SchedulePlugin.configure({ timeZone: 'Europe/Paris' }),
    MessagingPlugin.configure(c => ({ driver: rabbitmq({ url: c.get(AmqpConfig).url }) })),
    HttpPlugin.configure({ adapter: fastifyAdapter(), port: 3000 }),
    OpenApiPlugin.configure({ ui: 'scalar' }), // GET /openapi.json, GET /docs (Scalar)
  ],
})

await app.start()
```

## How it works

<p align="center">
  <img src="./docs/public/diagrams/overview.svg" alt="At build time, @znight/compiler reads your decorated classes and generates src/.znight/container.generated.ts, and ZNIGHT errors fail the build. At run time, main.ts calls the generated createApplication with the plugins, and the container calls the generated factories in order." width="688" />
</p>

The compiler runs wherever you build: in the Vite plugin, in the `znight` command and in the Bun preload. The
[compiler guide](./docs/guide/compiler.md) shows the generated module. The
[specification](./docs/internals/architecture.md) is the contract between the compiler and the runtime.

## Packages

All packages share one version. Install only what you use: integrations such as Fastify, amqplib or prom-client
are optional peer dependencies.

| Package                                             | Description                                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`@znight/core`](./packages/core)                   | Container, application lifecycle, plugins, hooks, interceptors, decorators                |
| [`@znight/compiler`](./packages/compiler)           | Analysis, validation and code generation: Vite plugin, Bun preload (dev)                  |
| [`@znight/http`](./packages/http)                   | Controllers, validation, files, cookies, SSE, security; node, Bun, Fastify, Express, Hono |
| [`@znight/openapi`](./packages/openapi)             | OpenAPI 3.1 document built at compile time, served with Scalar or Swagger UI              |
| [`@znight/graphql`](./packages/graphql)             | GraphQL from TypeScript types or SDL files, loaders, Yoga and Apollo Server drivers       |
| [`@znight/websocket`](./packages/websocket)         | WebSocket gateways on the HTTP server                                                     |
| [`@znight/messaging`](./packages/messaging)         | Consumers, retries, dead letters; seven brokers and an in-memory driver                   |
| [`@znight/events`](./packages/events)               | In-process application events                                                             |
| [`@znight/schedule`](./packages/schedule)           | Scheduled jobs, with locks across instances                                               |
| [`@znight/cache`](./packages/cache)                 | Results of methods in typed caches, checked at build time; memory and Redis stores        |
| [`@znight/config`](./packages/config)               | Typed config classes from env, files, Vault and AWS, GCP, Azure, OCI secrets              |
| [`@znight/observability`](./packages/observability) | Pino logging, Prometheus metrics, OpenTelemetry tracing                                   |
| [`@znight/cloudflare`](./packages/cloudflare)       | Cloudflare Workers: the Worker entry, bindings, Cron Triggers                             |
| [`@znight/testing`](./packages/testing)             | `TestBed` and `TestApp` (dev)                                                             |
| [`@znight/cli`](./packages/cli)                     | `znight new`, `g`, `generate`, `dev`, `build`, `start`, `openapi` (dev)                   |

## Examples

Runnable applications with their tests, in [`examples/`](./examples). The
[examples page](./docs/examples.md) describes each one.

| Example                                         | What it shows                                                                          |
| ----------------------------------------------- | -------------------------------------------------------------------------------------- |
| [`rest-api`](./examples/rest-api)               | The reference HTTP service: Fastify, Drizzle on PostgreSQL (PGlite), API keys, uploads |
| [`secure-api`](./examples/secure-api)           | JWT, API keys, cookie sessions, policies, signed webhooks, CORS, CSRF                  |
| [`storefront-api`](./examples/storefront-api)   | OpenAPI document generated, committed and checked in CI, with a typed client           |
| [`graphql-api`](./examples/graphql-api)         | A GraphQL schema derived from the types, loaders, subscriptions, per-field access      |
| [`realtime-chat`](./examples/realtime-chat)     | Chat rooms over WebSockets, tickets for browsers, a raw binary feed                    |
| [`uptime-monitor`](./examples/uptime-monitor)   | Scheduled jobs with a Postgres lock store, a live status page over SSE                 |
| [`product-catalog`](./examples/product-catalog) | Methods cached in Redis, shared by several instances                                   |
| [`microservice`](./examples/microservice)       | HTTP and messaging in one service, traces across both                                  |
| [`worker`](./examples/worker)                   | Message consumers without HTTP, a draining shutdown                                    |
| [`monorepo`](./examples/monorepo)               | Two services sharing providers through a library package                               |

## Data access

Znight ships no ORM: the data layer is yours. Any client becomes injectable through a `@Factory`, and the
container opens it at boot and closes it on shutdown. For SQL, we recommend
[Drizzle ORM](https://orm.drizzle.team). The [data access guide](./docs/guide/data-access.md) shows the setup,
and [`examples/rest-api`](./examples/rest-api) runs it.

## Documentation

The documentation is on [znight-org.github.io/znight](https://znight-org.github.io/znight/). Good places to
start:

- [Introduction](./docs/guide/introduction.md), then [Getting started](./docs/guide/getting-started.md);
- [Automatic wiring](./docs/guide/automatic-wiring.md), which replaces modules;
- [Migrating from NestJS](./docs/guide/migrating-from-nestjs.md);
- the reference: [packages](./docs/packages/index.md), [decorators](./docs/reference/decorators.md),
  [error codes](./docs/reference/error-codes.md).

## Roadmap

Planned, without a date: Cron Triggers checked at build time, sessions for the Azure
Service Bus driver. Not planned: an ORM or SQL decorators, server-side sessions, MVC views.

The [roadmap](./docs/roadmap.md) has the details, and [`rfcs/`](./rfcs/README.md) the design documents.

## Runtime support

| Requirement | Version                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------ |
| Node.js     | 24 or later                                                                                            |
| Bun         | 1.3 or later; the Bun preload also runs TypeScript sources directly                                    |
| TypeScript  | `experimentalDecorators` enabled; no `emitDecoratorMetadata`, no `reflect-metadata`                    |
| Vite        | 8, for the Vite plugin, `znight dev` and `znight build` (not for `znight generate` or the Bun preload) |
| Modules     | ESM only                                                                                               |

The runtime packages use standard APIs only. The HTTP adapters behave the same on both runtimes, and
the example applications run their end-to-end tests on Node.js and Bun.

## Contributing

Issues, discussions and pull requests are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) for
the workflow and the conventions, and the [code of conduct](./CODE_OF_CONDUCT.md). The repository is
a [Bun](https://bun.sh) workspace:

```sh
git clone https://github.com/znight-org/znight.git
cd znight
bun install
bun run test    # packages, docs and repository tests, packages used from source
```

## License

[MIT](./LICENSE)
