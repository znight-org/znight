# Product catalog

A product catalog built with [Znight](../../README.md), whose reads are cached in **Redis** and shared by every instance of
the application. Products live in **PostgreSQL**. It runs on Node.js and on Bun, on the built-in HTTP server.

It is the reference example of [`@znight/cache`](../../packages/cache/README.md), and of the
[Caching guide](../../docs/guide/caching.md).

- **Two lines to cache a method.** `@Cacheable` on the reads, `@CacheEvict` on the writes. The controller and the SQL know
  nothing of it.
- **Keys checked at build time.** Rename a property that a decorator uses, and the build fails instead of the eviction.
- **What one instance writes, the others see.** Even when one of them was reading the old product at that moment.
- **Redis is optional.** In development, the cache stays in memory. In production, when Redis goes down, the requests go to
  the database, and the cache comes back with Redis.

## What it shows

| Feature                                                                         | Where                                                                                          |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Caches declared once, with the types of their key and values                    | [`products/product.caches.ts`](src/products/product.caches.ts)                                 |
| `@Cacheable`, `@CacheEvict` by key and for a whole cache, a cache of one method | [`products/product.service.ts`](src/products/product.service.ts)                               |
| `CacheManager`, to evict a list of keys after an import                         | [`products/product.service.ts`](src/products/product.service.ts)                               |
| A query normalised by its schema, so that it makes a good key                   | [`products/product.schemas.ts`](src/products/product.schemas.ts)                               |
| The Redis store when `REDIS_URL` is set, the memory of the process otherwise    | [`plugins.ts`](src/plugins.ts)                                                                 |
| PostgreSQL or PGlite behind one interface, through a `@Factory`                 | [`db/database.ts`](src/db/database.ts), [`db/database.factory.ts`](src/db/database.factory.ts) |
| A health check that does not depend on the cache                                | [`health/health.controller.ts`](src/health/health.controller.ts)                               |
| Tests that count the SQL statements, and a store that fails                     | [`test/products.http.test.ts`](test/products.http.test.ts)                                     |
| Two instances, in memory and on real servers, an update during a slow read      | [`test/instances.test.ts`](test/instances.test.ts)                                             |

There is no authentication, to stay on the subject: see [`secure-api`](../secure-api).

## Run it

Requirements: Node.js 24+ or Bun 1.3+. In this repository, install and build the framework once, from the repository root:
`bun install && bun run build`.

```sh
bun run dev          # or: npm run dev
```

No server is needed: the database is [PGlite](https://pglite.dev) (PostgreSQL compiled to WebAssembly) in memory, with five
products, and so is the cache. [`.env.development`](.env.development) turns the debug logs on, where every SQL statement is a
line.

```sh
API=http://localhost:3000
curl $API/products/aeropress          # one "SQL" line in the logs
curl $API/products/aeropress          # none: it comes from the cache
curl "$API/products?category=tea"

curl -X PUT $API/products/aeropress -H 'content-type: application/json' \
  -d '{ "name": "AeroPress", "category": "coffee", "priceCents": 3490, "stock": 119 }'
curl $API/products/aeropress          # the new price

curl -s http://localhost:9464/metrics | grep ^cache_calls_total
```

```txt
cache_calls_total{cache="products.by-id",operation="load",outcome="miss"} 2
cache_calls_total{cache="products.by-id",operation="load",outcome="hit"} 1
cache_calls_total{cache="products.pages",operation="load",outcome="miss"} 1
cache_calls_total{cache="products.pages",operation="clear",outcome="done"} 1
cache_calls_total{cache="products.by-id",operation="evict",outcome="done"} 1
```

| Method and path         | Does                                                                       |
| ----------------------- | -------------------------------------------------------------------------- |
| `GET /products`         | A page of products: `category`, `search`, `page`. Cached for one minute    |
| `GET /products/:id`     | A product, or 404. Cached for five minutes, the 404 too                    |
| `PUT /products/:id`     | Creates or replaces a product. Evicts it, and every page                   |
| `DELETE /products/:id`  | Removes a product. Evicts the same                                         |
| `POST /products/import` | Writes up to 1,000 products in one statement, then evicts each of them     |
| `GET /categories`       | Products and stock value by category. Cached for 30 seconds, never evicted |
| `GET /health`           | 200 when the database answers                                              |

## Two instances, one cache

[`compose.yaml`](compose.yaml) starts PostgreSQL and Redis. Then start the application twice, here once per runtime:

```sh
docker compose up --detach --wait
bun run build

export DATABASE_URL=postgres://postgres:catalog@localhost:5432/catalog
export REDIS_URL=redis://localhost:6379
export LOG_LEVEL=debug
PORT=3001 node dist/main.js
PORT=3002 bun dist/main.js      # in another terminal, with the same variables
```

Read a product on `3001`, then on `3002`: the second instance runs no SQL. Change it on `3002`, and `3001` gives the new
one. Now stop Redis:

```sh
docker compose stop redis
```

The requests still succeed, from the database, with one warning in the logs. Start it again, and the cache is back.

`docker compose down --volumes` removes everything.

### Configuration

Read by [`ConfigPlugin`](../../packages/config/README.md) from `.env` files, then from the environment, which wins.

| Variable        | Default            | Description                                                           |
| --------------- | ------------------ | --------------------------------------------------------------------- |
| `DATABASE_URL`  | —                  | PostgreSQL server. Unset: PGlite in memory, for one instance          |
| `REDIS_URL`     | —                  | Redis or Valkey server of the cache. Unset: the memory of the process |
| `CACHE_PREFIX`  | `catalog:`         | First characters of the keys in Redis                                 |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | API address (`PORT=0`: a free port, logged when ready)                |
| `LOG_LEVEL`     | `info`             | `debug` writes every SQL statement                                    |
| `METRICS_PORT`  | —                  | Prometheus `/metrics` on this port                                    |
| `EXPOSE_ERRORS` | `false`            | Send the message of unexpected errors in 500 responses (development)  |

## Try breaking it

The compiler checks the caches. Each of these edits stops `bun run dev` and `bun run build`
([`test/build-check.test.ts`](test/build-check.test.ts) proves it):

| Edit                                           | Error                                                                            |
| ---------------------------------------------- | -------------------------------------------------------------------------------- |
| `key: ['product.sku']` on `save()`             | `NewProduct has no property 'sku', in the path 'product.sku'`                    |
| `key: ['product.stock']` on `save()`           | `'product.stock' may be a number, and the key of ProductById has a string there` |
| `ttl: '30 sec'` on `summarize()`               | `'ttl': '30 sec' is not a duration: use '30s'`                                   |
| The name `'products.by-id'` for `ProductPages` | `Two caches are named 'products.by-id': ProductById and ProductPages`            |
| A method `next()` in `ProductPage`             | `The cache ProductPages holds a ProductPage, which has methods (next())`         |

## Tests

| Script             | Does                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `test`             | Unit and HTTP tests, two instances in memory, the build errors above                              |
| `test:integration` | Two instances on PostgreSQL and Redis containers (Docker)                                         |
| `test:e2e`         | Builds, then runs the bundle on Node.js and Bun. `ZNIGHT_E2E_REDIS_URL` gives both the same Redis |
| `typecheck`        | Generates the container, then `tsc --noEmit`                                                      |
