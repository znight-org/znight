---
description: What is planned for Znight without a date (a Redis store for the cache, a build-time check of Cron Triggers, Service Bus sessions), what is considered, what is deliberately not planned, and what each release brought, from 0.1 to 0.9.
---

# Roadmap

What comes next, what will not come, and what each release brought.

Znight is on npm, every `@znight/*` package under one version. Until 1.0, a minor version may change APIs: each
package's `CHANGELOG.md` lists every change. Significant features are designed in public, as [RFCs](#rfcs), before
they are implemented.

## Planned, without a date {#planned}

### Redis for `@znight/cache` {#znight-cache}

[`@znight/cache`](/packages/cache) keeps the results of your methods in the memory of each process. Next, a Redis store,
so that every instance shares the entries and the evictions, and a codec for the values that JSON loses
([RFC 0017](../rfcs/0017-cache.md), milestone 2). Until then, you can write a [store of your own](/packages/cache#stores).

### Cron Triggers checked at build time {#znight-cloudflare}

[`@znight/cloudflare`](/packages/cloudflare) runs your application on [Cloudflare Workers](/guide/cloudflare-workers). The
compiler will read `wrangler.jsonc`, and report a `@Cron()` job that no trigger covers
([RFC 0016](../rfcs/0016-cloudflare-workers.md), milestone 3).

### Messaging drivers

Session receivers for the Azure Service Bus driver, to process messages in order
([RFC 0014](../rfcs/0014-messaging-drivers.md)).

## Considered, not scheduled {#considered}

These have no date. If you need one, say so in an issue or a discussion on
[GitHub](https://github.com/znight-org/znight): real use cases move an item up.

| Area      | Ideas                                                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------- |
| HTTP      | A `znight routes` command listing every route with its decision and guards; encrypted cookies             |
| HTTP      | Server-Sent Events fanned out across instances; a hook measuring the lifetime of event streams            |
| Events    | Listeners that run after a transaction commits; events relayed to a broker; a limit on detached listeners |
| WebSocket | Rooms shared across instances; a client generated from the metadata; an AsyncAPI document                 |
| GraphQL   | Interfaces in code-first; custom directives in schema-first; `graphql-ws`; `@defer` and `@stream`         |
| GraphQL   | Trusted documents; query cost analysis; federation; a span per resolver                                   |
| Testing   | Type-checked mocks of interfaces: today, `mocks.get<BookRepository>('BookRepository')` is a string lookup |
| Security  | A `@znight/security` package, on the conditions below                                                     |

### `@znight/security` {#znight-security}

Security lives in `@znight/http` and in the recipes of the [Security guide](/guide/security). A package will be
proposed when **two** of these conditions hold
([RFC 0001](../rfcs/0001-security.md#8-when-to-reconsider-znightsecurity-v02-or-later)):

- three or more real applications carry the same authenticator and guard code, copied from the guide;
- users ask for features that need types owned by the framework, such as a principal propagated to message
  consumers, or OIDC login with sessions;
- the project has a security policy, private advisories, and a second maintainer able to triage.

It would extract the recipes, and would not change the route decision API.

## Not planned {#not-planned}

Some things are left out on purpose.

- **An ORM, or SQL decorators.** There will be no `@Entity()`, no `@Column()`, no SQL strings in decorators.
  Decorators in Znight describe wiring and transport. The schema and the queries belong to the library you choose
  ([Data access](/guide/data-access)).
- **Sessions and MVC.** No session store, no `@Session()`, no view rendering. Signed cookies are built in, and the
  [Security guide](/guide/security#csrf) shows cookie sessions for a web front-end.
- **Modules and runtime reflection.** The compiler resolves the graph, in one flat container. This is the design,
  not a gap.

## Released {#released}

### 0.9: a generated entry point {#v0-9}

<a id="generated-application-entry"></a>

The generated module exports `createApplication()`, so `main.ts` no longer handles the metadata
([RFC 0015](../rfcs/0015-bootstrap-api.md)). Breaking: the exported metadata is now named `metadata`, which matters
to your tests.

0.9.1 adds the `ignoredDirectives` option of schema-first GraphQL, and accepts the types of Bun's own modules
(`SQL` from `bun`) as injection tokens.

0.9.2 only updates dependencies.

0.9.3 is about speed and safety:

- Routes with guards, interceptors or CORS cost a third to a half less framework time per request. Startup and
  compilation are faster too.
- Path-scoped middleware, GraphQL guards and secret loaders are stricter with unexpected input.
- Hono 5 is accepted, next to Hono 4.

0.9.4 opens Znight to more platforms:

- **[Cloudflare Workers](/guide/cloudflare-workers)**: `@znight/cloudflare` runs your application there, with its
  bindings and its `@Cron()` jobs ([RFC 0016](../rfcs/0016-cloudflare-workers.md)).
- **[`bunAdapter()`](/packages/http#adapters)** serves your routes with `Bun.serve()`, without a framework in between.
- **The [Apollo Server driver](/guide/graphql#apollo)**: `@znight/graphql/apollo` serves your GraphQL schema with Apollo
  Server 6, on every adapter ([RFC 0009](../rfcs/0009-graphql-drivers.md)).
- **[`runDue()`](/packages/schedule#external-schedulers)** lets another scheduler run your `@Cron()` jobs.

0.9.5 is about answering faster:

- **[Method caching](/guide/caching)**: `@znight/cache` keeps the results of your methods, with keys checked at build
  time ([RFC 0017](../rfcs/0017-cache.md)).
- **[Compression](/guide/http#compression)**: `HttpPlugin` can send JSON and text with gzip, on every adapter.

### 0.8: more brokers, more secret stores {#v0-8}

- Messaging drivers for [NATS JetStream](/packages/messaging#nats-jetstream),
  [Azure Service Bus](/packages/messaging#azure-service-bus) and
  [Redis Streams](/packages/messaging#redis-streams).
- A public [driver contract](/packages/messaging#writing-your-own-driver) and its conformance kit, to write your own
  ([RFC 0014](../rfcs/0014-messaging-drivers.md)).
- Secrets from [Azure Key Vault](/packages/config#azure-key-vault) and [OCI Vault](/packages/config#oci-vault)
  ([RFC 0013](../rfcs/0013-config-secret-managers.md)).

### 0.7: Google Cloud and error reporting {#v0-7}

- The [`error:report` hook](/guide/plugins#report-errors-error-report): one listener sends every failure to Sentry
  or the like.
- A [Google Cloud Pub/Sub](/packages/messaging#pubsub) driver ([RFC 0012](../rfcs/0012-messaging-pubsub.md)), and
  secrets from [Google Cloud Secret Manager](/packages/config#gcp-secret-manager).
- `fastifyAdapter({ instance })` works with an instance that has its own not-found handler.
- Readable one-line logs in development.

### 0.6: `@znight/websocket` {#v0-6}

WebSocket gateways on the HTTP server: validated events, replies, rooms, broadcasts, backpressure and rate limits.
The handshake goes through the guards and the access decisions of your routes. It uses `ws` on Node.js, and
`Bun.serve()` on Bun.

[Package](/packages/websocket) · [Guide](/guide/websockets) · [Example](/examples#realtime-chat) ·
[RFC 0003](../rfcs/0003-websocket.md)

### 0.5: `@znight/events` {#v0-5}

Application events, in the spirit of Spring and Micronaut. Events are classes, and listeners are methods marked
`@OnEvent()`, found and checked at build time. They run inline, in the publisher's scope, or detached, after the
publication.

[Package](/packages/events) · [Guide](/guide/events) · [RFC 0011](../rfcs/0011-application-events.md)

### 0.4: custom parameter decorators {#v0-4}

Your own `@CurrentUser()`, defined once with `createParamDecorator`, for HTTP routes, GraphQL fields and message
handlers. Its uses are checked at build time.

[Guide](/guide/custom-parameters) · [RFC 0010](../rfcs/0010-custom-parameter-decorators.md)

### 0.3: GraphQL drivers {#v0-3}

`@znight/graphql/yoga` serves your schema with GraphQL Yoga, on every adapter. The built-in transport stays the
default. `HttpPlugin` gains `onHttpDrain()`, so that plugins end their streams on shutdown.

[Guide](/guide/graphql#drivers) · [RFC 0009](../rfcs/0009-graphql-drivers.md)

### 0.2: `@znight/graphql` {#v0-2}

GraphQL whose schema comes from your TypeScript types, derived and checked at build time. It has subscriptions over
Server-Sent Events, loaders, and the access control of your HTTP routes. 0.2.1 added:

- **schema-first**: your `.graphql` files are the schema, and the compiler checks the resolvers against it
  ([RFC 0007](../rfcs/0007-graphql-schema-first.md));
- **errors as data**: an error becomes a member of the field's union
  ([RFC 0008](../rfcs/0008-graphql-errors-as-data.md)).

[Package](/packages/graphql) · [Guide](/guide/graphql) · [RFC 0005](../rfcs/0005-graphql.md)

### 0.1: the first release {#v0-1}

Ten packages, on Node.js 24+ and Bun 1.3+: [`core`](/packages/core), [`compiler`](/packages/compiler),
[`http`](/packages/http), [`openapi`](/packages/openapi), [`messaging`](/packages/messaging),
[`schedule`](/packages/schedule), [`config`](/packages/config), [`observability`](/packages/observability),
[`testing`](/packages/testing) and [`cli`](/packages/cli).

Security came with `@znight/http`: access decisions checked at build time and at boot, CORS, security headers and
trusted proxies.

## RFCs {#rfcs}

The design documents live in [`rfcs/`](../rfcs/README.md).

| RFC                                                 | Title                                     | Status                                            |
| --------------------------------------------------- | ----------------------------------------- | ------------------------------------------------- |
| [0001](../rfcs/0001-security.md)                    | Security (route decisions, CORS, headers) | Implemented (0.1.0)                               |
| [0002](../rfcs/0002-openapi.md)                     | `@znight/openapi`                         | Implemented (0.1.0)                               |
| [0003](../rfcs/0003-websocket.md)                   | `@znight/websocket`                       | Implemented (0.6.0)                               |
| [0004](../rfcs/0004-schedule.md)                    | `@znight/schedule`                        | Implemented (0.1.0)                               |
| [0005](../rfcs/0005-graphql.md)                     | `@znight/graphql`                         | Implemented (0.2.0)                               |
| [0006](../rfcs/0006-http-cookies-sse.md)            | HTTP cookies and Server-Sent Events       | Implemented (0.1.0)                               |
| [0007](../rfcs/0007-graphql-schema-first.md)        | Schema-first GraphQL                      | Implemented (0.2.1)                               |
| [0008](../rfcs/0008-graphql-errors-as-data.md)      | Errors as data in `@znight/graphql`       | Implemented (0.2.1)                               |
| [0009](../rfcs/0009-graphql-drivers.md)             | GraphQL drivers                           | Implemented (0.3.0), Apollo Server driver (0.9.4) |
| [0010](../rfcs/0010-custom-parameter-decorators.md) | Custom parameter decorators               | Implemented (0.4.0)                               |
| [0011](../rfcs/0011-application-events.md)          | Application events (`@znight/events`)     | Implemented (0.5.0)                               |
| [0012](../rfcs/0012-messaging-pubsub.md)            | Pub/Sub driver (`@znight/messaging`)      | Implemented (0.7.3)                               |
| [0013](../rfcs/0013-config-secret-managers.md)      | Secret-store loaders (`@znight/config`)   | Implemented (0.8.0)                               |
| [0014](../rfcs/0014-messaging-drivers.md)           | Messaging drivers (`@znight/messaging`)   | Implemented (0.8.0), Service Bus sessions planned |
| [0015](../rfcs/0015-bootstrap-api.md)               | Generated application entry               | Implemented (0.9.0)                               |
| [0016](../rfcs/0016-cloudflare-workers.md)          | Cloudflare Workers (`@znight/cloudflare`) | Milestones 1 and 2 (0.9.4), 3 planned             |
| [0017](../rfcs/0017-cache.md)                       | Method caching (`@znight/cache`)          | Milestone 1 (0.9.5), 2 planned                    |
