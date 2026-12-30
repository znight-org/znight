---
description: Use any database client or ORM with Znight - provide it with @Factory/@Provides (async init, migrations, disposal), keep repositories behind interfaces, run transactions and test with mocks or a real database. Drizzle is the recommended choice for SQL.
---

# Data access

Znight has no database layer: use the library you like. A [factory](./dependency-injection#factories-factory-and-provides)
creates its client at boot, and your repositories inject it.

For **SQL databases, we strongly recommend [Drizzle ORM](https://orm.drizzle.team)**. Its schema and its queries are
plain TypeScript, without decorators nor generated client. It works with PostgreSQL, MySQL and SQLite, on Node.js and
Bun.

The pattern is the same with any library:

1. A `@Factory()` **provides the client**, connects it at boot and closes it on shutdown.
2. The database gets a **named type**, which the compiler can inject.
3. **Repositories** implement interfaces. Services depend on the interfaces, never on the library.
4. **Transactions** wrap service methods, not requests.
5. **Tests** mock the repositories, and test the repositories against a real database.

Most samples of this page are files of the
[`rest-api` example](https://github.com/znight-org/znight/tree/main/examples/rest-api), which you can run.

::: info No SQL decorators
Znight will not add decorators for entities, columns or queries, such as `@Entity()`. Your schema belongs to your data
library. See the [roadmap](/roadmap#not-planned).
:::

## Provide the client with a factory {#factory}

Each `@Provides()` method creates a provider, whose type is the **return type** of the method. Its parameters are
injected. Here, one method opens the client, and the other one applies the migrations:

::: code-group

```ts [src/db/database.factory.ts]
import type { Logger } from '@znight/observability'
import type { DatabaseConfig } from '../config/database.config.js'
import type { Database } from './database.js'

import { PGlite } from '@electric-sql/pglite'
import { Factory, Provides } from '@znight/core'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'

import * as schema from './schema.js'

@Factory()
export class DatabaseFactory {
  @Provides({ dispose: 'close' })
  async client(config: DatabaseConfig, logger: Logger): Promise<PGlite> {
    const client = await PGlite.create(config.dataDir)
    logger.info('Database opened', { dataDir: config.dataDir })
    return client
  }

  @Provides()
  async database(client: PGlite, config: DatabaseConfig, logger: Logger): Promise<Database> {
    const db = drizzle(client, { schema })
    // Applies the pending migrations of the folder (drizzle-kit layout) and records them in the
    // drizzle.__drizzle_migrations table: restarting on an existing database applies nothing.
    await migrate(db, { migrationsFolder: config.migrationsFolder })
    logger.info('Database migrated', { migrationsFolder: config.migrationsFolder })
    return db
  }
}
```

```ts [src/db/database.ts]
import type { PgliteDatabase } from 'drizzle-orm/pglite'
import type * as schema from './schema.js'

/**
 * The Drizzle database of the application: the type repositories inject, provided by
 * `DatabaseFactory.database()`.
 */
export interface Database extends PgliteDatabase<typeof schema> {}
```

```ts [src/config/database.config.ts]
import { Config } from '@znight/config'

/** DATABASE_DATA_DIR, DATABASE_MIGRATIONS_FOLDER, DATABASE_SEED */
@Config('database')
export class DatabaseConfig {
  /** `memory://` (lost on exit) or a directory persisted on disk (`./data/bookshelf`). */
  dataDir = 'memory://'

  /** Folder of the SQL migrations applied at startup, relative to the working directory. */
  migrationsFolder = 'drizzle'

  /** Insert a few sample books when the database is empty. */
  seed = false
}
```

:::

What the factory gives you:

- **The connection is ready before the first request.** The container waits for async providers during the boot. A
  database that cannot be reached stops the boot, with a clear error.
- **Clients connect in parallel.** A database and a Redis client do not wait for each other.
- **Nobody sees a database that is not migrated**, since `database()` applies the migrations before it returns.
- **The client is closed on shutdown**, after everything that uses it. `dispose: 'close'` gives the name of the method
  to call. See [Lifecycle](./lifecycle#disposal).

### Give the injected type a name {#named-type}

The compiler matches types by name, and the type of a Drizzle database is generic:
`PgliteDatabase<typeof schema>`. So `database.ts` gives it a name, `interface Database`, which the factory returns and
the repositories inject.

Use an interface, not a type alias, which the compiler would expand to the generic type. Clients that are plain
classes, such as `pg.Pool` or `MongoClient`, do not need this.

## Drizzle (recommended for SQL) {#drizzle}

The schema is TypeScript, used to build type-safe queries:

```ts [src/db/schema.ts (excerpt)]
import { sql } from 'drizzle-orm'
import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

export const books = pgTable(
  'books',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    isbn: text('isbn').notNull().unique(),
    title: text('title').notNull(),
    author: text('author').notNull(),
    publishedYear: integer('published_year'),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  table => [index('books_author_idx').on(table.author)],
)
```

Services depend on a repository **interface**, which says nothing about SQL:

::: code-group

```ts [src/books/book.repository.ts]
import type { Book, BookChanges, BookQuery, Cover, CoverInfo, NewBook, Page } from './book.js'

export interface BookRepository {
  list(query: BookQuery): Promise<Page<Book>>
  findById(id: number): Promise<Book | undefined>
  /** @throws DuplicateIsbnError */
  create(book: NewBook, createdBy: string): Promise<Book>
  /** `undefined` when the book does not exist. @throws DuplicateIsbnError */
  update(id: number, changes: BookChanges): Promise<Book | undefined>
  /** `false` when the book does not exist. */
  delete(id: number): Promise<boolean>
  saveCover(id: number, cover: Omit<Cover, 'updatedAt'>): Promise<boolean>
  /** The type, size and date of the cover, without its bytes. */
  findCoverInfo(id: number): Promise<CoverInfo | undefined>
  /** The bytes of the cover, if it is still the version of `updatedAt`. */
  findCoverData(id: number, updatedAt: Date): Promise<Uint8Array | undefined>
}
```

```ts [src/books/drizzle-book.repository.ts (excerpt)]
import type { Database } from '../db/database.js'
import type { BookRepository } from './book.repository.js'

import { Injectable } from '@znight/core'
import { eq } from 'drizzle-orm'

import { books } from '../db/schema.js'
import { type Book, DuplicateIsbnError, type NewBook } from './book.js'

/** PostgreSQL error code (https://www.postgresql.org/docs/current/errcodes-appendix.html). */
const UNIQUE_VIOLATION = '23505'

@Injectable()
export class DrizzleBookRepository implements BookRepository {
  constructor(private readonly db: Database) {}

  async create(book: NewBook, createdBy: string): Promise<Book> {
    try {
      const [created] = await this.db
        .insert(books)
        .values({ ...book, tags: book.tags ? [...book.tags] : [], createdBy })
        .returning()
      if (created === undefined) throw new Error('INSERT returned no row')
      return { ...created, coverUpdatedAt: null }
    } catch (error) {
      // a database error becomes a domain error: the service and the HTTP layer never see SQL
      if (pgErrorCode(error) === UNIQUE_VIOLATION) throw new DuplicateIsbnError(book.isbn)
      throw error
    }
  }

  async delete(id: number): Promise<boolean> {
    if (!isBookId(id)) return false
    const deleted = await this.db.delete(books).where(eq(books.id, id)).returning({ id: books.id })
    return deleted.length > 0
  }

  // list(), findById(), update(), saveCover(), findCoverInfo(), findCoverData()...
}

/** Ids are PostgreSQL `integer`s: anything else cannot exist (and would fail the query). */
function isBookId(id: number): boolean {
  return Number.isSafeInteger(id) && id >= 1 && id <= 2_147_483_647
}

/** SQLSTATE of a database error: Drizzle wraps driver errors and keeps the original as `cause`. */
function pgErrorCode(error: unknown): string | undefined {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string') return code
    current = current.cause
  }
  return undefined
}
```

```ts [src/books/book.service.ts (excerpt)]
import type { BookRepository } from './book.repository.js'

import { Injectable } from '@znight/core'
import type { Logger } from '@znight/observability'

import { BookNotFoundError } from './book.js'

@Injectable()
export class BookService {
  constructor(
    private readonly books: BookRepository, // bound to DrizzleBookRepository by the compiler
    private readonly logger: Logger,
  ) {}

  async remove(id: number): Promise<void> {
    if (!(await this.books.delete(id))) throw new BookNotFoundError(id)
    this.logger.info('Book removed', { bookId: id })
  }
}
```

:::

`DrizzleBookRepository` is the only class that implements `BookRepository`, so
[the compiler injects it](./dependency-injection#injecting-interfaces-and-base-classes) in the service.

The service throws domain errors such as `BookNotFoundError`. An
[exception mapper](/guide/http#exception-mappers) turns them into `404` and `409` responses.

### Migrations

Generate the SQL migrations from your schema with [drizzle-kit](https://orm.drizzle.team/docs/kit-overview):
`drizzle-kit generate`. Then choose when to apply them:

- **At startup**, as in the factory above. It suits tests and an application with a single instance.
- **Once per release**, when you run several instances. Run `drizzle-kit migrate` in your deployment, and remove the
  call to `migrate()` from the factory.

### A PostgreSQL server

`rest-api` uses [PGlite](https://pglite.dev), a PostgreSQL that runs in your process, so it needs no server. To use a
PostgreSQL server, change the factory, the named type and the configuration. The repositories, the services and the
tests stay the same:

::: code-group

```ts [src/db/database.factory.ts]
import type { DatabaseConfig } from '../config/database.config.js'
import type { Database } from './database.js'

import { Factory, Provides } from '@znight/core'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Pool } from 'pg'

import * as schema from './schema.js'

@Factory()
export class DatabaseFactory {
  @Provides({ dispose: 'end' }) // pool.end() on shutdown
  async pool(config: DatabaseConfig): Promise<Pool> {
    const pool = new Pool({ connectionString: config.url })
    await pool.query('select 1') // fail fast at boot
    return pool
  }

  @Provides()
  async database(pool: Pool, config: DatabaseConfig): Promise<Database> {
    const db = drizzle(pool, { schema })
    await migrate(db, { migrationsFolder: config.migrationsFolder })
    return db
  }
}
```

```ts [src/db/database.ts]
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type * as schema from './schema.js'

export interface Database extends NodePgDatabase<typeof schema> {}
```

```ts [src/config/database.config.ts]
import { Config, Secret } from '@znight/config'

@Config('database')
export class DatabaseConfig {
  /** `postgres://user:password@host:5432/db`: a secret, never printed. */
  @Secret('DATABASE_URL')
  url!: string

  migrationsFolder = 'drizzle'
}
```

:::

On Bun, `drizzle-orm/bun-sql` uses Bun's built-in PostgreSQL client instead of `pg`.

## Transactions

**Inside one repository method**, use the library: `this.db.transaction(async tx => { ... })` with Drizzle.

**Across several repositories**, let the service open the transaction, with a [method interceptor](./aop):

```ts
@Intercept(TransactionalInterceptor)
async place(order: NewOrder): Promise<Order> {
  await this.stock.reserve(order.items) // same transaction...
  return await this.orders.create(order) // ...rolled back together if this throws
}
```

A small provider, `Transactions`, holds the transaction in progress, and the repositories run their queries on it:

::: code-group

```ts [src/db/database.ts]
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PgliteDatabase, PgliteQueryResultHKT } from 'drizzle-orm/pglite'
import type * as schema from './schema.js'

export interface Database extends PgliteDatabase<typeof schema> {}

/** What a query runs on: the database, or the transaction in progress (a `PgTransaction` is a `PgDatabase`). */
export type Executor = PgDatabase<PgliteQueryResultHKT, typeof schema>
```

```ts [src/db/transactions.ts]
import type { Database, Executor } from './database.js'

import { AsyncLocalStorage } from 'node:async_hooks'
import { Injectable } from '@znight/core'

@Injectable()
export class Transactions {
  readonly #current = new AsyncLocalStorage<Executor>()

  constructor(private readonly db: Database) {}

  /** The transaction in progress, or the database outside of one. */
  get executor(): Executor {
    return this.#current.getStore() ?? this.db
  }

  /** Runs `work` in a transaction: committed when it resolves, rolled back when it throws. Nested calls join the current one. */
  run<T>(work: () => Promise<T>): Promise<T> {
    if (this.#current.getStore() !== undefined) return work()
    return this.db.transaction(tx => this.#current.run(tx, work))
  }
}
```

```ts [src/db/transactional.interceptor.ts]
import { Injectable, type MethodInterceptor, type MethodInvocation } from '@znight/core'

import { Transactions } from './transactions.js'

@Injectable()
export class TransactionalInterceptor implements MethodInterceptor {
  constructor(private readonly transactions: Transactions) {}

  intercept(invocation: MethodInvocation) {
    if (!invocation.isAsync) {
      throw new Error(`${invocation.className}.${invocation.methodName}() must be async to run in a transaction`)
    }
    return this.transactions.run(() => invocation.proceed() as Promise<unknown>)
  }
}
```

```ts [src/orders/order.service.ts]
import { Injectable, Intercept } from '@znight/core'

import { TransactionalInterceptor } from '../db/transactional.interceptor.js'

@Injectable()
export class OrderService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly stock: StockRepository,
  ) {}

  @Intercept(TransactionalInterceptor)
  async place(order: NewOrder): Promise<Order> {
    await this.stock.reserve(order.items) // same transaction...
    return await this.orders.create(order) // ...rolled back together if this throws
  }
}
```

```ts [src/orders/drizzle-order.repository.ts (excerpt)]
import { Injectable } from '@znight/core'

import { orders } from '../db/schema.js'
import { Transactions } from '../db/transactions.js'

@Injectable()
export class DrizzleOrderRepository implements OrderRepository {
  constructor(private readonly transactions: Transactions) {}

  async create(order: NewOrder): Promise<Order> {
    const [created] = await this.transactions.executor.insert(orders).values(order).returning()
    // ...
  }
}
```

:::

- The transaction commits when the method resolves, and rolls back when it throws. A transactional method called by
  another one joins its transaction.
- Two concurrent requests never share a transaction: `AsyncLocalStorage` keeps them apart.
- Keep transactions short, without HTTP call nor message inside. To publish an event with the data that it describes,
  write it to an outbox table in the same transaction, as the
  [`uptime-monitor` example](https://github.com/znight-org/znight/tree/main/examples/uptime-monitor) does.
- `TestBed` does not apply interceptors, unless you set `aop: 'real'`.

::: details A whole HTTP request in one transaction
Use an [HTTP interceptor](/guide/http#guards-and-interceptors) instead, with
`@UseInterceptor(TransactionPerRequest)` on a controller or a route:

```ts
import { Injectable } from '@znight/core'
import type { CallHandler, HttpContext, HttpInterceptor } from '@znight/http'

import { Transactions } from '../db/transactions.js'

@Injectable()
export class TransactionPerRequest implements HttpInterceptor {
  constructor(private readonly transactions: Transactions) {}

  intercept(_ctx: HttpContext, next: CallHandler) {
    return this.transactions.run(next)
  }
}
```

The transaction commits before the response is written. Do not use it for streamed responses, which would read the
database after the commit.
:::

::: details Why not a request-scoped provider?
A [request-scoped provider](./scopes) suits the data of a request, such as the current user. For a transaction, it has
two problems: its factory cannot be async, and it does not know whether the request failed when it is disposed.
:::

## Testing

### Unit tests: mock the repository

Services depend on interfaces, so their tests need no database. [`TestBed`](./testing#testbed-unit-tests-with-auto-mocks)
builds the real service and mocks its dependencies. Look up the mock of an interface by its name:

```ts [test/book.service.test.ts]
import type { BookRepository } from '../src/books/book.repository.js'

import { Logger } from '@znight/observability'
import { TestBed } from '@znight/testing'

import { metadata } from '../src/.znight/container.generated.js'
import { BookNotFoundError } from '../src/books/book.js'
import { BookService } from '../src/books/book.service.js'
import { describe, expect, test as it } from 'bun:test'

async function setup() {
  const { instance, mocks } = await TestBed.create(BookService, { metadata })
  return { service: instance, repository: mocks.get<BookRepository>('BookRepository'), logger: mocks.get(Logger) }
}

describe('BookService', () => {
  it('removes a book and logs it', async () => {
    const { service, repository, logger } = await setup()
    repository.delete.mockResolvedValue(true)

    await service.remove(3)

    expect(logger.info).toHaveBeenCalledWith('Book removed', { bookId: 3 })
  })

  it('refuses to remove an unknown book', async () => {
    const { service, repository } = await setup()
    repository.delete.mockResolvedValue(false)

    await expect(service.remove(3)).rejects.toBeInstanceOf(BookNotFoundError)
  })
})
```

### Repository tests on a real database

A mocked database tells you nothing about your SQL, so test the repositories against a real one. With PGlite, each
test gets its own migrated PostgreSQL, inside the process. The test creates it with the factory of the application:

::: code-group

```ts [test/support/database.ts]
import type { PGlite } from '@electric-sql/pglite'
import type { Logger } from '@znight/observability'
import type { Database } from '../../src/db/database.js'

import { createMock } from '@znight/testing'

import { DatabaseConfig } from '../../src/config/database.config.js'
import { DatabaseFactory } from '../../src/db/database.factory.js'
import { MIGRATIONS_FOLDER } from './fixtures.js'

export interface TestDatabase {
  readonly db: Database
  readonly client: PGlite
  close(): Promise<void>
}

/** A fresh in-memory PostgreSQL, migrated with the application's own factory. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const config = Object.assign(new DatabaseConfig(), { migrationsFolder: MIGRATIONS_FOLDER })
  const logger = createMock<Logger>()
  const factory = new DatabaseFactory()
  const client = await factory.client(config, logger)
  const db = await factory.database(client, config, logger)
  return { db, client, close: () => client.close() }
}
```

```ts [test/drizzle-book.repository.test.ts (excerpt)]
import { DuplicateIsbnError, type NewBook } from '../src/books/book.js'
import { DrizzleBookRepository } from '../src/books/drizzle-book.repository.js'
import { createTestDatabase, type TestDatabase } from './support/database.js'
import { afterEach, beforeEach, describe, expect, test as it } from 'bun:test'

describe('DrizzleBookRepository', () => {
  let database: TestDatabase
  let repository: DrizzleBookRepository

  beforeEach(async () => {
    database = await createTestDatabase()
    repository = new DrizzleBookRepository(database.db)
  })

  afterEach(async () => {
    await database.close()
  })

  const hobbit: NewBook = { isbn: '9780547928227', title: 'The Hobbit', author: 'J. R. R. Tolkien' }

  it('turns a unique violation into a domain error', async () => {
    await repository.create(hobbit, 'admin')

    await expect(repository.create({ ...hobbit, title: 'Again' }, 'admin')).rejects.toBeInstanceOf(DuplicateIsbnError)
  })
})
```

:::

With a database server, start one for the test run with [Testcontainers](https://testcontainers.com), and create a
database for each test file.

### Application tests

[`TestApp`](./testing#testapp-end-to-end-tests) starts the real application, with its database. Use the configuration
to give it a temporary one: with the default `memory://` of `rest-api`, each `TestApp` has its own.

To share a database between two applications in a test, override the client: `overrides: [[PGlite, client]]`. The test
must then close the client itself.

## Other libraries {#other-libraries}

The pattern is the same for any client. Only the details change:

| Library | The factory provides                                                | `dispose`                           | Repositories inject                                |
| ------- | ------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------- |
| Prisma  | `PrismaClient`, after `$connect()`                                  | `'$disconnect'`                     | `PrismaClient`                                     |
| Kysely  | `Kysely<DB>`                                                        | `'destroy'`                         | A named type: `interface Db extends Kysely<DB> {}` |
| MongoDB | `MongoClient`, after `connect()`, and a `Db` from `client.db(name)` | `'close'`                           | `Db`                                               |
| Redis   | The client: ioredis, node-redis, or the `RedisClient` of Bun        | `'quit'` (ioredis), `'close'` (Bun) | The client, or your own interface                  |

- **Prisma**: run `prisma generate` before `znight build`, since the client is generated code. Run
  `prisma migrate deploy` once per release.
- **MongoDB**: validate the documents that you read with a schema, as you do for HTTP.
- **Redis**: see the [lock store](./scheduling#redis-lock-store) for scheduled jobs. To cache the results of queries, see
  [Caching](./caching).

### Several databases {#several-databases}

Give each one its own named type, such as `interface ReportingDatabase`. You can also name the providers with
`@Provides({ name })`, and choose with a [qualifier](./dependency-injection#qualifiers-named-and-inject).
