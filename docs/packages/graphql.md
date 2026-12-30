---
description: "@znight/graphql - GraphQL on graphql-js 17 whose schema is derived from TypeScript types at build time, or read from SDL files and checked against the resolvers: loaders, subscriptions over SSE, route decisions and guards, and drivers for GraphQL Yoga and Apollo Server."
---

# @znight/graphql <Badge type="tip" text="since 0.2.0" />

GraphQL where **your TypeScript types are the schema**. You write resolvers as providers. The compiler
follows the types of their signatures and derives the schema at build time, with descriptions from your
JSDoc. `GraphQLPlugin` serves it on graphql-js 17 through `HttpPlugin`.

- **No duplication.** There is no `@ObjectType` and no `@Field(() => Int)`. Your domain interfaces are
  exposed as they are, and the SDL is an output you can commit.
- **Schema errors at build time.** A type that GraphQL cannot express, a name clash or a loader of the
  wrong type fails the build, with the path from the root field.
- **The same pipeline as HTTP.** The endpoint is an `HttpPlugin` route, on every adapter. CORS, body
  limits, hooks and request scopes apply.
- **The same access control.** The decorators and guards of your routes protect your fields too.

You can also start from SDL files: see [Schema-first](#schema-first).

```sh
npm install @znight/graphql @znight/http graphql
```

`@znight/http` and `graphql` 17 are required peers.

::: tip Guide
This page is the reference. To build a GraphQL API step by step, read the
[GraphQL guide](/guide/graphql); the [`graphql-api` example](/examples#graphql-api) runs the result. The
[package README](../../packages/graphql/README.md) has every detail.
:::

## Quick start

```ts [src/catalog/book.resolver.ts]
import { Args, type ID, type Int, Query, Resolver } from '@znight/graphql'

/** A book of the catalog. */
export interface Book {
  readonly id: ID
  readonly title: string
  /** Year of first publication, `null` when unknown. */
  readonly publishedYear: Int | null
}

@Resolver()
export class BookResolver {
  constructor(private readonly catalog: CatalogService) {}

  /**
   * One book.
   * @param id The id of the book.
   */
  @Query()
  book(@Args('id') id: ID): Promise<Book | null> {
    return this.catalog.find(id)
  }
}
```

```ts [src/main.ts]
import { GraphQLPlugin } from '@znight/graphql'
import { HttpPlugin } from '@znight/http'

import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ port: 3000 }), GraphQLPlugin.configure()],
})
await app.start() // POST /graphql, GET /graphql (queries; GraphiQL in development), SSE subscriptions
```

There is nothing else to configure. The compiler derives this schema:

```graphql
"""
A book of the catalog.
"""
type Book {
  id: ID!
  title: String!

  """
  Year of first publication, `null` when unknown.
  """
  publishedYear: Int
}

type Query {
  """
  One book.
  """
  book(
    """
    The id of the book.
    """
    id: ID!
  ): Book
}
```

## How types map

| TypeScript                                                       | GraphQL                                                     |
| ---------------------------------------------------------------- | ----------------------------------------------------------- |
| `string`, `boolean`, `number`                                    | `String`, `Boolean`, `Float` (`Int` with `number: 'Int'`)   |
| `ID`, `Int`, `Float`, `JSONValue` (aliases of `@znight/graphql`) | `ID`, `Int`, `Float`, `JSON`                                |
| `Date`, `bigint`                                                 | `DateTime` (RFC 3339), `BigInt` (decimal string)            |
| `scalar<T>(name, definition)`                                    | a custom scalar `name` wherever `T` appears                 |
| `enum`, named union of string literals                           | enum                                                        |
| class, interface, named object alias                             | object type (output) or input type (input), never both      |
| `Page<Book>`                                                     | `BookPage` (or the name of an alias)                        |
| named union of object types                                      | union, told apart by class, `__typename` or a literal field |
| arrays (`Set` and `Iterable` in output)                          | lists                                                       |
| `T \| null`, `T \| undefined`, `?`                               | nullable `T`; everything else is non-null                   |

Any other type is [`ZNIGHT060`](/reference/error-codes#znight060), with a hint.

JSDoc completes the types:

| JSDoc                        | Effect                                     |
| ---------------------------- | ------------------------------------------ |
| the comment itself, `@param` | the description of a type, field, argument |
| `@deprecated`, `@default`    | the deprecation, the default value         |
| `@gqlHidden`                 | leaves a property out of the schema        |
| `@gqlName`                   | renames a type                             |

## Resolvers, arguments and loaders

```ts
@Resolver()
export class BookResolver {
  constructor(
    private readonly catalog: CatalogService,
    private readonly events: PubSub<CatalogEvents>,
  ) {}

  /** Books of the catalog, filtered and paginated. */
  @Query()
  books(@Args() filter: BookFilter): Promise<Page<Book>> {
    return this.catalog.list(filter) // each property of BookFilter is an argument
  }

  /** Adds a book to the catalog. */
  @Mutation()
  async addBook(@Args('input', NewBookInput) input: NewBookInput): Promise<Book> {
    const book = await this.catalog.add(input) // validated with the Standard Schema NewBookInput
    await this.events.publish('bookAdded', book)
    return book
  }

  /** Who wrote the book: one batch per execution. */
  @ResolveField()
  author(@Parent() book: Book, @Loader() authors: Loader<AuthorsById>): Promise<Author> {
    return authors.load(book.authorId)
  }
}
```

**Arguments**

| Form                     | Effect                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `@Args()`                | Each property of the type is an argument                                                |
| `@Args('name')`          | One argument                                                                            |
| `@Args('input', Schema)` | Validates and transforms the value; an invalid one is `BAD_USER_INPUT`, with the issues |

`@default` tags and literal parameter defaults are defaults of the schema. A `null` sent by a client
arrives as `undefined` when the type does not accept `null`.

**Loaders**

A loader is a provider implementing `BatchLoad<K, V>`. `@Loader()` injects the DataLoader of the current
execution: there is a new one per operation, and per subscription event. `orderByKeys()` puts rows back in
the order of the keys, and fails the missing ones with `NOT_FOUND`.

## Subscriptions

A `@Subscription` method returns an async iterable, usually from the injectable `PubSub<Events>`:

```ts
@Subscription()
async *bookAdded(@Args('genre') genre: Genre | undefined, @Ctx() ctx: GraphQLContext): AsyncGenerator<Book> {
  for await (const book of this.events.subscribe('bookAdded', { signal: ctx.signal })) {
    if (genre === undefined || book.genre === genre) yield book
  }
}
```

Clients subscribe with GraphQL over SSE:

```sh
curl -N -H 'accept: text/event-stream' -H 'content-type: application/json' \
  -d '{"query":"subscription { bookAdded { title } }"}' http://localhost:3000/graphql
```

- A client that leaves aborts `ctx.signal`.
- On shutdown, the stream ends without `complete`, so clients reconnect to another instance.
- `subscriptions.maxActive` caps the number of streams. Beyond it, the answer is `503`.

The default `PubSub` is in memory, for one instance. Several instances need a shared one, through the
`pubsub` option: see [what the PubSub is for](/guide/graphql#pubsub) and the
[Redis recipe](/guide/graphql#custom-pubsub).

## Access control

```ts
GraphQLPlugin.configure({
  guards: [AccessGuard], // implements GraphQLGuard: canResolve(ctx: ResolverContext)
  http: { meta: [Public.meta()] }, // the endpoint is open; decisions are taken per field
})
```

- **Decisions.** Route decorators such as `@Public()` or `@Roles([...])` work on a resolver class or
  method. When their group is required, every root field needs one: the build checks it
  ([`ZNIGHT023`](/reference/error-codes#znight023)), and the boot checks that a guard enforces it.
- **Guards.** Global guards run on root fields, and on field resolvers that carry a decision.
  `@UseGuard` adds guards to a class or a method. Only `true` lets the field through: any other value gives a
  `FORBIDDEN` error on that field.

See [Protect fields](/guide/graphql#authorization).

## Plugin options

| Option          | Default                | Description                                                                 |
| --------------- | ---------------------- | --------------------------------------------------------------------------- |
| `path`          | `'/graphql'`           | Endpoint path, under the `HttpPlugin` prefix                                |
| `http`          | `{}`                   | `{ meta, guards, bodyLimit, get }`, or `false` for no transport             |
| `guards`        | `[]`                   | Global GraphQL guards                                                       |
| `errorMappers`  | `[]`                   | `GraphQLErrorMapper`s, tried in order ([errors](#errors))                   |
| `resultMappers` | `[]`                   | `GraphQLResultMapper`s ([errors as data](/guide/graphql#errors-as-data))    |
| `exposeErrors`  | `false`                | Sends the messages of unexpected errors                                     |
| `introspection` | off in production      | Off: introspection is rejected and suggestions are hidden                   |
| `graphiql`      | on in development      | GraphiQL, or the IDE of the driver, on `GET path`, for browsers             |
| `limits`        | below                  | Request limits                                                              |
| `documentCache` | `1000`                 | Parsed and validated documents kept                                         |
| `subscriptions` | below                  | Caps and buffers, or `false`                                                |
| `pubsub`        | a `MemoryPubSub`       | The `PubSub` of the application                                             |
| `enforcement`   | `'error'`              | A field decision that no guard enforces fails the boot; `'warn'` only warns |
| `driver`        | the built-in transport | Another GraphQL server for the schema ([drivers](#drivers))                 |

- `http`: `bodyLimit` is `'100kb'` and `get` is `true` by default.
- `introspection` and `graphiql` follow `NODE_ENV`: respectively not `production`, and `development`.
- `limits`: `maxTokens` 2000, `maxDepth` 12, `maxAliases` 30, `maxDirectives` 50. `false` disables one.
- `documentCache` keeps the most recently used texts of at most 128 KiB, and 8 MiB in all.
- `subscriptions`: `maxActive` 10 000 and `bufferSize` 100, plus `heartbeat` and `maxDuration`.

The plugin instance exposes `schema`, `printSchema()`, `execute(request)`, `subscribe(request)`,
`pubsub` and `activeSubscriptions`, for custom transports and for controllers that call GraphQL. `engine`
is what [drivers](#drivers) call.

## Drivers

The built-in HTTP and SSE endpoint is the default, and the fastest. A driver serves the same schema with
another GraphQL server, inside the `HttpPlugin` pipeline. Your resolvers, guards, loaders and tests do not
change, because the Znight engine still executes the operations
([RFC 0009](../../rfcs/0009-graphql-drivers.md)).

```ts
import { GraphQLPlugin } from '@znight/graphql'
import { yogaDriver } from '@znight/graphql/yoga'

GraphQLPlugin.configure({ driver: yogaDriver({ plugins: [] }) }) // Envelop and Yoga plugins
```

| Entry                    | Driver                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `@znight/graphql`        | The built-in transport; `GraphQLDriver` and `GraphQLEngine` to write your own              |
| `@znight/graphql/yoga`   | `yogaDriver()` and `yogaContext()`, for GraphQL Yoga 6 (`npm install graphql-yoga`)        |
| `@znight/graphql/apollo` | `apolloDriver()` and `apolloContext()`, for Apollo Server 6 (`npm install @apollo/server`) |

The Apollo driver has no subscriptions, because Apollo Server does not serve them over HTTP.
`describeDriverConformance()` of `@znight/graphql/testing` runs the scenarios every driver passes. See
[Choose a driver](/guide/graphql#drivers), then serve the schema with [GraphQL Yoga](/guide/graphql#yoga) or
[Apollo Server](/guide/graphql#apollo).

## Errors

What a resolver throws, and what the client gets:

| Thrown                                            | Sent                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------- |
| `GraphQLException(message, { code, extensions })` | as is                                                                        |
| an error that an `errorMappers` entry handles     | what the mapper returns                                                      |
| an `HttpException`                                | its message, with a code from its status: `UNAUTHENTICATED`, `NOT_FOUND`...  |
| anything else                                     | `Unexpected error.` with `INTERNAL_SERVER_ERROR`; logged with the request id |

An invalid request has the code `GRAPHQL_PARSE_FAILED`, `GRAPHQL_VALIDATION_FAILED`, `BAD_USER_INPUT` or
`QUERY_TOO_COMPLEX`.

Errors that a client is expected to handle can be **data** instead. The field returns a union such as
`Book | NotFoundRejection`, and a `GraphQLResultMapper` turns the error into one of its members. See
[Return errors as data](/guide/graphql#errors-as-data).

## Testing

```ts
import { executeOperation, fakeLoader, subscribeOperation } from '@znight/graphql/testing'

const res = await executeOperation(app, { query: '{ books { total } }' }) // through app.inject()
expect(res.status).toBe(200)
expect(res.errors).toBeUndefined()

await using events = await subscribeOperation(app, { query: 'subscription { bookAdded { title } }' })

const authors = fakeLoader<AuthorsById>({ a1: herbert }) // for TestBed unit tests of resolvers
```

`TestApp` boots the resolvers with their guards and loaders. See
[Test GraphQL code](/guide/graphql#testing).

## The SDL artifact

```ts [znight.config.ts]
import graphql from '@znight/graphql/compiler'
import type { ZnightOptions } from '@znight/compiler'

export default {
  extensions: [graphql.configure({ sdl: 'schema.graphql' })],
} satisfies ZnightOptions
```

The compiler writes `schema.graphql` next to your sources. Commit it, and schema changes show up in pull
requests. `znight generate --check` fails when it is stale.

The other option of the extension, `number: 'Int'`, maps `number` to `Int` instead of `Float`.

## Schema-first

When your `.graphql` files are the contract, `graphql.configure({ schema: 'src/**/*.graphql' })` makes
them the schema. The runtime is the same.

- **Binding by name**, as in NestJS: a `@Query()` method by its name, a type field with
  `@Resolver('Book')` and `@ResolveField()`.
- **Checked at build time**: every field has a resolver, and every signature conforms to the SDL
  ([`ZNIGHT068`](/reference/error-codes#znight068)).
- **Types**: the `typescript` output of GraphQL Code Generator passes the checks as is.
- **Supported SDL**: interfaces, `extend`, `@specifiedBy`, and custom scalars bound by name to
  `scalar<T>()` declarations.

See [Schema-first](/guide/graphql#schema-first) in the guide and
[RFC 0007](../../rfcs/0007-graphql-schema-first.md).

## Limitations

These are not supported in this version. Some are [considered](/roadmap#considered):

- GraphQL interfaces in code-first (use unions, or the schema-first mode);
- `graphql-ws` subscriptions, `@defer` and `@stream`;
- trusted documents, cost analysis and federation.

## Diagnostics

| Code                                            | When                                                                                           |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [`ZNIGHT060`](/reference/error-codes#znight060) | A TypeScript type without GraphQL mapping, a resolver without return type                      |
| [`ZNIGHT061`](/reference/error-codes#znight061) | Name conflicts, reserved or invalid names, a field resolver changing a property's type         |
| [`ZNIGHT062`](/reference/error-codes#znight062) | Resolver structure: no `@Parent()`, a subscription without async iterable, no `@Query`...      |
| [`ZNIGHT063`](/reference/error-codes#znight063) | Input position: a type used as input and output, getters or unions in inputs, invalid defaults |
| [`ZNIGHT064`](/reference/error-codes#znight064) | Union members that cannot be told apart at runtime                                             |
| [`ZNIGHT065`](/reference/error-codes#znight065) | Loaders: not `Loader<L>`, not a `BatchLoad`, a batch returning the wrong number of values      |
| [`ZNIGHT066`](/reference/error-codes#znight066) | Boot: invalid metadata, schema or options, `HttpPlugin` missing                                |
| [`ZNIGHT067`](/reference/error-codes#znight067) | Schema-first: the SDL files cannot be read, parsed or validated                                |
| [`ZNIGHT068`](/reference/error-codes#znight068) | Schema-first: a field without resolver, a signature not conforming to the SDL                  |

Shared codes also apply: [`ZNIGHT001`](/reference/error-codes#znight001) (a dependency, guard or
loader without provider), [`ZNIGHT005`](/reference/error-codes#znight005) (decorator usage),
[`ZNIGHT023`](/reference/error-codes#znight023) (field decisions).
