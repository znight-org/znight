---
description: "@znight/openapi - OpenAPI 3.1 documents generated from your controllers at build time, checked by the compiler, served with Scalar or Swagger UI on every HTTP adapter."
---

# @znight/openapi <Badge type="tip" text="since 0.1.0" />

An **OpenAPI 3.1** document for your `@znight/http` application, without describing the API twice. Paths,
parameters, schemas, statuses and access decisions come from the code that already runs. Your JSDoc and a few
`@Api*` decorators add what cannot be inferred.

::: tip Guide
This page is the reference. To document an API step by step (operations, security, emitting the file in CI, typed
clients, contract tests), read the [OpenAPI guide](/guide/openapi).
:::

## Installation {#installation}

```sh
npm install @znight/openapi
npm install @scalar/api-reference     # optional, with ui: 'scalar': serve it from node_modules, not the CDN
npm install @valibot/to-json-schema   # optional: Valibot schemas (Zod and ArkType need nothing)
```

```ts [src/main.ts]
import { HttpPlugin } from '@znight/http'
import { OpenApiPlugin } from '@znight/openapi'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ port: 3000 }), OpenApiPlugin.configure({ ui: 'scalar' })],
})
await app.start() // GET /openapi.json, GET /docs (Scalar)
```

Nothing else is needed. The document has one operation per route, and its title, version and description come from
`package.json`.

`ui` has no default: without it, the plugin serves the document only.

::: details Where the UI is loaded from
`@scalar/api-reference` and `swagger-ui-dist` are optional peer dependencies, never installed for you. When you
installed the package, the page loads it from `node_modules`. Otherwise, it loads the jsDelivr copy pinned by the
release, with Subresource Integrity.
:::

## How it works {#how-it-works}

1. **At build time**, the compiler extension reads the routes, the handler signatures, their JSDoc and the
   annotated return types. It turns TypeScript types into JSON Schema 2020-12 and checks everything. A duplicate
   operation id or a `bigint` in a JSON response is a build error, with a location and a hint.
2. **When the document is assembled**, your schemas (Zod, Valibot, ArkType...) are converted by their own library,
   through [Standard JSON Schema](https://standardschema.dev/json-schema). Requests use the input schema,
   responses the output schema. The compiler never runs your code.
3. **At runtime**, `OpenApiPlugin` serves `GET /openapi.json` (precomputed bytes, strong ETag) and the UI you
   chose. It works the same on every HTTP adapter, on Node.js 24+ and Bun 1.3+.

## What is inferred

| From your code                                                         | In the document                                                              |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Routes (`fullPath`, `:id` → `{id}`), the HTTP `prefix`                 | `paths`; the prefix goes to `servers`                                        |
| `@Param`, `@Query`, `@Headers` with their declared types and defaults  | parameters, with the schema of the coercion (`limit = 20` → `default`)       |
| `@Cookie`, `@SignedCookie`                                             | `in: cookie` parameters                                                      |
| `@Body(S)` / `@Validate(S)`, upload parameters                         | `requestBody`: the **input** schema of `S`, or `multipart/form-data`         |
| The annotated return type (`Promise<BookResponse>`, `HttpResponse<T>`) | the success response: status, media type and schema                          |
| `@Sse` routes (`AsyncIterable<SseEvent<T>>`)                           | a `text/event-stream` response, the schema of `T` in `x-znight-event-schema` |
| `z.output<typeof S>` and its Valibot and ArkType equivalents           | the **output** schema of `S`                                                 |
| JSDoc of handlers, controllers, interfaces and properties              | `summary`, `description`, `deprecated`, schema descriptions                  |
| Route decisions (`@Public()`, `@Roles(...)`)                           | `security`, through the `decisions` of the document                          |
| Routes that coerce, validate, read a body or upload files              | the standard `400`, `413` and `415` error responses                          |

### Annotate return types {#return-types}

The compiler reads types. It does not infer them from method bodies. A route whose success response cannot be
documented is [`ZNIGHT031`](/reference/error-codes#znight031), unless an `@ApiResponse` covers it.

| Return type                           | Documented response                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| A string, string literal, string enum | `text/plain`                                                                          |
| `string \| null`                      | `text/plain` and `application/json`                                                   |
| Any other value                       | `application/json`                                                                    |
| `HttpResponse<A> \| HttpResponse<B>`  | `A \| B`; declare the other 2XX statuses with `@ApiResponse`                          |
| `T \| undefined`                      | An extra empty `204` (not on POST, nor with `@HttpCode`)                              |
| `HttpResponse.sse()`                  | A `200` `text/event-stream`, even on POST (unless `@HttpCode`)                        |
| A body with `@HttpCode(204)` or 304   | An error, [`ZNIGHT035`](/reference/error-codes#znight035): the body would not be sent |

## Documenting operations

JSDoc gives the summary, the description and the deprecation of each operation. The decorators add what the
signature does not say. The guide has a complete controller: [Document operations](/guide/openapi#operations).

| Decorator                                                     | Purpose                                                                    |
| ------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `@OpenApiDocument(options)`                                   | Options of the document (one per application, optional)                    |
| `@ApiOperation({ summary, operationId, ... })`                | Overrides the JSDoc and the defaults of an operation                       |
| `@ApiTags(...names)`                                          | Tags of a controller or a route (default: the controller name)             |
| `@ApiResponse<T>(status, { description, schema })`            | Declares or overrides a response; the body type comes from `T` or `schema` |
| `@ApiBody<T>(...)`, `@ApiQuery<T>(...)`, `@ApiHeader<T>(...)` | What a handler reads outside its signature (`ctx.rawBody()`, `ctx.query`)  |
| `@ApiSecurity(...requirements)`                               | Security of a controller or route; no argument means public                |
| `@ApiExclude()`                                               | Leaves a controller or route out of the document                           |

Like every Znight decorator, they are markers: the compiler reads them (type arguments included),
and they are stripped from the bundle.

## The document and its security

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

- The title and the description come from the JSDoc of the class.
- `securityScheme()` declares a scheme. You reference it by value, so a typo is a compile error.
- `decisions` maps the [route decisions](/guide/security#route-decisions) of your guards to OpenAPI security
  requirements.

## Plugin options

`OpenApiPlugin.configure(options)`, or a function of the container:

| Option           | Default           | Description                                                                      |
| ---------------- | ----------------- | -------------------------------------------------------------------------------- |
| `enabled`        | `true`            | `false` serves nothing (e.g. on a public deployment)                             |
| `path`           | `'/openapi.json'` | The JSON document, relative to the HTTP prefix                                   |
| `yaml`           | `false`           | A path (`'/openapi.yaml'`) also serves YAML (optional peer `yaml`)               |
| `ui`             | none              | `'scalar'` or `'swagger'`; omitted (or `false`): no API reference page           |
| `uiPath`         | `'/docs'`         | The page of the API reference UI (with `ui`)                                     |
| `document`       | `'build'`         | `{ file }` serves an `openapi.json` emitted at build time: no conversion at boot |
| `meta`, `guards` | `[]`              | Route metadata and guards of the documentation routes                            |

The documentation routes go through the same pipeline as your controllers: the `http:request` hook, the global
guards, then the `guards` of the option. When your application requires an access decision, give them one:

```ts
OpenApiPlugin.configure({ meta: [Public.meta()] }) // the documentation is public
```

The complete reference (every option, converters, the assembly function, the compiler contract) is
the [package README](../../packages/openapi/README.md).

## Emitting `openapi.json`

The document can also be written at build time, without starting the application. Commit it, and an API change
shows up in the diff of the pull request. Generate your clients from the same file.

```sh
znight openapi                      # writes openapi.json at the project root
znight openapi -o docs/openapi.yaml # YAML, chosen by the extension (needs yaml)
znight openapi --check              # CI: exit 1 when the file is missing or stale; never writes
znight openapi --prefix /api        # servers default when @OpenApiDocument declares none
znight build --openapi              # after the bundle: dist/openapi.json, next to dist/main.js
znight build --openapi --openapi-prefix /api # the same, with the HTTP prefix as servers default
```

Nothing is instantiated: the compiler generates the container, and a child process assembles the document from it.
The file is byte-identical on Node.js and Bun.

### With an HTTP prefix {#http-prefix}

Paths in the document never contain the HTTP prefix: it belongs to `servers`. When `HttpPlugin` has a `prefix` and
`@OpenApiDocument` declares no `servers`, pass the prefix when you emit the file. Clients generated from it then
call the right paths.

| You emit with               | Pass the prefix as                    |
| --------------------------- | ------------------------------------- |
| `znight openapi`            | `--prefix /api`                       |
| `znight build --openapi`    | `--openapi-prefix /api`               |
| The `openapi()` Vite plugin | `openapi({ output, prefix: '/api' })` |

When your Vite config registers its own `openapi()` plugin, the flags of `znight build` do not apply, and the CLI
warns about it.

### From Vite or a script {#vite-and-script}

The `openapi()` Vite plugin of `@znight/openapi/vite` writes the document after each build. In CI, let it check the
committed file instead:

```ts
openapi({ output: ['openapi.json', 'dist/openapi.json'], check: process.env['CI'] === 'true' })
```

The build then fails when `openapi.json` is stale, and never writes it. `dist/openapi.json` is a build artifact,
inside `build.outDir`, so it is always written.

`emitOpenApi()` of `@znight/openapi/emit` is the programmatic API.

### Serve the emitted file {#serve-the-file}

In production, serve the emitted file to skip the schema conversion at boot:

```ts
OpenApiPlugin.configure({ document: { file: new URL('./openapi.json', import.meta.url) } })
```

The plugin options `info`, `servers`, `filter` and `transform` still apply. Two problems are reported at boot, as
[`ZNIGHT030`](/reference/error-codes#znight030) warnings:

- the file was emitted from another build of the application;
- the file has no `servers` while the application has an HTTP prefix. It is then served with `[{ url: prefix }]`.

## Testing

In `TestApp`, the `OpenApi` provider gives the document. `validateResponse()` of `@znight/openapi/testing` checks a
response against it: status, media type, required headers and JSON body. It needs the optional peer
`@cfworker/json-schema`. The guide shows both: [Test the contract](/guide/openapi#testing).

## Diagnostics

| Code                                            | Meaning                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| [`ZNIGHT030`](/reference/error-codes#znight030) | Invalid OpenAPI definition (options, decorator usage, plugin setup) |
| [`ZNIGHT031`](/reference/error-codes#znight031) | Undocumented response (warning, error with `strict`)                |
| [`ZNIGHT032`](/reference/error-codes#znight032) | Unrepresentable type (a `bigint` in a JSON response is an error)    |
| [`ZNIGHT033`](/reference/error-codes#znight033) | Duplicate operation id                                              |
| [`ZNIGHT034`](/reference/error-codes#znight034) | Schema name conflict                                                |
| [`ZNIGHT035`](/reference/error-codes#znight035) | The documentation contradicts the route                             |
| [`ZNIGHT036`](/reference/error-codes#znight036) | Invalid security requirement                                        |
| [`ZNIGHT037`](/reference/error-codes#znight037) | A schema could not be converted while the document was assembled    |
