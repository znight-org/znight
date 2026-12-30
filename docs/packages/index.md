---
description: The Znight packages - core runtime, compiler, HTTP, OpenAPI, GraphQL, WebSocket, messaging, events, scheduling, cache, config, observability, Cloudflare Workers, testing and CLI - and how they fit together.
---

# Packages

<a id="guides-and-reference"></a>

Znight is split into small packages. Install only what you use. All of them share the same version, and
a mismatch is reported as [`ZNIGHT018`](/reference/error-codes#znight018).

The pages of this section are the **reference**: options, decorators, exports and limitations. To learn
how to use a feature, start with its guide.

## The base

Every application needs these. `znight new` installs them for you.

| Package                          | What it gives you                                               | Guide                                                                        |
| -------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [`@znight/core`](./core)         | Container, lifecycle, plugins, interceptors, marker decorators  | [Dependency injection](/guide/dependency-injection)                          |
| [`@znight/compiler`](./compiler) | The Vite plugin and Bun preload that analyse and wire your code | [Automatic wiring](/guide/automatic-wiring), [The compiler](/guide/compiler) |
| [`@znight/cli`](./cli)           | The `znight` command: `new`, `g`, `dev`, `build`, `start`       | [Getting started](/guide/getting-started)                                    |
| [`@znight/testing`](./testing)   | `TestBed` with auto-mocks, `TestApp` for in-memory tests        | [Testing](/guide/testing)                                                    |

`@znight/core` is a dependency; the three others are dev dependencies.

## APIs

| Package                            | What it gives you                                                             | Guide                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [`@znight/http`](./http)           | Controllers on `node:http`, Bun, Fastify, Express or Hono; guards, files, SSE | [Controllers and routes](/guide/http), [Security](/guide/security) |
| [`@znight/openapi`](./openapi)     | OpenAPI 3.1 documents generated at build time; Scalar or Swagger UI           | [OpenAPI](/guide/openapi)                                          |
| [`@znight/graphql`](./graphql)     | GraphQL from TypeScript types or SDL files, checked at build time             | [GraphQL](/guide/graphql)                                          |
| [`@znight/websocket`](./websocket) | WebSocket gateways on the HTTP server: validated events, rooms                | [WebSockets](/guide/websockets)                                    |

## Messages and background work

| Package                            | What it gives you                                                    | Guide                               |
| ---------------------------------- | -------------------------------------------------------------------- | ----------------------------------- |
| [`@znight/messaging`](./messaging) | Consumers, retries and dead letters on seven brokers, or in memory   | [Messaging](/guide/messaging)       |
| [`@znight/events`](./events)       | In-process application events, their listeners checked at build time | [Application events](/guide/events) |
| [`@znight/schedule`](./schedule)   | Cron, interval and timeout jobs, with locks across instances         | [Scheduling](/guide/scheduling)     |

## Operations

| Package                                    | What it gives you                                                         | Guide                                           |
| ------------------------------------------ | ------------------------------------------------------------------------- | ----------------------------------------------- |
| [`@znight/cache`](./cache)                 | Results of methods in typed caches, their keys checked at build time      | [Caching](/guide/caching)                       |
| [`@znight/config`](./config)               | Typed config classes from the environment, files and secret managers      | [Configuration](/guide/configuration)           |
| [`@znight/observability`](./observability) | Pino logger, Prometheus metrics, OpenTelemetry tracing                    | [Observability](/guide/observability)           |
| [`@znight/cloudflare`](./cloudflare)       | The entry of a Cloudflare Worker, its bindings, jobs run by Cron Triggers | [Cloudflare Workers](/guide/cloudflare-workers) |

## Not a package (on purpose)

| You need...          | In Znight                                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------------- |
| Security             | Built into [`@znight/http`](./http), with tested recipes in the [Security guide](/guide/security)              |
| A database or an ORM | The client of your choice, provided by a `@Factory()` ([Data access](/guide/data-access)); Drizzle recommended |

## How a feature package is built

Every feature package has the same three parts. Here is `@znight/http`:

![Anatomy of a feature package: the decorators (@Controller, @Get, @Body) are markers in your code; the compiler extension @znight/http/compiler analyses the controllers at build time and emits extensions.http in the generated metadata; the runtime plugin HttpPlugin.configure() reads it and serves the requests](/diagrams/feature-package.svg)

- The **decorators** are imported by your code. They do nothing at runtime, and the build strips them
  from the bundle.
- The **compiler extension** analyses them at build time. The compiler finds it through the package's
  manifest (`package.json#znight`): there is nothing to configure.
- The **runtime plugin** goes in the `plugins` of `createApplication()`. It reads the generated metadata
  and supplies runtime values such as `HttpContext`, `Logger` or `MessageBroker`.

Third-party libraries (Fastify, amqplib, prom-client...) are **optional peer dependencies**. You install
the ones you use. Adapters and drivers live in subpath exports, so the others are never loaded.

## Requirements

- Node.js 24+ or Bun 1.3+, ESM only.
- TypeScript with `experimentalDecorators` enabled, for parameter decorators.
- Vite 8 for the Vite plugin, `znight dev` and `znight build`. You do not need it with
  `znight generate` or the Bun preload alone.
