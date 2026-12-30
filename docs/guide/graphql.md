---
description: Build a GraphQL API with Znight - types as the schema, resolvers, validated arguments, loaders against N+1 queries, subscriptions over SSE and a PubSub shared across instances, access control, errors, tests, production settings, GraphQL drivers, serving the schema with GraphQL Yoga (yogaDriver) or Apollo Server (apolloDriver).
---

# GraphQL

With `@znight/graphql`, **your TypeScript types are the schema**. The compiler reads them at build time:

```ts
import { Args, type ID, Query, Resolver } from '@znight/graphql'

export interface Book {
  readonly id: ID
  readonly title: string
}

@Resolver()
export class BookResolver {
  constructor(private readonly catalog: CatalogService) {}

  @Query()
  book(@Args('id') id: ID): Promise<Book | null> {
    return this.catalog.find(id)
  }
}
```

gives this schema, without any other declaration:

```graphql
type Book {
  id: ID!
  title: String!
}

type Query {
  book(id: ID!): Book
}
```

This guide builds a book catalog step by step. You can run the result: it is the
[`graphql-api` example](/examples#graphql-api). Its
[resolvers](../../examples/graphql-api/src/catalog/book.resolver.ts) and its
[schema](../../examples/graphql-api/schema.graphql) show where you are going.

- **You already have `.graphql` files?** Read [Schema-first](#schema-first).
- **You need an option or a rule?** See the [package reference](/packages/graphql).

## Set up {#setup}

```sh
npm install @znight/core @znight/http @znight/graphql graphql
npm install -D @znight/compiler vite
```

`GraphQLPlugin` needs `HttpPlugin`, which serves its endpoint:

```ts [src/main.ts]
import { GraphQLPlugin } from '@znight/graphql'
import { HttpPlugin } from '@znight/http'

import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ port: 3000 }), GraphQLPlugin.configure()],
})
await app.start()
```

That is all: the compiler finds the package by itself. In development, open `http://localhost:3000/graphql` in a
browser to use GraphiQL.

## Describe the data {#types}

Write the types that you would write anyway:

```ts [src/catalog/book.ts]
import type { ID, Int } from '@znight/graphql'

/** A book of the catalog. */
export interface Book {
  readonly kind: 'book'
  readonly id: ID
  readonly title: string
  /** Year of first publication, `null` when unknown. */
  readonly publishedYear: Int | null
  readonly genre: Genre
  readonly tags: readonly string[]
  readonly createdAt: Date
  /** @deprecated Use `tags`. */
  readonly category?: string
  /** @gqlHidden Exposed as `author` by BookResolver. */
  readonly authorId: ID
}

/** Literary genres. */
export enum Genre {
  Fantasy = 'fantasy',
  ScienceFiction = 'science-fiction',
  Mystery = 'mystery',
}

export interface Author {
  readonly kind: 'author'
  readonly id: ID
  readonly name: string
}

/** A page of results. */
export interface Page<T> {
  readonly items: readonly T[]
  readonly total: Int
  readonly hasMore: boolean
}

/** Sort orders of the book list. */
export type BookSort = 'title' | 'newest'

/** A search hit: told apart at runtime by `kind`. */
export type SearchResult = Book | Author
```

How they become GraphQL types:

| In TypeScript                                    | In GraphQL                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `string`                                         | `String!`. A field is non-null by default                         |
| `string \| null`, `string \| undefined`, `name?` | `String`, nullable                                                |
| `number`                                         | `Float!`. Import `Int` for an integer                             |
| `Date`, `bigint`                                 | `DateTime`, `BigInt`                                              |
| `readonly string[]`                              | `[String!]!`                                                      |
| An `enum`, or a named union of strings           | An enum                                                           |
| `Page<Book>`                                     | `BookPage`. For another name: `export type BookList = Page<Book>` |
| A named union of objects                         | A union                                                           |
| JSDoc comments                                   | Descriptions, and `@deprecated`                                   |

- **`Int`, `ID` and `Float` are plain aliases** of `number` and `string`: your values need no conversion.
- **For a union, the members must be told apart** at runtime. Give them a property with a different value, like `kind`
  here, or a `__typename`. Exported classes also work.
- **Two tags change the schema**: `@gqlHidden` leaves a property out, and `@gqlName` renames a type.
- **For another type**, declare a scalar with `scalar<T>('Name', { serialize, parseValue })`. The reference has
  [all the rules](/packages/graphql#how-types-map).

What GraphQL cannot express fails the build. The error shows the property, and which query reaches it:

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

## Write resolvers {#resolvers}

A resolver is a provider: it injects your services through its constructor.

```ts [src/catalog/book.resolver.ts]
import { Args, type ID, Query, Resolver } from '@znight/graphql'

import type { BookFilter } from './book.args.js'
import type { Book, Page, SearchResult } from './book.js'
import { CatalogService } from './catalog.service.js'

@Resolver()
export class BookResolver {
  constructor(private readonly catalog: CatalogService) {}

  /** Books of the catalog, filtered and paginated. */
  @Query()
  books(@Args() filter: BookFilter): Promise<Page<Book>> {
    return this.catalog.list(filter)
  }

  /**
   * One book.
   * @param id The id of the book.
   */
  @Query()
  book(@Args('id') id: ID): Promise<Book | null> {
    return this.catalog.find(id)
  }

  /** Books whose title, and authors whose name, contain the text. */
  @Query()
  search(@Args('text') text: string): Promise<readonly SearchResult[]> {
    return this.catalog.search(text)
  }
}
```

**Always write the return type.** The compiler reads it, and does not infer it.

**Keep resolvers thin.** Put the logic in services, which your controllers, consumers and jobs can also use.

## Arguments and validation {#arguments}

```ts [src/catalog/book.args.ts]
import type { Int } from '@znight/graphql'

import type { BookSort, Genre } from './book.js'

/** Criteria of `Query.books`: each property becomes an argument. */
export interface BookFilter {
  /** Case-insensitive search in titles. */
  readonly search?: string
  readonly genre?: Genre
  /** @default "title" */
  readonly sort?: BookSort
  /** @default 20 */
  readonly limit?: Int
}
```

With `@Args() filter: BookFilter`, each property is an argument of the query:

```graphql
books(search: String, genre: Genre, sort: BookSort = title, limit: Int = 20): BookPage!
```

With `@Args('id')`, the parameter is one argument.

::: tip `null` becomes `undefined`
If a client sends `null` for `limit`, the resolver receives `undefined`, because the type of `limit` does not accept
`null`. A value always matches its declared type.
:::

### Validate an input {#validation}

GraphQL only checks types. To check more, such as the format of an ISBN, write a schema with the same name as the
type. Any [Standard Schema](https://standardschema.dev) library works:

```ts [src/catalog/book.inputs.ts]
import type { Int, StandardSchemaV1 } from '@znight/graphql'
import { z } from 'zod'

import { Genre } from './book.js'

/** A new book. The interface is the GraphQL input type, the schema of the same name validates it. */
export interface NewBookInput {
  readonly title: string
  readonly isbn: string
  readonly authorId: string
  readonly genre: Genre
  readonly publishedYear?: Int | null | undefined
}

export const NewBookInput: StandardSchemaV1<unknown, NewBookInput> = z.object({
  title: z.string().trim().min(1, 'A title is required'),
  isbn: z.string().regex(/^\d{13}$/, 'An ISBN has 13 digits'),
  authorId: z.string(),
  genre: z.enum(Genre),
  publishedYear: z.number().int().max(2100, 'Not published yet').nullish(),
})
```

```ts
@Mutation()
async addBook(@Args('input', NewBookInput) input: NewBookInput): Promise<Book> {
  return this.catalog.add(input) // the schema output: trimmed title, checked ISBN
}
```

A rejected value gives a `BAD_USER_INPUT` error, whose `extensions.issues` lists the problems.

**A type is either an output or an input.** When you need the same shape for both, extend it:
`export interface MoneyInput extends Money {}`.

## Batch with loaders {#loaders}

A list of twenty books should not run twenty queries to find their authors. A **loader** collects the ids asked during
an operation, and loads them all at once:

```ts [src/catalog/authors-by-id.loader.ts]
import { Injectable } from '@znight/core'
import { type BatchLoad, type ID, orderByKeys } from '@znight/graphql'

import { AuthorRepository } from './author.repository.js'
import type { Author } from './book.js'

@Injectable()
export class AuthorsById implements BatchLoad<ID, Author> {
  constructor(private readonly authors: AuthorRepository) {}

  async load(ids: readonly ID[]): Promise<readonly (Author | Error)[]> {
    return orderByKeys(ids, await this.authors.findMany(ids), author => author.id)
  }
}
```

```ts
/** Who wrote the book: one repository call per execution, whatever the number of books. */
@ResolveField()
author(@Parent() book: Book, @Loader() authors: Loader<AuthorsById>): Promise<Author> {
  return authors.load(book.authorId)
}
```

- **`@ResolveField()`** adds the field `author` to `Book`, the type of the `@Parent()` parameter.
- **`load()` must return one value per key, in the same order.** `orderByKeys()` does it for you, and gives a
  `NOT_FOUND` error for a missing key.
- **`@Loader()`** gives a new cache to each operation, so nothing is shared between two requests.

## Stream with subscriptions {#subscriptions}

A subscription is a method that returns events as they come. It listens to the injectable `PubSub`, where your
mutations publish:

```ts [src/catalog/catalog.events.ts]
import type { Book } from './book.js'

/** Topics of the application PubSub and their payloads. */
export interface CatalogEvents {
  bookAdded: Book
}
```

```ts
@Resolver()
export class BookResolver {
  constructor(
    private readonly catalog: CatalogService,
    private readonly events: PubSub<CatalogEvents>,
  ) {}

  @Mutation()
  async addBook(@Args('input', NewBookInput) input: NewBookInput): Promise<Book> {
    const book = await this.catalog.add(input)
    await this.events.publish('bookAdded', book)
    return book
  }

  /** Books added from now on, optionally of one genre. */
  @Subscription()
  async *bookAdded(@Args('genre') genre: Genre | undefined, @Ctx() ctx: GraphQLContext): AsyncGenerator<Book> {
    for await (const book of this.events.subscribe('bookAdded', { signal: ctx.signal })) {
      if (genre === undefined || book.genre === genre) yield book
    }
  }
}
```

Clients subscribe with Server-Sent Events. It is plain HTTP: you need no WebSocket server, and it goes through your
proxies.

```sh
curl -N -H 'accept: text/event-stream' -H 'content-type: application/json' \
  -d '{"query":"subscription { bookAdded(genre: Fantasy) { title } }"}' http://localhost:3000/graphql
```

### What the PubSub is for {#pubsub}

The code that adds a book does not know who is listening. The `PubSub` links them: any provider publishes on a topic,
and every open subscription to this topic receives the event.

```txt
mutation addBook ─┐                                          ┌─▶ stream of client 1: bookAdded
@Cron job ────────┼─▶ publish('bookAdded', book) ─▶ PubSub ──┼─▶ stream of client 2: bookAdded
message consumer ─┘                                          └─▶ stream of client 3: bookAdded(genre: Fantasy)
```

Two rules when you write a subscription:

- **Pass `ctx.signal` to `subscribe()`.** It aborts when the client leaves or when the application stops.
  Otherwise, the subscription stays open until the next event.
- **Call `subscribe()` before the first `await`.** You then miss no event published after the client is connected.

And two things to know:

- **Nothing is stored.** A client receives the events published while it is connected. After a reconnection, it must
  query the current state again.
- **A slow client is disconnected.** The server keeps at most 100 events per subscriber (`subscriptions.bufferSize`).
  Above, the subscription ends with a `SUBSCRIPTION_OVERFLOW` error.

### One instance or several {#pubsub-instances}

The default `PubSub` lives in the memory of the process. With several instances, an event only reaches the clients
connected to the instance that published it.

To reach them all, share the events through a server: Redis, NATS, Postgres `LISTEN`/`NOTIFY`, or your broker. Extend
the `PubSub` class, and pass your instance to the `pubsub` option. Your resolvers do not change.

### Write your own PubSub {#custom-pubsub}

This one uses Redis, with [ioredis](https://github.com/redis/ioredis). Copy it, or use it as a model for another
server. It needs two connections, because a Redis connection that listens cannot do anything else. The file,
[`redis-pubsub.ts`](../../packages/graphql/test/recipes/redis-pubsub.ts), is tested in the repository.

```ts [src/graphql/redis-pubsub.ts]
import type { SubscribeOptions } from '@znight/graphql'

import { GraphQLErrorCode, GraphQLException, PubSub } from '@znight/graphql'
import { EventChannel } from '@znight/http'

/** The connection that publishes (an ioredis `Redis` fits). */
export interface RedisPublisher {
  publish(channel: string, message: string): Promise<unknown>
}

/** A connection dedicated to subscriptions (another ioredis `Redis`, e.g. `publisher.duplicate()`). */
export interface RedisSubscriber {
  subscribe(channel: string): Promise<unknown>
  unsubscribe(channel: string): Promise<unknown>
  on(event: 'message', listener: (channel: string, message: string) => void): unknown
}

export interface RedisPubSubOptions {
  readonly publisher: RedisPublisher
  readonly subscriber: RedisSubscriber
  /** Prefix of the Redis channels, so that applications can share a Redis. Default `'graphql:'`. */
  readonly prefix?: string
  /** Events buffered per subscriber; one that falls further behind ends with SUBSCRIPTION_OVERFLOW. Default 100. */
  readonly bufferSize?: number
}

/**
 * Every instance publishes to Redis and subscribes to the Redis channels its own subscribers need,
 * once per topic, then fans each message out to them. Payloads travel as JSON.
 */
export class RedisPubSub<Events extends object = Record<string, unknown>> extends PubSub<Events> {
  readonly #publisher: RedisPublisher
  readonly #subscriber: RedisSubscriber
  readonly #prefix: string
  readonly #bufferSize: number
  /** The local subscribers of each Redis channel. */
  readonly #channels = new Map<string, Set<EventChannel<unknown>>>()
  #closed = false

  constructor(options: RedisPubSubOptions) {
    super()
    this.#publisher = options.publisher
    this.#subscriber = options.subscriber
    this.#prefix = options.prefix ?? 'graphql:'
    this.#bufferSize = options.bufferSize ?? 100
    this.#subscriber.on('message', (channel, message) => this.#deliver(channel, message))
  }

  async publish<K extends keyof Events & string>(topic: K, payload: Events[K]): Promise<void> {
    await this.#publisher.publish(this.#prefix + topic, JSON.stringify(payload))
  }

  subscribe<K extends keyof Events & string>(
    topic: K,
    options: SubscribeOptions = {},
  ): AsyncIterableIterator<Events[K]> {
    // a bounded queue per subscriber, closed when the signal aborts (client gone, shutdown)
    const events = new EventChannel<Events[K]>({
      capacity: this.#bufferSize,
      overflow: 'drop-newest',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    if (this.#closed) events.close()
    else this.#add(this.#prefix + topic, events as EventChannel<unknown>)
    const iterator = events[Symbol.asyncIterator]()
    return {
      next: () => iterator.next(),
      return: () => {
        events.close()
        return Promise.resolve({ done: true, value: undefined })
      },
      [Symbol.asyncIterator]() {
        return this
      },
    }
  }

  /** Ends every subscription and unsubscribes from Redis. The connections are yours to close. */
  close(): void {
    this.#closed = true
    for (const subscribers of [...this.#channels.values()]) {
      for (const events of [...subscribers]) events.close()
    }
  }

  #add(channel: string, events: EventChannel<unknown>): void {
    let subscribers = this.#channels.get(channel)
    if (subscribers === undefined) {
      const created = new Set<EventChannel<unknown>>()
      subscribers = created
      this.#channels.set(channel, created)
      // the first local subscriber of the topic: listen to its Redis channel
      this.#subscriber.subscribe(channel).catch((error: unknown) => {
        for (const subscriber of [...created]) subscriber.fail(error)
      })
    }
    const set = subscribers
    set.add(events)
    events.onClose(() => {
      set.delete(events)
      if (set.size > 0 || this.#channels.get(channel) !== set) return
      // the last one left: stop listening
      this.#channels.delete(channel)
      this.#subscriber.unsubscribe(channel).catch(() => {})
    })
  }

  #deliver(channel: string, message: string): void {
    const subscribers = this.#channels.get(channel)
    if (subscribers === undefined) return
    let payload: unknown
    try {
      payload = JSON.parse(message)
    } catch {
      return // not a message of this PubSub
    }
    for (const events of subscribers) {
      if (!events.push(payload)) {
        events.fail(
          new GraphQLException('The subscriber fell behind the events: the subscription ended', {
            code: GraphQLErrorCode.SubscriptionOverflow,
          }),
        )
      }
    }
  }
}
```

Pass it to the plugin, and close it on shutdown. The first plugin of the list is disposed last, once the streams are
closed:

```ts [src/main.ts]
import { GraphQLPlugin } from '@znight/graphql'
import { HttpPlugin } from '@znight/http'
import Redis from 'ioredis'

import { createApplication } from './.znight/container.generated.js'
import { RedisPubSub } from './graphql/redis-pubsub.js'

const publisher = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379')
const subscriber = publisher.duplicate()
const pubsub = new RedisPubSub({ publisher, subscriber })

const app = await createApplication({
  plugins: [
    {
      name: 'redis',
      async onDispose() {
        pubsub.close()
        await Promise.all([publisher.quit(), subscriber.quit()])
      },
    },
    HttpPlugin.configure({ port: 3000 }),
    GraphQLPlugin.configure({ pubsub }),
  ],
})
await app.start()
```

- **Events travel as JSON.** A `Date` arrives as a string, and a class instance as a plain object. Publish plain data,
  or an id that the subscription loads.
- **An event can be lost** when an instance is disconnected from Redis, which stores nothing. If every event matters,
  let the client query what changed.

::: details If you write one for another server

- `subscribe()` must return its iterator at once, without waiting for the server.
- It must release everything when `signal` aborts or when `return()` is called.
- Limit the buffer of each subscriber, and end it with `GraphQLErrorCode.SubscriptionOverflow`.
- Postgres limits a `NOTIFY` payload to 8 000 bytes.
  :::

## Protect fields {#authorization}

Use the same decorators as for your [HTTP routes](/guide/security#route-decisions). With a **required** group, a query
or a mutation without a decision fails the build:

```ts [src/auth/access.ts]
import { createRouteDecorator } from '@znight/http'

export type Role = 'reader' | 'editor'

export const Public = createRouteDecorator('public', { group: 'access', required: true })
export const Authenticated = createRouteDecorator('authenticated', { group: 'access', required: true })
export const Roles = createRouteDecorator<readonly Role[]>('roles', { group: 'access', required: true })
```

```ts
@Resolver()
@Public() // the default decision of every field of the class
export class BookResolver {
  @Mutation()
  @Roles(['editor']) // replaces the class decision
  async addBook(@Args('input', NewBookInput) input: NewBookInput): Promise<Book> {
    // ...
  }
}
```

```txt
✗ ZNIGHT023: Root field Mutation.deleteBook (BookResolver.deleteBook) has no "access" decision
  --> src/catalog/book.resolver.ts:18:3
   = hint: Add @Public(), @Authenticated() or @Roles(...) to the method or to BookResolver
```

Then write a guard that enforces the decisions. The same class can protect HTTP routes with `canActivate`, and GraphQL
fields with `canResolve`:

```ts [src/auth/access.guard.ts]
import { Injectable, type Lazy } from '@znight/core'
import type { GraphQLGuard, ResolverContext } from '@znight/graphql'
import type { CanActivate, HttpContext, RouteMetaCarrier } from '@znight/http'

import { Authenticated, Public, Roles } from './access.js'
import type { CurrentUser } from './current-user.js'

@Injectable()
export class AccessGuard implements CanActivate, GraphQLGuard {
  static readonly enforces = [Public, Authenticated, Roles]

  constructor(private readonly user: Lazy<CurrentUser>) {}

  canActivate(ctx: HttpContext): boolean {
    return this.#decide(ctx)
  }

  canResolve(ctx: ResolverContext): boolean {
    return this.#decide(ctx)
  }

  #decide(ctx: RouteMetaCarrier): boolean {
    if (Public.get(ctx)) return true
    const principal = this.user.get().principal // throws UnauthorizedException: UNAUTHENTICATED
    const roles = Roles.get(ctx)
    if (roles !== undefined) return roles.some(role => principal.roles.includes(role))
    return Authenticated.get(ctx) === true
  }
}
```

```ts [src/main.ts]
HttpPlugin.configure({ port: 3000, guards: [AuthenticationGuard, AccessGuard] })
GraphQLPlugin.configure({
  guards: [AccessGuard],
  http: { meta: [Public.meta()] }, // the endpoint is open: decisions are taken per field
})
```

How the work is split:

- **`AuthenticationGuard`** is an HTTP guard. It identifies the user once per request, and fills `CurrentUser`. See the
  [Security guide](/guide/security).
- **`AccessGuard`** decides for each field.

Which fields are checked?

- **Queries, mutations and subscriptions** always are. A subscription is checked once, when it starts.
- **A field added with `@ResolveField()`** is checked only if it has its own decorator. Otherwise, the decision of the
  query that leads to it is enough.

Only `true` lets a field through. For any other value, the client receives `FORBIDDEN` for this field, and the other
fields are still resolved.

To add a guard to one class or one method, use `@UseGuard(Guard)`.

::: details The boot fails with ZNIGHT023
The application has decisions that no GraphQL guard enforces. Add the guard to
`GraphQLPlugin.configure({ guards })`. In a test that checks resolvers without authorization, pass
`enforcement: 'warn'`.
:::

## Report errors {#errors}

Throw a `GraphQLException` for an error that the client should see. The `code` lets the client react to it:

```ts
import { GraphQLException } from '@znight/graphql'

throw new GraphQLException(`No book ${id}`, { code: 'NOT_FOUND', extensions: { bookId: id } })
```

Your services should not know about GraphQL. Let them throw their own errors, and convert these in an error mapper:

```ts [src/shared/catalog-error.mapper.ts]
import { Injectable } from '@znight/core'
import { GraphQLException, type GraphQLErrorMapper } from '@znight/graphql'

import { BookNotFoundError, DuplicateIsbnError } from '../catalog/errors.js'

@Injectable()
export class CatalogErrorMapper implements GraphQLErrorMapper {
  map(error: unknown): GraphQLException | undefined {
    if (error instanceof BookNotFoundError) return new GraphQLException(error.message, { code: 'NOT_FOUND' })
    if (error instanceof DuplicateIsbnError) return new GraphQLException(error.message, { code: 'CONFLICT' })
    return undefined
  }
}
```

```ts
GraphQLPlugin.configure({ errorMappers: [CatalogErrorMapper] })
```

An `HttpException` also works: a `404` becomes `NOT_FOUND`.

**Any other error is hidden.** The client receives `Unexpected error.`, and the server logs the details with the
request id. To see the real messages in development, set `exposeErrors: true`.

### Return errors as data {#errors-as-data}

An error that the client must handle, such as an invalid input, can be a **value** of the field instead of an entry of
`errors[]`. The field returns a union, so the types of the client cover the failures too:

```ts [src/catalog/rejections.ts]
import type { Book } from './book.js'

export interface NotFoundRejection {
  readonly __typename: 'NotFoundRejection'
  readonly message: string
}

export interface ValidationRejection {
  readonly __typename: 'ValidationRejection'
  readonly issues: readonly string[]
}

/** What `book` and `addBook` answer. */
export type BookResult = Book | NotFoundRejection | ValidationRejection
```

```ts
@Query()
book(@Args('id') id: ID): Promise<BookResult> {
  return this.catalog.get(id) // throws BookNotFoundError instead of answering null
}

@Mutation()
addBook(@Args('input', NewBookInput) input: NewBookInput): Promise<BookResult> {
  return this.catalog.add(input)
}
```

Then write a result mapper, which turns errors into these values. `static types` lists what it can produce. The mapper
only applies to the fields that can return one of them:

```ts [src/shared/rejections.mapper.ts]
import { Injectable } from '@znight/core'
import { GraphQLErrorCode, GraphQLException, type GraphQLResultMapper } from '@znight/graphql'

import { BookNotFoundError } from '../catalog/errors.js'
import type { NotFoundRejection, ValidationRejection } from '../catalog/rejections.js'

@Injectable()
export class RejectionsMapper implements GraphQLResultMapper {
  static readonly types = ['NotFoundRejection', 'ValidationRejection']

  toResult(error: unknown): NotFoundRejection | ValidationRejection | undefined {
    if (error instanceof BookNotFoundError) return { __typename: 'NotFoundRejection', message: error.message }
    // a Standard Schema of @Args rejected the input
    if (error instanceof GraphQLException && error.code === GraphQLErrorCode.BadUserInput) {
      const issues = (error.extensions?.['issues'] ?? []) as readonly { readonly message: string }[]
      return { __typename: 'ValidationRejection', issues: issues.map(issue => issue.message) }
    }
    return undefined
  }
}
```

```ts
GraphQLPlugin.configure({ resultMappers: [RejectionsMapper] })
```

```graphql
mutation {
  addBook(input: { title: " ", isbn: "9780441013593", authorId: "1", genre: ScienceFiction }) {
    ... on Book {
      id
      title
    }
    ... on ValidationRejection {
      issues
    }
  }
}
```

answers, without `errors`:

```json
{ "data": { "addBook": { "issues": ["A title is required"] } } }
```

- **You can map refused accesses too**: a guard that returns `false` gives a `GraphQLException` with the code
  `FORBIDDEN`.
- **What the mapper does not convert stays in `errors[]`.** Leave the unexpected failures there. If you turn them into
  data, log them yourself.

The [package README](../../packages/graphql/README.md#errors-as-data) has every rule.

## Test GraphQL code {#testing}

Test a resolver like any provider, with `TestBed` and a fake loader:

```ts [test/book.resolver.test.ts]
import { expect, test } from 'bun:test'
import { fakeLoader } from '@znight/graphql/testing'
import { TestBed } from '@znight/testing'

import { metadata } from '../src/.znight/container.generated.js'
import type { AuthorsById } from '../src/catalog/authors-by-id.loader.js'
import { BookResolver } from '../src/catalog/book.resolver.js'
import { CatalogService } from '../src/catalog/catalog.service.js'
import { dune, herbert } from './support/fixtures.js'

test('book() returns the book of the service', async () => {
  const { instance, mocks } = await TestBed.create(BookResolver, { metadata })
  mocks.get(CatalogService).find.mockResolvedValue(dune)
  expect(await instance.book(dune.id)).toBe(dune)
})

test('author() goes through the loader', async () => {
  const { instance } = await TestBed.create(BookResolver, { metadata })
  const authors = fakeLoader<AuthorsById>({ [herbert.id]: herbert })
  expect(await instance.author(dune, authors)).toBe(herbert)
  expect(authors.load).toHaveBeenCalledWith(herbert.id)
})
```

With `TestApp`, run operations through the real application, with its guards and loaders:

```ts [test/books.graphql.test.ts]
import { expect, spyOn, test } from 'bun:test'
import { GraphQLPlugin } from '@znight/graphql'
import { executeOperation, subscribeOperation } from '@znight/graphql/testing'
import { HttpPlugin } from '@znight/http'
import { TestApp } from '@znight/testing'

import { metadata } from '../src/.znight/container.generated.js'
import { AuthorRepository } from '../src/catalog/author.repository.js'

const BOOKS = `query Books($genre: Genre) { books(genre: $genre, limit: 2) { total items { title author { name } } } }`
const ADD_DUNE = `mutation { addBook(input: { title: "Dune", isbn: "9780441013593", authorId: "a1", genre: ScienceFiction }) { id } }`

function createTestApp(): Promise<TestApp> {
  return TestApp.create({
    metadata,
    plugins: [HttpPlugin.configure({ port: 0 }), GraphQLPlugin.configure()],
  })
}

test('lists books with their authors in a single batch', async () => {
  await using app = await createTestApp()
  const findMany = spyOn(app.get(AuthorRepository), 'findMany')
  const res = await executeOperation(app, { query: BOOKS, variables: { genre: 'Fantasy' } }) // enum names
  expect(res.status).toBe(200)
  expect(res.errors).toBeUndefined()
  expect(findMany).toHaveBeenCalledTimes(1) // no N+1
})

test('bookAdded streams new books', async () => {
  await using app = await createTestApp()
  await using events = await subscribeOperation(app, { query: 'subscription { bookAdded { title } }' })
  await executeOperation(app, { query: ADD_DUNE })
  expect((await events.next()).value).toEqual({ data: { bookAdded: { title: 'Dune' } } })
})
```

- `executeOperation()` returns `status`, `headers`, `data` and `errors`.
- `subscribeOperation()` resolves once the subscription is open, so the test can publish right away. `next()` fails
  after 2 s without event.

## Review the schema in pull requests {#sdl}

Ask the compiler to write the schema to a file, and commit it:

```ts [znight.config.ts]
import graphql from '@znight/graphql/compiler'
import type { ZnightOptions } from '@znight/compiler'

export default {
  extensions: [graphql.configure({ sdl: 'schema.graphql' })],
} satisfies ZnightOptions
```

- **Reviewers see the changes** of the schema in the pull request.
- **CI can check it**: `znight generate --check` fails when the file is not up to date.
- **Client tools can read it** without starting the server: GraphQL Code Generator, gql.tada.

Exclude the file from your formatter, or the check fails. With Biome:

```jsonc [biome.jsonc]
{
  "files": {
    "includes": ["**", "!schema.graphql"]
  }
}
```

## Go to production {#production}

The defaults are made for production:

| Concern       | Default                                                                                 |
| ------------- | --------------------------------------------------------------------------------------- |
| Introspection | Off when `NODE_ENV` is `production`. Set `introspection: true` to keep it               |
| GraphiQL      | Only when `NODE_ENV` is `development`                                                   |
| Errors        | Hidden from the client, logged with the request id                                      |
| Large queries | Limited to 2 000 tokens, a depth of 12, 30 aliases and 50 directives. Bodies of 100 KiB |
| CSRF          | Mutations need a JSON body, which another site cannot send without a CORS preflight     |
| Subscriptions | 10 000 at most per process. Above, the server answers `503`                             |

If an operation needs more, raise its limit in `limits`. For large lists, add pagination arguments.

With [`@znight/observability`](/packages/observability#graphql-operations), you get a trace and metrics per operation.
Set `logging: { graphql: true }` to log them too.

## Choose a driver {#drivers}

A **driver** serves your schema with another GraphQL server, to use its plugins: persisted operations, response
caching, usage reporting. You do not need one otherwise, since the built-in server is the fastest.

```ts
GraphQLPlugin.configure({ guards: [AccessGuard], driver: yogaDriver() })
```

| Driver        | How                                                                          | Use it for                      |
| ------------- | ---------------------------------------------------------------------------- | ------------------------------- |
| Built-in      | Nothing to configure                                                         | The default, and the fastest    |
| GraphQL Yoga  | [`yogaDriver()`](#yoga) from `@znight/graphql/yoga`                          | Envelop and Yoga plugins        |
| Apollo Server | [`apolloDriver()`](#apollo) from `@znight/graphql/apollo`                    | Apollo plugins, usage reporting |
| Your own      | A [`GraphQLDriver`](../../packages/graphql/README.md#drivers-and-the-engine) | Another server                  |

**Your code does not change.** Znight still runs the operations, with your guards, loaders, error mappers and limits.
The driver only handles the requests.

**A driver has a cost.** With Yoga, a very simple query runs at about half the requests per second. The difference
shrinks when your resolvers do real work: see the [benchmarks](/benchmarks#graphql). Apollo Server is not in the
published results yet.

## Serve the schema with GraphQL Yoga {#yoga}

Install [GraphQL Yoga](https://the-guild.dev/graphql/yoga-server), then pass `yogaDriver()` to the plugin:

```ts [src/graphql/yoga.plugins.ts]
import type { Plugin } from '@znight/core'
import type { Plugin as YogaPlugin } from 'graphql-yoga'

import { GraphQLPlugin } from '@znight/graphql'
import { yogaDriver } from '@znight/graphql/yoga'
import { HttpPlugin } from '@znight/http'

/** A Yoga plugin: Envelop and Yoga plugins (persisted operations, response cache...) go to the driver. */
const servedBy: YogaPlugin = {
  onResponse({ response }) {
    response.headers.set('x-graphql-server', 'yoga')
  },
}

export function plugins(): Plugin[] {
  return [
    HttpPlugin.configure(),
    GraphQLPlugin.configure({
      graphiql: process.env['NODE_ENV'] === 'development',
      driver: yogaDriver({ plugins: [servedBy] }),
    }),
  ]
}
```

```ts [src/main.ts (excerpt)]
const app = await createApplication({ plugins: plugins() })
```

```sh
npm install graphql-yoga
```

This file is a [recipe tested in the repository](../../packages/graphql/test/recipes/yoga.plugins.ts). Your resolvers,
guards and tests stay the same. A few things to know:

- **Options.** `yogaDriver()` takes the options of Yoga, except the ones that Znight already handles: the schema, the
  path, CORS, the body limit, error masking. Set these on `GraphQLPlugin` or `HttpPlugin`. `batching` and `multipart`
  are not supported.
- **Plugins.** Envelop and Yoga plugins work, unless they replace the execution. `useGraphQlJit` does, and fails with
  [`ZNIGHT066`](/reference/error-codes#znight066).
- **Tracing.** Use `@znight/observability`, and not the tracing plugin of Yoga, which would trace everything twice.
- **Subscriptions.** Yoga sends its own keep-alive pings, so `subscriptions.heartbeat` does not apply. On shutdown,
  clients receive a `complete` event.
- **The context of Yoga.** If a resolver needs it, call `yogaContext(ctx)`.

The [package README](../../packages/graphql/README.md#graphql-yoga) has the full behaviour, including CSRF and errors.

## Serve the schema with Apollo Server {#apollo}

Install [Apollo Server](https://www.apollographql.com/docs/apollo-server) 6, then pass `apolloDriver()` to the plugin:

```ts [src/graphql/apollo.plugins.ts]
import type { ApolloServerPlugin } from '@apollo/server'
import type { Plugin } from '@znight/core'

import { GraphQLPlugin } from '@znight/graphql'
import { apolloDriver } from '@znight/graphql/apollo'
import { HttpPlugin } from '@znight/http'

/** An Apollo Server plugin: usage reporting, response cache and your own plugins go to the driver. */
const servedBy: ApolloServerPlugin = {
  async requestDidStart() {
    return {
      async willSendResponse({ response }) {
        response.http.headers.set('x-graphql-server', 'apollo')
      },
    }
  },
}

export function plugins(): Plugin[] {
  return [
    HttpPlugin.configure(),
    GraphQLPlugin.configure({
      graphiql: process.env['NODE_ENV'] === 'development', // Apollo Sandbox
      driver: apolloDriver({ plugins: [servedBy] }),
    }),
  ]
}
```

```ts [src/main.ts (excerpt)]
const app = await createApplication({ plugins: plugins() })
```

```sh
npm install @apollo/server
```

This file is a [recipe tested in the repository](../../packages/graphql/test/recipes/apollo.plugins.ts). You do not need
an Apollo integration package: the driver runs on every adapter, on Node.js and Bun. A few things to know:

- **Subscriptions.** Apollo Server does not serve them over HTTP, so the endpoint refuses them with a `400`. If you
  need them, use the built-in server or [Yoga](#yoga). In tests, `subscribeOperation()` still works.
- **Queries over `GET`** need a header that a browser cannot send to another site without asking, such as
  `apollo-require-preflight: true`. This is the CSRF prevention of Apollo Server.
- **Options.** `apolloDriver()` takes the options of Apollo Server, except the ones that Znight already handles: the
  schema, introspection, stack traces, the shutdown. Set these on `GraphQLPlugin`. Batched requests are not supported.
- **Plugins.** Usage reporting, cache control and your own plugins go to `plugins`. You do not need
  `ApolloServerPluginDrainHttpServer`: Znight stops Apollo Server once the last request is answered.
- **Response cache.** A cached response skips your guards. Give guarded data the `PRIVATE` scope, and set `sessionId` to
  the credential your guards check: a `PUBLIC` response is shared by every client.
- **Errors.** `formatError` receives errors that are already masked. To show or translate one, use
  [`errorMappers`](#errors).
- **Environment.** Apollo Server reads `APOLLO_KEY` and `APOLLO_GRAPH_REF`. With both, it reports your usage to GraphOS.
- **The context of Apollo.** If a resolver needs it, call `apolloContext(ctx)`.

The [package README](../../packages/graphql/README.md#apollo-server) has the full behaviour.

## Schema-first {#schema-first}

If your `.graphql` files are the contract, shared with your clients for example, keep them. The compiler reads them,
finds your resolvers by name, and checks that everything matches:

```ts [znight.config.ts]
import graphql from '@znight/graphql/compiler'
import type { ZnightOptions } from '@znight/compiler'

export default {
  extensions: [graphql.configure({ schema: 'src/**/*.graphql' })],
} satisfies ZnightOptions
```

You cannot mix the two modes: with `schema`, the TypeScript types are only checked against the files.

```graphql [src/catalog/catalog.graphql]
type Book {
  id: ID!
  title: String!
  author: Author!
}

extend type Query {
  books(limit: Int = 10): [Book!]!
}
```

```ts [src/catalog/book.resolver.ts]
import { Args, Loader, Parent, Query, ResolveField, Resolver } from '@znight/graphql'

import type { Author, QueryBooksArgs } from '../graphql.generated.js'
import { AuthorsById } from './authors-by-id.loader.js'
import { type BookModel, CatalogService } from './catalog.service.js'

@Resolver('Book')
export class BookResolver {
  constructor(private readonly catalog: CatalogService) {}

  // BookModel: the fields of Book without author, plus authorId
  @Query()
  books(@Args('limit') limit: QueryBooksArgs['limit']): Promise<BookModel[]> {
    return this.catalog.list(limit ?? 10)
  }

  @ResolveField()
  author(@Parent() book: BookModel, @Loader() authors: Loader<AuthorsById>): Promise<Author> {
    return authors.load(book.authorId)
  }
}
```

How the names match:

| In the schema      | In TypeScript                                                   |
| ------------------ | --------------------------------------------------------------- |
| A field of `Query` | A `@Query()` method with the same name, or `@Query('name')`     |
| A field of `Book`  | A `@ResolveField()` method, in a class with `@Resolver('Book')` |
| An argument        | `@Args('name')`. `@Args()` receives them all                    |
| A custom scalar    | `scalar<T>('Name', definition)`, declared once                  |

- **Everything else works as in code-first**: validation, guards, loaders and subscriptions.
- **Interfaces and unions.** Return instances of exported classes, or objects with a `__typename`.
- **Custom directives** are ignored, with a warning. If a directive serves another tool, silence the warning with
  `graphql.configure({ ignoredDirectives: ['resolved'] })`.

### What the compiler checks {#schema-first-checks}

These are [`ZNIGHT068`](/reference/error-codes#znight068) errors, which show the TypeScript code next to the schema:

- a query without resolver, or a resolver for a field that does not exist;
- a field of an object that no resolver and no returned type provides;
- a type that does not match, such as `Book | null` for a `Book!`, or a `string` for an `Int`.

A problem in a `.graphql` file is [`ZNIGHT067`](/reference/error-codes#znight067). `any`, `unknown` and missing types
are not checked.

### Generate the TypeScript types {#codegen}

The `typescript` plugin of [GraphQL Code Generator](https://the-guild.dev/graphql/codegen) writes types that pass the
checks as they are. Map your custom scalars to the types of their `scalar<T>()` declarations:

```ts [codegen.ts]
import type { CodegenConfig } from '@graphql-codegen/cli'

const config: CodegenConfig = {
  schema: 'src/**/*.graphql',
  generates: {
    'src/graphql.generated.ts': {
      plugins: ['typescript'],
      config: {
        scalars: { DateTime: 'Date', Isbn: './catalog/isbn.ts#Isbn' },
        namingConvention: { enumValues: 'keep' },
        useTypeImports: true,
      },
    },
  },
}

export default config
```

You do not need `typescript-resolvers`: Znight checks the methods directly.

## Coming from `@nestjs/graphql` {#nestjs}

**Schema-first** (`typePaths`): keep your `.graphql` files and your decorators. See
[the migration guide](/guide/migrating-from-nestjs#graphql-schema-first).

**Code-first**: remove the GraphQL decorators of your types. This table has the rest:

| NestJS (code first)                                  | Znight                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------------ |
| `@ObjectType()`, `@Field(() => Int)`, `@InputType()` | Plain interfaces and classes; `Int`, `ID` aliases                  |
| `GraphQLModule.forRoot({ driver, autoSchemaFile })`  | `GraphQLPlugin.configure()`; `graphql.configure({ sdl })` at build |
| `driver: YogaDriver` (`@graphql-yoga/nestjs`)        | `driver: yogaDriver()` from `@znight/graphql/yoga` ([Yoga](#yoga)) |
| `driver: ApolloDriver` (`@nestjs/apollo`)            | `driver: apolloDriver()` ([Apollo Server](#apollo))                |
| `driver: MercuriusDriver`                            | The built-in transport                                             |
| `@Resolver(() => Book)` + `@ResolveField()`          | `@Resolver()` + `@ResolveField()` with a `@Parent()` parameter     |
| `@Args('id', { type: () => ID })`                    | `@Args('id') id: ID`                                               |
| `class-validator` on input classes, `ValidationPipe` | A Standard Schema: `@Args('input', NewBookInput)`                  |
| `registerEnumType`, `createUnionType`                | A TypeScript `enum` or literal union; a named union alias          |
| `dataloader` wiring per request in the context       | A `BatchLoad` provider and `@Loader()`                             |
| `graphql-subscriptions` `PubSub`, `graphql-ws`       | The injectable `PubSub`, subscriptions over SSE                    |
| `@UseGuards()` with `GqlExecutionContext`            | `GraphQLGuard.canResolve(ctx: ResolverContext)`, route decorators  |
| A plugin rewriting exceptions into union members     | `resultMappers`, per field ([errors as data](#errors-as-data))     |
| Schema errors at boot or at the first request        | Schema errors at build time (`ZNIGHT060`–`ZNIGHT068`)              |

If a plugin turns exceptions into union members in `onExecuteDone`, replace it with a result mapper. One difference: a
result mapper works per field. It replaces only the field that failed, and keeps the others.

## Limits {#limits}

- **Interfaces**: only in schema-first. In code-first, use unions.
- **Custom directives, `@oneOf` inputs and `__resolveType`**: not supported in schema-first.
- **`graphql-ws`**: not supported. Subscriptions use SSE.
- **`@defer` and `@stream`, trusted documents, cost analysis, federation**: not supported. Some are
  [considered](/roadmap#considered).
