---
description: The example applications of the Znight repository - a REST API with Drizzle, a secured API, an OpenAPI storefront, an uptime monitor with scheduled jobs, a product catalog cached in Redis, a GraphQL API, a WebSocket chat, an event-driven microservice, a worker and a monorepo - what each one shows and how to run it.
---

# Examples

Ten applications live in [`examples/`](https://github.com/znight-org/znight/tree/main/examples). They are
production-shaped rather than minimal: configuration validated at boot, structured logs, graceful shutdown, and
tests at every level, end to end on Node.js **and** Bun.

**New to Znight?** Start with [`rest-api`](#rest-api). Otherwise, pick the feature you need:

| Example                               | What it shows                                                                      | HTTP adapter |
| ------------------------------------- | ---------------------------------------------------------------------------------- | ------------ |
| [`rest-api`](#rest-api)               | The reference HTTP service: Drizzle on PostgreSQL, API keys, files, observability  | Fastify      |
| [`secure-api`](#secure-api)           | Security end to end: JWT, API keys, cookie sessions, CSRF, rate limiting, webhooks | `node:http`  |
| [`storefront-api`](#storefront-api)   | OpenAPI generated from the code, committed, served and checked; a typed client     | Hono         |
| [`uptime-monitor`](#uptime-monitor)   | Scheduled and dynamic jobs, one runner across instances, live results over SSE     | Hono         |
| [`product-catalog`](#product-catalog) | Cached methods, evictions seen by every instance, Redis that may go down           | `node:http`  |
| [`graphql-api`](#graphql-api)         | A GraphQL schema derived from the types, loaders, subscriptions, per-field access  | Hono         |
| [`realtime-chat`](#realtime-chat)     | WebSocket gateways: rooms, tickets, guards, a raw binary feed                      | `node:http`  |
| [`microservice`](#microservice)       | HTTP and messaging in one service, retries, dead letters, distributed tracing      | Hono         |
| [`worker`](#worker)                   | Message consumers without HTTP, request scope per message, draining on shutdown    | —            |
| [`monorepo`](#monorepo)               | Two services sharing a provider library, overriding its providers                  | Express      |

## Running an example {#running}

The examples use the framework from the workspace. Clone the repository, install, and build the packages once:

```sh
git clone https://github.com/znight-org/znight.git
cd znight
bun install
bun run build

cd examples/rest-api
bun run dev
```

`dev` rebuilds and restarts the application on every change. The README of each example lists its endpoints with
`curl` commands, and its configuration variables.

Every example has the scripts of a project created by `znight new`, plus `test:e2e`:

| Script      | Does                                                                    |
| ----------- | ----------------------------------------------------------------------- |
| `dev`       | `znight dev`: build in watch mode, restart on every change              |
| `build`     | `znight build`: the production bundle `dist/main.js`                    |
| `start`     | `znight start`: run the bundle (`--runtime node` or `--runtime bun`)    |
| `test`      | Unit and application tests with `bun test`                              |
| `test:e2e`  | Build, then run the bundle on Node.js and Bun and test it over the wire |
| `typecheck` | `znight generate && tsc --noEmit`                                       |
| `generate`  | Write `src/.znight/container.generated.ts` (`--check` in CI)            |

The applications run on Node.js 24+ or Bun 1.3+ (`npm run dev` works too). Their tests use `bun:test`. From the
repository root, `bun run test:examples` runs the tests of every example.

Every example uses `@znight/core`, `@znight/config` and, except `realtime-chat`, `@znight/observability`. The
sections below name the other packages.

## rest-api

**Bookshelf REST API**: books with a cover image each, stored in PostgreSQL through Drizzle ORM. It is the
reference example of an HTTP service, and of the [recommended data layer](/guide/data-access).

- Drizzle on [PGlite](https://pglite.dev) (PostgreSQL in WebAssembly, no server needed) provided by a
  `@Factory`: async init, migrations at startup, disposal on shutdown.
- A repository behind an interface, injected by interface; domain errors mapped to `404` / `409`.
- Access decisions (`@Public` / `@Authenticated` / `@Roles`) checked at build time and at boot.
- API keys compared in constant time; the caller in a request-scoped provider read through `Lazy<T>`.
- Zod schemas, coerced query parameters, multipart upload with limits, downloads with `ETag` and
  ranges; CORS, security headers and trusted proxies.
- Application events: a `BookAdded` event published by the service, an inline and a detached
  `@OnEvent` listener.
- Logs with request ids, Prometheus metrics, `@Logged` and `@Metric`; graceful shutdown.
- Tests: `TestBed`, repository tests on a fresh migrated database per test, `TestApp`, end to end.

Packages: [`@znight/http`](/packages/http) (`@znight/http/fastify`), [`@znight/events`](/packages/events).
Libraries: Drizzle ORM, PGlite, Zod, Fastify, prom-client.
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/rest-api).

## secure-api

**Notes API**: an API secured end to end without any security package. It is the tested source of
the [Security guide](/guide/security): the recipes of the guide are its files, kept in sync by a test.

- One required access decision per route, deny by default, a guard declaring what it enforces
  ([`ZNIGHT023`](/reference/error-codes#znight023) at build time and at boot).
- JWT access tokens of an OIDC provider: pinned algorithm, issuer, audience, remote key set.
- API keys for a machine client, and password sign-in with signed `__Host-` session cookies for a web front-end,
  on the same routes.
- An ownership policy as a guard, scrypt password hashing, CSRF protection, rate limiting as a route
  decision, signed webhooks over the raw body.
- CORS with credentials, security headers, trusted proxies, `@Secret` configuration and redacted
  logs.

Packages: [`@znight/http`](/packages/http) (built-in `node:http` adapter). Libraries: `jose`,
`rate-limiter-flexible`, Zod. Run `bun scripts/dev-token.ts > /dev/null` once before `bun run dev`: it
creates the development key pair.
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/secure-api).

## storefront-api

**A small shop**: a public catalogue, carts and orders for customers, a back office. It is the
reference example of [`@znight/openapi`](/packages/openapi).

- The OpenAPI 3.1 document is generated from the code: paths and parameters from the routes, bodies
  from Zod and Valibot schemas, responses from annotated return types, descriptions from JSDoc, all
  checked at build time.
- Discriminated unions, generic responses, uploads and binary downloads, a streamed NDJSON export,
  security schemes per controller and route.
- The document is committed (`openapi.json`), served byte for byte with Scalar on `/docs`, and
  checked in CI (`bun run openapi:check`).
- A typed client generated with `openapi-typescript` drives the end-to-end tests; contract tests
  validate every documented response.

Packages: [`@znight/http`](/packages/http) (`@znight/http/hono`), [`@znight/openapi`](/packages/openapi).
Libraries: Hono, Zod, Valibot, `openapi-typescript`, `openapi-fetch`. The API reference is on
`http://localhost:3000/docs` with `bun run dev`.
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/storefront-api).

## uptime-monitor

**An uptime monitor**: endpoints probed on their own schedules, a weekday digest at 08:00 Paris time, a nightly
purge, and a public status page with live results. It is the reference example of
[`@znight/schedule`](/packages/schedule) and the tested source of the [Scheduling guide](/guide/scheduling).

- `@Cron` with time zones and `maxDuration`, `@Interval`, `@Timeout`, all checked at build time.
- Dynamic jobs, one per monitor, added and removed through `SchedulerRegistry`, with user schedules
  validated by the scheduler's own parser.
- A Postgres lock store so that each occurrence runs on exactly one instance; a Redis lock store
  recipe tested against a Redis container.
- Abort signals passed to `fetch`, batches that stop on shutdown, an idempotent outbox.
- Live results over Server-Sent Events (`@Sse`, `EventChannel`, replay with `Last-Event-ID`).
- Deterministic tests on a virtual clock: a daylight saving time switch, two instances sharing one
  database, an instance stopping mid-run.

Packages: [`@znight/http`](/packages/http) (`@znight/http/hono`), [`@znight/schedule`](/packages/schedule).
Libraries: Hono, PGlite, Zod; Testcontainers for `bun run test:integration` (Docker).
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/uptime-monitor).

## product-catalog

**A product catalog on several instances**, whose reads are cached in Redis. It is the reference example of
[`@znight/cache`](/packages/cache), next to the [Caching guide](/guide/caching).

- `@Cacheable` on the reads and `@CacheEvict` on the writes: one product, the pages of the list, and figures that nobody
  evicts. An import evicts its list of products with `CacheManager`.
- One variable chooses between Redis and the memory of the process, another between PostgreSQL and PGlite: `bun run dev` needs
  no server.
- Tests that count the SQL statements, and prove that an instance reading an old product never puts it back after the update of
  another one. They run in memory, then on Redis and PostgreSQL containers.
- Redis may go down: the requests go to the database, and the health check stays green.

Packages: [`@znight/cache`](/packages/cache) (`@znight/cache/redis`), [`@znight/http`](/packages/http).
Libraries: `ioredis`, `pg`, PGlite, Zod; Docker for the two instances.
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/product-catalog).

## realtime-chat

**Chat rooms over WebSockets** with [`@znight/websocket`](/packages/websocket), served by the
`HttpPlugin` server on one port, plus a binary price ticker.

- Gateways with Zod payloads, replies, rooms and broadcasts encoded once.
- The handshake is an HTTP request: the global `AuthGuard` checks an API key, or a single-use ticket for browsers.
- The request scope is the connection.
- A handshake guard (five tabs per user), a message guard reading `@Roles` on one event, access
  decisions checked at build time.
- A raw gateway sending binary frames at the client's pace, with a `4404` close for unknown symbols.
- Tests in memory with `app.connect()` and over the network with `connectWebSocket()`.

Packages: [`@znight/http`](/packages/http), [`@znight/websocket`](/packages/websocket). Libraries: `ws`, Zod.
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/realtime-chat).

## graphql-api

**A book catalog over GraphQL**: books, authors and reviews, with a REST health check next to the endpoint. It is
the reference example of [`@znight/graphql`](/packages/graphql) and the source of the
[GraphQL guide](/guide/graphql).

- The schema is derived from the TypeScript types at build time: enums, `@default` arguments, a generic
  `Page<Book>`, a union, a custom `EmailAddress` scalar, descriptions and deprecations from JSDoc.
- `schema.graphql` is written by the compiler, committed and checked (`znight generate --check`); a
  test proves the served schema is the file, byte for byte.
- Arguments and inputs validated by Zod schemas of the same name (`BAD_USER_INPUT` with the issues),
  domain errors mapped to `CONFLICT` and `NOT_FOUND`.
- Loaders against N+1 queries: one repository call per execution, proven by a test.
- Subscriptions over Server-Sent Events, fed by the injectable `PubSub`.
- One access vocabulary for routes and fields. The access matrix of every root field is a committed snapshot.
- Tests: `TestBed` and `fakeLoader`, operations through the whole HTTP pipeline, build checks, and the production
  build on Node.js and Bun.

Packages: [`@znight/http`](/packages/http) (`@znight/http/hono`), [`@znight/graphql`](/packages/graphql).
Libraries: graphql-js 17, Hono, Zod. With `bun run dev`, GraphiQL is on `http://localhost:3000/graphql`.
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/graphql-api).

## microservice

**Orders microservice**: an HTTP API that stores orders and publishes an `OrderCreated` event, and a
consumer that charges them asynchronously.

- `@Consumer` / `@OnMessage` with validated payloads, `@Retry` with exponential backoff,
  `NonRetryableError`, `@OnError`, a dead-letter queue, idempotent handling.
- The broker chosen by configuration: in memory by default, RabbitMQ with `RABBITMQ_URL`.
- An abstract class as an injectable port, runtime-provided values (`MessageBroker`, `Logger`).
- Logs with request and trace ids, and Prometheus metrics.
- OpenTelemetry context propagated from the HTTP request to the published message and its consumer.
- A custom plugin and a readiness probe.

Packages: [`@znight/http`](/packages/http) (`@znight/http/hono`), [`@znight/messaging`](/packages/messaging).
Libraries: Hono, Zod, amqplib, OpenTelemetry, prom-client.
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/microservice).

## worker

**A background worker**: no HTTP server, only message consumers sending templated e-mails and
generating reports.

- `@Consumer` with concurrency and a custom dead-letter queue, `@Retry` with fixed and exponential
  backoff, `@OnError` to acknowledge expected failures.
- One request scope per message: a `JobContext` provider read through `Lazy<T>`, a request-scoped
  consumer.
- An async `@Factory` with `dispose` (a fake SMTP client connected at boot, closed on shutdown).
- Publishing from a consumer, a publish-only Znight process, custom plugins.
- A graceful shutdown that drains in-flight messages, proven by an end-to-end test.

Packages: [`@znight/messaging`](/packages/messaging). Libraries: Zod, amqplib. Jobs arrive through the broker. To
try it with the in-memory one, run this after a build:

```sh
bun scripts/publish.ts demo | WORKER_STDIN_INBOX=true bun run start
```

[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/worker).

## monorepo

**Provider libraries**: two services sharing providers through a package of the monorepo, without any
module to import.

| Workspace                       | Package                                 | What it is                                                     |
| ------------------------------- | --------------------------------------- | -------------------------------------------------------------- |
| `packages/shared`               | `@znight-examples/shared`               | A source provider library: clock, id generator, user directory |
| `services/users-api`            | `@znight-examples/users-api`            | Users CRUD over HTTP on the Express adapter                    |
| `services/notifications-worker` | `@znight-examples/notifications-worker` | A consumer sending welcome and goodbye notifications           |

What it shows:

- The library opts in from its `package.json` (`"znight": { "library": "source" }`): every service
  depending on it gets its providers, discovered and bound by the compiler.
- Library providers injected by class, interface and abstract class; a service overrides one with
  `@Primary()`, and the override applies inside the library too.
- Request bodies and message payloads validated by the same shared schemas.
- The same library built to JavaScript with its provider manifest, then consumed by a copy of `users-api`.

Packages: [`@znight/http`](/packages/http) (`@znight/http/express`), [`@znight/messaging`](/packages/messaging).
Run each service from its folder: `cd services/users-api && bun run dev`. The compiler guide explains
[provider libraries](/guide/compiler#provider-libraries).
[Source on GitHub](https://github.com/znight-org/znight/tree/main/examples/monorepo).

## Start your own

`znight new` creates a smaller application with the same layout and scripts, and the features you pick. See
[Getting started](/guide/getting-started).
