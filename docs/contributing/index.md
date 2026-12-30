---
description: How to contribute to Znight - repository layout, tooling (Bun, TypeScript 7, Biome, tsdown), conventions, tests and the documentation site.
---

# Contributing

Thanks for your interest in Znight! Issues, discussions and pull requests are welcome on
[GitHub](https://github.com/znight-org/znight). A typical contribution:

1. Create a branch, and make the change with its tests.
2. Update the docs, and the [specification](#the-specification-comes-first) when a contract changes.
3. Run `bun run test`, `bun run typecheck` and `bun run check`.
4. Add a [changeset](#releases) when users of a package will see the change.
5. Open a pull request.

## Setup

The repository is a [Bun](https://bun.sh) workspace. You need:

- Bun 1.5, the version pinned in `package.json#packageManager`;
- Node.js 24+ (`.nvmrc`).

```sh
git clone https://github.com/znight-org/znight.git
cd znight
bun install
```

| Command                    | What it does                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `bun run test`             | Tests of the packages, the docs and the repository (`tests/`), packages used from source   |
| `bun run test:coverage`    | The same with coverage                                                                     |
| `bun run test:examples`    | The `test` script of every example application                                             |
| `bun run test:e2e`         | Builds the packages, then tests the examples, the generated modules and the CLI end to end |
| `bun run test:integration` | Messaging drivers and Redis cache store, real servers (Docker)                             |
| `bun run typecheck`        | `tsc --noEmit` for every workspace (sources and tests) and `tests/`                        |
| `bun run check`            | Biome lint + format check                                                                  |
| `bun run check:fix`        | Biome with fixes                                                                           |
| `bun run build`            | Build every package with tsdown                                                            |
| `bun run docs:dev`         | Documentation site in development mode                                                     |
| `bun run docs:build`       | Build the documentation site (fails on dead links)                                         |

## Run an example

The examples load the `dist` of the packages. Build the framework once, then run an example in development mode:

```sh
bun install
bun run build
cd examples/rest-api
bun run dev
```

`dev` rebuilds and restarts the application on every change. After changing a package, run `bun run build` again
from the repository root. Do the same if `znight` reports that `dist/cli.mjs` is missing.

[Examples](/examples) describes each application. Their READMEs list the endpoints with `curl` commands.

## Repository layout

```txt
znight/
├─ packages/
│  ├─ core/           # runtime: container, application, plugins, hooks, AOP, scopes, decorators, errors
│  ├─ compiler/       # Vite plugin, programmatic API, Bun preload: analysis, binding, validation, codegen
│  ├─ http/           # decorators, compiler extension, HttpPlugin, adapters (node, fastify, express, hono, bun)
│  ├─ openapi/        # decorators, compiler extension, OpenApiPlugin (Scalar, Swagger UI), build-time emit
│  ├─ messaging/      # decorators, compiler extension, MessagingPlugin, drivers
│  ├─ schedule/       # decorators, compiler extension, SchedulePlugin, distributed locks
│  ├─ graphql/        # decorators, compiler extension (code-first, schema-first), GraphQLPlugin, engine, Yoga and Apollo drivers
│  ├─ websocket/      # decorators, compiler extension, WebSocketPlugin, ws and Bun transports
│  ├─ events/         # @OnEvent, compiler extension, EventsPlugin, EventPublisher
│  ├─ cache/          # createCache, @Cacheable, @CacheEvict, compiler extension, CachePlugin, memory and Redis stores
│  ├─ config/         # decorators, compiler extension, ConfigPlugin, loaders
│  ├─ observability/  # logger (pino), metrics (prom-client), tracing (OpenTelemetry)
│  ├─ cloudflare/     # createWorker(), CloudflarePlugin, WorkerContext (no compiler extension)
│  ├─ testing/        # TestBed, TestApp, mock helpers
│  └─ cli/            # the znight binary
├─ examples/          # runnable applications with their tests: rest-api, secure-api, storefront-api,
│                     # uptime-monitor, product-catalog, graphql-api, realtime-chat, microservice, worker, monorepo
├─ benchmarks/        # performance benchmarks, run by hand (not in CI): one application per
│                     # framework, the runner, the results of the benchmarks page
├─ rfcs/              # design documents of significant features, with their status
├─ tests/             # repository-wide tests: package boundaries, golden test of the examples
├─ scripts/           # generators of the brand assets and of the documentation diagrams
└─ docs/              # this site (VitePress); docs/internals holds the architecture specification
```

## RFCs

A significant feature, such as a new package or a new contract between packages, starts as an RFC in
[`rfcs/`](https://github.com/znight-org/znight/tree/main/rfcs). It is discussed before any implementation. The
[roadmap](/roadmap#rfcs) lists every RFC with its status.

## The specification comes first

The compiler generates code that the runtime packages consume, so both sides follow one **normative contract**: the
[architecture specification](/contributing/architecture). When an implementation needs to deviate, update the
specification in the same change.

## Conventions

### Package sources {#package-sources}

The sources in `packages/*/src` run as is on Node.js 24 and Bun:

- Relative imports use the `.ts` suffix.
- No parameter properties, enums, namespaces or decorators (`erasableSyntaxOnly`). Tests may use them.
- Exports have explicit types (`isolatedDeclarations`).
- Modules are small and focused, ESM only, with JSDoc on public APIs. An `any` needs a justified `biome-ignore`.
- Integrations (fastify, amqplib, prom-client...) are optional peer dependencies, loaded from subpath exports.
- Every helper that the generated code calls is exported from the root entry of its package. It is documented in the
  "Compiler contract" section of the README, and kept stable.

### The source condition {#source-condition}

Each package exposes a `@znight/source` export condition pointing to its TypeScript sources. The repository scripts
run with `--conditions=@znight/source`, so you can test without building anything.

::: details Type-check the sources through the condition
A `tsconfig.json` with `"customConditions": ["@znight/source"]`, as in the examples, also needs
`"allowImportingTsExtensions": true` and `noEmit`. The sources import each other with the `.ts` suffix, which `tsc`
otherwise rejects (TS5097).
:::

### Tests {#tests}

Tests use `bun:test` and live in `packages/<pkg>/test/**/*.test.ts`, with their fixtures in `test/fixtures/`.
`tests/boundaries.test.ts` enforces the boundaries between packages.

To run the tests of one package, point `bun test` at its folder:

```sh
bun test --conditions=@znight/source ./packages/http
```

Slow tests are opt-in:

| Variable               | Tests                                                              | Needs                                 |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------- |
| `ZNIGHT_INTEGRATION=1` | The messaging drivers against real brokers                         | Docker                                |
| `ZNIGHT_CLI_E2E=1`     | A scaffolded application, end to end                               | `bun run build`                       |
| `ZNIGHT_E2E=1`         | The examples end to end, and the golden test of the generated code | `bun run build`, npm and the registry |

### Error codes {#error-codes}

Codes come from `ErrorCode` in `@znight/core`. They are allocated in order, inside the block of the package
(`rfcs/README.md`). A new code needs, in the same change:

1. its entry in `ERROR_DESCRIPTIONS`;
2. a row in the validation table of the specification (§4.8);
3. in the [error reference](/reference/error-codes), a row in the summary table, a
   `## ZNIGHTxxx: Title {#znightxxx}` section and the updated range in the frontmatter description.

`docs/test/site.test.ts` checks it.

### Commits {#commits}

Commits follow [Conventional Commits](https://www.conventionalcommits.org): `feat(core): ...`,
`fix(compiler): ...`, `docs: ...`.

## Documentation

The site lives in `docs/` and is built with [VitePress](https://vitepress.dev):

```sh
bun run docs:dev     # http://localhost:5173
bun run docs:build   # production build, fails on dead links
```

- **Guides** explain how to do something. **Package pages** are the reference: options, exports, limitations.
- Copy code samples from tests or examples when you can. The docs tests check every `@znight/*` import.
- Pages are Markdown with VitePress extensions (`::: tip`, `::: code-group`, `<Badge>`...).
- Every page has a `description` in its frontmatter and an entry in a sidebar.
- Link to other pages with absolute paths without extension (`/guide/scopes#rules-between-scopes`).
- Link to repository files with relative paths (`../../packages/core/src/errors.ts`): they are
  rewritten to GitHub links at build time.
- When you rename or move a section, keep its anchor (`{#old-anchor}`): other pages may link to it.
- Mark a section describing an API that is not implemented yet with an HTML comment starting with
  `TODO(api): verify against implementation`. The docs tests reject any other `TODO` comment.
- The build also writes the site for AI agents ([llms.txt](https://llmstxt.org)): `llms.txt` and `llms-full.txt`,
  made from the sidebars and the descriptions, and the Markdown version of each page (`/guide/scopes.md`).
  There is nothing to maintain by hand, except the notes at the top of `llms.txt` (`llmsNotes()` in
  `docs/.vitepress/config.ts`).
- The brand assets (logo, mark, favicons, social preview) live in `docs/public`.

## Releases

Every change to `main` goes through a pull request, merged once CI passes. CI runs lint, typecheck, the build, every
test suite on Node.js and Bun, the docs build, and an installation of the packed packages in a fresh application.

All `@znight/*` packages share one version, managed with [Changesets](https://changesets.dev):

1. A pull request that changes a published package for its users adds a changeset (`bun run changeset`). Before 1.0,
   a breaking change is a `minor`, everything else a `patch`.
2. Merged changesets feed a "chore: version packages" pull request.
3. Merging that one publishes to npm, after the approval of a maintainer, and deploys this site to GitHub Pages.

The maintainer guide is [`RELEASING.md`](https://github.com/znight-org/znight/blob/main/RELEASING.md).
