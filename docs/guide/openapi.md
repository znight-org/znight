---
description: Document an HTTP API with @znight/openapi - serve an OpenAPI 3.1 document and a Scalar or Swagger UI, what is inferred from your code, documenting operations, security from route decisions, emitting openapi.json in CI, typed clients and contract tests.
---

# OpenAPI

`@znight/openapi` builds an **OpenAPI 3.1** document from the code you already have: routes, parameter types,
validation schemas, return types and access decisions. You add the rest with JSDoc and a few `@Api*`
decorators.

The compiler checks the documentation too. A duplicate operation id or an unknown security scheme fails the
build.

This page shows how to document an API. The [package reference](/packages/openapi) lists every option,
decorator and rule.

## Serve the document and a UI {#serve}

```sh
npm install @znight/openapi
npm install @scalar/api-reference     # optional, with ui: 'scalar': served from node_modules, not the CDN
```

```ts
import { HttpPlugin } from '@znight/http'
import { OpenApiPlugin } from '@znight/openapi'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ port: 3000 }), OpenApiPlugin.configure({ ui: 'scalar' })],
})
await app.start() // GET /openapi.json, GET /docs (Scalar)
```

That is all. Every route is documented, and the title, version and description come from `package.json`.

`ui` is `'scalar'` or `'swagger'`. Without it, only the JSON document is served.

The two documentation routes go through your global guards, like any other route. If your application requires
an [access decision](./security#route-decisions), give them one:

```ts
OpenApiPlugin.configure({ ui: 'scalar', meta: [Public.meta()] }) // the documentation is public
```

To serve nothing, for example on a public deployment, set `enabled: false`.

## What is inferred {#inferred}

| From your code                                            | In the document                                                   |
| --------------------------------------------------------- | ----------------------------------------------------------------- |
| Routes and the HTTP `prefix`                              | `paths` (`:id` → `{id}`), the prefix in `servers`                 |
| `@Param`, `@Query`, `@Headers`, `@Cookie` and their types | parameters, with the schema of the coercion and the defaults      |
| `@Body(S)`, upload parameters                             | `requestBody`: the **input** schema of `S`, `multipart/form-data` |
| The annotated return type (`Promise<BookResponse>`)       | the success response: status, media type and schema               |
| JSDoc of handlers, controllers, interfaces and properties | `summary`, `description`, `deprecated`, schema descriptions       |
| Route decisions (`@Public()`, `@Roles(...)`)              | `security`                                                        |
| Routes that coerce, validate, read a body or upload files | the standard `400`, `413` and `415` error responses               |

::: warning Annotate your return types
The compiler reads the types that you write; it does not infer them from the body of a method. A route without
a documented success response is reported as [`ZNIGHT031`](/reference/error-codes#znight031): a warning, or an
error with the `strict` option. Annotate it, or add an `@ApiResponse`.
:::

The [inference rules](/packages/openapi#what-is-inferred) cover statuses, media types and `HttpResponse<T>`.

## Document operations {#operations}

Write JSDoc as you would anyway. Add decorators for what the signature does not say:

```ts
import { Body, Controller, Get, HttpResponse, Param, Post, Query } from '@znight/http'
import { ApiResponse, ApiTags } from '@znight/openapi'

/** Books of the shelf. */
@Controller('/books')
@ApiTags('Books')
export class BookController {
  constructor(private readonly books: BookService) {}

  /**
   * List books
   *
   * Sorted and paginated, filtered by text.
   * @param search Case-insensitive search in titles and authors.
   */
  @Get()
  async list(@Query('q') search?: string, @Query('limit') limit = 20): Promise<Page<BookResponse>> {
    /* ... */
  }

  /** Get a book */
  @Get('/:id')
  @ApiResponse(404, { description: 'No book with this id' })
  async get(@Param('id') id: number): Promise<BookResponse> {
    /* ... */
  }

  /**
   * Add a book
   * @returns The new book. Its URL is in the `location` header.
   */
  @Post()
  @ApiResponse(409, { description: 'A book with this ISBN is already on the shelf' })
  async create(@Body(CreateBook) input: CreateBook): Promise<HttpResponse<BookResponse>> {
    const book = await this.books.add(input)
    return HttpResponse.created(toResponse(book), `/books/${book.id}`) // 201 + location
  }
}
```

**In JSDoc**, the first paragraph is the `summary` and the rest the `description`. `@param` describes a
parameter, `@returns` the success response, and `@deprecated` marks the operation.

**With decorators:**

| Decorator                                   | Documents                                                                              |
| ------------------------------------------- | -------------------------------------------------------------------------------------- |
| `@ApiResponse(status, options)`             | An error response, from the handler or an [exception mapper](./http#exception-mappers) |
| `@ApiBody()`, `@ApiQuery()`, `@ApiHeader()` | What a handler reads outside its signature, such as `ctx.rawBody()`                    |
| `@ApiTags()`                                | The group of the operation                                                             |
| `@ApiExclude()`                             | Nothing: it leaves the route out                                                       |

## Security from route decisions {#security}

Declare your security schemes once, and say which one each [route decision](./security#route-decisions)
requires. Every operation is then documented with the security that its guards enforce:

```ts [src/api.ts]
import { OpenApiDocument, securityScheme } from '@znight/openapi'

import { Public, Roles } from './auth/access.js'

export const Bearer = securityScheme('bearer', { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })

/**
 * Bookshelf API
 *
 * A shelf of books. Every route needs a token, except the public ones.
 */
@OpenApiDocument({
  security: [Bearer], // default of every operation
  decisions: [{ when: Public, security: [] }], // @Public() routes need nothing
  tags: [{ name: 'Books', description: 'The shelf' }],
})
export class BookshelfApi {}
```

The title and the description come from the JSDoc of the class.

A typo in the name of a scheme does not compile, and an unknown OAuth scope is
[`ZNIGHT036`](/reference/error-codes#znight036). The [`storefront-api`](/examples#storefront-api) example
documents a bearer token and an API key this way.

## Emit `openapi.json` in CI {#emit}

Write the document to a file and commit it. An API change then shows up in the diff of the pull request, and
you can generate clients from the file. The application does not start:

```sh
znight openapi            # writes openapi.json at the project root
znight openapi --check    # CI: exit 1 when the file is missing or stale; never writes
znight build --openapi    # after the bundle: dist/openapi.json, next to dist/main.js
```

With an HTTP `prefix`, pass it to the command: `znight openapi --prefix /api`.

Two options go further ([all the flags](/packages/openapi#emitting-openapi-json)):

- **Serve the file in production** instead of building the document at boot:
  `OpenApiPlugin.configure({ document: { file: new URL('./openapi.json', import.meta.url) } })`.
- **Write it on every build** with the `openapi()` Vite plugin of `@znight/openapi/vite`.

### A typed client {#typed-client}

Generate TypeScript types from the committed file with `openapi-typescript`, then call the API with
`openapi-fetch`. When a server change breaks the contract, every caller that relied on it fails its type check.

The `storefront-api` example does it in `src/client/`:

```json [package.json]
{
  "scripts": {
    "openapi": "znight openapi",
    "client:generate": "npm exec --yes --package=typescript@5.9.3 --package=openapi-typescript@7.13.0 -- openapi-typescript openapi.json -o src/client/schema.d.ts"
  }
}
```

::: warning TypeScript 7
`openapi-typescript` needs the JavaScript API of TypeScript 5, which TypeScript 7 does not have. Run it with
its own TypeScript 5, as above. Keep `npm exec`: under `bun run`, `npx -p a -p b` only keeps the last package.
:::

## Test the contract {#testing}

The `OpenApi` provider gives the document, and `validateResponse()` compares a response with it:

```ts
import { OpenApi } from '@znight/openapi'
import { validateResponse } from '@znight/openapi/testing'

test('the served document is the committed one', async () => {
  await using app = await createTestApp()
  const served = await app.inject({ url: '/openapi.json' })
  expect(served.status).toBe(200)
  expect(served.body).toBe(readFileSync('openapi.json', 'utf8')) // stale: run `znight openapi`
})

test('GET /books/:id answers what its documentation says', async () => {
  await using app = await createTestApp()
  const document = await app.get(OpenApi).document()
  const response = await app.inject({ url: '/books/1', headers: { authorization: `Bearer ${token}` } })
  expect(validateResponse(document, { method: 'GET', path: '/books/{id}', response })).toEqual([])
})
```

`validateResponse()` checks the status, the media type, the required headers and the JSON body. Install
`@cfworker/json-schema` to use it.

If you do not commit `openapi.json`, a snapshot of the document is a lighter test:
`expect(document).toMatchSnapshot()`.
