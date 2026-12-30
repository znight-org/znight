# Znight architecture

This document is the technical specification of Znight. It is the contract between the packages:
the compiler generates code that the runtime packages consume, so both sides MUST follow it. When
an implementation needs to deviate, update this document in the same change.

Normative words (MUST, SHOULD, MAY) are used in their RFC 2119 sense. Paragraphs marked
**Impl.** describe implementation-defined behaviour of the current implementation: users may observe
it and package READMEs document it, but other packages MUST NOT rely on it and it may change in a
minor release without changing the contract.

## 1. Principles

1. **Compile-time DI.** The compiler (`@znight/compiler`, a programmatic API + a Vite plugin and a
   Bun preload) parses the application with [oxc](https://oxc.rs), resolves every injection point
   to a concrete provider, validates the graph and generates a plain TypeScript module (its
   `metadata` export, and `createApplication()` bound to it). No `reflect-metadata`, no
   `emitDecoratorMetadata`, no runtime type lookup.
2. **Decorators are markers.** Every Znight decorator is a no-op function at runtime. The compiler
   reads them from the AST; the Vite plugin strips them from the bundle by default.
3. **Flat DI.** One global container, no modules. Providers are discovered by scanning sources
   (application and provider libraries).
4. **Composable.** Each feature (HTTP, OpenAPI, GraphQL, WebSocket, messaging, events, scheduling,
   caching, config, observability) is a separate package made of marker decorators, an optional
   compiler extension (`@znight/<pkg>/compiler`) and a runtime plugin (`XxxPlugin.configure()`).
5. **Runtime agnostic.** Runtime packages run on Node.js >= 24 and Bun >= 1.3 (ESM only) and only
   rely on standard APIs (`node:async_hooks`, `fetch`, `node:util`, `Symbol.asyncDispose`...).
6. **Fast.** Native parser/resolver, per-file caches keyed by content hash, global recomputation of
   the (cheap) binding phase. At runtime: generated factories called in a precomputed order,
   independent async singletons initialised concurrently.
7. **Fail loudly, early, precisely.** Every misconfiguration that can be detected at build time is a
   `ZNIGHTxxx` diagnostic with a source location and hints. Runtime errors carry a code, the
   dependency path and the original `cause`.

## 2. Repository layout & conventions

```
packages/
  core/           runtime: container, application, plugins, hooks, AOP, scopes, decorators, errors
  compiler/       programmatic API (+ Vite plugin, Bun preload): analysis, binding, validation, codegen
  http/           decorators, compiler extension, HttpPlugin, adapters (node, fastify, express, hono, bun)
  messaging/      decorators, compiler extension, MessagingPlugin, drivers (memory, rabbitmq, sqs, kafka, pubsub, nats, azure-service-bus, redis)
  config/         decorators, compiler extension, ConfigPlugin, loaders (env, dotenv, json, yaml, vault, aws, gcp, azure, oci, inline)
  observability/  Logger (pino), metrics (prom-client), tracing (OpenTelemetry), interceptors, ObservabilityPlugin
  openapi/        decorators, compiler extension, OpenApiPlugin, OpenAPI 3.1 assembly (buildOpenApiDocument),
                  emission (/emit, /vite: `znight openapi`), validateResponse (/testing) (RFC 0002)
  schedule/       decorators, compiler extension, SchedulePlugin, SchedulerRegistry, cron engine, lock
                  stores, test clock and lock store scenarios (/testing) (RFC 0004)
  graphql/        decorators, compiler extension (schema derived from TypeScript types, or schema-first
                  SDL checked at build time), GraphQLPlugin (graphql-js 17, GraphQL over HTTP and SSE,
                  or a driver: /yoga, /apollo, RFC 0009), loaders, PubSub, test helpers (/testing) (RFCs 0005, 0007)
  events/         decorators (@OnEvent), compiler extension, EventsPlugin, EventPublisher, dispatcher, test
                  helpers (/testing) (RFC 0011)
  websocket/      decorators, compiler extension, WebSocketPlugin, gateways, rooms, transports (/ws, /bun),
                  test helpers (/testing) (RFC 0003)
  cloudflare/     createWorker(), CloudflarePlugin, WorkerContext: an application on Cloudflare Workers (RFC 0016)
  cache/          createCache(), decorators (@Cacheable, @CacheEvict), compiler extension, CachePlugin,
                  CacheManager, memory store, store scenarios (/testing) (RFC 0017)
  testing/        TestBed (auto-mocking), TestApp (e2e), mocks and spies
  cli/            `znight` binary: new, generate, g, dev, build, start, openapi
examples/         runnable example applications: rest-api, microservice, worker, secure-api, storefront-api,
                  uptime-monitor, graphql-api, realtime-chat, monorepo (services + a source provider
                  library); each has its own tests (`bun run test:examples`)
tests/            repository-wide tests: boundaries (§2), golden test of the examples (§4.1)
benchmarks/       performance benchmarks, run by hand (not in CI)
docs/             VitePress documentation site (this file is rendered under /contributing/)
rfcs/             design documents of significant changes, with their status and the error code allocation
scripts/          brand and diagram generators, release scripts
```

Tooling: bun workspaces (+ catalogs), TypeScript 7 (`tsc --noEmit`), tsdown (build), Biome (lint +
format), `bun test` (tests). All `@znight/*` packages are versioned in lockstep.

### Source condition

Each package exposes a `@znight/source` export condition pointing to its TypeScript sources, before
`types`/`default` (dist). Repository scripts pass `--conditions=@znight/source` so packages are used
from source without building. Framework sources MUST be directly executable by Node 24 (type
stripping) and Bun:

- relative imports use the `.ts` suffix (`import { Container } from './container.ts'`);
- `erasableSyntaxOnly`: no parameter properties, enums, namespaces or decorators in package `src/`
  (tests and examples may use them);
- `isolatedDeclarations`: every exported function / class member has an explicit type;
- sources also type-check with `noPropertyAccessFromIndexSignature` (index-signature members are
  read with brackets: `process.env['NODE_ENV']`), so applications type-checking Znight through
  `@znight/source` with strict settings stay green.

A project type-checking the framework sources through the condition (`customConditions:
["@znight/source"]`: the examples, a monorepo developing against a checkout) also needs
`allowImportingTsExtensions` (hence `noEmit`), since those sources import each other with the `.ts`
suffix (TS5097 otherwise).

Each package has `tsconfig.json` (sources, strict library settings) and `test/tsconfig.json` (tests,
Bun types, decorators allowed). `typecheck` runs both.

### Package conventions

- `src/index.ts` is the public runtime entry. Additional entries (`src/compiler/index.ts`,
  `src/adapters/fastify.ts`...) are declared in `tsdown.config.ts` **and** `package.json#exports`
  with the same `@znight/source` / `types` / `default` triple.
- Tests: `packages/<pkg>/test/**/*.test.ts` with `bun:test`; fixtures in `test/fixtures/`.
  Broker integration tests run only with `ZNIGHT_INTEGRATION=1` (Docker, testcontainers), the CLI
  end-to-end test only with `ZNIGHT_CLI_E2E=1`, the end-to-end tests of the examples and the golden
  test only with `ZNIGHT_E2E=1` (after `bun run build`). Root scripts: `test` (packages, docs and
  `tests/`, from sources), `test:examples` (the `test` script of every example), `test:e2e` (build,
  then the examples, `tests/` and the CLI end-to-end test with their flags), `test:integration`.
- Third-party integrations (fastify, amqplib, pino...) are **optional peer dependencies** (plus exact
  devDependencies for tests) unless the package cannot work without them. Adapters and drivers live
  in subpath exports, so their clients are only loaded when used; optional peers needed by a root
  entry (`yaml`, the AWS SDK, `prom-client`, `pino-pretty`) are loaded lazily (non-literal dynamic
  import, or `createRequire` for CommonJS peers), so bundlers never require an absent peer.
  Third-party `dependencies`/`peerDependencies` use caret ranges; `@znight/core` is a
  `workspace:*` dependency (an exact version once packed: lockstep) and the optional
  `@znight/compiler` peer a `workspace:^` range. Another first-party package a feature builds on is
  a `workspace:^` peer: required for `@znight/http` in `@znight/openapi` and `@znight/graphql`,
  optional (`peerDependenciesMeta`) for `@znight/openapi` in the CLI and `@znight/testing` in
  `@znight/graphql`. `@znight/websocket` is the exception: it lists `@znight/http` under
  `dependencies` (`workspace:*`, RFC 0003 §9).
- Boundaries (enforced by the packages' own tests and, for every package, by
  `tests/boundaries.test.ts`, which follows the value imports of each `package.json#exports` entry):
  - `<pkg>/compiler` entries only `import type` from `@znight/compiler` and never import the
    package's runtime entry (so building never loads fastify, amqplib...). Code they share with the
    runtime lives in import-free modules (`@znight/config` `conventions.ts`/`coerce.ts`;
    `@znight/http` `path.ts`, `mime.ts`, `size.ts`; `@znight/openapi` `shared.ts`, the grammars of
    operation ids, header names and media types; `@znight/schedule` `cron/*` (parser, fields, time
    zones, never-fires analysis: one cron engine for the build and the process) and `names.ts`;
    `@znight/cache` `names.ts`; `@znight/graphql` `names.ts`, `schema-hash.ts` (`node:crypto` only), `sdl.ts`,
    `type-ref.ts`, `metadata.ts`) or is duplicated in one and kept equal by a test
    (`@znight/messaging` retry constants). Other import-free runtime modules (`@znight/http`
    `cookies.ts`, `sse-parse.ts`) are safe to import anywhere;
  - runtime entries never import `./compiler`;
  - `@znight/compiler` is at most an optional peer of feature packages and of the CLI.

## 3. Runtime metadata

Exact types: [`packages/core/src/metadata.ts`](../../packages/core/src/metadata.ts).

### 3.1 Tokens

A **token** is the canonical identity (§4.1) of the declaration that defines the provider:

| Provider                    | Token                            | Example                                     |
| --------------------------- | -------------------------------- | ------------------------------------------- |
| Class in the application    | `<path>#<ClassName>`             | `src/users/user.service.ts#UserService`     |
| Class exported by a package | `<package>#<ExportName>`         | `@acme/auth#JwtService`                     |
| `@Provides` method          | `<factory class token>.<method>` | `src/db/db.factory.ts#DbFactory.createPool` |
| External (plugin-provided)  | `<package>#<ExportName>`         | `@znight/observability#Logger`              |

Tokens never change when unrelated code is added, cannot collide across files or packages, and
are namespaced for externals. The **display name** of a token is the part after the last `#`
(`UserService`, `DbFactory.createPool`); it is used in messages. `container.get('UserService')`
accepts a display name when it is unique, and throws ZNIGHT008 listing the candidates otherwise. The
public API is class-first: `container.get(UserService)`.

### 3.2 Shape

```ts
interface ZnightMetadata {
  version: 1 // metadata format, checked by Container.create
  compiler?: string // @znight/compiler version that produced it
  providers: Record<Token, ProviderDefinition>
  resolutionOrder: Token[] // topological (dependencies first), deterministic
  aliases?: Record<Token, Token> // provided-type identity / interface / base class -> provider token
  externals?: ExternalDefinition[] // tokens supplied at runtime by plugins
  extensions?: ZnightExtensionsMetadata // { http?, messaging?, config?, openapi?, schedule?, graphql?, events?, websocket?, cache? }, augmented by each package
}

interface ProviderDefinition {
  scope: 'singleton' | 'request' | 'transient'
  class?: Constructor // enables container.get(Class)
  deps: DependencyRef[] // Token | { token, optional: true } | { multi: Token[] } | { lazy: Token }
  factory: (deps: any[]) => T | Promise<T>
  async?: boolean // factory returns a promise (singletons only)
  interceptors?: Record<method, { async: boolean; chain: { dep: number; options?: unknown }[] }>
  dispose?: string // method to call on shutdown (@Provides({ dispose }))
  name?: string // @Named qualifier
  primary?: boolean
  source?: { file; line; column } // omitted in production builds by default
}

interface ExternalDefinition {
  token
  scope?: Scope // default singleton
  providedBy?: string // plugin name, used in messages
  optional?: boolean
}
```

`Lazy<T>` (`{ lazy: Token }`) injects `{ get(): T }`, resolved at call time in the current scope.
It is the escape hatch for ZNIGHT002 (cycles) and ZNIGHT003 (a singleton needing a request-scoped
value).

### 3.3 Generated module

`src/.znight/container.generated.ts` (option `outFile`). Example (output shape, `build` mode, an
application using `@znight/config` (`@Config('app')` with `@Env('PORT') port = 3000` and
`@Secret('API_KEY') apiKey?: string`), `@znight/http` and `@Logged` from `@znight/observability`; the
header carries the version of the compiler that ran):

```ts
// AUTO-GENERATED by @znight/compiler 0.9.5. Do not edit.
// biome-ignore-all lint: generated file
/* eslint-disable */
import type { CreateApplicationOptions, ZnightMetadata } from '@znight/core'
import { Application } from '@znight/core'
import type { ConfigFieldDefinition } from '@znight/config'
import { loadConfig } from '@znight/config'
import type { HttpContext } from '@znight/http'
import { coerce } from '@znight/http'
import { AppConfig } from '../app.config.js'
import { UserController } from '../users/user.controller.js'
import { UserService } from '../users/user.service.js'

const AppConfig$fields: readonly ConfigFieldDefinition[] = [
  {
    ['property']: 'port',
    ['env']: 'PORT',
    ['key']: 'app.port',
    ['type']: 'number',
    ['default']: 3000,
    ['required']: false,
    ['secret']: false,
  },
  {
    ['property']: 'apiKey',
    ['env']: 'API_KEY',
    ['key']: 'app.apiKey',
    ['type']: 'string',
    ['required']: false,
    ['secret']: true,
  },
]

/** Compiled dependency graph of this application (Application.create, TestApp.create, TestBed.create). */
export const metadata: ZnightMetadata = {
  version: 1,
  compiler: '0.9.5',
  providers: {
    ['src/app.config.ts#AppConfig']: {
      scope: 'singleton',
      class: AppConfig,
      deps: [{ token: '@znight/config#ConfigSource', optional: true }],
      factory: d => loadConfig(AppConfig, d[0], AppConfig$fields),
    },
    ['src/users/user.controller.ts#UserController']: {
      scope: 'singleton',
      class: UserController,
      deps: ['src/users/user.service.ts#UserService'],
      factory: d => new UserController(d[0]),
    },
    ['src/users/user.service.ts#UserService']: {
      scope: 'singleton',
      class: UserService,
      deps: ['@znight/observability#Logger', 'src/app.config.ts#AppConfig', '@znight/observability#LoggedInterceptor'],
      factory: d => new UserService(d[0], d[1]),
      interceptors: { ['findById']: { async: true, chain: [{ dep: 2, options: { ['level']: 'debug' } }] } },
    },
  },
  resolutionOrder: [
    'src/app.config.ts#AppConfig',
    'src/users/user.service.ts#UserService',
    'src/users/user.controller.ts#UserController',
  ],
  externals: [
    { token: '@znight/config#ConfigSource', providedBy: 'ConfigPlugin' },
    { token: '@znight/observability#LoggedInterceptor', providedBy: 'ObservabilityPlugin' },
    { token: '@znight/observability#Logger', providedBy: 'ObservabilityPlugin' },
  ],
  extensions: {
    ['config']: {
      ['configs']: [{ ['token']: 'src/app.config.ts#AppConfig', ['prefix']: 'app', ['fields']: AppConfig$fields }],
    },
    ['http']: {
      ['controllers']: [
        {
          ['token']: 'src/users/user.controller.ts#UserController',
          ['basePath']: '/users',
          ['guards']: [],
          ['interceptors']: [],
          ['meta']: {},
          ['routes']: [
            {
              ['method']: 'GET',
              ['path']: '/:id',
              ['fullPath']: '/users/:id',
              ['handler']: 'getUser',
              ['meta']: {},
              ['guards']: [],
              ['interceptors']: [],
              ['params']: [{ ['index']: 0, ['source']: 'param', ['name']: 'id', ['type']: 'number' }],
              ['invoke']: (c: UserController, ctx: HttpContext) =>
                c.getUser(coerce.number(ctx.params['id'], 'param "id"')),
            },
          ],
        },
      ],
    },
  },
}

/** Creates this application: `Application.create({ ...options, metadata })`. */
export function createApplication(options: CreateApplicationOptions = {}): Promise<Application> {
  return Application.create({ ...options, metadata })
}
```

Rules for generated code:

- **Deterministic**: no timestamps; output order derived from canonical identities only. A full
  compile and any sequence of incremental compiles produce byte-identical output, and output is
  identical with or without the `@znight/source` condition and on every OS.
- **Layout** (RFC 0015): the three header lines, the imports, the module-level constants, then the
  exports, in this order and each with its JSDoc: `export const metadata: ZnightMetadata = {...}`;
  `export function createApplication(options: CreateApplicationOptions = {}): Promise<Application>`
  returning `Application.create({ ...options, metadata })`. These are the only exports: no default
  export, no other name for `metadata`. `Application` (value) and `CreateApplicationOptions` (type) are imports
  of `@znight/core` like any other (a user class named `Application` is imported as
  `Application$1`). `CreateApplicationOptions` is `Omit<ApplicationOptions, 'metadata'>` (§8.2).
- **Reserved names**: `metadata`, `createApplication` and `d` (the factory parameter) are never
  bound by an import or a constant: a user class named `metadata` is imported as `metadata$1`.
- **Keys**: the fixed keys of the metadata format (`version`, `providers`, `scope`, `deps`,
  `factory`, `chain`...) are bare identifiers. Every key that comes from data — tokens, alias keys,
  method names in `interceptors`, extension names and every key of an extension section or of a
  literal value — is a computed, single-quoted string key (`['findById']`), so `__proto__` stays an
  own property. Values are produced by a single literal emitter (handles `undefined`, `NaN`,
  `±Infinity`, `-0`, bigint, `RegExp`, `Date`, nested objects/arrays; rejects functions, symbols,
  class instances and cycles). Extensions never splice raw strings (§6.5).
- **Imports** use **import routes** (§4.2), grouped and sorted: `@znight/core` first, then the other
  bare specifiers, then relative paths; for one specifier `import type` comes before the value
  import, and a type and a value import of the same binding are merged. Only imports and constants
  reachable from the emitted metadata are printed. Identifiers are validated and de-duplicated by
  identity order (`UserService`, `UserService$1`); they never shadow a global (`Date$1`), an arrow
  parameter nor a local declared by a block (`GenerateContext.block`, §6.5).
- **Constants**: `GenerateContext.constant(name, value, { type })` (§6.5) declares a module-level
  `const <name>: <type> = <value>` printed before the `metadata` export, in declaration order,
  de-duplicated like imports (`AppConfig$fields`, `AppConfig$fields$1`). `@znight/config` uses it
  for `<Class>$fields`, shared by the factory and the `config` section.
- **Omissions**: absent optional fields are omitted, never `undefined` (`exactOptionalPropertyTypes`):
  empty `aliases`/`externals`/`extensions`, an extension whose `generate` returns `undefined`,
  unset provider fields (`async`, `interceptors`, `dispose`, `name`, `primary`, `source`), an
  external's `scope` when it is `singleton`.
- **Factories**: `() => new X()` without dependencies, `d => new X(d[0], d[1])` for a class,
  `d => d[0].method(d[1])` for `@Provides` (`deps[0]` is the `@Factory` instance), or the node
  returned by an extension's custom factory. Interceptor dependencies are appended after the factory
  arguments; `chain[].dep` indexes `deps`.
- The code MUST type-check under strict user settings (`strict`, `noUnusedLocals`,
  `noUnusedParameters`, `noPropertyAccessFromIndexSignature`, `exactOptionalPropertyTypes`,
  `verbatimModuleSyntax`): index access uses brackets, unused arrow parameters are omitted
  (`(c: RootController) => c.index()`), `invoke` keeps typed parameters so handler signatures are
  type-checked.
- After assembly the compiler re-parses the module with oxc; a syntax error is a compiler bug
  reported (ZNIGHT018) with the name of the extension that produced the faulty section.
- `source` locations are emitted in `serve`/`test`, omitted in `build` (option `sourceLocations:
  'dev' | 'always' | false`). This applies to the module served from memory (the bundle): the disk
  copy is the `serve` rendering in every mode (`CompileResult.diskCode`, §6.2), so `znight
  generate`, `vite build`, the Bun preload and `--check` agree on one file. `source.file` is
  relative to the project root for application files and `<package>/<path in the package>` for
  package files (independent of symlinks and of the `node_modules` layout).
- **Error module**: when the compilation has errors, the module served instead
  (`renderErrorModule`, §6.2) keeps the header and the exports of the generated module (`metadata` and
  `createApplication`, typed: importers keep linking and type-checking) but throws a `ZnightError` carrying the formatted diagnostics when imported. It is never written to disk by `generate()`.
- **Impl.** formatting: a Prettier-like printer (120 columns, single quotes, no semicolons,
  trailing commas).
- Git policy: the generated file is ignored; `znight generate` (or the Vite plugin / Bun preload)
  creates it before `tsc` and tests. `znight generate --check` exits 1 when the file is stale.

## 4. Compiler: identities, resolution, binding

### 4.1 Canonical identity

Every declaration the compiler reasons about (classes, interfaces, type aliases, consts, decorator
functions) has a canonical identity string:

- **Application declarations** (file owned by the application root package): `<path>#<Name>`,
  where `<path>` is the realpath relative to the project root with POSIX separators and the exact
  on-disk casing, and `<Name>` the local declaration name. An import whose casing differs from the
  file on disk is a warning (ZNIGHT010 hint).
- **Package declarations** (nearest `package.json` of the resolved realpath has a `name` different
  from the root package): `<package name>#<ExportName>`, where `ExportName` is the name under which
  the package's **public entry** (root entry, or the subpath entry when the root does not export it)
  exports the declaration. It is computed by parsing the package entry (`.ts`, `.d.ts`, `.d.mts`)
  and following re-exports _inside_ the package; re-exports into another package continue with that
  package's rules. The result is independent of symlinks, `node_modules` layout and conditions.
- Member access on a default/namespace import (`import pg from 'pg'; pg.Pool`) maps to `pg#Pool`.
- Declarations only exported from a subpath entry: `<package>/<subpath>#Export` (the root entry wins
  when it exports the declaration too). `@types/x` maps to `x`. Namespace members use a dotted path
  (`@lib#tokens.Holder`). Package-internal (non-exported) declarations get
  `<package>/<relpath>#Name` and are never valid import routes. Node.js and Bun built-ins and untyped
  packages: `node:events#EventEmitter`, `bun#SQL`, `cjs-only#Thing`; globals: `globalThis#Date`.
- Known limitation: a `const` widened by declaration emit (`PREFIX: string` in `.d.ts`) evaluates
  to a value from sources but to a reference from `dist`.
- Compiler options that name types (`externals`) take identities, never bare names.

Golden test: compiling a fixture library from its sources and from its `dist` (with and without
`@znight/source`) yields identical identities, types, import routes and generated output.
`tests/golden.test.ts` (`ZNIGHT_E2E=1`, after `bun run build`) applies it to every example
application: each is compiled in a child process with the compiler, its extensions and the analysed
declarations taken from the sources (`--conditions=@znight/source` and the scan condition) and from
`dist`, on Node.js and on Bun, in `build` and `serve` modes; every generated module MUST be
byte-identical.

### 4.2 Import routes

Every value the generated module needs (provider classes, schemas, guards, helpers) has an import
route `(specifier, exportName | 'default', members?)`:

- application file: relative path from `outFile`, extension mapped (`.ts`/`.tsx` → `.js`, `.mts` →
  `.mjs`, `.cts` → `.cjs`; option `importExtension: 'js' | 'ts' | 'none'`), exported name actually
  exported by the **declaring** module (alias-aware: `export { Impl as UserService }`, `export
default` → default import);
- package declaration: bare specifier of the public entry + public export name, checked against the
  runtime conditions. Never a path into another package.
- Routes always point to the declaring module (an ESM barrel can only re-export what the declaring
  module exports), which also limits import cycles (ZNIGHT020). CommonJS packages (`export =`,
  untyped) are imported through `default` plus a member path.
- A provider or referenced value that is not exported (or an anonymous default export) is
  ZNIGHT005 with the fix-it "export it". A provider class exported as a type only (`export type {
  X }`) is ZNIGHT005 too ("export it as a value"); when a module exports a binding both ways, the
  route uses a value export.

### 4.3 Resolution

oxc-resolver configured with: the nearest tsconfig of each importing file (`paths`), the Vite
`resolve.alias` (string aliases only) and `resolve.conditions` when running inside Vite,
`extensionAlias` (`.js` → `.ts/.tsx/.js`, `.mjs` → `.mts/.mjs`, `.cjs` → `.cts/.cjs`; in scan mode
also to `.d.ts`/`.d.mts`/`.d.cts`), and two condition sets: **scan conditions** (`conditions` option
\+ `types, import, node, default`; may include `@znight/source`, used to find sources to analyse)
and **runtime conditions** (default `node, import, default`; used for import routes and loading
extensions). These sets are the only conditions: the `customConditions` of a tsconfig do not apply,
list them in the `conditions` option instead. A bare specifier resolving to JavaScript falls back to
its `@types` package. The resolver cache is cleared on file create/unlink/rename and on any
`package.json`/`tsconfig*.json`/lockfile change.

### 4.4 Types

`TypeInfo` = `primitive` (`string|number|boolean|bigint|symbol|null|undefined|void|any|unknown|never|object`)
| `literal` | `reference { identity, name, typeArgs }` | `array { element }` | `tuple` | `union` |
`intersection` | `promise { inner }` | `typeParameter` | `opaque { text, reason }`.

Normative serialization (used inside identities and to compare types):

- primitives by keyword, literals as JSON; `Array<T>`, `ReadonlyArray<T>`, `readonly T[]` → `T[]`;
- unions/intersections flattened, de-duplicated and sorted by serialization; `true | false` →
  `boolean`, literals absorbed by their primitive, `never` dropped, `any`/`unknown` absorb the rest;
- default type arguments filled from the declaration; generic aliases expanded with substitution
  (`type UserRepo = Repository<User>`), heritage clauses through an alias included (`implements
  UserRepo` counts for the closure of `Repository<User>`, transitively); recursive aliases are
  opaque. An alias supplied at runtime (declared in a manifest `provides` or in `externals`, e.g.
  the branded string `@znight/http#RequestId`) is expanded everywhere (what extensions see in
  `ParameterInfo.type`, coercion included) except at unqualified injection points (§4.7 step 5);
- object literal types, function types, mapped/conditional types, `typeof`, `import()` types are
  opaque. Opaque in an injection type → ZNIGHT010 (unless qualified, §4.7).

### 4.5 Class analysis

- **Constructor**: the nearest class in the `extends` chain declaring a constructor (resolved
  through imports and identities); type parameters substituted with heritage type arguments; that
  declaration's parameter decorators apply. If the chain hits something unanalysable (call
  expression `extends Mixin(Base)`, a package class without parseable declaration) → ZNIGHT010
  "declare an explicit constructor". TypeScript `this` parameters are ignored.
- **Heritage closure**: all `extends`/`implements` identities with substituted type arguments,
  transitively (classes and interfaces).
- **Lifecycle**: `onStart`/`onReady`/`onStop` (and `[Symbol.asyncDispose]`/`[Symbol.dispose]`) found on
  the class or its analysable bases. Used for ZNIGHT009 only; the runtime duck-types instances.
- **Interceptors** are collected from the class and its analysable bases; the most derived
  declaration of a method wins (an override without decorators removes the base interceptors).
- `@Injectable` on a class with unbound type parameters → ZNIGHT005 ("subclass with concrete type
  arguments or use @Provides").
- Not analysed (**Impl.** limitation): classes inside namespaces, class expressions, nested classes.

### 4.6 Decorators and static evaluation

A decorator is recognised by the canonical identity of its callee (resolved like types: renamed
imports, barrels, `export *`, namespace imports `@zn.Get()`). Compiler extensions declare the
identities they own (e.g. `@znight/http#Get`). A local function whose body calls a Znight
decorator gets a ZNIGHT005 warning ("composite decorators are not visible to the compiler"). So
does a `const` alias of a Znight decorator (`export const Service = Injectable`, also through `as`,
`satisfies`, `!`, parentheses and chains of `const` aliases, in any file): the alias is **not
followed** (the decorator is ignored) and the hint suggests a re-export
(`export { Injectable as Service } from '@znight/core'`), which is followed.

Each decorator parameter is declared **static** (paths, names, scopes, queue names, env names,
`@Default` values, retry options: MUST evaluate) or **value** (schemas, guards, interceptor
options: evaluated when possible, otherwise MUST be a reference to an exported binding, imported by
the generated module).

The static evaluator accepts: literals (incl. unary `-`/`+`/`!`/`~`/`void`), binary arithmetic,
bitwise and comparison operators and string concatenation, `??`, `||`, `&&`, ternaries, template
literals with evaluable expressions, property/element access (incl. optional chaining) on evaluated
objects/arrays, `as const`, `satisfies`, parentheses, non-null assertions, spreads of evaluated
values, enum members, `declare const X: <literal type>`, and `const` references across files and
packages (cycle-guarded). Each evaluation records the files it read (for invalidation). Non-evaluable
static argument or inline non-evaluable value argument → ZNIGHT005 with the fix-it "extract to
`export const X = ...`".

**Custom parameter decorators** (RFC 0010, §8.6). A _definition_ is a top-level `const` of a scanned
file initialised with a call to `@znight/core#createParamDecorator` (`definitionsOf`, §6.5): it MUST
be exported (the generated module imports it), have the type argument `T` and a first argument that
is an object literal whose keys are identifiers or string literals (no spread, no computed key) and
whose values are inline functions, references to functions or references to provider classes
(`const` aliases followed: `const R = UserResolver`; a reference the compiler cannot classify as a
function or a class, such as an export of an untyped package, makes the definition invalid). A
_use_ is a decorator on a method parameter whose callee resolves to a definition: it keeps
`owner: undefined` in `DecoratorInfo` and is read by the transport extensions with
`AnalyzeContext.paramDecorator` (§6.5). A use MUST be called, decorate a non-rest parameter of a
handler owned by a transport extension whose key the definition has, carry at most one argument (the
data, a `value` argument: evaluated, or a reference to an exported binding) and the parameter MUST
accept `T` (`TypeHelpers.assignable`: an optional parameter or one with a default value accepts
`undefined`; skipped when it cannot be decided, the argument is then cast). Each problem is ZNIGHT005
on the use, the definition related; after the extensions, every use no extension claimed (a
constructor parameter, a method that is not a handler, a class, a member) is ZNIGHT005 as well.
**Impl.** definitions from compiled libraries and declaration files are not seen (publish the
sources); a `const` alias of a definition is not followed.

### 4.7 Binding algorithm (normative)

For an injection point with type `T` (identity), optional qualifier `q` (`@Inject('q')`), flags
optional / multi / lazy:

1. `C = exact(T) ∪ assignable(T)` where _exact_ are providers whose **provided type** is `T`, and
   _assignable_ those whose heritage closure contains `T`.
2. With a qualifier: `C = C ∩ named(q)` (`@Named(q)` / `@Provides({ name: q })`).
3. Multi (`T[]`): all of `C`, ordered by token. Never fails.
4. Single: one exact candidate → bound; else the unique `@Primary` → bound; else a single candidate
   (e.g. the one class implementing an interface or extending a base class) → bound; else if `C` has
   several candidates all providing the exact same type → ZNIGHT004, several otherwise → ZNIGHT008
   (both reported at the injection point).
5. Empty `C`: package type declared in a manifest `provides` (§7) or listed in the `externals` option
   (§6.2) → external (never for a qualified injection). An unqualified injection point whose annotation is an alias supplied at runtime keeps
   the alias identity (it is not expanded, §4.4), so `requestId: RequestId` binds to the
   `@znight/http#RequestId` external, not to `string`. Optional (`?`, `| undefined`, `| null`, default
   value, `@Optional()`) → `{ token, optional: true }` (`undefined` injected) where the token is
   never a provider token nor an alias key: the type identity for an unqualified injection of a
   public, non-generic type (a plugin may register a value under it), the qualifier for a qualified
   injection (or a primitive), otherwise the display of the type (`Repository<User>`, independent of
   the package layout); else ZNIGHT001.
6. Primitive/opaque types require a qualifier; providers are matched by `(qualifier, type kind)`.
   A qualifier match providing a different kind → ZNIGHT010 (an opaque type is compatible with any
   kind).
7. `Lazy<T>` binds `T` with the same rules and emits `{ lazy: token }` (`{ token, optional: true }`
   when optional and unbound: `undefined` is injected).

`@Provides` return types drop `| undefined | null`. ZNIGHT001 includes a **near-miss analysis**:
classes with the same name but a different identity (both import paths shown), an undecorated class
of type `T`, a matching class excluded by `include`/`exclude`, a class with a matching name but no
`implements` clause, candidates removed by the qualifier. Messages show display names
(`Repository<User>`) plus `file:line`, never raw identity strings alone.

Aliases are emitted for every provided type / heritage identity that resolves to exactly one
provider (or one primary), so `container.get(UserRepository as never)` / `get('UserRepository')` work.
No alias is emitted for `globalThis#*`, the core marker types (`Lazy`, `OnStart`, `OnReady`,
`OnStop`, `MethodInterceptor`), externals (manifest `provides`, `externals` option, `CoreTokens`:
the container resolves registrations through aliases, so a plugin or the core would replace the
application provider, e.g. `class AppLogger implements CoreLogger`) nor package-internal identities
(`<package>/<relpath>#Name`: not nameable by user code, layout-dependent).

### 4.8 Validations

| Code      | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Severity                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| ZNIGHT001 | Missing provider for a required dependency (a warning for library dependencies in library mode)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | error                                          |
| ZNIGHT002 | Circular dependency (over the full edge set except `Lazy` and extension edges, lazy or not, prints the cycle, hints at `Lazy<T>`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | error                                          |
| ZNIGHT003 | Scope mismatch: a singleton depends (directly, through transients, multi, guards, interceptors, non-lazy extension edges or externals) on a request-scoped provider                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | error                                          |
| ZNIGHT004 | Duplicate provider for the exact same type without qualifier/`@Primary`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | error                                          |
| ZNIGHT005 | Invalid decorator usage (target, arguments, unexported reference, non-public/`#private`/static handler or `@Provides`, abstract or unbound generic provider, provider exported as a type only, class registered by several provider decorators, decorator applied twice, `@Provides` outside `@Factory` or without concrete return type, parameter decorator imported from another feature package; warnings: composite decorator, `const` alias of a decorator; route decorators: two decisions of one group on a target, definitions of a key or of a group that disagree on their options; `@Cookie` / `@SignedCookie`: invalid cookie name, nameless `@SignedCookie`; `@Sse`: invalid options, applied twice or with another route decorator, with `@HttpCode`, `@Header('content-type')` or `@Res()`, a primitive return type, warning for a request body; job decorators: method shape, abstract or generic host, a route that is also a job; custom parameter decorators (RFC 0010): definition shape, call form, target and unclaimed uses, transport without resolver, data argument, value type the parameter does not accept; at boot: invalid `cookies` (secrets shorter than 32 bytes, duplicates, unknown keys) and `sse` options, `@Res()` on an adapter without native response) | error / warning                                |
| ZNIGHT006 | Missing or invalid required configuration value, failing config loader (runtime); a route reading `@SignedCookie` without `cookies.secrets` (boot)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | error                                          |
| ZNIGHT007 | Invalid route (path grammar, duplicate method+path, `:param` without `@Param` and vice versa, non-coercible param or cookie type; at boot: malformed metadata, `groups` and `sse` included, and invalid or colliding plugin routes); WebSocket gateway paths (invalid or conflicting, RFC 0003)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | error                                          |
| ZNIGHT008 | Ambiguous injection (several candidates for an interface / base type, ambiguous display name at runtime)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | error                                          |
| ZNIGHT009 | Invalid lifecycle hook (required params, static; on a non-singleton → warning; dispose hooks or `@Provides({ dispose })` on a transient → warning)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | error / warning                                |
| ZNIGHT010 | Unresolvable injection type (missing/opaque annotation, primitive without qualifier, unresolvable import, unanalysable inherited constructor); import casing mismatch, unresolvable library (warnings)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | error / warning                                |
| ZNIGHT011 | Invalid message consumer (no handler, several default handlers, duplicate types, shadowed `*` patterns, invalid retry or consumer options, undecorated parameter, invalid `@OnError`, several consumer classes for one queue; at boot: a retry policy the driver cannot honour, invalid `MessagingPlugin` options)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | error                                          |
| ZNIGHT012 | Invalid config class (unsupported property type, config decorator outside `@Config`, duplicate env names or key paths, invalid name/key/prefix, `@Default` not matching the type, constructor with required parameters; invalid `ConfigPlugin` options or config metadata at runtime)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | error                                          |
| ZNIGHT013 | Request-scoped provider resolved outside of a request scope (runtime)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | error                                          |
| ZNIGHT014 | Async factory on a non-singleton provider                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | error                                          |
| ZNIGHT015 | Provider instantiation failed (runtime; carries dependency path, source, cause)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | error                                          |
| ZNIGHT016 | Container sealed: register/override after `init()` (runtime)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | error                                          |
| ZNIGHT017 | Unvalidated input: non-primitive `@Body`/`@Query`/`@Message`/`@Payload`, or a whole `@Cookie()` record typed otherwise, without schema                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | warning (error with `strictValidation`)        |
| ZNIGHT018 | Version mismatch or broken contract: metadata version, `@znight/*` release-line skew, extension `apiVersion`, malformed `package.json#znight` or compiled-library entry (skipped), untrusted (warning), failing or misbehaving compiler extension, generated-code syntax error                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | error / warning                                |
| ZNIGHT019 | Unused provider (unreachable from roots, see `prune`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | warning (only with `reportUnused`)             |
| ZNIGHT020 | The generated module is imported (transitively) by a provider module (ESM cycle → TDZ crash), also through a path alias before the file exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | error                                          |
| ZNIGHT021 | Lifecycle hook, plugin hook or shutdown step failed or timed out (runtime)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | error                                          |
| ZNIGHT022 | Syntax error: a scanned source file could not be parsed (reported first; the file is skipped, analysis continues)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | error                                          |
| ZNIGHT023 | Missing route decision: a route (or a GraphQL root field, a WebSocket gateway) has no effective decision of a required route decorator group (build), or a decision that no guard of its chain enforces, of a required group or of a group a guard class of the application enforces (boot, every route in one error; one warning per group with `enforcement: 'warn'`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | error / warning                                |
| ZNIGHT030 | Invalid OpenAPI definition (`@OpenApiDocument` options or a second one, `@Api*` outside a controller or route handler, invalid static values, malformed `securityScheme()`; at boot: invalid `OpenApiPlugin` options, missing `extensions.openapi`, no `http` plugin; warnings: servers not reflecting the prefix, stale prebuilt file, prebuilt file without servers under a prefix)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | error / warning                                |
| ZNIGHT031 | Undocumented response: the success response of a route cannot be documented and no `@ApiResponse` covers it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | warning (error with `strict`)                  |
| ZNIGHT032 | Unrepresentable type: no JSON Schema, or not serialised as declared (`bigint` in a JSON response is always an error)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | warning / error (error with `strict`)          |
| ZNIGHT033 | Duplicate OpenAPI operation id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | error                                          |
| ZNIGHT034 | Schema name conflict: two declarations or schemas for one component name (compile time, a declaration named like a schema included; or at assembly, two schemas of one io under one name: hoisted `$defs` ids, `XInput` variants)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | error                                          |
| ZNIGHT035 | Inconsistent operation: the documentation contradicts the route (a body on 204/304, `@HttpCode(204)` or `304` with a body, another success status, `@ApiQuery`/`@ApiBody` duplicating the signature; warnings: `@ApiBody` on GET/HEAD, `@ApiExclude` with other `@Api*`, routes of one path naming their parameters differently, a whole-object parameter property documented twice at assembly)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | error / warning                                |
| ZNIGHT036 | Invalid security requirement (not a `securityScheme()`, scopes on a scheme without scopes, undeclared OAuth2 scopes, one scheme name for two definitions, invalid `decisions[].when` / `scopes: 'value'`; warning: a decision never applied)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | error / warning                                |
| ZNIGHT037 | Schema conversion failed while the document is assembled (boot, emission, tests): no converter, a converter throwing or returning a non-object, a whole-object `@Query(S)`/`@Param(S)`/`@Cookie(S)` schema that is not an object                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | error (warning with `unrepresentable: 'warn'`) |
| ZNIGHT040 | Invalid schedule: cron expression (syntax, range, never fires, `@reboot`), duration, time zone, job options, job method signature; at boot: `SchedulePlugin` options, `jobs` overrides, metadata, a zone unknown to the runtime's `Intl`; at runtime: `parseCron`, `parseDuration`, `registry.add*`, `reschedule`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | error / warning                                |
| ZNIGHT041 | Duplicate job name (application and its libraries; `registry.add*` at runtime)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | error                                          |
| ZNIGHT042 | Unknown job name (`jobs` override, with a did-you-mean hint; `registry.trigger` / `remove`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | error                                          |
| ZNIGHT043 | Missing lock store: a job requires a lock (`lock: true`) but `SchedulePlugin` has no store (boot; `registry.add*` at runtime)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | error                                          |
| ZNIGHT044 | Job aborted: the reason of an aborted run's `ctx.signal` (`JobAbortedError`; `reason`: `timeout`, `lock-lost`, `removed`, `shutdown`); never thrown by the framework                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | error (a value)                                |
| ZNIGHT050 | Invalid gateway: invalid `@Gateway` options, handlers or parameters of a WebSocket gateway; at boot, invalid `WebSocketPlugin` options or `metadata.extensions.websocket` (RFC 0003)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | error / warning                                |
| ZNIGHT051 | WebSocket transport unavailable: gateways exist but cannot be served (no `HttpPlugin`, an adapter without upgrade support, `ws` missing on Node.js, a transport that does not match the server, upgrade routes added after listening; RFC 0003)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | error                                          |
| ZNIGHT060 | Invalid GraphQL type: a TypeScript type reached from a resolver cannot be mapped to a GraphQL type (`any`, `unknown`, `object`, `void`, functions, tuples, `Map`, `Record` and index signatures, `Uint8Array`/`Blob`/`File`, unions mixing scalars or scalars and objects, anonymous object types and unions, opaque types, `Promise` outside a return type, async iterables outside `@Subscription`, an alias cycle with no object type in between such as `type Nested = Nested[]`), or a resolver without the explicit return type it needs (RFC 0005 §6.2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | error                                          |
| ZNIGHT061 | GraphQL name conflict: two declarations or two root fields share a GraphQL name, an invalid or reserved name (`Query`, `Mutation`, `Subscription`, `__*`, enum values `true`/`false`/`null`), a field resolver conflicting with a property field, two field resolvers adding one field, duplicate argument names (a name clash in hand-written metadata is ZNIGHT066 at boot)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | error                                          |
| ZNIGHT062 | Invalid resolver: `@ResolveField` without `@Parent()` (schema-first: without a type in `@Resolver`), a subscription not returning an async iterable, resolvers without any `@Query`, inherited handlers, a resolver in a compiled provider library; an unreachable field resolver (warning)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | error / warning                                |
| ZNIGHT063 | Invalid GraphQL input: a declaration used as input and as output, a getter, union, set or async iterable in an input type, a cycle of non-null input fields, a default value (`@default`, parameter default) not matching its type                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | error                                          |
| ZNIGHT064 | Unresolvable abstract type: the members of a union (or the implementations of an interface, schema-first) cannot be told apart at runtime (no class, no common literal discriminant, no `__typename`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | error                                          |
| ZNIGHT065 | Invalid loader: `@Loader()` on a type that is not `Loader<L>`, `L` not implementing `BatchLoad<K, V>`; at runtime, a batch function returning another number of values than keys (every key of the batch fails)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | error                                          |
| ZNIGHT066 | Invalid GraphQL setup (boot): malformed or version-skewed `extensions.graphql`, graphql-js schema validation failure, invalid `GraphQLPlugin` options (an invalid `driver`, SSE options with a driver), no `http` plugin while the HTTP transport is on, a route-mounted driver with `http: false`, a driver failing to start, scalar name mismatch; at runtime, `GraphQLEngine.execute()` / `subscribe()` with another schema (RFC 0009)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | error                                          |
| ZNIGHT067 | Invalid GraphQL SDL (schema-first, RFC 0007): no `.graphql` file matches the `schema` globs, a syntax error, a type defined twice, a duplicate field, value or argument, an unknown type or directive, an extension of a missing type or of another kind, a graphql-js schema validation error, `@oneOf` inputs, a scalar without `scalar()` definition; a custom directive, a description or `@specifiedBy` on a built-in scalar (warnings)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | error / warning                                |
| ZNIGHT068 | GraphQL schema mismatch (schema-first, RFC 0007): a root field without resolver, a resolver method naming no field, `@Resolver('X')` naming no object type, `@Args('x')` naming no argument, an object field neither a resolver nor the returned TypeScript type provides, a signature not conforming to the SDL types (nullability, lists, scalars, enums, union and interface members, input objects)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | error                                          |
| ZNIGHT070 | Invalid event listener (`@znight/events`, RFC 0011): an `@OnEvent` method without exactly one undecorated parameter, a parameter that is not a class or a union of classes (interface, type alias, primitive, `object`, `unknown`, `any`, inline type, no annotation), a class with type arguments, an optional or nullable event, an event class the generated module cannot import, options that are not static or unknown, `order` not a finite integer, `detached` not a boolean, a string argument (the `@nestjs/event-emitter` form), a detached listener whose host reaches a request-scoped external; warnings: union members overlapping by inheritance (registered once), `@OnEvent` on an abstract class no concrete provider extends                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | error / warning                                |
| ZNIGHT080 | Invalid Cloudflare Workers setup (`@znight/cloudflare`, RFC 0016), at startup: `CloudflarePlugin` without `env` where `cloudflare:workers` cannot be loaded, an `env` that is not an object; `createWorker()` on an application without `HttpPlugin` nor `SchedulePlugin`, with an HTTP adapter that has no `fetch`, or with `@Interval` / `@Timeout` jobs that are not disabled                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | error                                          |
| ZNIGHT090 | Invalid cache (`@znight/cache`, RFC 0017): `createCache()` whose name, `ttl` or options are not static or are invalid, or a constant that is not exported while a decorator uses it; two caches with one name; a cache argument that is not a `createCache()` constant; a `key` path that is not a parameter nor a property of it, that may be empty or whose type does not fit the key; a parameter that cannot be a key, without `key`; a value type that a shared store cannot keep, without `codec`; a synchronous method or a generator; `@Cacheable` on a class that lives in a request; at boot, invalid `CachePlugin` options, an override naming no cache, a store of strings with a cache without `codec`; at runtime, a key that contains anything but plain values; warning: `@CacheEvict` of a cache that no method fills                                                                                                                                                                                                                                                                                                                                                                                                                                                           | error / warning                                |

Codes are allocated by range (`rfcs/README.md`): `ZNIGHT001`–`029` belong to the core, the
compiler and the features shipped in 0.1 (http, messaging, config, observability); from
`ZNIGHT030`, each first-party package reserves a block of ten in the `@znight/core` catalogue
(`030`–`039` `@znight/openapi`, `040`–`049` `@znight/schedule`, `050`–`059` `@znight/websocket`,
reserved by RFC 0003, `060`–`069` `@znight/graphql`, RFC 0005, `070`–`079` `@znight/events`,
RFC 0011, `080`–`089` `@znight/cloudflare`, RFC 0016, and `090`–`099` `@znight/cache`, RFC 0017).
Codes are allocated in order inside a block and never change meaning. A package uses its block for its own failure modes, with
one catch-all code for invalid usage and options, and reuses a lower code when the meaning is the
same (a decorator on the wrong target is always ZNIGHT005). Third-party packages get no `ZNIGHT`
code.

Singleton → transient is allowed (the singleton owns its instance). Error codes and descriptions
live in `@znight/core` (`ErrorCode`, `ERROR_DESCRIPTIONS`), shared by compiler and runtime.

ZNIGHT019 roots: extension providers, providers with `onStart`/`onReady`/`onStop`, classes
declared with `AnalyzeContext.addRoot` (§6.5: scheduled job hosts), also by compiled libraries
(`roots` of their fragment, §6.4), and classes referenced as values in application code (outside
types, imports, decorators and `extends`); a reference to an alias key counts for the aliased
provider. **Impl.** string lookups (`container.get('X')`) are not seen.

ZNIGHT020 never depends on the disk copy (a fresh checkout has none): when an import does not
resolve, a relative specifier is compared by path with the outFile, and an aliased one (tsconfig
`paths`, package `imports`, Vite string aliases) whose trailing segments name the outFile
(`@/.znight/container.generated.js`) is checked by resolving the same prefix with a scanned file
of the corresponding directory (`@/users/user.service.ts`). **Impl.** an alias mapping the outFile
itself (not a directory) is not detected before the file exists.

**Impl.** runtime conditions without a dedicated code reuse the closest one: container not
initialised, initialising or disposed → ZNIGHT015; duplicate plugin name, or an `HttpPlugin`
instance registered by a second application while the first one runs → ZNIGHT004; invalid plugin,
shutdown option or dependency reference, async interceptor result for a sync method → ZNIGHT005;
unknown `dispose` method, or an HTTP adapter instance bootstrapped by a second application →
ZNIGHT021; not a metadata object → ZNIGHT018.

## 5. Decorator catalogue

`static` = must be statically evaluable, `value` = evaluable or exported reference (§4.6).

### `@znight/core`

| Decorator                           | Target                              | Arguments                                                                                                                                                             |
| ----------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@Injectable(opts?)`                | class                               | `opts` static: `{ scope?, name?, primary? }`                                                                                                                          |
| `@Factory()`                        | class                               | — singleton whose `@Provides` methods produce providers                                                                                                               |
| `@Provides(opts?)`                  | method of a `@Factory`              | static `{ scope?, name?, primary?, dispose? }`. The explicit return type is the provided type (`Promise<T>` → async, singleton only). Method parameters are injected. |
| `@Inject(name)`                     | constructor / `@Provides` parameter | static string qualifier                                                                                                                                               |
| `@Optional()`                       | constructor / `@Provides` parameter | —                                                                                                                                                                     |
| `@Named(name)`                      | class / `@Provides` method          | static string                                                                                                                                                         |
| `@Primary()`                        | class / `@Provides` method          | —                                                                                                                                                                     |
| `@Intercept(Interceptor, options?)` | method                              | `Interceptor` value (provider class implementing `MethodInterceptor`), `options` value (typed from the interceptor, required unless it accepts `undefined`)           |

Type helpers: `Lazy<T>`; lifecycle interfaces `OnStart`, `OnReady`, `OnStop`. Every decorator
returns the same shared no-op function.

`createParamDecorator<T, D>(resolvers)` (§8.6) defines **custom parameter decorators**: their uses
decorate the parameters of transport handlers (HTTP routes, GraphQL fields, message handlers), with
an optional `value` data argument (§4.6).

### `@znight/http`

| Decorator                                                                                                                  | Target                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `@Controller(path? \| { path?, scope? })`                                                                                  | class (provider, default singleton)                                                                                          |
| `@Get/@Post/@Put/@Patch/@Delete/@Head/@Options/@All(path?)`                                                                | method (several per method allowed)                                                                                          |
| `@Param(name?, schema?)` / `@Param(schema)` `@Query(name?, schema?)` / `@Query(schema)` `@Body(schema?)` `@Headers(name?)` | param — `name` static, `schema` value; a schema without name validates the whole path / query object                         |
| `@Cookie(name?, schema?)` `@SignedCookie(name, schema?)`                                                                   | param — `name` static (an RFC 9110 token), `schema` value (RFC 0006, below)                                                  |
| `@Sse(path?, options?)` / `@Sse(options)`                                                                                  | method — a `GET` route serving an event stream; options static `{ heartbeat?, retry?, maxDuration? }` (below)                |
| `@Req()` `@Res()` `@Ctx()`                                                                                                 | param (raw adapter request; raw adapter response, which makes the route adapter-specific: ZNIGHT005 warning; `HttpContext`)  |
| `@HttpCode(status)` `@Header(name, value)`                                                                                 | method                                                                                                                       |
| `@UseGuard(...guards)` `@UseInterceptor(...interceptors)`                                                                  | class / method (value refs, variadic)                                                                                        |
| `@Validate(schema)`                                                                                                        | method — sugar for `@Body(schema)`; using both is ZNIGHT005                                                                  |
| `@UploadedFile(field?, opts?)` `@UploadedFiles(field?, opts?)`                                                             | param — static (below)                                                                                                       |
| `@BodyLimit(size)`                                                                                                         | class / method — static `ByteSize` (bytes, `'10mb'`, `Infinity`); the method wins                                            |
| `createRouteDecorator<T>(key, { group?, required? }?)`                                                                     | user-defined metadata decorators (`@Roles(['admin'])`, `@Public()`) → `meta[key]` of the controller or route; options static |

Upload parameters: `field` (static string, absent = files of every field) and options (static
`{ required?, maxSize?, mimeTypes? }`, plus `maxFiles?` for `@UploadedFiles`; `maxSize` is a
`ByteSize`, `kb` = 1024). `@UploadedFile` is typed `File` (or `Blob`; `node:buffer` types are cast),
`@UploadedFiles` `File[]`; `required` defaults to `true` unless the parameter is optional
(`file?: File`, `File | undefined`). Each field is read by one parameter, and a parameter without
field cannot be combined with other upload parameters (ZNIGHT005); upload parameters on a `GET`,
`HEAD`, `DELETE` or `OPTIONS` route are a ZNIGHT005 warning. `@Body()` on an upload route receives
the text fields.

Cookies (RFC 0006): `@Cookie('name') v: T` is coerced like `@Headers` (label `cookie "name"`, whose
messages never echo the value) or validated with `schema` (the issues of a `cookie "name"` or
`cookies` validation are redacted: message `Invalid value`, path reduced to its keys, since some
libraries quote the value in both); `@Cookie()` / `@Cookie(S)` injects every
cookie (`Record<string, string>`: another declared type without schema is ZNIGHT017).
`@SignedCookie('name', S?)` requires a name (ZNIGHT005) and injects the verified value of a signed
cookie with the same rules. Parameter sources `cookie` / `signedCookie` (§9.1).

`@Sse` (RFC 0006): `@Sse(path?, options?)` or `@Sse(options)` declares a `GET` route (`sse` in its
metadata, `{}` without options; `heartbeat: false` is stored as `0`). Options are integers:
`heartbeat` from 1 000 to 2 147 483 647 (2^31 − 1, the longest timer) or `false`, `retry` ≥ 0,
`maxDuration` from 1 000 to 2 147 483 647 (about 24.8 days); anything else, an unknown key or a
second argument after options is ZNIGHT005. `@Sse` cannot be combined with another route decorator
on the same method, `@HttpCode` (an event stream answers 200), `@Header('content-type')` or `@Res()`,
and a handler whose (awaited) return type is a string, number, boolean or literal is an error
(ZNIGHT005); generators, iterables, `ReadableStream`, `HttpResponse` unions and opaque types are
accepted. A request body (`@Body`, uploads) on an `@Sse` route is a ZNIGHT005 warning (`EventSource`
sends `GET` without body; `fetch()` clients streaming a `POST` use `@Post()` and
`HttpResponse.sse()`).

Route decorators (RFC 0001): `createRouteDecorator(key, options?)` takes a non-empty key and static
options `{ group?, required? }` (`required` default `false`; `group` default the key). The grammar
`/^[A-Za-z][\w.-]*$/` applies to an explicit `group` only: a decorator without `group` (or whose
`group` is its key) is its own group, named after its key, whatever the key (`'auth:public'`,
`'app/tag'`). Invalid values throw a `TypeError` when the module loads, and the compiler reports
them as ZNIGHT005. A `const` alias of a route decorator (`const RequireRoles = Roles`) is the same
route decorator; a function applying one (`const AdminOnly = () => Roles(['admin'])`, a `function`
returning one) or a route decorator already applied and stored in a `const` (`const AdminOnly =
Roles(['admin'])`, applied as `@AdminOnly`) MUST be reported as a ZNIGHT005 error where it is
applied, since the decision it applies would otherwise be silently dropped. The decorator carries `key`, `group`, `required` (`RouteDecoratorInfo`), `get(ctx)`
(the effective value of the current route) and `meta(value?)` (the same metadata as data, `{ key,
value, group, required }`, for plugin routes, §9.1). `get` accepts any `RouteMetaCarrier`
(`{ readonly route?: { readonly meta: Readonly<Record<string, unknown>> } | undefined }`) and returns
`route?.meta[key]`: an `HttpContext` is one, and so is the context of another transport that reuses
route decorators (RFC 0003, RFC 0005). Decorators of a group are alternatives: one
decision per group and target (ZNIGHT005), every definition of a key uses the same options, and the
decorators of a group agree on `required` (ZNIGHT005). For each route and each **required** group
seen during the compile (applied somewhere, or only defined: `definitionsOf`, §6.5), the compiler
looks for the effective decision (the route's, else the controller's) and reports ZNIGHT023 at the
route decorator when there is none, related to the group definition and the controller. Guards
declare the decisions they enforce with a static `enforces: readonly RouteDecoratorInfo[]`
(`GuardEnforcement`), read at boot (§9.1).

**Impl.** routes are not inherited: route decorators on a class without `@Controller` (e.g. a base
class) are ZNIGHT005; a route decorator created in a `.d.ts` (its key is not readable) is ZNIGHT005.

Route decorators on the targets of other extensions (RFC 0003 §6.4, RFC 0005 H3). Besides its
default-exported extension, `@znight/http/compiler` exports three stable functions, so that an
extension whose targets carry route decorators (gateways, resolvers) applies exactly these rules:

- `readRouteMeta(ctx: AnalyzeContext<unknown>, cls: ClassInfo, method?: MethodInfo): MetaEntry[]`:
  the entries of the route decorators applied to the class (no `method`) or to the method, in
  source order (`{ key, value, location, group, required, decorator, identity, definition }`), with
  the problems above reported as ZNIGHT005 through `ctx` (once per call). The http extension reads
  controllers and routes with it.
- `effectiveRouteMeta(classMeta, methodMeta): MetaEntry[]`: the class entries whose group the
  method does not decide, then the method entries (the rule of `ctx.route.meta`, §9.1).
- `requiredRouteGroups(ctx: ValidateContext<unknown>, applied?: Iterable<MetaEntry>):
  readonly RequiredRouteGroup[]`: the required groups of the compile (applied entries, then
  `definitionsOf`, §6.5), in the order of their first definition by identity, each
  `{ group, decorators: RouteGroupMember[] (source order), suggestion }`. Inconsistent definitions are
  left out and reported only by the http extension. A target of the caller without a decision of a
  returned group is ZNIGHT023, reported by the caller.

The entry stays runtime-free (§2): other `<pkg>/compiler` entries may import it.

### `@znight/openapi`

| Decorator / function                                                                               | Target                                                                                                                  |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `@OpenApiDocument(options?)`                                                                       | class (one per application, never instantiated) — static `OpenApiDocumentOptions` (`security`, `decisions`: value refs) |
| `@ApiOperation({ summary?, description?, operationId?, deprecated?, externalDocs?, extensions? })` | method — static                                                                                                         |
| `@ApiTags(...names)`                                                                               | class / method — static strings                                                                                         |
| `@ApiResponse<T>(status, options?)`                                                                | method, repeatable — status static (`404`, `'4XX'`, `'default'`), options static except `schema` (value); `T` read      |
| `@ApiBody<T>(options?)` `@ApiQuery<T>(name, options?)`                                             | method — what a handler reads outside its signature; options static except `schema` (value); `T` read                   |
| `@ApiHeader<T>(name, options?)`                                                                    | class / method — a header read by a guard or an interceptor                                                             |
| `@ApiSecurity(...requirements)`                                                                    | class / method — value refs to `securityScheme()` constants, arrays of them (AND) or `{ scheme, scopes }`; none: public |
| `@ApiExclude()`                                                                                    | class / method — not documented                                                                                         |
| `securityScheme(name, definition)`                                                                 | a top-level `const` (static arguments): an OpenAPI Security Scheme Object referenced by value                           |

Type arguments are read by the compiler (§6.5 `typeArgs`), never at runtime. `@Api*` outside a
controller or route handler, invalid static values and a second `@OpenApiDocument` are ZNIGHT030.

### `@znight/schedule`

| Decorator                     | Target                                                                                                                                                                |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@Cron(expression, options?)` | method — static expression (5 or 6 fields, names, `L`, `5L`, `MON#2`, nicknames); static `{ name?, enabled?, lock?, maxDuration?, overlap?, runOnStart?, timeZone? }` |
| `@Interval(every, options?)`  | method — static `Duration` (ms or `'30s'`, epoch-aligned); options as `@Cron` without `timeZone`                                                                      |
| `@Timeout(delay, options?)`   | method — static `Duration` after the scheduler started; `{ name?, enabled?, lock?, maxDuration? }`                                                                    |

A job is a public instance method declared by its class (not inherited), taking no parameter or one
`ctx: JobContext`; the host is any provider, or becomes a singleton provider through
`AnalyzeContext.addRoot` (§6.5). Several triggers on one method each need a `name`; a method cannot
be a job and a route or message handler (ZNIGHT005). Names match `^[\w$][\w.:$-]{0,127}$`, default
`<Class>.<method>`, and are unique across the application and its libraries (ZNIGHT041). Every
invalid expression, duration, time zone or option is ZNIGHT040, located in the faulty field of a
literal.

### `@znight/events`

| Decorator            | Target                                                    |
| -------------------- | --------------------------------------------------------- |
| `@OnEvent(options?)` | method — static `{ order?: integer, detached?: boolean }` |

A listener is a public, non-static instance method with exactly one undecorated parameter whose type
annotation is a class, a union of classes or a base class (the event); its host is any class provider,
or becomes a singleton provider through `AnalyzeContext.addRoot` (§6.5). `@OnEvent` methods of an
abstract class run on the concrete class providers that inherit them through `extends` (not
`implements`), unless a class between them redeclares the method: the most-derived declaration wins,
with its own `@OnEvent` or none. Those providers are roots, like concrete hosts. Everything else is ZNIGHT070 (ZNIGHT005 for the
target and the method shape). RFC 0011.

### `@znight/cache`

| Decorator                                       | Target                                                                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `@Cacheable(cache, { key? }?)`                  | method — `cache`: a `createCache()` constant; `key`: static list of parameter paths (`'id'`, `'user.id'`) |
| `@Cacheable({ ttl, nullish?, codec?, key? })`   | method — static; a cache of its own, named `<Class>.<method>` after the provider class                    |
| `@CacheEvict(cache, { key? } \| { all: true })` | method — as above; without `key` nor `all`, the parameters are the key                                    |

Both add a method interceptor (§6.5, `DecoratorSpec.interceptor`): they follow the rules of
`@Intercept` for the order, the inheritance and the shape of the method, and what a cache adds to them
is ZNIGHT090. RFC 0017, §9.11.

### `@znight/graphql`

| Decorator / function                                      | Target                                                                                                         |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `@Resolver(typeOrOpts?, opts?)`                           | class (provider) — static `{ scope? }`; schema-first: static SDL type name first (`@Resolver('Event')`)        |
| `@Query(name?)` `@Mutation(name?)` `@Subscription(name?)` | method — static name (default: the method name); one root field per decorator                                  |
| `@ResolveField(name?)`                                    | method — static name; a field of the type of its `@Parent()` parameter (schema-first: of `@Resolver('Type')`)  |
| `@Args(nameOrSchema?, schema?)`                           | param — static name, value schema (Standard Schema)                                                            |
| `@Parent()` `@Ctx()` `@Info()` `@Loader()`                | param — the parent object, `GraphQLContext`, `GraphQLResolveInfo`, the DataLoader of the `Loader<L>` parameter |
| `@UseGuard(...guards)`                                    | class / method of a `@Resolver` — value refs to guard classes                                                  |
| `createRouteDecorator` decorators of `@znight/http`       | class / method of a `@Resolver` — read with `readRouteMeta` / `effectiveRouteMeta` (§9.1)                      |
| `scalar<T>(name, definition)`                             | an exported top-level `const` — `T` read through `typeArgIdentities` (§6.5), static `name`, value `definition` |

A field method is a public, non-static, non-generic, non-computed instance method with an explicit
return type, declared by its `@Resolver` class (not inherited: ZNIGHT062). Each parameter carries
exactly one graphql parameter decorator; `Ctx` / `Query` of `@znight/http` on a resolver parameter
is ZNIGHT005 with the import to use. `@Resolver` and `@Controller` on one class is ZNIGHT005. The
schema mapping, naming and diagnostics are §9.7. In schema-first mode (RFC 0007) the return type
annotation is optional (not checked without it), `@Parent()` is optional in a `@ResolveField`, and a
type name in `@Resolver` is ZNIGHT005 in code-first mode.

### `@znight/websocket`

| Decorator                                                                                                           | Target                                                                                 |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `@Gateway(path? \| { path?, scope?, protocol?, protocols?, maxPayload?, concurrency?, rateLimit?, backpressure? })` | class (provider) — static; `scope: 'transient'` is ZNIGHT050                           |
| `@OnConnect()` `@OnDisconnect()`                                                                                    | method, one of each per gateway; parameters: `@Conn()` only                            |
| `@OnMessage(event?)`                                                                                                | method — static event name (`^[A-Za-z][\w.:/-]{0,127}$`, `$` reserved); none = default |
| `@Payload(schema?)` `@Conn()` `@Ctx()`                                                                              | param of `@OnMessage` handlers (`schema` value); `@Conn()` on lifecycle methods too    |
| `@UseHandshakeGuard(...guards)`                                                                                     | class — HTTP `CanActivate` guards, after the `HttpPlugin` global guards                |
| `@UseMessageGuard(...guards)`                                                                                       | class, method — `WsGuard`s (`canHandle(ctx: WsMessageContext)`), before each handler   |

Handlers are inherited from analysable base classes (an abstract base needs no `@Gateway`). A
method has one role; an event has one handler per gateway; a `raw` gateway has a single default
handler and no event. Route decorators (`createRouteDecorator`) on the class decide the handshake
and the messages, on a handler its messages only (nearest wins per group: a handler deciding a
group drops the gateway's entries of that group, the `ctx.route.meta` rule of HTTP routes, §9.1).

### `@znight/messaging`

| Decorator                                                                             | Target                                                                                       |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `@Consumer(queue \| { queue, scope?, concurrency?, deadLetter?, ...driver options })` | class (provider) — static                                                                    |
| `@OnMessage(type?)`                                                                   | method; exact type or pattern (`*` matches any sequence); several per method; none = default |
| `@Retry({ attempts, backoff?, delay?, maxDelay? })`                                   | method — static, unknown keys are ZNIGHT011                                                  |
| `@OnError()`                                                                          | method `(error, message) => void \| 'ack'`                                                   |
| `@Message(schema?)` `@Headers(name?)` `@Ctx()`                                        | param (`schema` value, `name` static)                                                        |

Handlers and `@OnError` are inherited from analysable base classes.

### `@znight/config`

| Decorator                       | Target                                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------- |
| `@Config(prefix?)`              | class (singleton provider)                                                                |
| `@Env(name)` / `@Secret(name?)` | property (`@Secret` masks the value; with both, the names must match)                     |
| `@Default(value)`               | property — static only, checked against the type (use an initializer for computed values) |
| `@Key(path)`                    | property (file sources key, default `<prefix>.<property>`)                                |

### `@znight/observability` (interceptor decorators, declared in the manifest, §7)

`@Logged(opts?)` → `LoggedInterceptor`, `@Traced(opts?)` → `TracedInterceptor`,
`@Metric(opts?)` → `MetricInterceptor`. Options are literals (`LoggedOptions`, `TracedOptions`,
`MetricOptions`), validated by the plugin at boot.

## 6. Compiler

### 6.1 Pipeline

```
scan (include/exclude + source libraries) → parse (oxc, cached by content hash)
→ per-file facts (imports, exports, declarations; cached) → resolve identities (global)
→ analyse classes (core + extensions) → merge compiled provider libraries → bind (§4.7)
→ validate (§4.8) → emit (literal emitter, import routes) → re-parse check → write if content changed
```

Only parsing and per-file facts are cached. Everything from resolution onward is recomputed
globally on each compile (cheap). Compiles of one `createCompiler()` instance are serialised; calls
made during a compile are coalesced into the next one. Debouncing file events (~50 ms) is the
watcher's job (Vite plugin, CLI). Syntax errors (ZNIGHT022) are reported first; the file is
skipped and analysis continues.

### 6.2 Public API

```ts
// '@znight/compiler'
export function compile(options?: CompileOptions): Promise<CompileResult> // pure: reads sources only
export function generate(options?: CompileOptions & GenerateOptions): Promise<GenerateResult>
export function createCompiler(options?: CompileOptions): ZnightCompiler // incremental
export function formatDiagnostics(diagnostics: readonly Diagnostic[], options?: FormatDiagnosticsOptions): string
export function renderErrorModule(diagnostics: readonly Diagnostic[], options?: RenderErrorModuleOptions): string
export const COMPILER_VERSION: string // from its package.json
export const EXTENSION_API_VERSION = 1
export const PROVIDERS_FILE = 'znight.providers.json', PROVIDERS_SCHEMA_VERSION = 1
// tooling: Project, ValueRef, normalizeOptions, analyze, analyzeProject, loadExtensions,
// discoverExtensionModules, validateExtension, createGenBuilders, isGenNode, DEFAULT_* constants, SOURCE_CONDITION
// watch helpers of custom watchers (the Vite plugin, the preload and `znight generate --watch` agree):
export function includeRoots(compiler: ZnightCompiler): string[] // include directories (project, source libraries)
export function isRelevantChange(compiler, kind: ChangeKind, file, watched: ReadonlySet<string>, roots): boolean
export function znight(options?: ZnightOptions): Plugin<ZnightPluginApi> // Vite plugin, also the default export (§6.3)
// Bun (side-effect free; the ready-made preload is '@znight/compiler/bun', §6.3)
export function createPreload(options?: PreloadOptions): Promise<GenerateResult>
export function znightBunPlugin(options?: ZnightBunPluginOptions): ZnightBunPlugin
export function loadZnightConfig(cwd?: string): Promise<LoadedZnightConfig> // { file, options }
export const ZNIGHT_CONFIG_FILES: readonly string[] // znight.config.{ts,mts,js,mjs}

interface ZnightOptions {
  root?: string // default: Vite root / process.cwd()
  include?: string[] // default ['src/**/*.{ts,tsx,mts}']
  exclude?: string[] // default ['**/*.{test,spec}.*', '**/*.d.ts', '**/.znight/**'] (+ node_modules, dot-dirs, outFile)
  outFile?: string // default 'src/.znight/container.generated.ts'
  tsconfig?: string | false // default: nearest tsconfig of each importing file
  conditions?: string[] // extra scan conditions
  importExtension?: 'js' | 'ts' | 'none' // default 'js'
  sourceLocations?: 'dev' | 'always' | false // default 'dev'
  stripDecorators?: boolean // default true
  extensions?: CompilerExtension[]
  trustedExtensions?: string[] // third-party packages allowed to provide extensions
  externals?: string[] // identities provided at runtime by custom plugins
  libraries?: string[] // packages to analyse from source (provider libraries)
  library?: boolean // library mode: emit dist/znight.providers.json
  strictValidation?: boolean
  reportUnused?: boolean
  prune?: boolean // drop unreachable providers
  app?: false | { entry?: string } // Vite build defaults for a server app (entry 'src/main.ts')
}
interface CompileOptions extends ZnightOptions {
  mode?: 'build' | 'serve' | 'test' // default 'serve' (source locations, §3.3)
  cwd?: string // base of a relative root, default process.cwd()
  runtimeConditions?: string[] // Vite resolve.conditions, default ['node', 'import', 'default']
  aliases?: { find: string; replacement: string }[] // Vite string aliases
}
interface CompileResult {
  code: string // generated module, or the error module (§3.3) when !ok
  diskCode: string // the disk copy: the `serve` rendering in every mode (§3.3)
  outFile: string // absolute
  diagnostics: Diagnostic[] // ZNIGHT022 first, then sorted by file and offset
  ok: boolean // no error diagnostic
  graph: ApplicationGraph // pruned with `prune`
  stats: { files: number; providers: number; durationMs: number; parsed: number }
  library: LibraryOutput | undefined // library mode only, undefined on errors: znight.providers.json
  extraFiles: ExtraFile[] // { file, content, extension }: emitFile() of the extensions (§6.5), sorted; [] on errors
  watchFiles: string[] // sources, files read outside node_modules, manifests, libraries; never outFile nor extraFiles
  decorators: ReadonlyMap<string, DecoratorRanges> // per analysed file, for stripDecorators (§6.3)
}
interface GenerateOptions {
  check?: boolean // never write; report `stale`
}
interface GenerateResult extends CompileResult {
  written: string[] // files whose content changed (none when !ok)
  stale: boolean // check mode: generated files missing or out of date
  staleFiles: string[] // check mode: which ones, the module first (then the extra files, then znight.providers.json)
}
interface ZnightCompiler {
  options: ResolvedOptions
  project: Project
  mode: CompileMode
  last: CompileResult | undefined
  compile(changes?: { changed?; added?; removed? }): Promise<CompileResult> // only changed files re-read
  generate(changes?, options?: GenerateOptions): Promise<GenerateResult>
  isOutFile(file: string): boolean // watchers must ignore the generated module
  isGeneratedFile(file: string): boolean // the outFile or an extra file of `last`: watchers ignore them too
  reloadExtensions(): void
}
interface Diagnostic {
  code: ErrorCode
  severity: 'error' | 'warning'
  message: string
  location?: { file; line; column; endLine; endColumn; start; end } // absolute POSIX path, UTF-16
  hints?: string[]
  related?: { message; location }[]
}
```

- `compile()` never writes. `generate()` writes the generated module (`diskCode`, the extra files
  of the extensions, and `dist/znight.providers.json` in library mode) only when its content
  changed and there is no error; with `check` it never writes and `stale` compares the same files
  with the disk. The disk copy is the `serve` rendering whatever the mode (it differs from `code`
  only in `build` mode, whose bundle drops provider `source` locations), and so are the extra files,
  so every tool (`znight generate`, `vite build`, the Bun preload under any `NODE_ENV`, `--check`
  after a build) writes and expects the same files.
  `createCompiler()` keeps the parse cache and the loaded extensions between compiles (extensions
  that failed to load are loaded again by the next compile); changes to `outFile` are ignored. An
  incremental compile re-reads the changed files; unchanged contents keep their parse. Every
  compile first drops from the cache the files that were not inputs of the previous compile (they
  were not watched, so their entries are not trusted, and dropping them bounds the memory of long
  sessions): they are read again when needed.
- `watchFiles` lists every file the result depends on: the scanned sources and every other file the
  analysis read outside `node_modules` (a constant imported from `shared/`, a type of
  `src/types.d.ts`, a workspace package, the input files of the extensions, §6.5), package
  manifests and compiled libraries; never the outFile nor the extra files. Watchers also recompile
  when a file is created where a relative import of the last compile did not resolve, or that
  matches the input patterns of an extension.
- Options are validated by `normalizeOptions` (a `TypeError` prefixed `[znight]` naming the
  option); paths are absolute and POSIX, the root is a realpath.
- **Version skew** (ZNIGHT018, located in the `package.json`): `@znight/core` and every `@znight/*`
  dependency of the root package MUST belong to the compiler's release line (same minor in `0.x`,
  same major from `1.0`).
- Locations: 1-based lines, columns in UTF-16 code units (BOM included), `start`/`end` UTF-16
  offsets (like tsc and LSP).
- `formatDiagnostics(diagnostics, { color?, cwd?, readFile?, summary? })` prints rustc-like code
  frames (carets under the exact range, `:::` for related locations, `= hint:` lines, summary line
  `Build failed with 2 errors`); `NO_COLOR` always disables colors:

```
✗ ZNIGHT001: Missing provider for 'EmailService' required by NotificationService
  --> src/notification/notification.service.ts:12:29
   |
12 |     private readonly email: EmailService,
   |                             ^^^^^^^^^^^^
   = hint: EmailService (src/email/email.service.ts:3) is not a provider: add @Injectable()
```

- `renderErrorModule(diagnostics, { cwd?, readFile?, version? })`: the error module of §3.3 (the
  `ZnightError` code is the one of the first error).

### 6.3 Vite plugin and Bun preload

Both integrations are built on `createCompiler()` (incremental compiles, `decorators`, `watchFiles`,
`isOutFile`) and exported by `@znight/compiler`, which only `import type`s from `vite` (importing the
compiler never loads Vite).

**Vite plugin.** `znight(options)` is the named and default export. One incremental compiler per
plugin instance, shared by every environment the plugin applies to.

- `plugin.api` (`ZnightPluginApi`): `options` (the options given to `znight()`, unchanged; read by
  `znight generate`), `compiler` (created in `configResolved`), `result` (the latest
  `CompileResult`, `undefined` before the first compile; read by `znight dev`) and `ready()`
  (compiles the pending changes, resolves with the up-to-date result).
- Applies to the server environments only (`applyToEnvironment`: `consumer === 'server'`: SSR,
  Vitest's Node.js environment); client environments are left alone.
- `config`: when `app !== false` and the user configured neither `build.ssr` nor `build.lib`:
  `build.ssr = entry` (`app.entry`, default `src/main.ts`), `build.outDir = 'dist'`,
  `build.target = 'node24'`, `build.sourcemap = true`, `ssr.target = 'node'`, each only when unset.
  The dev server watcher and `build.watch` ignore the outFile (and the temporary files of its atomic
  writes); the dev server watcher also ignores the extra files of the latest result (and their
  temporary files), known once compiled.
- `configResolved`: creates the compiler with `cwd` = Vite root, the compile mode, the runtime
  conditions (`resolve.conditions` of the server environment, `development|production` mapped, plus
  `node`, `import`, `default`) and the string `resolve.alias` entries; it is kept while these inputs
  do not change. Mode: dev server → `serve` (`test` under Vitest or `--mode test`); `vite build` →
  `build`, except a development build (`--mode development`, used by `znight dev`) → `serve`.
- `buildStart`: compiles (the first compile of a session is full, later ones only re-read the
  recorded changes). In `vite build`: errors fail the build (a `ZnightError` whose message is the
  formatted diagnostics, with `code` (first error) and `diagnostics`) and nothing is written. In
  `vite build --watch` and the dev server: diagnostics are printed through the Vite logger
  (deduplicated in the dev server) and, with errors, the generated module is replaced by the error
  module (§3.3): **the build does not fail**; tools check `plugin.api.result.ok` (`znight dev`
  keeps the last good process).
- `resolveId`/`load` (hook filters on the outFile name): relative, absolute and root-relative
  imports of the outFile, with a JS/TS extension or none, resolve to it and are served from memory
  (the latest result, after the pending debounced compile). The disk copy (`diskCode`, the same in
  every mode, §6.2) exists for `tsc` and editors and is written only when its content changed and
  the compile is ok, like the extra files of the extensions (`extraFiles`); writing them is
  best-effort: a failure (read-only tree of a container image) is a warning, never a build failure. Imports through an alias are not intercepted (they read the
  disk copy).
- Watching: in `vite build --watch`, the include roots, every file of `watchFiles`, the root
  `tsconfig.json` and the `tsconfig` option are watched (`addWatchFile`); `watchChange` records the
  relevant events (a creation of a known file is a change, and so is a creation where a relative
  import did not resolve; events of the outFile and of the extra files are never relevant) for the
  next `buildStart`. In the dev
  server, listeners are prepended to the server watcher (the change is recorded before Vite reloads
  an importer), events are debounced (~50 ms, one compile per burst), `hotUpdate` adds the generated
  module to the HMR batch and a new result reloads it in the server environments. File
  create/unlink re-runs the globs; `package.json`/`tsconfig*.json`/lockfile changes clear the
  resolver cache.
- `transform` (`enforce: 'pre'`, filter on JS/TS ids): strips exactly the decorator ranges
  recorded by the last analysis of that file content (below; never re-decides); when a compile is
  running or due for a scanned file, it waits for it. Files not analysed, virtual ids and the
  generated module are untouched. High-resolution source maps via `magic-string`.
- `writeBundle`: library mode writes `dist/znight.providers.json` (§6.4).

**Decorator ranges** (`CompileResult.decorators`: `ReadonlyMap<file, DecoratorRanges>`, scanned files
only): `{ hash, ranges, memberStarts }`. `hash` is the content hash of the analysed file: ranges
apply only while the content still has it. `ranges` are the `[start, end)` UTF-16 offsets (`@`
included) of the decorators owned by the core, an extension or a manifest, sorted, de-duplicated and
non-overlapping. `memberStarts` are the starts of the ranges beginning a class member (the first
decorator of a method, accessor or property): stripping replaces that range with `;` (an empty class
element), so that a preceding field without semicolon cannot absorb the member (`x = a` +
`[key]() {}` → `x = a[key]() {}`).

**Bun preload.** `@znight/compiler/bun` (`bunfig.toml` `[test] preload` or top-level `preload`,
`bun --preload`, also with `--watch` / `--hot`): importing it **runs**
`createPreload((await loadZnightConfig()).options)`. The side-effect-free API is exported by the
package root:

- `loadZnightConfig(cwd = process.cwd())` → `{ file, options }`: the default export of the first of
  `znight.config.ts`, `.mts`, `.js`, `.mjs` in `cwd` (`ZNIGHT_CONFIG_FILES`), or of the file named by
  the `ZNIGHT_CONFIG` environment variable (resolved against `cwd`; a missing file is an error): an
  options object, or a (possibly async) function returning one (anything else is a `TypeError`).
  A relative `root` is resolved against the config file directory (its default). Without a file:
  `{ file: undefined, options: { root: cwd } }`. `znight generate` reads the same file, and
  `vite.config.ts` imports it (`znight(options)`), so every tool compiles with the same options.
- `createPreload(options)` (Bun only: `Bun.plugin`): `PreloadOptions` = `CompileOptions` +
  `logLevel` (`'info'` adds a summary line, `'warn'` (default) prints diagnostics only, `'silent'`;
  everything on stderr). Mode `test` under `NODE_ENV=test` (`bun test`), `build` with
  `NODE_ENV=production`, else `serve`; runtime conditions `bun, node, import, default`. It generates
  the module and the extra files (disk copy, the same in every mode, written when it changed; a
  write failure is a
  warning on stderr, since the module is served from memory — but Bun resolves the import only when
  the file exists: generate it when building a read-only image), loads every file of `watchFiles`
  and the tsconfigs **as text modules** (`import(url + '?znight-watch', { with: { type: 'text' }
  })`: read, never executed) so that `bun --watch` / `bun test --watch` restart when they change —
  also after a failed compile —, prints the diagnostics, throws a `ZnightError` (code of the first
  error, no stack) on errors (`bun test` exits 1, `--watch` waits for a fix), then registers
  `znightBunPlugin`. Resolves with the `GenerateResult`.
- `znightBunPlugin({ compiler?, ...CompileOptions })` → `{ name, compiler, setup }`: `setup`
  compiles unless the compiler already has a result; `onLoad` of the outFile serves the result from
  memory (the first load reuses the preload result, later loads — `bun --hot` — recompile
  incrementally); `onLoad` of the analysed files **blanks** the decorator ranges (replaced by spaces,
  line breaks kept, member starts by `;`): every position is unchanged, no source map needed
  (`stripDecorators: false` disables it).
- **Impl.** Bun restarts watch processes only for files it loaded: a newly created file is picked up
  at the next restart.

### 6.4 Provider libraries

- **Source libraries**: packages listed in `libraries`, or whose manifest has
  `"znight": { "library": "source" }` (discovered among the root package's direct dependencies), are
  scanned from their sources when their public entries resolve to TypeScript with the scan
  conditions. Their files are the application `include`/`exclude` globs applied inside the package
  directory, plus the entry files. Their providers get package identities and package import routes,
  so dev and prod agree.
- **Compiled libraries** (`library: true`): the compiler emits `dist/znight.providers.json`
  (`schemaVersion: 1`, `package`, `compiler`, `providers`, `edges`, `bindings`, `extensions`):
  providers with token, kind (`class` / `provides`), class identity and import route, provided type,
  heritage closure, scope, name/primary, async/dispose, lifecycle members, injection points (encoded
  `TypeInfo` + qualifier + optional), interceptor chains with options (`declaredBy` on the methods a
  provider inherits, absent otherwise; the uses of extension decorators keep no options, the
  application generates them, §6.5), extension edges and
  `bindInjection` requests (`lazy: true` on the lazy ones, absent otherwise, so the output of a
  library without lazy edges is unchanged), the data stored by extensions and, optionally, `roots`
  (the sorted tokens
  of the providers declared with `AnalyzeContext.addRoot`, absent when there is none, so the output of
  a library without roots is unchanged; the application keeps them under `prune` and never reports
  them as unused). Identities are translated to the
  package's public exports; values JSON cannot represent are tagged (`{ "$znight": "bigint", ... }`).
  Referenced by `"znight": { "providers": "./dist/znight.providers.json" }`; the application
  compiler merges fragments before binding and validates their dependencies against its own
  providers. The shape of every provider, binding, edge and extension entry (encoded `TypeInfo`
  included, in depth) is checked while merging: a malformed or version-skewed entry is a ZNIGHT018
  "malformed ..." error naming the library and its file, the entry is skipped and the compile goes
  on (never a crash).
- Library mode rules: missing providers are warnings (the application may implement them);
  providers and referenced values MUST be exported by a public entry; the library's public entries
  MUST resolve to its sources with the scan conditions while it is compiled; providers with an
  extension custom factory (e.g. `@Config` classes) are refused — publish such libraries as source
  libraries. **Impl.** locations of compiled-library providers point to the package declarations.

### 6.5 Compiler extensions

```ts
interface CompilerExtension<TData = unknown> {
  apiVersion: 1
  name: string // key in metadata.extensions (unique)
  decorators: Record<Identity, DecoratorSpec> // canonical identity -> spec
  analyzeClass?(cls: ClassInfo, ctx: AnalyzeContext<TData>): void
  validate?(ctx: ValidateContext<TData>): void
  generate?(ctx: GenerateContext<TData>): GenNode | undefined
  interceptorOptions?(use: InterceptorUse, ctx: GenerateContext<TData>): GenNode | undefined
}
interface DecoratorSpec {
  targets: ('class' | 'method' | 'property' | 'parameter' | 'constructorParameter')[]
  params: ('static' | 'value')[] // positional arguments
  rest?: 'static' | 'value' // variadic tail, e.g. @UseGuard(...guards)
  interceptor?: Identity // the method interceptor the decorator adds, e.g. '@znight/cache#CacheableInterceptor'
}
interface InterceptorUse {
  decorator: Identity
  provider: ProviderNode // a decorated base class gives one use per provider that inherits it
  declaredBy: Identity // the class declaring the method: the provider class, or a base class
  method: string
  index: number // among the uses of the same decorator on the method, in source order
}
```

- **Loading**: built-in core analysis + extensions of packages referenced through
  `package.json#znight.compiler` (the module default-exports an extension or an array of them),
  resolved with the runtime conditions (plus `@znight/source` when running under Bun). A package is
  discovered when the scanned code imports it (bare specifier) **or** when it declares a decorator
  applied to a scanned class: decorator callees are resolved to their declaration, so a preset
  re-exporting `Controller` from `@znight/http` (`import { Controller } from '@acme/web'`) loads the
  `@znight/http` extension, under the same trust rules. `@znight/*`
  packages are trusted; third-party packages need `trustedExtensions` (otherwise a ZNIGHT018 warning
  and the extension is not loaded). Explicit `extensions` options win over discovered extensions of
  the same name; duplicate names from different paths/versions → ZNIGHT018. An extension that fails
  to load, throws in a hook or returns a forged node is reported as ZNIGHT018 naming it; the compile
  continues.
- **Calls**: core checks targets and argument kinds of declared decorators (ZNIGHT005) first;
  `analyzeClass` is then called only for classes carrying at least one of the extension's
  decorators, in identity order; `validate` after binding; `generate` during emission.
- **Interceptor decorators** (`DecoratorSpec.interceptor`, RFC 0017 §6): the identity of a method
  interceptor, a provider or an external of a manifest. Each use of the decorator on a method takes its
  place in the interceptor chain from the source, exactly like `@Intercept` (§4.5, §8.4: order,
  inheritance, ZNIGHT005 for a static or `#private` method and for a class that is not a provider), and
  the binding of the interceptor follows §4.7. The options are not read from the source: the code
  generator calls `interceptorOptions(use, ctx)` once per provider and use, with the context of
  `generate`, and writes the node it returns (`undefined`: no options). The metadata has the same shape
  as for `@Intercept`. Targets other than `method` are refused when the extension is loaded
  (ZNIGHT018). For a provider of a compiled library, the call happens while the application is
  compiled, with the data that the library stored: an application that does not load the extension gets
  the interceptor without options, and a ZNIGHT018 warning.
- `ClassInfo`: `name`, `identity`, `displayName`, `file`, `relativeFile`, `location`, `exported`,
  `importRoute`/`importError`, `abstract`, `ambient`, `typeParameters`, `decorators`, **`ctor`**
  (`ConstructorInfo`: params resolved through inheritance, `declaredBy`, `visibility`, `error`;
  named `ctor` because `constructor` collides with `Object.prototype.constructor`), `methods` (name,
  kind, visibility, `privateName`, `computed`, static, abstract, async, generator, optional,
  decorators, params, return type, type parameters), `properties` (name, visibility, readonly,
  optional, declare, accessor, decorators, type, `initializer: ArgInfo`), `superClass`, `heritage`
  closure, `lifecycle`, `decorated`, `declaration`. Classes, methods, properties and parameters also
  carry `doc: DocComment | undefined`: the JSDoc block before the declaration, found through
  decorators and `export` / `default` / `declare` modifiers: `{ text, summary, description, tags:
  { name, text, location }[], location }`, where `summary` is the first paragraph of `text` (its
  lines joined) and `description` the rest; `@example` blocks keep their line breaks.
- `DecoratorInfo`: `{ identity, name, owner, args: ArgInfo[], typeArgs: TypeInfo[], called, target,
  location, node }` (`typeArgs`: the resolved type arguments of the call, `@ApiResponse<Book[]>(200)`,
  erased at runtime); `ParameterInfo`: `{ name, index, type, optional, hasDefault, initializer, rest,
  decorators, location, typeLocation, property, doc }`, where `initializer` is the default value
  evaluated like a `value` argument (`limit = 20`), never reported, `undefined` without default
  (and for compiled libraries: declaration files do not keep default values).
- `ArgInfo`: `{ kind, evaluated, value?: StaticValue, ref?: ValueRef, error?, location, text, node }`
  (`evaluated` distinguishes an evaluated `undefined` from a non-evaluable argument).
- `AnalyzeContext`: `extension`, `project`, `options`, `types` (`format`, `serialize`, `equals`,
  `stripNullish`, `awaited`, `shape`, `assignable`), `registerProvider(cls, { scope?, name?, primary?, factory? }) → Token`
  (a class registered by two decorators is ZNIGHT005), `resolveClassRef(arg | ValueRef, { from?,
  role?, lazy? }) → ClassRef | undefined` (auto-registers injectable helper classes such as
  guards), `bindInjection(request, { from?, lazy? }) → BindingHandle` (read back with
  `binding(handle)`), `addDependency(from, to, { location?, reason?, lazy? })`,
  `classInfo(identity)`, `report(diagnostic)`,
  `store(data)` (appended, read back as `stored`), `addRoot(cls, { reason?, location? }) → Token`,
  `definitionsOf(callee) → DefinitionInfo[]` and `paramDecorator(param, transport, from) →
  ParamDecoratorUse | undefined` (below).
- **Roots** (`addRoot`): declares a class the extension's plugin uses at runtime although no binding
  reaches it (a class whose only entry point is a `@Cron` method). Its provider is a root of
  ZNIGHT019 and `prune` (§4.8), also through compiled libraries (§6.4). When no provider decorator
  (core or extension) registers the class by the end of the analysis, it is registered as a
  singleton with constructor injection (`registeredBy: 'auto'`, like the helper classes of
  `resolveClassRef`), so a host already registered as `@Injectable`, `@Controller` or `@Consumer`
  keeps its registration. Idempotent. `ApplicationGraph.roots: RootNode[]` (`{ token, origin, reason,
  location }`, sorted by token then origin) lists them; it is always computed, also without
  `reportUnused` or `prune`.
- **Definitions** (`definitionsOf(callee)`, also in `ValidateContext`): the top-level `const`
  declarations of the scanned files (application and source libraries) initialised with a call to
  the function of canonical identity `callee` (`'@znight/http#createRouteDecorator'`), applied
  anywhere or not, sorted by identity: `{ identity, name, displayName, file, location, call, args,
  typeArgs, typeArgIdentities, doc, exported }` (`args` evaluated as `value` arguments, nothing
  reported; `typeArgIdentities[i]` is the canonical identity named by the type argument `i` when it
  is a type reference without type arguments, aliases not expanded, else `undefined`, so that it can
  be passed to the `keep` option of type shapes). Computed once per compile and callee. **Impl.** compiled libraries and constants inside namespaces are not seen.
- **Custom parameter decorators** (`paramDecorator(param, transport, from)`, RFC 0010): the use of a
  custom parameter decorator (§4.6) on a method parameter of `from`, read for the transport key
  `transport` (`'http'`, `'graphql'`, `'messaging'`); `undefined` without one. The call marks the use
  as claimed, checks it (§4.6; problems are ZNIGHT005, reported once, the result is then
  `{ ok: false, decorator }`) and, for a class resolver, binds the class with
  `resolveClassRef(ref, { from, role: 'parameter resolver', lazy: true })`. A valid use is `{ ok:
  true, decorator, identity, name, valueType, data, resolver, cast, location }`: `identity` and `name`
  of the definition `const`, `valueType` its `T`, `data` the evaluated argument (`undefined` without
  one), `resolver` `{ kind: 'function', async }` or `{ kind: 'class', ref: ClassRef, async }`
  (`async`: an `async` function or `resolve` method, or a `Promise` return annotation) and `cast` when
  `T` could not be checked against the parameter (the extension casts the argument with `as never`).
  Extensions stop reporting a missing transport decorator for such a parameter and report "several
  decorators" when it also has one of theirs. Without definitions in the project, the call returns
  `undefined` at the cost of one map lookup.
- **Extension edges** (`addDependency`, `resolveClassRef({ from })`, `bindInjection({ from })`)
  count for ZNIGHT003 and ZNIGHT019/`prune`, never for ZNIGHT002 nor `resolutionOrder`: the plugin
  resolves them at runtime. **Impl.** consequence: a singleton controller using a request-scoped
  guard is reported as ZNIGHT003.
- **Lazy extension edges** (`{ lazy: true }` on the three calls, with `from`): the plugin resolves
  the dependency when it is used, in the scope of that call (a request, a message), like `Lazy<T>`,
  and never when `from` is created. They count for ZNIGHT019/`prune` only, never for ZNIGHT003,
  ZNIGHT002 nor `resolutionOrder`: a singleton may use a request-scoped loader or guard this way,
  and resolving it outside a scope is the plugin's ZNIGHT013. The binding result is unchanged (the
  token, not `{ lazy }`). In `ApplicationGraph.edges` they are `kind: 'lazy'` edges with
  `extension: true` (a `Lazy<T>` parameter has no `extension`); compiled libraries keep them lazy
  (§6.4). Without `lazy` (the default), extension edges behave as above.
- `CustomFactory`: `{ deps: InjectionRequest[]; async?: boolean; generate(ctx, { cls, deps }):
  GenNode }` — `deps` are bound with §4.7 and passed as nodes (`d[i]`).
- `ValidateContext`: `extension`, `project`, `options`, `types`, `graph` (`ApplicationGraph`),
  `stored`, `provider(token)`, `classInfo(identity)`, `binding(handle)`, `report(diagnostic)`,
  `definitionsOf(callee)`, `inputFiles(patterns)`.
- **Input files** (`inputFiles(patterns) → InputFile[]`, `{ file, relativeFile, text }`): the
  non-source files an extension reads (the `.graphql` schema of `@znight/graphql`, RFC 0007),
  matching `patterns` (globs relative to the root, `!` negations allowed; `node_modules`,
  dot-directories and the outFile are excluded unless a pattern names them), read as UTF-8 and sorted by path (unreadable
  matches skipped). They are inputs of the compile: part of `watchFiles`, and a file created that
  matches the patterns of the current or the previous compile is a relevant change for the
  watchers (`isRelevantChange`). An invalid pattern list is a `TypeError`.
- **Assignability** (`types.assignable(source, target) → boolean | undefined`, RFC 0010): conservative
  assignability of two types (`TypeInfo`s, or shape targets such as `{ parameter }`, which keep
  aliases and object literal types), compared through their shapes with `members: 'instance'` (fields
  and getters, no methods). `true` when every value of the source is a value of the target, `false`
  when one certainly is not (a missing required property, `undefined` or `null` the target does not
  accept, another primitive or literal), `undefined` when it cannot be decided (`any`, `unknown`,
  opaque parts, schemas, kept references, intersections on the source side, a property of the target
  that the source declares as a member its shape leaves out, such as a method for a function-typed
  property). Members the shapes leave out are never compared: a target declaring methods or
  `private`, `protected` or `#private` members is never `true` (unless it is the source's own
  declaration), so the uses of RFC 0010 cast the argument instead of producing a generated module
  that does not type-check. Recursive types are compared coinductively. Extensions report only
  `false`.
- **Type shapes** (`types.shape(target, options?) → ShapeResult`, in the analyze, validate and
  generate contexts): the structural view of a type annotation, what a value of that type looks like
  once serialised as JSON, computed from declarations (sources and `.d.ts` alike, no type checker)
  for schema generators such as `@znight/openapi`.
  - Targets: `{ returnOf: MethodInfo }` (a top-level `Promise<T>` unwrapped), `{ parameter }`,
    `{ property }`, `{ decorator, typeArgument }` (a type argument of a decorator call),
    `{ definition, typeArgument }` (a type argument of the call of a `DefinitionInfo`) and
    `{ type: TypeInfo }` (aliases already expanded: less precise).
  - `Shape`: keywords (`string`, `number`, `boolean`, `null`, `undefined`, `unknown`, `never`,
    `date`, `bigint`, `binary`, `url`), `literal`, `array`, `tuple`, `object` (`properties` with
    `optional`, `readonly` and `doc`, `additional` for index signatures and records), `union` /
    `intersection` (normalised like `TypeInfo` unions), `named` (`key` of an interface, class, alias
    or enum: recursion goes through named shapes), `schema` (`{ ref, io }`: a Standard Schema behind
    one of `schemaAliases`, `z.output<typeof S>`), `reference` (a type listed in `keep`, not
    expanded, with its `typeArgs` and `explicitTypeArgs`) and `opaque` (`{ text, reason }`).
  - Interfaces are flattened with their `extends` and merged declarations; classes are their
    serialised fields (parameter properties first; no methods, accessors, static, `#private` nor
    TypeScript `private` members; a `toJSON()` method gives the shape of its annotated return type)
    with `members: 'json'` (the default);
    generics, the usual utility types (`Partial`, `Required`, `Readonly`, `Pick`, `Omit`, `Record`,
    `NonNullable`, `Exclude`, `Extract`, `Awaited`), `keyof`, indexed access and mapped types over
    literal keys are applied structurally.
  - Enums are the union of their member values, in declaration order; an enum member type
    (`Kind.Cat`, also through a namespace import or an enum declared in a namespace) is the literal
    of its value (an unknown member: `opaque`, reason `unresolved`). Key positions (`Record<K, V>`,
    mapped types, the keys of `Pick` / `Omit`, the index of `T[K]`) and the members filtered by
    `Exclude`, `Extract` and `NonNullable` go through the members of enums and of aliases of
    unions, literals or primitives: `Record<Genre, number>` has one required property per member,
    `{ [K in Genre]?: T }` one optional property per member, `Exclude<Status, 'deleted'>` drops the
    member. A filter that removes nothing keeps the named shape (`NonNullable<Pet>` stays `Pet`);
    `Record<never, T>` (or an empty enum) is `{}`. **Impl.** the `{ type: TypeInfo }` target keeps
    `Kind.Cat` opaque (`unresolved`).
  - Options: `schemaAliases` (identity → `'input' | 'output'`, matched before alias expansion, also
    through aliases of them), `schemaMembers` (members meaning the type of a schema value, ArkType
    `typeof S.infer`), `keep` (identities kept as `reference`), `jsdoc` (default `true`), `members`
    (`'json'` by default, or `'instance'`).
  - `members: 'instance'` describes what reading an instance gives instead of what `JSON.stringify`
    produces (GraphQL object types): `toJSON()` is ignored; a class is its public instance fields,
    parameter properties and auto-accessors and its getters (`get x(): T`: the annotated return
    type, `readonly` without a setter; without annotation, `opaque` with reason
    `missing-annotation`), inherited ones first, in declaration order (parameter properties first);
    `protected`, `private`, `#private` and static members, methods and setters are left out. An
    interface also lists its getter signatures. Every property then carries `kind` (`'field'` or
    `'getter'`) and `declaredBy` (the identity of the class, interface or alias whose source declares
    it, kept through utility types, mapped types and intersections; `undefined` for a member written
    in the target's own annotation). Function-typed properties are `opaque` (reason `function`) in
    both modes: the extension skips them. With `'json'`, properties have neither `kind` nor
    `declaredBy`, and every shape is the same as without the option.
  - `NamedShape.enumMembers` (enums): `{ name, value, doc, location }` per member, in declaration
    order (merged declarations included, no reverse mapping of numeric members). `NamedShape.literals`
    (aliases of a union of literal types, `type Sort = 'title' | 'newest'`): the literals in source
    order, de-duplicated (`shape` is the normalised, sorted union); set only when every member is
    written as a literal type, `null` and `undefined` members aside (skipped: `'a' | 'b' | null`
    gives `['a', 'b']`), and the union keeps them all (`true | false` is `boolean`: not set).
  - `ShapeResult`: `root`, `named` (every named shape reached, transitively, by key, sorted; a
    declaration only used structurally is not listed) and `issues` (every `opaque` part and every
    `bigint`, with a path, the key of the named shape declaring it and a location). Results are
    cached per compile and options; named shapes and issues are shared objects (de-duplicate issues
    by identity); the files read are part of `watchFiles`. The extension decides the severity of
    issues.
- `GenerateContext`: pure builders `lit`, `obj`, `arr`, `ref`, `member`, `call`, `construct`,
  `arrow` (typed parameters), `block(locals, statements)` (an arrow body printed one statement per
  line; its `locals`, the `const`s its statements declare, are reserved like arrow parameters),
  `code` (tagged template escaping every interpolation) — also available
  as `createGenBuilders()` — plus `importValue` / `importType(ValueRef | ArgInfo | ClassInfo |
  ClassRef | identity)`, `importFrom(bareSpecifier, name, { type? })`, `tokenOf(target)`,
  `binding(handle)`, `provider(token)`, `constant(name, value, { type? })` (§3.3),
  `emitFile(relativePath, content)` (below), `report`, and `extension`, `options`, `types`,
  `graph`, `stored`. Raw strings are never accepted; nodes not
  created by the builders are rejected (ZNIGHT018); an import that cannot be routed is ZNIGHT005
  naming the extension. A custom factory receives the same context as the extension section, so
  constants are shared.
- **Extra outputs** (`emitFile(relativePath, content)`): a file written next to the generated
  module (an SDL schema, a JSON document), under the rules of the generated module: listed in
  `CompileResult.extraFiles` (`{ file, content, extension }`, sorted by path, empty on errors),
  written by `generate()`, the Vite plugin and the Bun preload only when the compile is ok and the
  content changed (atomic write), compared with the disk by check mode (`staleFiles`, after the
  module, before the library manifest), absent from `watchFiles` and ignored by the watchers like
  the outFile (`ZnightCompiler.isGeneratedFile`). In `build` mode they come from the `serve`
  rendering, like `diskCode`, so every mode writes the same files; the content MUST be
  deterministic. The path is relative to the project root (POSIX separators, normalised) and MUST
  stay inside it; it cannot be the outFile, `dist/znight.providers.json`, a path under
  `node_modules`, a file already emitted (by any extension) nor a parseable source outside a
  dot-directory (`.ts`, `.js`... files are accepted under `src/.znight/`, never scanned). A refused
  path is a ZNIGHT018 error naming the extension and the path (the compile fails, nothing is
  written); a path or content that is not a string is a failing extension (ZNIGHT018).

## 7. Package manifest (`package.json#znight`)

```jsonc
"znight": {
  "apiVersion": 1,                               // missing: warning, 1 assumed; unsupported: error, manifest ignored
  "compiler": "@znight/http/compiler",          // module(s) default-exporting a CompilerExtension (string or array)
  "provides": [                                  // externals: types provided at runtime by a plugin
    { "export": "Logger", "plugin": "ObservabilityPlugin", "scope": "singleton" },
    { "export": "HttpContext", "plugin": "HttpPlugin", "scope": "request" }   // + "optional": true
  ],
  "interceptors": [{ "decorator": "Logged", "interceptor": "LoggedInterceptor" }],
  "library": "source",                           // optional: provider library analysed from source
  "providers": "./dist/znight.providers.json"    // optional: compiled provider library
}
```

Export names refer to the package's public entry; tokens are `<package>#<export>`. Every manifest
problem is a ZNIGHT018 diagnostic located in the `package.json`; malformed entries are skipped.

Manifests of the `@znight/*` packages:

| Package                 | `compiler`                   | `provides` (export → plugin, scope)                                                                                                      | `interceptors`                                                                                 |
| ----------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `@znight/core`          | —                            | `Container` → `@znight/core`; `Application`, `Hooks`, `CoreLogger` → `Application` (all singleton)                                       | —                                                                                              |
| `@znight/http`          | `@znight/http/compiler`      | `HttpContext`, `RequestId` → `HttpPlugin` (request); `HttpPlugin` → `HttpPlugin` (singleton)                                             | —                                                                                              |
| `@znight/messaging`     | `@znight/messaging/compiler` | `MessageBroker` (singleton), `InboundMessage` (request) → `MessagingPlugin`                                                              | —                                                                                              |
| `@znight/config`        | `@znight/config/compiler`    | `ConfigSource` → `ConfigPlugin` (singleton)                                                                                              | —                                                                                              |
| `@znight/observability` | —                            | `Logger`, `MetricsRegistry`, `Tracer`, `LoggedInterceptor`, `TracedInterceptor`, `MetricInterceptor` → `ObservabilityPlugin` (singleton) | `Logged` → `LoggedInterceptor`, `Traced` → `TracedInterceptor`, `Metric` → `MetricInterceptor` |
| `@znight/openapi`       | `@znight/openapi/compiler`   | `OpenApi` → `OpenApiPlugin` (singleton)                                                                                                  | —                                                                                              |
| `@znight/schedule`      | `@znight/schedule/compiler`  | `SchedulerRegistry` (singleton), `JobContext` (request) → `SchedulePlugin`                                                               | —                                                                                              |
| `@znight/graphql`       | `@znight/graphql/compiler`   | `GraphQLContext` (request), `PubSub`, `GraphQLPlugin` (singleton) → `GraphQLPlugin`                                                      | —                                                                                              |
| `@znight/websocket`     | `@znight/websocket/compiler` | `WsConnection` (request), `WsServer`, `WebSocketPlugin` (singleton) → `WebSocketPlugin`                                                  | —                                                                                              |
| `@znight/events`        | `@znight/events/compiler`    | `EventPublisher` → `EventsPlugin` (singleton)                                                                                            | —                                                                                              |
| `@znight/cloudflare`    | —                            | `WorkerContext` → `CloudflarePlugin` (singleton)                                                                                         | —                                                                                              |
| `@znight/cache`         | `@znight/cache/compiler`     | `CacheManager`, `CacheableInterceptor`, `CacheEvictInterceptor` → `CachePlugin` (singleton)                                              | — (added by the extension, §6.5)                                                               |

`@znight/compiler`, `@znight/testing` and `@znight/cli` have no manifest. Subpath exports:
`@znight/http` (`/node`, `/bun`, `/fastify`, `/express`, `/hono`, `/path`, `/compiler`), `@znight/messaging`
(`/memory`, `/rabbitmq`, `/sqs`, `/kafka`, `/pubsub`, `/nats`, `/azure-service-bus`, `/redis`, `/testing`, `/compiler`), `@znight/config` (`/compiler`),
`@znight/openapi` (`/compiler`, `/emit`, `/vite`, `/testing`; RFC 0002), `@znight/schedule`
(`/compiler`, `/testing`; RFC 0004), `@znight/graphql` (`/compiler`, `/testing`, `/yoga`,
`/apollo`; RFCs 0005, 0009), `@znight/events` (`/compiler`, `/testing`; RFC 0011), `@znight/websocket` (`/ws`, `/bun`,
`/testing`, `/compiler`; RFC 0003), `@znight/cache` (`/redis`, `/compiler`, `/testing`; RFC 0017); `@znight/compiler` has `/bun` (the preload), the CLI the `znight`
bin and `/orphan-guard`.

## 8. Core runtime (`@znight/core`)

### 8.1 Container

```ts
class Container {
  static create(metadata: ZnightMetadata): Container // ZNIGHT018: not metadata / unsupported version
  readonly metadata: ZnightMetadata
  register<T>(token: TypedToken<T>, definition: ProviderDefinition<T>): void // plugin level
  registerValue<T>(token: TypedToken<T>, value: T): void // plugin level
  registerExternal(external: ExternalDefinition): void // e.g. a request-scoped external
  provide<T>(key: ProviderKey<T>, value: T): void // application level
  override<T>(key: ProviderKey<T>, valueOrDefinition: T | ProviderDefinition<T>): void // aliases resolved first
  init(options?: { only?: ProviderKey[] }): Promise<void> // a second call returns the first promise
  get<T>(key: ProviderKey<T>): T
  getOptional<T>(key: ProviderKey<T>): T | undefined
  has(key: ProviderKey): boolean
  tokenOf(key: ProviderKey): Token | undefined
  instances(): ManagedInstance[] // created singletons in resolution order, idempotent dispose()
  runInScope<R>(fn: () => R | Promise<R>, values?: Iterable<[ProviderKey, unknown]>): Promise<R>
  openScope(values?: Iterable<[ProviderKey, unknown]>): OpenedScope // { context, run(fn, ...args), close() }
  currentScope(): ScopeContext | undefined // get / has / set / closed
  dispose(): Promise<void>
}
type ProviderKey<T> = TypedToken<T> | ProviderClass<T> | ClassKey<T> // ClassKey: classes with private constructors
```

- **Precedence**: `override` > plugin `register`/`registerValue` > `provide`
  (`Application.create({ providers })`) > core built-ins > compiled. A plugin registration of a
  compiled token throws ZNIGHT004 (use `override`); any registration of an overridden token is
  ignored. Two registrations at the same level (plugin vs plugin, provide vs provide) → ZNIGHT004
  naming the first registrant; a later `override` replaces an earlier one. Any registration after
  `init()` → ZNIGHT016.
- **Built-ins** (`CoreTokens`): `@znight/core#Container`, `#Application`, `#Hooks`, `#CoreLogger`,
  declared in the core manifest so user providers can inject them.
- **Init**: a runtime topological sort merges `resolutionOrder` with runtime definitions; ZNIGHT001,
  ZNIGHT002, ZNIGHT003 and ZNIGHT014 are re-checked on the merged graph (runtime definitions bypass
  the compiler). Each singleton factory starts as soon as its dependencies settle (independent async
  singletons run concurrently). `only` instantiates the dependency closure of the given keys; other
  synchronous singletons (and the target of a `Lazy.get()` called during `init()`) are created on
  first use, async ones outside the closure are refused (ZNIGHT015) and a re-entrant creation is
  ZNIGHT002 (also for a request-scoped or transient provider whose construction requests itself
  again, e.g. through `Lazy<T>.get()`). A singleton created on demand while a request scope is active is created outside of it
  (`AsyncLocalStorage.exit`): its factory, dependencies and interceptors never capture the scope of
  the request that used it first.
  Missing externals are reported together (ZNIGHT001 naming `providedBy`). Factory errors are
  wrapped in ZNIGHT015 (`InstantiationError`: token, dependency path, source, `cause`; the message
  hints at the request scope when Cloudflare Workers refused I/O in the global scope). On failure,
  already created instances are disposed in reverse creation order, then the error is rethrown
  (cleanup errors attached).
- **Interceptors** (`definition.interceptors`) are applied by the container right after the factory,
  for every scope.
- **Request scope**: `runInScope` opens a scope (AsyncLocalStorage) seeded with key-value pairs;
  request-scoped providers and request-scoped externals are resolved from it (ZNIGHT013 when
  absent); a seed value for a token bound as singleton/transient is ignored (the binding wins);
  instances created in the scope are disposed in reverse creation order when `fn` settles (only a
  disposal failure rejects, with ZNIGHT021). `openScope` is the callback-free form for hot paths:
  the same scope, whose owner calls `run(fn, ...args)` (synchronous; the code and the continuations
  it creates see the scope) as many times as needed, then `close()`, which disposes the instances
  created in it and returns `undefined` when none of them has anything to dispose (no dispose
  method, `[Symbol.asyncDispose]` or `[Symbol.dispose]`: nothing to wait for), otherwise a promise
  rejecting with ZNIGHT021 when a disposal fails. Seed values are copied into the scope's
  map when it is first read.
- **Lifecycle** is duck-typed on instantiated singletons (compiled providers and `@Provides`
  values): `onStart`, `onReady`, `onStop`, then disposal (`dispose` method name,
  `Symbol.asyncDispose`, `Symbol.dispose`). Transient instances belong to their consumer.
- **Lookup**: a key is a token, an alias or a provider class; a class that is not a registered key
  (e.g. an abstract base behind an alias, a class supplied as an external) falls back to its name,
  and the candidates of that name are ranked against the class:
  - **match**: the class of the slot's definition, or the class the slot was compiled or registered
    with (kept when `override()` replaces the binding with a value), is the key or a subclass of it,
    or the slot holds a value that is an instance of it (prototype chain only, never
    `Symbol.hasInstance`);
  - **mismatch**: the slot's class is known and belongs to another hierarchy: the candidate is
    excluded (a user class named `Container` never resolves the Znight `Container`);
  - **unknown**: no class is known (an unbound external, a `@Provides` value, a value that is not an
    instance of the key, e.g. an `implements` fake: types are structural): such candidates count
    only when no candidate matches.

  The unique remaining candidate wins, several are ZNIGHT008. Provider instances are never
  inspected, so the answer does not depend on whether a singleton was already created. **Impl.** a
  class without any provider that shares its name with a plugin value of unknown class (e.g. a user
  class `MessageBroker`) still receives that value when nothing matches.
  `get('Name')` accepts a unique display name (ZNIGHT008 otherwise). Lookups use `Map`s /
  `Object.hasOwn`, never plain-object indexing with user tokens. `token<T>(id)` declares a zero-cost
  `TypedToken<T>`.

### 8.2 Application & plugins

The convention (RFC 0015): `main.ts` calls the `createApplication()` function of the generated
module (§3.3), bound to its `metadata`. `Application.create({ metadata, ... })` is the explicit form,
for tools, benchmarks and hand-written metadata; both take the same options.

```ts
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({ plugins: [HttpPlugin.configure({ port: 3000 })] })
await app.start()
```

```ts
import { metadata } from './.znight/container.generated.js'

const app = await Application.create({ metadata, plugins: [HttpPlugin.configure({ port: 3000 })] })
```

```ts
interface ApplicationOptions {
  metadata: ZnightMetadata
  plugins?: Plugin[]
  providers?: Iterable<[ProviderKey, unknown]> | Record<Token, unknown> // application level
  overrides?: Iterable<[ProviderKey, unknown]> | Record<Token, unknown> // values or definitions
  logger?: CoreLogger // default: console logger
  shutdown?: {
    signals?: ('SIGINT' | 'SIGTERM' | ...)[] | false // default ['SIGINT', 'SIGTERM']
    timeoutMs?: number // global stop deadline, default 10 000; Infinity (or > 2^31 - 1) = none
    hookTimeoutMs?: number // per step, default 5 000; Infinity (or > 2^31 - 1) = none
    process?: ProcessLike // injectable for tests
  }
  init?: InitOptions // forwarded to container.init
  hot?: { dispose(cb: (data) => void | Promise<void>): void } // import.meta.hot: cb returns stop()
}
type CreateApplicationOptions = Omit<ApplicationOptions, 'metadata'> // createApplication() (§3.3)
class Application {
  static create(options: ApplicationOptions): Promise<Application>
  start(): Promise<void>
  stop(): Promise<void>
  readonly state: 'created' | 'starting' | 'ready' | 'stopping' | 'stopped' | 'failed'
  readonly container: Container
  readonly hooks: Hooks
  readonly metadata: ZnightMetadata
  readonly logger: CoreLogger // live delegating reference
  readonly plugins: readonly Plugin[]
  setLogger(logger: CoreLogger): void // e.g. replaced by ObservabilityPlugin
  getPlugin<P extends Plugin>(name: string): P | undefined
  get(key: ProviderKey): unknown
}
interface Plugin {
  readonly name: string // unique (duplicate → ZNIGHT004)
  register?(ctx: PluginContext): void | Promise<void> // provide externals (values or definitions)
  onBootstrap?(ctx: PluginContext): void | Promise<void> // after container.init (routes, consumers...)
  onStart?(ctx: PluginContext): void | Promise<void> // start ingress (listen, subscribe)
  onReady?(ctx: PluginContext): void | Promise<void>
  onStop?(ctx: PluginContext): void | Promise<void> // stop ingress and drain in-flight work
  onDispose?(ctx: PluginContext): void | Promise<void> // release infrastructure (connections, flush)
  initRoots?(context: PluginRootsContext): readonly ProviderKey[] // boot roots of restricted boots (§10)
}
interface PluginRootsContext {
  readonly metadata: ZnightMetadata // the metadata the application will be created with
}
interface PluginContext {
  readonly app: Application
  readonly container: Container
  readonly metadata: ZnightMetadata
  readonly hooks: Hooks
  readonly logger: CoreLogger // live delegating reference (replaced by observability)
  getPlugin<P extends Plugin>(name: string): P | undefined
}
```

Plugin options MAY be a function of the container (`PluginOptions<O> = O | ((c: Container) => O)`,
resolved with `resolveOptions`), e.g. `HttpPlugin.configure(c => ({ port: c.get(AppConfig).port }))`;
by convention it is evaluated in `onBootstrap` (exception: `ObservabilityPlugin`, §9.4).

`initRoots(context)` lists the providers (classes or tokens) a plugin needs at boot although the
metadata does not make them entry points: classes given in its options (`HttpPlugin`'s global
`guards`, `interceptors`, `exceptionMappers`, `OpenApiPlugin`'s `guards`), or providers it derives
from its own metadata section. It is read by tools that restrict the boot (`init: { only }`), such as
`TestApp` (§10), which create these providers at boot with their dependencies, since an async
factory cannot run on demand. The application never calls it. It is called before the application
is created (before `register`), possibly several times: it MUST be cheap and side-effect free, and
SHOULD NOT throw (invalid options are reported by `onBootstrap`). Options given as a function of
the container cannot be read yet: it returns what is known (`[]`).

Sequence:

1. `create()`: container ← metadata; built-ins; `providers`; plugins `register` (in order);
   `overrides`; `container.init()`; plugins `onBootstrap`. Failure → rollback through the shutdown
   routine, then rethrow.
2. `start()`: signal handlers installed (so Ctrl+C during a slow boot shuts down gracefully);
   providers `onStart` (resolution order) → plugins `onStart` → providers `onReady` → plugins
   `onReady`. `state = 'ready'`. A failure stops what was started, disposes, and rethrows.
3. `stop()` (idempotent; waits for an in-progress `start()`, except when called from a start hook,
   below; that wait is a step bounded like the others, labelled `Waiting for start()`: when it
   times out, the remaining start hooks are skipped and the shutdown goes on with the rest of the
   deadline, stopping what completed its `onStart`; the plugin or provider whose `onStart` is still
   in flight is not stopped then, and a plugin's `onDispose` is skipped: when that hook settles, the
   plugin receives `onStop` (if it succeeded) and `onDispose`, the provider (already disposed)
   `onStop` (if it succeeded), best effort, failures logged): `state = 'stopping'` → plugins `onStop` (reverse) → providers `onStop` (only those whose
   `onStart` ran) + disposal (always, reverse resolution order) → plugins `onDispose` (reverse) →
   `state = 'stopped'` (also when `stop()` rejects). Every step is attempted with `hookTimeoutMs`
   inside the global `timeoutMs` deadline (both MUST be non-negative numbers, ZNIGHT005 otherwise;
   `Infinity`, or any budget above 2^31 − 1 ms — the range of timers —, means no limit and arms no
   timer); errors are aggregated (`ZnightAggregateError`, ZNIGHT021). Signal listeners are removed.
   `Application stopped` is logged once, at `info` after a signal, at `debug` otherwise. Only the
   signal path sets `process.exitCode` (1 on failure) and a second signal forces exit (130). The
   process ends by itself once the event loop is empty; `bun --watch` and `bun --hot` (told from
   `process.execArgv`) would keep it alive, so the signal path MUST then call `process.exit()` on
   `beforeExit`, without a code. An explicit `stop()` never does: a watched script waits for a change.

**Stop requested by a start hook.** Each start hook (`onStart`/`onReady` of a provider or plugin)
runs in an async context (`AsyncLocalStorage`) carrying a marker of its own. A `stop()` called from
that context (the hook itself, awaited or not, or work it awaits) MUST NOT wait for the start, which
is waiting for that hook: the shutdown runs right away, stopping what completed its `onStart`; the
remaining start hooks are skipped and `start()` resolves once the application is `stopped` (it
rejects with the hook's error if the hook throws afterwards). A `stop()` already waiting for the
start (a signal during the boot) is released at the same time. A `stop()` from work an _earlier_
hook left running still waits for the start.

**HMR.** With `hot` (`import.meta.hot`), `create()` registers a dispose callback that returns the
`stop()` promise, so the HMR runtime (Vite's module runner, Bun) waits for the old application to
release its ports and consumers before it evaluates the new module; a failed stop is logged
(`Failed to stop the application`), never rejected to the HMR runtime.

Plugin hook errors that are not `ZnightError`s are wrapped in ZNIGHT021 naming the plugin and the
hook; `ZnightError`s (e.g. ZNIGHT006 from config) pass through unchanged. **Impl.** singletons
created on demand after `start()` receive neither `onStart` nor `onReady`; there is no timeout on
async factories during `init()` nor on start hooks.

### 8.3 Hooks

```ts
interface ZnightHooks {
  'http:request': HttpRequestEvent // produced by @znight/http
  'messaging:message': MessageDeliveryEvent // produced by @znight/messaging (one delivery)
  'messaging:publish': MessagePublishEvent // produced by @znight/messaging (MessageBroker.publish)
  'schedule:run': ScheduledRunEvent // produced by @znight/schedule (one occurrence of a job)
  'graphql:operation': GraphQLOperationEvent // produced by @znight/graphql (one operation, RFC 0005)
  'websocket:message': WebSocketMessageEvent // produced by @znight/websocket (one inbound message, RFC 0003)
  'websocket:connection': WebSocketConnectionEvent // produced by @znight/websocket (opened or closed; emitted only)
  'events:publish': EventPublishEvent // produced by @znight/events (one publication with listeners, RFC 0011)
  'events:listener': EventListenerEvent // produced by @znight/events (one listener invocation, RFC 0011)
  'cache:call': CacheCallEvent // produced by @znight/cache (one operation on a cache, RFC 0017; emitted only)
  'error:report': ErrorReportEvent // an error turned into a failure, by the package that failed (emitted only)
} // augmentable by third-party packages
class Hooks {
  on<K>(name: K, listener: (event) => unknown): () => void
  emit<K>(name: K, event): void
  wrap<K>(name: K, wrapper: (event, next: () => Promise<unknown>) => Promise<unknown>): () => void
  run<K, R>(name: K, event, fn: () => Promise<R>): Promise<R> // first registered = outermost
  hasListeners(name): boolean
  hasWrappers(name): boolean
}
```

- The eleven hooks and their event types live in `@znight/core`, so producers and observers share
  them without depending on each other. Event shapes:
  - `HttpRequestEvent`: `method`, `path`, `route` (pattern, `undefined` when unmatched),
    `requestId`, `headers`, `context` (`HttpContext`), `startTime`, `responseHeaders` (mutable),
    `status?`/`error?` (set before `run` resolves);
  - `MessageDeliveryEvent`: `queue`, `type`, `messageId`, `attempt`, `headers`, `consumer`,
    `handler`, `message` (`InboundMessage`), `startTime`, `outcome?` (`ack` / `retry` /
    `dead-letter`), `error?`;
  - `MessagePublishEvent`: `queue`, `type`, `messageId`, `headers` (mutable until `next()`: wrappers
    add trace context), `startTime`, `error?`;
  - `ScheduledRunEvent`: `job`, `kind` (`cron` / `interval` / `timeout`), `host` and `method`
    (`undefined` for dynamic jobs), `runId`, `trigger` (`schedule` / `start` / `manual` / `queued`),
    `scheduledAt` (epoch ms of the occurrence, scheduler clock), `context` (the `JobContext`,
    `undefined` when the run did not execute), `startTime`, `outcome?` (`completed` / `failed` /
    `skipped` / `not-acquired`), `error?`, `aborted?` (`timeout` / `lock-lost` / `removed` /
    `shutdown`). Executed runs are wrapped with `run`, then emitted; occurrences that do not execute
    (skipped, lock not acquired, lock store failure) are only emitted;
  - `GraphQLOperationEvent`: `operationType` (`query` / `mutation` / `subscription`, `undefined`
    when the request was rejected before an operation was selected), `operationName` (`undefined`
    when anonymous), `documentId` (SHA-256 hex of the query text, `undefined` without one),
    `transport` (`http` / `sse` / `ws` / `direct`; `ws` is reserved for `graphql-ws`), `driver`
    (the GraphQL driver that received the operation, RFC 0009: `builtin` for the built-in
    transport and direct calls, `yoga`, `apollo` or a third party's name), `requestId`, `context`
    (the `GraphQLContext`),
    `startTime`, `outcome?` (`success` / `partial` / `error` / `rejected`) and `errors?`
    (`{ message, code, path? }[]`, as sent to the client), both set before `run` resolves. One event
    per operation; a subscription has one event for its whole life, settled when it ends;
  - `WebSocketMessageEvent` (RFC 0003 §8.10): `gateway` (class name), `path` (pattern, HTTP prefix
    included), `event` (`undefined` on `raw` gateways or for an undecodable frame), `handler`
    (`undefined` when none matched), `connectionId`, `requestId` (of the handshake), `bytes`,
    `context` (the `WsMessageContext`), `startTime`, `outcome?` (`ok` / `error` / `rejected` /
    `unhandled` / `timeout`) and `error?`, set before `run` resolves;
  - `WebSocketConnectionEvent`: `type` (`open` / `close`), `gateway`, `path`, `connectionId`,
    `requestId`, `connection` (the `WsConnection`), `openedAt`, and on `close` `code`, `reason`,
    `initiator` (`client` / `server` / `shutdown` / `heartbeat` / `backpressure` / `error`),
    `messagesIn`, `messagesOut`. Emitted only (no `run`);
  - `EventPublishEvent`: `event` (class name), `payload` (the published object), `mode` (`publish` /
    `emit`), `inline` and `detached` (numbers of matched listeners), `startTime`, `error?` and
    `failedListener?` (`Class.method` of the inline listener that failed), set before `next()`
    rejects. Produced only for a publication matching at least one listener; the wrappers surround
    the inline phase (§9.8);
  - `EventListenerEvent`: `event`, `payload`, `listener` (`Class.method`), `detached`, `startTime`,
    `error?`. One per listener invocation, inline listeners in the publisher's async context,
    detached ones in their own scope;
  - `CacheCallEvent`: `cache` (its name), `operation` (`load` / `get` / `set` / `evict` / `clear`),
    `outcome` (`hit` / `miss` / `shared` / `done` / `error`), `durationMs`, `loadMs?` (time spent in the
    method, when this `load` ran it) and `error?`. Emitted only, when the operation is over. It MUST NOT
    hold the key, which may be personal data;
  - `ErrorReportEvent`: `error` (what was thrown, not wrapped, except for `lifecycle`), `source`
    (`http` / `messaging` / `schedule` / `graphql` / `websocket` / `events` / `cache` / `lifecycle`),
    `operation` (a name usable as a transaction name), `requestId` (`undefined` outside HTTP, GraphQL
    and WebSocket), `tags` (flat `string` / `number` / `boolean` values, keys per source below) and
    `context` (the producer's context object). See "Error reporting" below.
- Listeners are called synchronously in registration order; a failing listener is logged and never
  affects the emitter. Producers call `run` when there are wrappers and `emit` after it when there
  are listeners.
- `run()` resolves with `fn`'s result; values returned by wrappers are ignored; when a wrapper does
  not call `next()`, the operation does not run and `run()` resolves `undefined` (a `schedule:run`
  wrapper vetoes the run that way: outcome `skipped`). The producer sets the outcome of a vetoed
  run once `run()` resolved: inside the wrappers, after `next()` returned, `outcome` is still
  `undefined` for a veto (or for a wrapper that threw before the job), and observers read it as
  `skipped` (`failed` when `next()` rejected).
- Registration is copy-on-write: emitting allocates nothing.

#### Error reporting (`error:report`)

`error:report` is the cross-cutting hook of error reporters (Sentry, Bugsnag...): every package that
turns an error into a failure emits it, so that one listener covers every transport.

- Producers MUST emit it only (never `run`), only when it has listeners (`hasListeners`: no event is
  built otherwise), and once per error they turn into a failure, at the place where they log that
  error at `error` level: the hook adds no log entry, and `@znight/observability` does not listen to
  it (no double logging).
- Expected failures MUST NOT be reported: client errors (HTTP 4xx and validation, refused
  WebSocket handshakes or messages, rejected GraphQL operations), failed attempts that are retried,
  failures an application handler settled (`@OnError` returning `'ack'`, an exception mapper answering with its own
  `HttpResponse` or `Response`), runs that honour an abort the application asked for (shutdown,
  removal of a job).
- `error` MUST be the original error: when an exception mapper turns it into another exception,
  the mapped exception decides whether the failure is expected, the original error is reported.
- Producers SHOULD emit it in the async context of the failure (request scope, active span) when
  they have one.
- A listener that throws is logged like any listener and never affects the producer.

| `source`    | Reported                                                                                                                                                                                                                                                       | `operation`                                                    | `tags`                                                                                         | `context`                                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `http`      | an error answered with a 5xx (unmapped, a 5xx `HttpException`, the original error of a mapper returning a 5xx exception, an invalid header or cookie), a response stream that failed and an event stream whose source failed or yielded an invalid event       | `GET /users/:id` (path if unmatched)                           | `method`, `path`, `route?`, `handler?` (`Class.method`), `status`                              | `HttpContext`                                                              |
| `messaging` | a delivery dead-lettered or rejected, whatever its `reason` (`max-attempts`, `non-retryable`, `validation`, `decode`, `no-handler`: a reporter may filter on it), once `@OnError` did not acknowledge it                                                       | `orders order.created` (`queue type`)                          | `queue`, `type?`, `messageId`, `consumer`, `handler?`, `attempt`, `reason`, `deadLetterQueue?` | `InboundMessage`                                                           |
| `schedule`  | a run with outcome `failed`: the job threw, a wrapper failed before it, or the lock store failed; not a run failing with the abort the application asked for (`shutdown`, `removed`: its error is the reason of `ctx.signal`, or an `AbortError` caused by it) | the job name                                                   | `job`, `kind`, `host?`, `method?`, `runId`, `trigger`, `aborted?`                              | `JobContext` (`undefined` for a lock store failure)                        |
| `graphql`   | an unexpected (masked) execution error, and the `cause` of a shown `GraphQLException`, once per cause and result                                                                                                                                               | `query Shelf` (`type name?`)                                   | `operationType`, `operationName?`, `transport`, `coordinate?`, `path?`, `code?`                | `GraphQLContext`                                                           |
| `websocket` | an unexpected failure of a handler (not a `WsException` other than `INTERNAL`, a 4xx `HttpException` or a timeout; for a mapped failure, the `WsException` of the mapper decides, the original error is reported), of `@OnConnect` or of `@OnDisconnect`       | `ChatGateway.send`                                             | `gateway`, `path`, `event?`, `handler`, `connectionId`                                         | `WsMessageContext` (the `WsConnection` for `@OnConnect` / `@OnDisconnect`) |
| `events`    | an error of a detached listener or of `emit()` (inline errors of `publish()` reject it: its caller reports them), whatever `onError` does                                                                                                                      | `UserCreated WelcomeMail.send`                                 | `event`, `listener?`, `detached`, `mode`                                                       | the published object                                                       |
| `cache`     | an eviction that the store lost: the method succeeded, and the old value may be served until its time to live ends                                                                                                                                             | `evict users.by-id`                                            | `cache`, `operation`, `store`                                                                  | `undefined`                                                                |
| `lifecycle` | a failed `Application.create()` (before the rollback) or `start()`, and each failed shutdown step (before the plugins' `onDispose`)                                                                                                                            | `Application.start()`, the step label (`Plugin "db" onStop()`) | `phase` (`bootstrap` / `start` / `stop`)                                                       | `undefined`                                                                |

Impl.: errors thrown outside the engine by a GraphQL driver (Yoga, Apollo Server, one of their plugins) and
`uncaughtException` / `unhandledRejection` are not reported.

### 8.4 AOP

```ts
interface MethodInterceptor<O = unknown> {
  intercept(invocation: MethodInvocation, options: O): unknown
}
interface MethodInvocation {
  readonly target: object
  readonly className: string
  readonly methodName: string
  readonly args: readonly unknown[]
  readonly isAsync: boolean
  proceed(args?: readonly unknown[]): unknown
}
```

Interceptors are applied as own-property wrappers on the instance (no Proxy; `applyInterceptors` /
`interceptMethod`): `#private` fields keep working and self-invocation (`this.method()`) is
intercepted. The top-most decorator is the outermost interceptor. Interceptors MUST follow
`isAsync` (never turn a sync method into an async one); in development (`NODE_ENV !==
'production'`), an interceptor returning a thenable for a sync method throws a ZNIGHT005
`ZnightError` naming the interceptor.

### 8.5 Errors and logging

- `ZnightError extends Error { code; hints }`; catalogue `ErrorCode` (`as const`) +
  `ERROR_DESCRIPTIONS`.
- `ZnightAggregateError` is a `ZnightError` with `.errors` (not `instanceof AggregateError`), so
  every runtime error carries a code. `InstantiationError` (ZNIGHT015) carries `token`, `path`,
  `source` and `cause`. Cleanup errors are attached to the original error and read with
  `getSuppressedErrors(error)`.
- `CoreLogger` (`debug`/`info`/`warn`/`error` with an optional context object), `createConsoleLogger`,
  `silentLogger`, `DelegatingLogger`.

### 8.6 Custom parameter decorators

RFC 0010. `createParamDecorator<T, D = undefined>(resolvers)` defines a parameter decorator whose
value is computed per call by a resolver of the handler's transport:

```ts
interface ParamContexts {} // http: HttpContext, graphql: ResolverContext, messaging: InboundMessage (declaration merging)
interface ParamResolver<C, T, D = undefined> {
  resolve(ctx: C, data: D): T | PromiseLike<T>
}
type ParamResolverFunction<C, T, D> = (ctx: C, data: D) => T | PromiseLike<T>
type ParamResolverClass<C, T, D> = abstract new (...args: never[]) => ParamResolver<C, T, D>
type ParamResolvers<T, D> = { readonly [K in keyof ParamContexts]?: ParamResolverFunction<...> | ParamResolverClass<...> }
interface ParamDecorator<T, D = undefined> {
  (...data: undefined extends D ? [data?: D] : [data: D]): ParameterMarker
  readonly resolvers: ParamResolvers<T, D> // frozen copy
}
type ParamFunctionOf<P, K> // the function member of P['resolvers'][K]
```

- `T` is the injected type (required, read by the compiler, §4.6); `D` the type of the data
  argument (none by default, required when it excludes `undefined`, optional otherwise).
- Each transport package augments `ParamContexts` with its key and context type, so a definition
  only type-checks with the resolvers of installed transports.
- The decorator returns the shared no-op function; `resolvers` is a frozen copy of the argument.
- Generated code calls a function resolver as
  `(CurrentUser.resolvers.http as ParamFunctionOf<typeof CurrentUser, 'http'>)(ctx, data)` (TypeScript
  cannot infer the literal type of `resolvers` when `T` is given explicitly, so the cast selects the
  function member of the union; it costs nothing at runtime), and a class resolver as
  `x[i].resolve(ctx, data)` where `x` holds the instances the plugin resolved in the scope of the call
  (§9.1, §9.2, §9.7). The arguments follow the parameters of the class's `resolve`: its own method,
  an inherited one (through analysable base classes) or an arrow function (or function-typed)
  property; the data is left out when it declares fewer than two parameters. When the compiler
  cannot read it (a base it cannot analyse, such as a mixin), the instance is cast and both
  arguments passed: `(x[i] as { resolve(ctx: unknown, data: unknown): unknown }).resolve(ctx, data)
  as never`.

## 9. Feature runtime contracts

Common rules: each feature plugin is created with `XxxPlugin.configure(options)`, has a fixed `name`
(`http`, `messaging`, `config`, `observability`, `openapi`, `schedule`, `graphql`, `events`, `cache`,
`websocket`), and provides the externals declared in its manifest (§7) during `register`.
`HttpPlugin`, `MessagingPlugin`, `ObservabilityPlugin`, `OpenApiPlugin`, `SchedulePlugin`,
`GraphQLPlugin`, `EventsPlugin`, `CachePlugin` and `WebSocketPlugin` also accept a function of the container (§8.2); `ConfigPlugin` only takes an object, since it loads the configuration in `register`, before
any provider exists.

### 9.1 HTTP (`@znight/http`)

```ts
interface HttpMetadata {
  controllers: HttpControllerDefinition[]
  // route decorator groups (RFC 0001), only when some group needs it: required, several keys, or a
  // name different from its key; groups and keys sorted. A key listed nowhere is its own group.
  groups?: Record<string, { keys: string[]; required: boolean }>
}
interface HttpControllerDefinition {
  token
  basePath // normalised, '/' when absent
  guards: Token[]
  interceptors: Token[]
  meta: Record<string, unknown> // createRouteDecorator on the class: the default decision of each group
  routes: HttpRouteDefinition[]
}
interface HttpRouteDefinition {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'ALL'
  path: string
  fullPath: string // joinPaths(basePath, path), without the plugin prefix
  handler: string
  status?: number // @HttpCode
  headers?: Record<string, string> // @Header, lower-case names
  meta: Record<string, unknown> // merged over the controller meta at runtime, one decision per group (the route's wins)
  guards: Token[]
  interceptors: Token[]
  params: {
    index
    source:
      | 'param'
      | 'query'
      | 'body'
      | 'headers'
      | 'request'
      | 'response'
      | 'context'
      | 'file'
      | 'files'
      | 'cookie'
      | 'signedCookie'
      | 'custom' // a custom parameter decorator (RFC 0010, §8.6)
    name? // param / query key / header name / multipart field (file, files) / cookie name / decorator name (custom)
    type? // readable form, only for coerced values
    optional?
    schema?: boolean
  }[] // informational: extraction happens in invoke
  bodyLimit?: number // @BodyLimit (route, else controller), bytes; Infinity = no limit
  uploads?: {
    // one per @UploadedFile / @UploadedFiles parameter
    field?: string // absent: files of every field
    multiple?: boolean // @UploadedFiles
    required?: boolean // informational: presence is checked by invoke
    maxSize?: number // bytes, default: plugin uploads.maxFileSize
    maxFiles?: number // @UploadedFiles, default: plugin uploads.maxFiles
    mimeTypes?: string[] // 'image/png', 'image/*'
  }[]
  rawResponse?: boolean // @Res()
  sse?: { heartbeat?: number; retry?: number; maxDuration?: number } // @Sse (GET); heartbeat 0: none
  paramResolvers?: Token[] // class resolvers of custom parameters, in order of first use (RFC 0010)
  invoke: (controller: any, ctx: HttpContext, x?: readonly object[]) => unknown
}
```

**Custom parameters** (RFC 0010, §8.6). A parameter decorated with a custom parameter decorator
is `{ index, source: 'custom', name: '<decorator>' }` (plus `optional`). Its argument is computed in
`invoke`, in parameter order with the others: `(D.resolvers.http as ParamFunctionOf<typeof D,
'http'>)(ctx, data)` for a function resolver, `x[i].resolve(ctx, data)` for a class resolver (`x[i]`
the instance of `paramResolvers[i]`; the data argument is left out when the class's `resolve`
declares fewer parameters), cast with `as never` when the compiler could not check the value type.
Like a validation, it may return a thenable: it gets the `const aN` / `if (isThenable(aN)) return
(async () => ...)()` treatment of validated arguments, so a route stays synchronous while every
resolver returns a value. `ctx` is named `_ctx` when no argument reads it (only class resolvers
whose `resolve()` takes no parameter: generated code type-checks with `noUnusedParameters`).
`invoke` takes `x` (typed as the tuple of the resolver classes) only when
`paramResolvers` is present; the plugin then calls it with the instances, resolved once at boot when
they are all singletons (one frozen array), otherwise in the request scope on every call. Routes
without custom parameters are generated and served exactly as before. Pipeline order: guards → body
parsing (only for `@Body()` and uploads: a resolver needing the body awaits `ctx.parseBody()`) →
interceptors → `invoke`; a resolver error is handled like a handler error (exception mappers,
`HttpException`s). `@znight/openapi` does not document custom parameters (§9.5).

`invoke` extracts, coerces and validates every argument with the helpers exported by `@znight/http`
(`coerce.string|number|integer|boolean|bigint|date|enum|array|optional`, failures → 400; numbers are
matched in linear time; `date` accepts an ISO 8601 date (UTC midnight), an ISO 8601 date-time
**with** an offset (`Z`, `+02:00`, `+0200`) or an integer millisecond timestamp, checks the calendar
(`2024-02-30` → 400) and rejects a date-time without offset, which would depend on the server time
zone; `validate(schema, value, location)` with any Standard Schema, which returns the output, or a
promise of it when the schema validates asynchronously). `@Validate(S)` without `@Body()` generates
an `async` arrow, `await validate(S, await ctx.parseBody(), 'body')`, whose other validations are
`await`ed too. Upload parameters read `ctx.files` through the `uploads` helper,
imported by the generated module only when a route uses it: `@UploadedFile('avatar') avatar: File` →
`uploads.file(ctx, 'avatar')` (400 `Missing file "avatar"` when absent; `optionalFile` for an
optional parameter, `files` / `optionalFiles` for `@UploadedFiles`; `undefined` field = every
field). `@Body()` on an upload route receives the text fields. Cookie parameters read
`ctx.cookies['name']` (`@Cookie`) or `ctx.signedCookie('name')` (`@SignedCookie`) with the label
`cookie "name"` (`coerce.X`, `coerce.optional` or `validate(S, ..., 'cookie "name"')`), the
whole record `ctx.cookies` (`validate(S, ctx.cookies, 'cookies')` with a schema). Unused `ctx` is
omitted.

An `invoke` without validation is an expression arrow (`(c, ctx) => c.m(coerce.number(...))`). An
`invoke` validating arguments MUST stay synchronous while every `validate()` returns a value, and
MUST otherwise behave exactly like an `async` arrow `await`ing every `validate()` in parameter order:
the arguments up to the last validated one are evaluated in order into `const a<index>` (`@Ctx()` is
passed as `ctx`), each validated one is followed by `if (isThenable(a<i>)) return (async () =>
c.m(...))()`, which `await`s it, then evaluates the remaining arguments (`await`ing their
validations) and calls the handler; the arguments after the last validated one are inlined in the
calls. A thenable output is therefore awaited, a failure stops the evaluation of the later
arguments, and the first failing argument is the one reported. The plugin `await`s the result of
`invoke` only when it is a thenable.

```ts
['invoke']: (c: UserController, ctx: HttpContext) => {
  const a0 = coerce.number(ctx.params['id'], 'param "id"')
  const a1 = validate(UpdateUser, ctx.body, 'body')
  if (isThenable(a1)) return (async () => c.update(a0, await a1, ctx))()
  return c.update(a0, a1, ctx)
},
```

Pipeline (normative), per request — matched or not:
`container.runInScope({ HttpContext, RequestId }) → hooks.run('http:request', event, () =>
[CORS preflight: answered here] → global guards → controller guards → route guards → body parsing (routes with a @Body() or upload
parameter; multipart bodies are parsed as they stream in, upload rules enforced on the fly) →
global/controller/route interceptors (outermost first) → invoke (extract → coerce → validate →
handler) → serialise (files, event streams opened))`. `@Validate(S)` alone parses the body in
`invoke`. Exceptions are mapped to a response inside `hooks.run` and `event.status` /
`event.error` are set before it resolves. The response is completed last: `event.responseHeaders`
(each only when absent), the cookies appended to `set-cookie` (below), then the request id, the
CORS headers and the security headers, each only when absent (below); `@Res()` raw replies get
none of them. The
request scope (request-scoped instances) and the in-flight count last until a streamed response
body (a file or `Blob` included) has been fully read or cancelled by the adapter; stream sources are
read in the async context of the handler (request-scoped providers and tracing keep working).
**Impl.** fast lane: a route other than `@All`, `@Sse` or `@Res()` (and not a trailing-slash
redirect) gets a specialised handler (`Pipeline.handler`), unless one of its `@Header`s cannot be
part of a template (an invalid one, `content-type`, `content-length`, `transfer-encoding`,
`connection`, `set-cookie`, `access-control-*` or the request id header) or, with CORS on, it is an
`@Options` route. A request of the route's method takes it when the server is not draining and, for
a request with an `origin` header, when `cors.origin` is not a function: the request scope is opened
with `openScope`, the guards then the handler run in it synchronously and a plain object or array
result is serialised as JSON (`undefined`: no body) with the headers built in their final order from
a template computed at boot (one per route with `@Header`s, and one more for the allowed origins of a
CORS policy), with no promise until something is asynchronous (a guard returning a thenable, a body
to read, interceptors, a thenable result, all awaited in the lane). Without `http:request` wrappers, an
`HttpResponse` whose body is a plain object or array, with no cookie and no header other than a
lower-case `content-type` (which replaces the JSON one in place), is served there too, with the
status `serializeResult` gives it (`@HttpCode`, then its own status, then the route's default),
except on an explicit `@Head` route. With a bodyless status (`@HttpCode(204)`, `304`) or on an
explicit `@Head` route, only an `undefined` result is answered there. Anything else (a malformed or
unmatched path before the request starts; a refused request, a thrown error or rejection, any other
result, headers or cookies set on the context) continues in the general pipeline in the same scope; replies are
identical byte for byte, header order included. The lane keeps the `http:request`
hooks: with listeners, the event is created when the request starts and emitted once the reply is
ready, the lane staying synchronous; with wrappers (checked when the request starts), the handler
runs inside `hooks.run('http:request')` in the request scope, the event is the one of the general
pipeline (fields, `status` and `error` set before `next()` resolves), and a JSON or empty reply gets
the headers of the template unless the wrappers added `event.responseHeaders` or a cookie, in which
case it is completed and checked like any reply of the general pipeline. A wrapper that fails or does
not call `next()` gets the same reply as in the general pipeline.

- Path grammar: static segments, `:name` params, trailing `*` wildcard (`ctx.params['*']`); anything
  else ZNIGHT007 (at build time, and at boot for hand-written metadata). Routing happens on the
  **raw** (percent-encoded) request target: dot segments are not resolved (`/files/a/../b` gives
  `ctx.params['*'] = 'a/../b'`); when the native router of an adapter misses a request because it
  routes a normalised path, the plugin routes the raw path itself through its route table.
  Parameters are extracted and percent-decoded by Znight from the raw path on every adapter
  (malformed encoding → 400); the most specific route wins (static > param > wildcard).
  The path Znight routes MUST be the one the native router selected its middleware with, otherwise a
  request could reach a route of `/admin/*` without the middleware of `/admin/*`. Hence a request
  target holding a fragment (`#`, invalid in RFC 9112 but let through by the HTTP parsers; native
  routers end the path there) is answered 400 on every adapter, never routed, and the Hono adapter
  routes the WHATWG-normalised URL (`/files/%2e%2e/x` is routed as `/x`) as soon as its `app` has
  middleware or routes of its own.
  **Impl.** deviation: the Bun adapter, and the Hono adapter on Bun, only receive the normalised URL
  from `Bun.serve()` and always route it. Trailing-slash policy `strict` (default) /
  `ignore` / `redirect` (308) applied on every adapter; the redirect `location` always stays on the
  same origin (a backslash, a control character or a space of the raw path is percent-encoded and
  leading slashes are collapsed: `/\evil.com/` → `/%5Cevil.com`).
- `HEAD` is served for every `GET` route unless a `@Head` route exists (the Fastify adapter disables
  `exposeHeadRoutes`). `@All` registers the route for GET, HEAD, POST, PUT, PATCH, DELETE and
  OPTIONS, only for methods without an explicit route on the same path. Unknown path → 404; known
  path, other method → 405 with `allow`; unmatched `OPTIONS` → 204 with `allow`. Both `allow`
  headers list the same methods, `OPTIONS` included (answered automatically, RFC 9110). 404/405 go
  through the hooks and the exception mappers.
- Query parsing is done by Znight from the URL (`Record<string, string | string[]>`); coercion to
  `T[]` accepts a single value. Bodies are parsed by Znight: JSON, text, urlencoded and multipart →
  a prototype-less record of the text fields (repeated names → arrays; the files of a multipart body
  go to `ctx.files`, by field, in body order), otherwise bytes; up to the body limit of the route
  (413), `content-encoding` other than identity → 415. Routes without `@Body()` nor upload parameters
  read it lazily (`ctx.parseBody()`, `ctx.rawBody()`, or `ctx.bodyStream()`: a Web stream enforcing
  the limit, exclusive with the other two). Whether a request has a body is decided by its
  `content-length` / `transfer-encoding` headers first (`content-length: 0`, or no framing header on
  an HTTP/1.1 connection: no body), the adapter's `hasBody()` only for in-memory requests without
  them. Once the request is over, a body stream (or multipart stream) it did not read to the end is
  cancelled (`releaseBody`): the rest of the body is discarded and the keep-alive connection serves
  the next request.
- Body limit of a route: `@BodyLimit` (route > controller) when present; otherwise the plugin
  `bodyLimit` for ordinary routes and, for upload routes, `bodyLimit` + Σ `maxSize × maxFiles` of
  their upload parameters.
- Uploads (`multipart/form-data`, RFC 7578): Znight's own streaming parser, shared by every adapter
  (not `Request.formData()`). On upload routes, files are accepted only in the declared fields
  (400 otherwise), each `maxSize` / `maxFiles` (413), `mimeTypes` (415, compared with the declared
  type; a type that is not a single `type/subtype`, such as `image/png, text/html`, matches no
  pattern and is kept as an empty `File.type`) is enforced while reading; a second file for `@UploadedFile` → 400; non-multipart non-empty
  bodies → 415. A 400 about a named file field (unexpected field, missing file, text value in a file
  field, second single file) carries `details: [{ path: <field>, message }]`, the issue shape of
  `ValidationException`; the 413 of a file carries `{ field, maxSize }` or `{ field, maxFiles }`, the
  415 of a file `{ field, type, accepted }`. Other routes accept files of any field within the plugin
  `uploads` limits. Plugin-wide limits `uploads: { maxFileSize (10 MiB), maxFiles (10), maxParts
  (1000), maxFieldSize (1 MiB) }`; part headers ≤ 16 KiB. Errors raised while the body is still
  being read carry `connection: close`. Files are standard `File` objects held in memory.
- Files out: `HttpResponse.file(path | file: URL | Blob | LazyFile, { filename, contentType, disposition, root,
  dotfiles })` (file-backed `Blob`s via `fs.openAsBlob()`; `root` confines the path, links
  included, dotfiles denied by default → 404; `Content-Length`/`Content-Type`/`Last-Modified`/strong
  `ETag`; conditional requests 304/412; a single `bytes` range 206/416, other ranges → 200; RFC 6266
  `Content-Disposition`). `HttpResponse.file()` also accepts a lazy file `{ size, etag?,
  lastModified?, type?, name?, load() }`: the preconditions and the range MUST be evaluated from
  that metadata, and `load()` MUST be called at most once, only when a body is sent (a 200 or a 206
  to a request other than `HEAD`; a range is honoured for `GET` only), never for a 304, a 412, a 416,
  a `HEAD` request or an empty file. `load()` returns the
  whole content (bytes, `Blob` or stream source); the pipeline cuts the range out of it, a content
  of another size than `size` fails (500 for bytes and blobs, an interrupted body for streams), a
  `load()` error goes through the exception mappers like a handler error, and a stream is read
  under backpressure and cancelled with the response. A given `etag` is used as is (a weak tag
  never satisfies `If-Match` nor `If-Range`); without one it is derived from `size` and
  `lastModified`. And `HttpResponse.stream(source, { contentType, filename, disposition })`
  (Web stream, Node.js `Readable` or async iterable; pull-based, cancelled when the client
  disconnects; chunked). A file (or any `Blob`) body is sent as a tracked stream like any other
  stream body: the request scope and the in-flight count last until it has been sent or the client
  went away, so a request-scoped provider may own the file. When the client went away, they last
  until the cancelled source stopped, at most 5 s: past that bound a warning is logged (a source
  blocked in an `await` that ignores `ctx.signal`) and the scope closes anyway. Details:
  [packages/http/README.md#files](../../packages/http/README.md#files).
- Status precedence: `@HttpCode` > `HttpResponse.status` > default (201 for POST, 200 otherwise);
  `undefined` return → empty body (204 unless POST or `@HttpCode`). Objects → JSON, strings → text,
  `Uint8Array`/`ArrayBuffer`/views → octet-stream, `ReadableStream`/Node.js `Readable` → streamed
  octet-stream (string, `ArrayBuffer` and view chunks converted to bytes), `Blob`/`File` → its type
  and size, Web `Response` → sent as is.
- Errors: `HttpException(status, message?, details?, { headers, cause })` and subclasses render
  `{ statusCode, error, message, details? }`; schema failures → 400 (`ValidationException`) with
  `details: [{ path, message }]` (the first 100 issues; past that the message is
  `Invalid <location> (<n> issues, the first 100 listed)`, and `issues` keeps them all), the shape also used by the upload 400s about a field; other errors → `{ statusCode: 500, error: 'Internal Server Error' }`
  (message only with `exposeErrors: true`), sent to hooks and the logger. An exception mapper
  returning an `HttpResponse` without status keeps the error's status. The headers set on the
  context (`ctx.setHeader()`) are sent with an error reply and a mapper's reply, except those
  describing the body the handler meant to send (`content-type`, `content-length`,
  `content-encoding`, `content-range`, `content-disposition`, `transfer-encoding`, `etag`,
  `last-modified`).
- Response headers are validated by the plugin (after the handler, and after the headers added by
  hook wrappers), never by the adapter: a name or value that cannot be sent (CR/LF, a character
  above `\xff`) gives the same generic 500 on every adapter, the body is cancelled and the error
  logged; adapters receive only sendable headers.
- Handlers receive the schema **output** (defaults, transforms, stripped keys).
- Request ids: the `requestIdHeader` (default `x-request-id`) is reused when the client sends a
  valid one (≤ 128 characters of `[A-Za-z0-9_\-.:@/+=]`) and echoed on every response; `false` always
  generates (`generateRequestId`, default `crypto.randomUUID()`) and never echoes.
- **Route decisions** (RFC 0001). The effective metadata of a route is the controller's entries whose
  group the route does not decide, then the route's entries (`groupOf(key)` = the group listing the
  key in `groups`, else the key itself; without groups this is the former key-by-key merge). It is
  computed once at boot and frozen; `ctx.route.meta`, `decorator.get(ctx)` and `HttpPlugin.routes`
  read it. `httpMetadata()` validates `groups` (an object of `{ keys, required }`: non-empty unique
  string keys, a boolean, a key in at most one group; a group name follows the group grammar of §5
  unless the group is named after its single key) and hand-written metadata with two keys of one
  group on the same target: ZNIGHT007. Plugin route `meta` entries follow the same naming rule.
- **Boot check of decisions** (normative). In `onBootstrap`, once the routes are registered, every
  controller route (HEAD and trailing-slash variants ignored) and every plugin route is checked:
  - its **chain classes** are the classes of its guards: a global guard given as a class, or the
    `constructor` of a global guard instance; controller and route guards through
    `metadata.providers[token].class` (the compiled class: a guard replaced through `overrides` keeps
    its declaration); a guard without class (built by a factory) enforces nothing. The static
    `enforces` of each chain class MUST be an array of `{ key: string, group: string, required:
    boolean }` (ZNIGHT005 naming the guard), consistent with `groups` (ZNIGHT005);
  - the **guard classes of the application** are the classes of `metadata.providers` with a
    `canActivate()` method on their prototype, in a chain or not: the shape of their `enforces` is
    validated the same way (ZNIGHT005), and their groups only become known (a guard registered
    nowhere neither declares its groups nor makes them required), so that a decision whose guard was
    forgotten in every chain (a second entrypoint, a worker, a test) is reported instead of being
    silently unenforced;
  - `enforced(route)` = the groups listed by its chain classes; `known` = the groups enforced by any
    chain or by any guard class of the application; `required` = the required groups of `groups`,
    plus the required groups declared by the `enforces` of chain classes and by plugin route `meta`
    entries (a group can be known at boot only, e.g. an auth package shared between services);
    `decided(route)` = the groups of its effective metadata;
  - problems: `required − decided(route)` (no decision) and `(decided(route) ∩ (required ∪ known)) −
    enforced(route)` (a decision no guard of its chain enforces, a non-required group such as
    `@RateLimit()` included). With `enforcement: 'error'` (default) every problem goes into **one**
    ZNIGHT023 `ZnightError` listing the routes by group, with hints (the plugin of a plugin route,
    the guard classes of the application enforcing the group, `enforcement: 'warn'` for tests);
    with `'warn'`, one `logger.warn` per group.
- **CORS** (option `cors`, off by default; policy in `cors.ts`, identical on every adapter). Options
  `{ origin, credentials?, methods?, allowHeaders?, exposeHeaders?, maxAge? }` are validated at boot
  (ZNIGHT005): `origin` is required (`'*'`, an origin, a `RegExp`, a list of them, or a possibly
  async function); a string other than `'*'` MUST equal `new URL(value).origin` with `http:` or
  `https:` (no path, trailing slash or default port); `'null'` is refused; a `RegExp` is anchored
  with `^` and `$` around every alternative and has no `g` / `y` flag; a policy is a **wildcard**
  policy when `'*'` is the origin or one of the origins of a list (`['*']` behaves like `'*'`);
  `credentials: true` is refused with a wildcard policy, with `allowHeaders: '*'` and with `'*'` in
  the `methods`, `allowHeaders` and `exposeHeaders` lists (on credentialed requests browsers read
  it as a method or header named `*`); methods and header names are HTTP tokens; `maxAge` is an
  integer in 0..86400 (default 600); `exposeHeaders` defaults to the request id header.
  - The origin decision is made once per request carrying `origin`, before the hook runs: exact
    match, anchored `RegExp` test, or the awaited function (a throw or rejection denies, logged at
    `error`).
  - A **preflight** (`OPTIONS` with `origin` and `access-control-request-method`) is answered inside
    `hooks.run('http:request')` and never runs guards, interceptors or handlers, even when an
    `@Options` or `@All` route matches: a path without route → 404 and a denied origin → 403 `CORS
    origin not allowed` (both without CORS headers); otherwise 204 with
    `access-control-allow-origin` (`*` for the wildcard, else the request origin),
    `access-control-allow-credentials` (with `credentials`), `access-control-allow-methods`
    (`methods`, else the methods of `allow`), `access-control-allow-headers` (`allowHeaders`, else
    the requested list when it is a valid token list; `*`, alone or listed, gets `, authorization`
    appended when the browser asks for `authorization`, which `*` never covers),
    `access-control-max-age`, `allow` and
    `vary: origin, access-control-request-method, access-control-request-headers`. `event.route`
    is `undefined` for a preflight.
  - Every other reply to an allowed origin (2xx, guard 401/403, 404, 405, 413, 500, automatic
    `OPTIONS`, redirects) gets `access-control-allow-origin`, `access-control-allow-credentials` and
    `access-control-expose-headers` unless already set, and `vary: origin` is merged, token by
    token, into every reply. With a wildcard policy every reply that is not a preflight gets
    `access-control-allow-origin: *` (and `access-control-expose-headers`), with or without an
    `origin` request header, and no `vary: origin`: the reply does not depend on the request, so a
    cached reply serves CORS and non-CORS requests alike. A denied origin on a request that is not
    a preflight is served normally, without CORS headers. `@Res()` raw replies are not touched.
- **Security headers** (option `securityHeaders`, default `true`): `content-security-policy:
  default-src 'none'; frame-ancestors 'none'`, `x-frame-options: DENY`, `x-content-type-options:
  nosniff`, `referrer-policy: no-referrer`; opt-in `strict-transport-security` (`true`:
  `max-age=31536000; includeSubDomains`; `preload` needs `includeSubDomains` and a `maxAge` of at
  least a year), `cross-origin-resource-policy` and `cache-control`. An object merges over the
  defaults, `false` disables them. Values are validated at boot (ZNIGHT005; `referrerPolicy` against
  the standard tokens) and computed once into a frozen record, added last to every reply that does
  not set them (`@Res()` raw replies excepted), so they lose to the handler, an interceptor, an
  exception or a hook wrapper.
- **Compression** (option `compression`, default `false`; `true` or `{ threshold? }`, a `ByteSize`, default 1 024
  bytes; an invalid value or an unknown key: ZNIGHT005). Applied by the pipeline to the complete reply (cookies,
  framework headers and hook wrappers included), so that every adapter behaves the same, for every route, plugin
  routes, errors and unmatched requests included. A reply is **compressible** when its body is held in memory
  (`Uint8Array`, never a stream, a `Blob` or an event stream), is at least `threshold` bytes, has a textual
  `content-type` (`text/*`, `application/json`, `application/javascript`, `application/xml`, `+json`, `+xml`), neither
  `content-encoding` nor `content-range`, and no `no-transform` in `cache-control`. Every compressible reply gets
  `accept-encoding` merged into `vary`. It is sent with gzip when the `accept-encoding` of the request gives gzip (by
  name, `x-gzip`, or `*`) a weight above 0 and not below the one of `identity`: `content-encoding: gzip`, the
  `content-length` of the compressed bytes, a strong `etag` made weak, and no `AdapterReply.text`. A reply that gzip does
  not make shorter, or fails to compress, is sent as it is. `HEAD` replies keep the headers of the plain reply, and
  `@Res()` raw replies are not touched. Adapters MUST send a body that has a `content-encoding` as its bytes.
- **Trusted proxies** (option `trustProxy`, default `false`). `false`: `ctx.ip` is the adapter's
  `request.ip` (Fastify and Express apply their own proxy settings; an adapter set to trust every hop,
  `fastifyAdapter({ options: { trustProxy: true } })` or an Express application whose `trust proxy`
  trusts any address, reports it through `trustsEveryProxy()` and `HttpPlugin` refuses it at
  `onBootstrap`, ZNIGHT005, unless its own `trustProxy` option is set: `ctx.ip` then ignores the
  adapter's address) and `ctx.protocol` comes from `request.encrypted`. A number (an integer ≥ 1) or a list of IPv4 / IPv6 addresses, CIDR ranges and
  the aliases `loopback` (127.0.0.0/8, ::1/128), `private` (10.0.0.0/8, 172.16.0.0/12,
  192.168.0.0/16, fc00::/7) and `linklocal` (169.254.0.0/16, fe80::/10) walk the list
  `[remoteAddress ?? ip, ...x-forwarded-for from right to left]`: with a number, the client is the
  entry at that index (the leftmost when the list is shorter); with a list, the walk continues while
  addresses are trusted, and the first untrusted one is the client (the leftmost when all are
  trusted). IPv4-mapped IPv6 addresses are normalised; a malformed entry (`ip:port` included) stops
  the walk at the last valid address. When the socket peer is trusted, `ctx.protocol` is the
  leftmost `x-forwarded-proto` value when it is `http` or `https`; otherwise the protocol of the
  connection. `true`, a negative or fractional number and an invalid CIDR are ZNIGHT005. The
  `Forwarded` header is not read.
- **Plugin routes** (`PluginHttpRoutes`). A plugin implementing `httpRoutes({ prefix, container }):
  readonly PluginRoute[]` has it called once in `HttpPlugin.onBootstrap`, after `container.init()`
  and after the compiled routes, whatever the plugin order. A `PluginRoute` is `{ method, path,
  name, handler: (ctx) => unknown, meta?: RouteMetaEntry[], guards?: GuardRef[], bodyLimit?:
  ByteSize }`: `path` follows the controller grammar, relative to the prefix; `meta` entries
  (`decorator.meta(value)`, one per group) are the route metadata; `bodyLimit` (the grammar of the
  plugin option, parsed at boot) replaces the plugin `bodyLimit` for that route only, like
  `@BodyLimit` (the body plan of the route). The routes are registered through
  `adapter.registerRoute` in the same pipeline: hook, request scope, global guards, then the route's
  `guards`, the handler and the exception mappers; global interceptors do not wrap them; the body is
  read lazily; `GET` answers `HEAD`. An invalid route (a `bodyLimit` that `parseByteSize` rejects
  included) or a collision with another route is ZNIGHT007 naming the plugin. The
  plugin name is `ctx.route.controller` and the `source` of the route summary. A plugin MAY also
  implement `onHttpDrain(): void | Promise<void>`: `HttpPlugin.onStop` MUST call it once on every
  other plugin implementing it, in plugin order, after setting the pipeline draining and starting to
  close its event streams, and before awaiting the drain, whatever the plugin order. The plugin ends
  there the long-lived responses `HttpPlugin` does not track (streams another server produced); a
  returned promise joins the drain (bounded by `drainTimeoutMs`); a failure is logged, never thrown.
- **Upgrade routes** (`PluginHttpUpgrades`, RFC 0003 §8.2). A plugin
  implementing `httpUpgrades(context): PluginUpgrades` has it called once in `HttpPlugin.onBootstrap`,
  after `httpRoutes()`, whatever the plugin order; `context` adds `adapter` (its name) and `upgrades`
  (`'node'`, `'bun'` or `undefined`, the native upgrades of the adapter) to the plugin routes
  context. A `PluginUpgradeRoute` is `{ path, name, owner?, meta?, guards?, timeoutMs?, precheck?,
  accept }`, validated like plugin routes (ZNIGHT007 naming the plugin; required route groups,
  ZNIGHT023). Upgrade routes are kept in their own `GET` table, never registered on the adapter, and
  listed by `HttpPlugin.routes` with `upgrade: 'websocket'`. An adapter serves them through its
  optional `upgrades: AdapterUpgrades` capability (`kind` and `enable(options)`, called before
  `listen()`); the built-in adapters implement it (`node:http` `'upgrade'` events, `Bun.serve()`
  for `bunAdapter()`, and for `honoAdapter()` on Bun); an application with upgrade routes on an adapter without it fails at
  boot. A handshake runs the same pipeline as a request (hook, request scope, global guards, the
  route's guards) with the RFC 6455 checks first (`GET`, `sec-websocket-version: 13` else `426`
  with the supported version, a valid `sec-websocket-key` else `400`), then `precheck`, the guards
  and `accept(ctx, upgrade)`; `accept` MUST call `upgrade.hold(closed)` once the transport completed
  the handshake, which keeps the request scope and the in-flight count open until `closed` settles.
  When `timeoutMs` elapses first, the handshake is answered `408`, `ctx.signal` aborts with the kind
  `expired` (the guards still running can stop their work) and `upgrade.expired` becomes `true`:
  `accept` MUST NOT complete it (it checks the flag after every `await`, right before the
  transport, and refuses with a `4xx`).
  The pipeline listens to the client from the start of a handshake (`AdapterRequest.onAbort` of the
  upgrade request: the socket's `end` or `close` for `node:http`, and its `readable` at the end of
  the stream, since nothing reads the socket during the handshake and a client's FIN behind unread
  bytes emits no `end`; `request.signal` for `Bun.serve()`, the caller's `signal` in memory): when
  the client leaves first, `ctx.signal` aborts with the kind `client` and `upgrade.disconnected`
  becomes `true`, with the same rule as `expired` for `accept` (`HttpPlugin` refuses with `400`
  when the guards let it through). A handshake failing with that abort (the signal's reason, or an
  error whose `cause` it is: a guard passing `ctx.signal` to `fetch()`) is answered the same `400`,
  not as a server error: nothing is logged at `error` level. The listeners are removed by
  `upgrade.hold()` (the transport took the connection: closing it never aborts the handshake's
  `ctx.signal`; the socket is handed back unpaused) and when the handshake is answered (refusal,
  `408`).
  A refusal (an exception) is written as an HTTP response on the raw socket. A plain `GET` of an
  upgrade path answers `426`. `HttpPlugin.upgradeInMemory(request, { kind: 'memory', peer })` runs
  a handshake without socket (tests); aborting `request.signal` before it completes disconnects the
  client. Applications without upgrade routes run no upgrade code.
- **Cookies** (RFC 0006; `cookies.ts` is import-free). Request: the `cookie` header is split on `;`
  only, pairs trimmed, quoted values unquoted, `%` sequences decoded (malformed: kept raw); pairs
  without `=` or with an empty name are ignored; the first occurrence of a name wins; repeated
  `cookie` fields are joined with `; `. `ctx.cookies` is a frozen prototype-less record parsed on
  first access, in linear time (each character is scanned at most twice, even for a header made of
  `;` without `=`). Response: `ctx.setCookie(name, value, options?)` /
  `ctx.clearCookie(name, options?)` validate everything at call time (`TypeError` / `RangeError`) and
  feed the context jar, sent with **every** reply of the request (errors, guard rejections, redirects,
  automatic `OPTIONS`, and the fallback reply of an `http:request` hook wrapper that failed before
  `next()`, which goes through the same header and cookie checks, so an exception mapper's
  `HttpResponse` keeps its cookies); `HttpResponse.withCookie()` / `withoutCookie()` validate what
  does not depend on the plugin at call time and the rest when the reply is serialised (a violation:
  a plain 500 logged as `Invalid cookie "x": …`). Serialisation (RFC 6265bis): name an RFC 9110
  token, value canonically percent-encoded (`encode(decode(v)) === v`), `name=value` ≤ 4096 bytes
  after signing, `Domain` / `Path` ≤ 1024 bytes; `expires` in the years 1601 to 9999 (other years
  are a `TypeError` suggesting `maxAge`: browsers ignore them); `SameSite=None` and `Partitioned`
  require `Secure`; the prefixes `__Secure-`, `__Host-` (`Secure`, `Path=/`, no `Domain`),
  `__Http-` and `__Host-Http-` (also `HttpOnly`) are enforced, case-insensitively. Defaults
  `Path=/; Secure; HttpOnly; SameSite=Lax`, host-only, merged with `cookies.defaults`; `domain:
  null` on a cookie makes it host-only whatever the defaults, and a `__Host-` cookie never takes the
  default `domain` nor `path` (its own options are still checked: an explicit incompatible `domain`
  or `path` throws). A reply carries one jar keyed by (name, domain, path; a `null` domain is
  host-only): a later cookie of the same key replaces the earlier one in place, the `HttpResponse`
  jar wins over the context jar, and `set-cookie` holds the raw values first (`@Header`,
  `ctx.setHeader()` / `appendHeader()`, `HttpResponse` headers, a Web `Response`), then the jar, one
  field line per cookie on every adapter. Cookies set on the native response by middleware before
  the Znight route (Express `res.cookie()`, Fastify hooks `reply.header('set-cookie', …)`, Hono
  `setCookie(c, …)`) are kept before the reply's own on every adapter, event streams included. Once
  the headers are sent (a running event stream), `setCookie()` / `clearCookie()` throw. Signed
  cookies: `<encoded value>.<base64url(HMAC-SHA256(secret, "<name>=<encoded value>"))>`, verified
  in constant time against every secret of `cookies.secrets` (each ≥ 32 bytes, no duplicate; the
  first signs); an invalid signature makes the cookie absent. A compiled route reading
  `@SignedCookie` without secrets fails the boot (ZNIGHT006); `ctx.signedCookie()` and
  `{ signed: true }` without secrets throw. `plugin.signCookie(name, value)` returns the signed
  wire value.
- **Server-Sent Events** (RFC 0006; `sse.ts`). An `@Sse` route's awaited result that is an
  `AsyncIterable`, a non-string `Iterable` or a `ReadableStream` (of `SseEvent` objects, or
  `Uint8Array` chunks written as is) is served as an event stream; an `HttpResponse` or a Web
  `Response` is sent as usual; anything else is a logged 500. `HttpResponse.sse(source, options?)`
  serves one from any route and method (200 by default, `@HttpCode` / `withStatus()` honoured
  outside `@Sse`; its options win over the route's). Effective options: the `HttpResponse.sse()`
  options, then the route's `sse`, then the plugin `sse` (`heartbeat` 8 000, no `retry`).
  Headers: `cache-control: no-cache, no-transform` and `x-accel-buffering: no` first (overridable),
  `content-type: text/event-stream; charset=utf-8` last; never `content-length`. Each event is one
  chunk (WHATWG framing: comment lines, `id`, `event`, `retry`, one `data:` line per line of the
  data, CR / LF / CRLF split; non-string data through `JSON.stringify`; `event` without `data` gets
  an empty `data:`; an invalid item is a `TypeError` that stops the source, and so is an `SseEvent`
  that follows raw bytes not ending at an event boundary, which it would merge into). Lifecycle
  (normative): the first chunk (`retry: N`, else the comment `:`) is written without reading the
  source; the source is pulled once per chunk the client reads (no read-ahead); a heartbeat comment
  is sent after `heartbeat` ms without an event, never inside raw bytes that do not end at an event
  boundary (the boundary is tracked across chunks, a CRLF split between two chunks included); a
  source error ends the response cleanly and is logged; a client disconnect aborts `ctx.signal`
  (`client`) and stops the source (`return()` / `cancel()`), the scope closing once it stopped or
  after 5 s with a warning; `maxDuration` and shutdown close gracefully: `ctx.signal` aborts
  (`expired` / `shutdown`), the source is still read for `sse.shutdownGraceMs` (1 000), then
  `retry: R` with R drawn in `[r, 2r]` (r = the `retry` option, else 3 000) ends the stream, written
  only at an event boundary (after an unterminated raw event the stream ends without it); `HEAD`
  sends the headers and never reads the source. Every timer is capped at 2^31 − 1 ms (the options
  are validated against it; the session caps its delays as a backstop). `http:request` resolves when
  the stream opens; the request scope and the in-flight count last until it ends. Guards run once,
  before the stream; exception mappers only apply before it starts. `plugin.streams` counts the open
  streams. `EventChannel` (bounded `capacity`, `overflow` `drop-oldest` / `drop-newest` / `close`,
  `signal`) bridges push sources; `encodeSseEvent()` and `parseSseStream()` (WHATWG parsing) are
  exported.
- **`ctx.signal`** exists on every route (created on first access): it aborts when the client
  disconnects before the response was written (`AdapterRequest.onAbort`), when the response body is
  cancelled, or when the server closes an event stream; never after a normal completion. On a
  WebSocket handshake it aborts when the client leaves before the transport took the connection,
  never because the accepted connection closes. Its reason
  is a `RequestAbortedError` (`name: 'AbortError'`, `kind: 'client' | 'shutdown' | 'expired'`;
  `expired` covers an event stream's `maxDuration` and a handshake timeout, told apart by `message`).
  Ordinary in-flight requests are not aborted on shutdown: they drain.
- `HttpPlugin.configure({ adapter, port, host, prefix, guards, interceptors, exceptionMappers,
  trailingSlash, exposeErrors, bodyLimit, uploads, requestIdHeader, generateRequestId,
  drainTimeoutMs, cors, securityHeaders, compression, trustProxy, enforcement, cookies, sse })` (defaults: built-in
  `nodeAdapter()`, `3000`, `0.0.0.0`, `strict`, `false`, 1 MiB, the upload limits above,
  `x-request-id`, 4 000 ms, no CORS, `true`, `false`, `false`, `'error'`, no secrets and the secure cookie
  defaults, `{ heartbeat: 8000, shutdownGraceMs: 1000 }`); `cookies` is `{ secrets?, defaults? }`,
  `sse` is `{ heartbeat?, retry?, shutdownGraceMs? }` (`heartbeat` from 1 000 to 2^31 − 1 ms or
  `false`, `shutdownGraceMs` from 0 to 2^31 − 1 ms and < `drainTimeoutMs`; invalid values and
  unknown keys: ZNIGHT005); class refs are resolved with `container.tokenOf`.
  The options are resolved once per application. The instance exposes
  `inject`, `injectStream`, `injectSse`, `streams`, `signCookie`, `address`, `adapter`, `inflight`,
  `prefix` (the resolved prefix, `''` or `/api`:
  readable at any time with object options, from the `onBootstrap` of any plugin with a function of
  the container), `routes` (frozen `HttpRouteSummary[]`: `{ method, path, controller, handler,
  source, meta, guards }`, `path` with the prefix, `source` `'controller'` or the name of the plugin,
  `meta` the effective metadata, `guards` the display names of the chain in order: global,
  controller, route; HEAD and trailing-slash variants included) and `initRoots()` (the classes of
  its `guards`, `interceptors` and `exceptionMappers` options, `[]` when the options are a function
  of the container: §8.2, §10).
  A plugin instance serves one application at a time (it can serve another one once the previous
  application stopped; registering it in a second running application is ZNIGHT004 "Call
  HttpPlugin.configure() once per application"); an adapter instance serves a single application
  (bootstrapping it again is ZNIGHT021: create adapters per application, e.g.
  `HttpPlugin.configure(() => ({ adapter: fastifyAdapter() }))`).
- Lifecycle: `register` declares the request-scoped externals; `onBootstrap` resolves options,
  registers the compiled routes, then the plugin routes, and runs the decision check (ZNIGHT007 /
  ZNIGHT001 / ZNIGHT006 / ZNIGHT023 at boot); `onStart` listens; `onStop` drains: marks the pipeline
  draining, closes the open event streams gracefully (`shutdown`: their sources get
  `sse.shutdownGraceMs`, then a jittered `retry`; an event stream requested while draining is served
  with its signal already aborted), stops accepting connections, closes idle ones, answers with
  `connection: close`, waits for in-flight requests (streamed and file responses included) up to
  `drainTimeoutMs` (keep `sse.shutdownGraceMs` < `drainTimeoutMs` <
  `hookTimeoutMs`; `Infinity`: no limit of its own, no timer; a finite value is capped at the timer
  range, 2^31 − 1 ms), then force-closes; `onDispose` closes the adapter.

```ts
interface HttpAdapter {
  name: string // ctx.adapter
  registerRoute(route: { method; path: RoutePath; handler: AdapterHandler }): void // ALL expanded, HEAD added
  setFallbackHandler(handler: FallbackHandler): void // unmatched requests and framework errors
  listen(port: number, host: string): Promise<HttpServerAddress> // port 0 = free port
  close(options?: { force?: boolean }): Promise<void> // graceful drain, or destroy connections
  inject(request: InjectRequest): Promise<InjectResponse> // in-memory, same pipeline; rejects an event stream
  injectStream?(request: InjectStreamRequest): Promise<InjectStreamResponse> // resolves at the headers (the built-in adapters)
  upgrades?: AdapterUpgrades // WebSocket upgrades: { kind: 'node' | 'bun', enable(options) } called before listen() (RFC 0003 §8.2)
  trustsEveryProxy?(): string | undefined // the framework setting trusting every proxy hop, when one is set
  nativeResponse?: boolean // false: no response object to write, a route injecting @Res() fails at boot (ZNIGHT005)
}
```

```ts
interface AdapterRequest {
  method
  url
  headers
  ip // the client address the adapter knows (socket, or its framework's proxy settings)
  remoteAddress? // the socket peer, never from headers: the start of the trustProxy walk
  encrypted? // TLS connection: ctx.protocol without a trusted proxy
  raw
  rawResponse
  readBody(limit: number): Promise<Uint8Array> // once; 413 past the limit (content-length first)
  streamBody?(limit: number): ReadableStream<Uint8Array> // pull-based, 413 past the limit, 400 on abort
  hasBody?(): boolean // asked only without content-length / transfer-encoding; false over HTTP/1.1
  rawStatus?(): number | undefined // status written through @Res()
  // client gone before the response was written, never after a complete one; a returned function removes it
  onAbort?(listener: () => void): unknown
  // keeps the runtime alive until the request is over (response body sent, scope disposed of)
  waitUntil?(promise: Promise<void>): void
}
type ReplyBody = Uint8Array | ReadableStream<Uint8Array> | Blob | null // the plugin sends no Blob
interface AdapterReply {
  status
  headers // lower-case names, validated: every name and value can be sent
  body: ReplyBody // bytes, a stream (files too) or null
  text?: string // the text `body` encodes (JSON, text): adapters writing strings MAY send it instead
  blob?: Blob // the file `body` streams, for adapters able to send it natively
  raw?: boolean
  eventStream?: boolean // a streamed text/event-stream body: headers at once, no idle timeout, no buffering, no compression
}
interface InjectRequest {
  method
  url
  headers?
  body?
  query?
  cookies? // name → value, sent in a cookie header after headers.cookie
  signedCookies? // signed by HttpPlugin (first secret) and merged into cookies; never seen by adapters
} // body: string | bytes | FormData | Blob | JSON value
interface InjectResponse {
  status
  headers: Record<string, string | string[]> // repeats joined with ", "; set-cookie: an array
  body: string
  bytes: Uint8Array
  json<T>(): T
  cookies: Record<string, SetCookieInfo> // set-cookie parsed by name (the last one wins)
}
interface InjectStreamRequest extends InjectRequest {
  signal?: AbortSignal // aborting it disconnects the client
}
interface InjectStreamResponse {
  status
  headers
  cookies
  body: ReadableStream<Uint8Array> // cancelling it disconnects the client
}
```

Adapters only route and translate I/O; everything else is done by the plugin so every adapter
behaves the same. A reply is an event stream (`eventStream`) when its body is a stream with a
`text/event-stream` content type, whatever produced it (`@Sse`, `HttpResponse.sse()`, a proxied
`fetch()` response, `HttpResponse.stream()`): the adapter sends its headers without waiting for the
first chunk (a quiet stream may send nothing for a while). A body serialised from a string (JSON,
text) comes with that string in `text`: `body` holds its UTF-8 encoding, and an adapter that writes
strings MAY send `text` instead, which writes the same bytes (Node.js then writes the headers and
the body at once, where bytes take a second write). An adapter without `streamBody` gets
multipart uploads buffered before parsing. A
stream body MUST be read to its end or cancelled (client gone, HEAD...), since the request scope and
the in-flight count stay open until then. The scope closes without delaying the reply: on a platform
that stops a request once it is answered, an adapter implements `waitUntil`, which the plugin calls
at most once per request, with a promise that never rejects and settles once the request is over. It
is not called when the request is already over with its reply (nothing to dispose of, on the fast
lane). Files (and every `Blob` result) are streams too, reading
the `Blob` given in `reply.blob` with its `content-length`: an adapter MAY send that `Blob` natively
instead (`new Response(blob)` on `Bun.serve()`: `sendfile`, exact length) and then MUST cancel `body`
once the server holds the blob (its file opened), which releases the request scope (that may delete
the file). An adapter MUST NOT rethrow a failure to write a reply into its framework's error handler
(the request would be served twice): it releases the body and answers a plain 500. When its native
router misses a request (normalised path...), it calls the fallback handler, which routes the raw
path (`AdapterRequest.url`), so `url` MUST NOT differ from the path the native middleware matched
when there is any. **Impl.** adapter specifics: the Fastify instance created by the adapter has the
`requestTimeout` of `http.createServer()` (5 minutes; Fastify's default is none) unless `options` sets
one; Fastify serves a Znight route from the `onRequest` hook of the
Znight context when nothing else would run before the handler (no `preParsing`, `preValidation` or
`preHandler` hook, schema, later `onRequest` hook, `onRoute` wrapper of the handler, nor
subscriber of the `fastify.request.handler` tracing channel), so Fastify never parses its content
type, and then writes a text reply on the raw response as `reply.send()` would (same headers in the
same order) when no `onSend` or `onResponse` hook runs and no hook set reply headers or trailers (it
reads Fastify's internal route context and reply state, and takes the lifecycle when they are not
found); otherwise the request goes through Fastify's lifecycle, where a `content-type` Fastify
cannot parse is hidden from its parsers on Znight routes (restored for the plugin), so they answer
like the other adapters instead of Fastify's 415; Express answers 500 with an explicit log entry
when a body parser already consumed the body; `fastifyAdapter({ instance })` registers the Znight
routes in an encapsulated context without a prefix, which shares the root instance's not-found
handler in Fastify 5: with `notFound: 'instance'` (the default when the instance already has a
not-found handler once that context loads) the instance's handler answers unknown URLs, and a
root `onRequest` hook passes to the fallback handler the requests Fastify routed to the not-found
handler on the path of a Znight route (`405`, automatic `OPTIONS`, CORS preflights), without
adding routes;
`honoAdapter({ app?, serveOptions? })` passes
`serveOptions` to `Bun.serve()` with
`maxRequestBodySize` unlimited by default (the plugin enforces the body limits) and applies Bun's
`idleTimeout` to the client only: it MUST NOT cut a request because its handler is slow. It is lifted
from the reception of a request to its reply (or the end of a streamed one), except while the
adapter waits for bytes of the body, then restored for the next requests of the connection; a body the
adapter does not read keeps Bun's longest timeout (255 s). On `Bun.serve()` a file is handed to Bun, which
opens it at once, and the scope closes then. On `@hono/node-server`, a reply whose client already
left (an async step before the handler returned) has its body discarded, and a stream body nobody
locked is cancelled when the response closes unfinished: the server would neither read nor cancel
it, and the event source, the request scope and the in-flight count would stay open. There, an
HTTP/1.1 request is read from the Node.js request (its body, and its headers when none is repeated,
the case where they equal its Fetch `Headers`), and without other routes or middleware in the Hono
application a reply whose headers are single strings is handed over as a record, written as is. On
`Bun.serve()`, a body whose `content-length` is declared (no `transfer-encoding`) is read at once
(`request.bytes()`: Bun's parser reads exactly that length, checked against the limit first), other
bodies as a stream; without other routes or middleware in the Hono application the `Response` of a
Znight route is the one Bun sends (a streamed one is prepared at once: native blob, idle timeout),
otherwise the fetch handler finds its body in the final `Response`. The GET and HEAD routes of a path
are one Hono route (Hono routes HEAD requests as GET), so a request matches a single handler.
Its Fetch handler, `adapter.fetch(request, env?, executionContext?, connection?)`, gives `env` and
`executionContext` to Hono, implements `waitUntil` with the latter and takes the client address from
`connection.remoteAddress`, never from a header; `listen()` is refused on Cloudflare Workers, where
that handler is exported instead (RFC 0016).
`bunAdapter({ serveOptions? })` gives `Bun.serve()` its own fetch handler (the segment trie of the node
adapter, no framework), with the same options, body reading, files and idle timeout as the Hono
adapter there; its `listen()` rejects on another runtime. On `Bun.serve()`, a streamed reply whose
client already left has its body discarded (Bun 1.3 would neither read nor cancel it).
Fastify gets `text` only for a content type it sends unchanged (it adds a charset to a JSON type
without one).

`inject` is in-memory (fastify `inject`, hono `request`, node and express via `light-my-request`, an
optional peer): strings and bytes are sent as is (`text/plain` / `application/octet-stream` without
`content-type`), a `FormData` as `multipart/form-data` (boundary from the Fetch API encoding), a
`Blob` / `File` with its type, other values as JSON; the response has the UTF-8 `body` and the raw
`bytes` (downloads); `headers` holds lower-case names, repeated headers joined with `, ` except
`set-cookie`, always an array (one entry per cookie: cookie values may contain `, `), parsed into
`cookies` (`parseSetCookie`). An event stream (`text/event-stream`) makes `inject` reject with a hint
instead of waiting for its end. `HttpPlugin.injectStream(request)` (method defaulting to `GET`)
resolves at the response headers; `HttpPlugin.injectSse(request)` builds on it and reads the stream
like `EventSource`. Opening never waits forever: without response headers within 2 000 ms the
request is aborted (the server sees a client disconnect) and `injectSse` rejects, naming the
request. Otherwise it resolves once the first chunk was read (the preamble of an `@Sse` stream, so
`retry` is known), or after 2 000 ms more for a stream that sends nothing yet (still read in the
background: a quiet stream never hangs the test). It exposes `status`, `headers`, `cookies`;
`body` / `json()` for a reply that is not an event stream; events read only when asked for
(`next({ timeoutMs })`, 2 000 ms by default, rejecting with `no event received`, plus `the stream
has sent nothing since it opened` for a quiet one; `take(n)`, async iteration); `comments`,
`lastEventId`, `retry`, `done`, `close()` (a client disconnect; also `await using`) and
`reconnect()` (the same request plus
`last-event-id`). The adapters that write to a Node.js response (node, express, fastify through
`reply.hijack()`, Hono on `@hono/node-server`) disable the socket timeout of an event stream
(`setTimeout(0)`), and `bunAdapter()` and `honoAdapter().listen()` lift `Bun.serve()`'s `idleTimeout`
until it ends. Subpaths:
`@znight/http/node` (built-in, also the root default), `/bun` (`Bun.serve`, Bun only), `/fastify`, `/express`, `/hono` (`Bun.serve`
on Bun, `@hono/node-server` on Node), `/path` (path grammar helpers). Request-scoped externals:
`HttpContext` (and the branded string `RequestId`) are provided per request; `HttpPlugin` itself is
injectable.

### 9.2 Messaging (`@znight/messaging`)

```ts
interface MessagingMetadata {
  consumers: ConsumerDefinition[]
}
interface ConsumerDefinition {
  token
  queue // queue (RabbitMQ, SQS, Service Bus), topic (Kafka), subscription (Pub/Sub, published to as a topic; Service Bus topic/subscription), subject (NATS) or stream (Redis Streams)
  options?: { concurrency?: number; deadLetter?: string | false; [driverOption: string]: unknown }
  handlers: MessageHandlerDefinition[] // declaration order
  errorHandler?: string // @OnError method: consumer[name](error, message)
}
interface MessageHandlerDefinition {
  method: string
  type?: string // exact or `*` pattern; absent = default handler
  retry?: { attempts: number; backoff: 'fixed' | 'exponential'; delay: number; maxDelay?: number } // normalised
  paramResolvers?: Token[] // class resolvers of custom parameters, in order of first use (RFC 0010)
  invoke: (consumer: any, message: InboundMessage, x?: readonly object[]) => unknown
}
```

`invoke` maps parameters: `@Message()` → `m.payload`, `@Message(S)` → `await validateMessage(S,
m.payload)` (the arrow becomes `async`), `@Headers()` → `m.headers`, `@Headers('x')` →
`messageHeader(m, 'x')`, `@Ctx()` → `m`, a custom parameter decorator (§8.6) → `await
(D.resolvers.messaging as ParamFunctionOf<typeof D, 'messaging'>)(m, data)` or `await
x[i].resolve(m, data)` (arguments as in §8.6; the arrow becomes `async`; `m` is named `_m` when no
argument reads it, `x` is declared only with `paramResolvers`, whose
instances the runtime resolves in the delivery scope on every call). **Impl.** messaging awaits
custom parameters instead of the `isThenable` fallback of HTTP and GraphQL: the delivery already
awaits `invoke`, and handlers without custom parameters are unchanged. A resolver error fails the
delivery like a handler error (retries, `@OnError`, dead letters).

Delivery state machine (at-least-once; handlers must be idempotent and may deduplicate on
`message.id`):

- each delivery waits for a concurrency slot (released at once when stopping), the handler is
  selected and the body decoded, then it runs in its own scope (`InboundMessage` request-scoped
  external) through `hooks.run('messaging:message')` → invoke → settlement;
- handler selected by `message.type` (exact match first, then patterns); a handler without type is
  the default; no match → terminal failure (reason `no-handler`);
- success → ack; `NonRetryableError` (recognised across package copies), schema failure
  (`MessageValidationError`, reason `validation`) or undecodable body (`decode`) → terminal
  immediately;
- retryable failure with attempts left → retry as `attempt + 1`: the delay (`delay` × 2^(attempt−1)
  for `exponential`, capped by `maxDelay`) is waited in-process when ≤ the driver's
  `maxInProcessDelayMs` (the message stays locked) and the message is then **redelivered through the
  broker** (never re-invoked locally); longer delays use the driver-native delayed redelivery. The
  attempt count comes from the broker (SQS `ApproximateReceiveCount`, RabbitMQ `x-delivery-count`,
  Pub/Sub `deliveryAttempt`, JetStream delivery count, Service Bus `deliveryCount`, Redis Streams pending delivery count)
  or the `x-znight-attempt` header. When the driver cannot schedule the retry, the message is
  released after `defaults.requeueDelay`. Boot fails (ZNIGHT011) if a `@Retry` cannot be honoured;
- terminal failure (last attempt, non-retryable, validation, decode, no handler) → `@OnError`:
  returning `'ack'` acks, otherwise (or on throw) dead-letter. `@OnError` is **not** called for a
  redelivery beyond `maxAttempts` (dead-lettered with `max-attempts` without running the handler)
  nor when a hook wrapper prevented the handler from running (counted as a failed attempt);
- dead-letter: publish with confirmation, then ack the original; when the publication fails, the
  message is released after `defaults.requeueDelay` (1 s) and redelivered. The destination is
  `@Consumer({ deadLetter })` > `defaults.deadLetter(queue)` > `driver.deadLetterName(queue)`;
  `false` disables dead-lettering (RabbitMQ rejects natively, SQS/Kafka discard, Pub/Sub nacks so
  that a subscription dead-letter policy applies, or acks when the subscription has none; NATS
  terminates the message with `term()`; Service Bus completes; Redis Streams acknowledges). The copy keeps
  body, type, id and headers (minus `x-znight-attempt`) and adds `x-znight-dead-letter-reason`,
  `x-znight-error`, `x-znight-original-queue`, `x-znight-attempts`;
- nothing is dropped: every path ends with the broker owning the message (acked, republished,
  dead-lettered or released).

Defaults: `concurrency` 1; handlers without `@Retry` use `defaults.retry`, by default 3 attempts,
exponential from 1 s capped at 30 s (`attempts` counts the first delivery; `retry: false` = a single
attempt).

`MessagingPlugin.configure({ driver, defaults?: { retry?, concurrency?, deadLetter?, requeueDelay? },
codec?, consume? })` (`defaults.deadLetter`: `(queue) => string` or `false`; default codec JSON;
`consume: false` for publish-only processes):
`register` provides `MessageBroker` (value) and declares `InboundMessage` (request external);
`onBootstrap` validates the options (an invalid `driver`, `defaults`, `codec`... fails
`Application.create()` with ZNIGHT011, the code of invalid consumer settings), the consumers and
the retry policies against the driver capabilities, then connects; `onStart` subscribes (all or
nothing); `onStop` stops receiving, aborts in-process retry waits (messages released), aborts
`message.signal`, awaits in-flight handlers; `onDispose` closes the driver. While consumers are
subscribed (from the end of `onStart` to the end of `onStop`), the plugin keeps the process alive (a
referenced interval timer):
a worker whose only ingress is a consumer does not exit after `start()`, whatever the driver (the
memory driver holds no handle), and stops only through `stop()` or a signal. The instance exposes
`broker`, `driver`, `consumers()`.

The runtime logs each retry (`warn`) and dead letter (`error`) with the error (`err`, stack
included). When a `messaging:message` wrapper is installed (an observer logging each delivery with
its error), these entries keep their level but carry `error` (the message only), so that a stack is
logged once.

`MessageBroker` (abstract class, injectable) exposes `publish(queue, payload, { type?, headers?,
key?, delay?, id?, contentType? }): Promise<{ id }>`, resolved once the broker confirmed the
message, wrapped in `hooks.run('messaging:publish')` (wrappers may add headers before `next()`).
`InboundMessage` exposes `id`, `queue`, `type`, `payload`, `headers`, `key`, `attempt`,
`maxAttempts`, `redelivered`, `timestamp`, `receivedAt`, `contentType`, `body`, `driver`, `raw` and
an `AbortSignal` aborted on stop.

```ts
interface MessagingDriver {
  name: string // InboundMessage.driver
  capabilities: {
    nativeDelay: boolean
    maxNativeDelayMs: number
    maxInProcessDelayMs: number
    deliveryCount: 'native' | 'header'
    maxPublishDelayMs: number // 0: delayed publishing unsupported
  }
  connect(context: { logger: CoreLogger }): Promise<void>
  subscribe(
    queue,
    handler: (delivery: DriverDelivery) => Promise<void>,
    options: SubscribeOptions,
  ): Promise<Subscription>
  publish(queue, message: OutboundMessage): Promise<void> // resolves once confirmed
  close(): Promise<void>
  deadLetterName(queue: string): string
}
// DriverDelivery: id, body, contentType, headers, type, key, attempt, redelivered, timestamp, raw +
//   exactly one settlement: ack() | retry({ attempt, delayMs, error }) | deadLetter({ queue, reason,
//   error, attempt }) | release(), possibly followed by release() when it failed
// SubscribeOptions: consumer, concurrency, deadLetterQueue, maxAttempts, retryDelays, options (driver options)
// Subscription: cancel() (stop receiving), close() (after in-flight settlements), nativeDeadLetter?
//   (true: the broker dead-letters by its own policy; the runtime then requests dead letters with
//   queue: undefined, logs them as rejected and reports no dead-letter queue for the consumer)
```

The contract is **public** (RFC 0014): third-party drivers implement it from the types exported by
`@znight/messaging`, and MUST honour the same guarantees as the first-party ones. `publish` and every
settlement resolve once the broker confirmed them; `retry` and `deadLetter` make the copy durable
before settling the original (at-least-once); `release` never loses a message; a subscription never
has more than `concurrency` pending handler promises; every header is carried verbatim both ways as
strings (`x-znight-*`, application headers, the trace context `traceparent` / `tracestate`
written in `messaging:publish`; a broker renaming headers maps them back); `id`, `type`,
`key`, `contentType` and `timestamp` survive the round trip; dead-lettered copies carry
`deadLetterHeaders(headers, request, originalQueue)` (exported from the root: the original headers
without `x-znight-attempt`, plus the reason, the error, the original queue and the attempts).
`connect` is called once in `onBootstrap` after the retry policies were validated against
`capabilities`, `close` once in `onDispose` after every subscription was cancelled and closed.

`@znight/messaging/testing` exports `describeDriverConformance({ name, driver(overrides), test: {
describe, it }, prepareQueue?, consumerOptions?, nativeDelayMs?, timeoutMs? })`: the scenarios every
first-party driver passes (publish and consume with type routing, headers and trace context; retries
in-process then native; dead letters for the last attempt, a non-retryable error and a validation
failure, with their headers; bounded concurrency; pending retries released on stop and redelivered
after a restart; delayed publishing honoured, or refused when `maxPublishDelayMs` is `0`).
Framework-neutral: the caller passes `describe` / `it` (`it(name, body, timeoutMs)`), assertions are
`node:assert`'s, each scenario boots applications from hand-written metadata and stops them whatever
its outcome, its waits ending ahead of `timeoutMs`. `driver(overrides)` is called for each
application (all of them reach the same broker) and MUST honour `overrides.maxInProcessDelayMs`: the
retry scenario lowers it to force a native retry, the restart scenario raises it to the retry delay
so that `release()` runs on stop; a driver keeping another budget fails them. The memory driver runs
it in the regular test run, the broker drivers under `ZNIGHT_INTEGRATION=1`.

Drivers verify their topology (and native DLQ configuration) at subscribe time. **Impl.** driver
specifics:

| Driver                                       | Attempts                                                                                               | Native delay                                                                                                                                                                                                                       | In-process budget                      | Dead letters                                                                                      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/memory`                                    | native                                                                                                 | timers (longer than 2^31 − 1 ms: chained)                                                                                                                                                                                          | 1 s                                    | `<q>.dlq`                                                                                         | deterministic test broker (`send`, `idle`, `settlements`, `deadLetters`, `published`, `fail`...)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `/rabbitmq` (amqplib)                        | `x-znight-attempt` + redeliveries (quorum `x-delivery-count`, classic `redelivered` flag)              | retries: delay queues `<q>.delay.<ms>` (TTL + DLX); delayed publications: 32 shared delay levels                                                                                                                                   | 5 s                                    | `<q>.dlq`, publish confirmed + ack                                                                | quorum queues by default (`queueType`), confirm channel + `mandatory`, `prefetch = concurrency`, publishes through the default exchange (and the delay levels), topology declared or verified, `x-delivery-limit: -1` (RabbitMQ ≥ 4), recovery (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `/sqs` (client-sqs ^3.600)                   | `ApproximateReceiveCount`                                                                              | visibility timeout (≤ 12 h)                                                                                                                                                                                                        | 1 s                                    | `<q>-dlq` or `RedrivePolicy` target                                                               | queues never created; `maxReceiveCount` ≥ attempts checked; lease extension (stopped before each settlement); FIFO groups by `key`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/kafka` (@platformatic/kafka)               | `x-znight-attempt`                                                                                     | retry topic `<group>.retry` (`x-znight-not-before`, ≤ 15 min: `maxRetryDelayMs`)                                                                                                                                                   | 0                                      | `<topic>.dlq`                                                                                     | one consumer group per `@Consumer` (`<groupId>.<topic>`, override with `groupId`), manual commits (never moving back), partitions sequential, deduplication after a rebalance, back-pressure per stream, no delayed publish                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `/pubsub` (@google-cloud/pubsub ^6)          | `deliveryAttempt` (subscriptions with a dead-letter policy), else the retries it requested (in memory) | ack deadline (`ModifyAckDeadline`, ≤ 600 s)                                                                                                                                                                                        | 1 s (0 with `retries: 'subscription'`) | topic `<q>-dlq` or the dead-letter policy topic                                                   | `@Consumer` queue = subscription, published queue = topic (`topics` / `subscriptions` maps); unary Pull, at most `concurrency` messages leased, lease extension (stopped before each settlement); `retries: 'subscription'` nacks every failure (subscription retry and dead-letter policies own redelivery; a dead-letter policy is required); `maxDeliveryAttempts` ≥ attempts checked otherwise; ordering keys serialised; no delayed publish; topology verified (`provision` creates it)                                                                                                                                                                                                                 |
| `/nats` (@nats-io/jetstream ^3)              | JetStream delivery count                                                                               | `nak(delay)` (≤ 2^53 ns, about 104 days)                                                                                                                                                                                           | 1 s                                    | subject `<q>.dlq`, then `term()`                                                                  | durable pull consumer `<durablePrefix>-<queue>` filtering `subjects(queue)` on the stream capturing it (or `streams(queue)`), created when missing (explicit acks, `max_deliver: -1`), verified otherwise (filter subject, `max_deliver` ≥ attempts); fetches of at most the free slots; ack wait extended (`working()`); `ackAck()`; `nak` / `term` then a flush; dead-letter copies deduplicated per durable; `MAX_DELIVERIES` advisories dead-lettered; streams verified (`provision`)                                                                                                                                                                                                                    |
| `/azure-service-bus` (@azure/service-bus ^7) | `deliveryCount` (0-based, + 1) + `x-znight-attempt` of scheduled copies                                | queues: copy scheduled on the queue (`scheduledEnqueueTimeUtc`) then original completed; subscriptions and dead-letter sub-queues: message kept locked during the delay, then abandoned (delay ≤ `maxAutoLockRenewalDurationInMs`) | 1 s (0 with `retries: 'entity'`)       | sub-queue `<q>/$deadletterqueue` (`deadLetterMessage()`), or a copy sent to another queue / topic | `@Consumer` queue = queue, `topic/subscription` or `<entity>/$deadletterqueue` (`subscriptions` map), published queue = queue or topic (`entities` map); peek-lock `receiveMessages` for the free concurrency slots, lock renewed by the SDK; `retries: 'entity'` abandons every retryable failure (`maxDeliveryCount` and the sub-queue own redelivery); `maxDeliveryCount` ≥ attempts checked under `'znight'`; delayed publish scheduled; `key` = session id and partition key; session-enabled entities refused; entities verified with the administration client, else probed with a first receive (`provision` creates them)                                                                           |
| `/redis` (ioredis ^5.4 / ^6)                 | `x-znight-attempt` + deliveries − 1 of entries claimed back (`XPENDING`)                               | sorted sets `<stream>:delayed` (publish) and `<retry stream>:delayed` (retries), server time, moved by a polled script; unlimited                                                                                                  | 1 s                                    | stream `<q>.dlq`, copy + `XACK` in one script                                                     | stream `<prefix><q>` and retry stream `<prefix><q>:retry:<group>` (retries and releases of the group only), consumer group (`group`, per consumer `@Consumer({ group })`) created with `MKSTREAM`, key types verified; one `XREADGROUP` on both streams on a blocking connection per consumer, `COUNT` = free slots; retry / release / dead letter = copy + `XACK` in one Lua script (no copy when no longer pending); `XAUTOCLAIM` after `claimIdleMs`, `XCLAIM JUSTID` heartbeat for in-flight entries; housekeeping trims acknowledged entries (`XTRIM MINID`, `keepAcknowledged`) and removes idle consumers of crashed processes; `MAXLEN ~` (`maxLength`); `WAIT` (`replicas`); Redis 7.0+, no Cluster |

More on the drivers:

- **Kafka-compatible services.** OCI Streaming and Azure Event Hubs expose a Kafka endpoint: the
  Kafka driver works with them (SASL over TLS in `connection`; the retry and dead-letter topics are
  streams to create beforehand where the service cannot create topics). OCI Queue has no first-party
  driver (RFC 0014).

- **RabbitMQ delays.** Retries go through per-delay queues `<q>.delay.<ms>` (the delays come from
  the `@Retry` policies: a bounded set, declared at subscribe time). Delayed publications
  (`publish(..., { delay })`, up to 2^32 − 1 ms) never create a queue per delay: they go through 32
  **delay levels** shared by every queue of the virtual host, `<delayLevelPrefix>.0` to `.31`
  (default `znight.delays`), each a topic exchange and a queue with a TTL of 2^n ms. The delay,
  rounded up to an odd number of milliseconds (so that every path ends in level 0, never shortened;
  each level crossed adds a few ms), is written in binary in the routing key: the message waits in
  the level of each set bit, then level 0 dead-letters it to the default exchange, which delivers
  it to its queue (named in the `CC` header). The levels are declared on the first delayed
  publication of each connection, whatever `assertTopology`; quorum levels use at-least-once
  dead-lettering. The declaration cache is invalidated when a publication to a level or a delay
  queue fails.
- **RabbitMQ delivery limit.** On RabbitMQ ≥ 4, declared quorum queues (consumed and dead-letter
  queues) get `x-delivery-limit: -1` unless `queueArguments` sets it: Znight counts the attempts,
  whereas the broker's default limit (20 deliveries, releases included) would drop a message
  released repeatedly. A queue that already exists without the argument fails the declaration
  (`PRECONDITION_FAILED`): it is declared again as it is and a warning recommends a
  `delivery-limit: -1` policy. Classic queues and RabbitMQ 3.x are unchanged.
- **RabbitMQ recovery.** Reconnection and resubscription go through a single recovery loop (with
  backoff) that ends only when the connection is the one it opened and every active subscription
  consumes again: a connection lost during the recovery, a consumer channel closed by a channel
  error and a consumer cancelled by the broker (`basic.cancel`: queue deleted, node down; the
  queues are declared again with `assertTopology`) are all resumed. A resubscription failing with
  `404 NOT_FOUND` (the queue was deleted, possibly after its declaration again: RabbitMQ cancels the
  consumers before the deletion completes) declares the queues again before the next attempt.
  Messages in flight on a lost channel are redelivered by RabbitMQ.
- **RabbitMQ publications.** A returned (unroutable) message fails only its own `publish()`: it is
  matched with the oldest pending publication with the same exchange, routing key and message id.
  A publication (publish, retry or dead-letter copy) not confirmed within `publishTimeoutMs`
  (30 s; `0` disables) fails with `ZNIGHT021`, naming the broker alarm when the connection is
  blocked (`connection.blocked`), so that publishers never hang on a blocked connection.
  Retried and dead-lettered copies carry the type that selected the handler (a type read from the
  routing key, `typeFromRoutingKey`, included) and never the `CC` / `BCC` headers, the broker's
  `x-death` headers, and keep the `user-id` property only when it is the user of the connection
  (`guest` without credentials in the URL; validated by the broker against the publishing user, a
  mismatch closes the publisher channel; unknown with `socketOptions.credentials`, then dropped).
- **Kafka.** Each partition remembers the next offset it expects: after a rebalance, records a kept
  partition fetches again from the committed offset are skipped (commits never move back), and the
  buffered (or late) records of a revoked partition are dropped, its new owner handles them. The
  main and retry streams have their own buffer and thresholds (a backlog of retries waiting for
  their `x-znight-not-before` never pauses the main topic); a stream is paused again even if it was
  paused, since the client resumes its streams after a rebalance. Only the retry stream honours
  `x-znight-not-before` (the header of a main-topic record is ignored), and a retry record is due at
  the latest `maxRetryDelayMs` after it was first fetched, whatever its header says (a warning is
  logged). The not-before timer is capped at 2^31 − 1 ms.
- **SQS.** The lease extension of a message stops, once any extension in flight completed, before
  its settlement is sent, so that it never overrides the visibility set by a retry or a release.
  The FIFO deduplication id of a dead-letter copy is a SHA-256 of the SQS `MessageId` (never the
  `x-znight-id` a producer chose), characters SQS refuses are replaced (U+FFFD) in `x-znight-error`,
  and a copy refused as invalid (`InvalidMessageContents`, `InvalidAttributeName`,
  `InvalidAttributeValue`, `InvalidParameterValue`: too large...) is sent once more without
  `x-znight-error` and the headers (a warning is logged), so that a message cannot make its own
  dead-lettering fail forever; other failures (throttling, KMS, permissions) are rethrown, so the
  message is released and its full copy written on a later attempt.
  Closing a subscription, or the driver, waits for every received message, those of a FIFO group
  still queued behind their predecessor included (handed to the stopped runtime, which releases
  them), before the client is destroyed.
- **Pub/Sub** (RFC 0012). Short names are resolved in the driver's project, full resource names
  (`projects/<p>/...`) are used as they are; `InboundMessage.queue` and `x-znight-original-queue`
  keep the `@Consumer` queue. Received messages get `ackDeadlineSeconds` at once and every half of
  it while leased; a settlement removes the message from the lease and awaits the extension in
  flight before its own call (ack: `Acknowledge`; release: deadline 0; retry: deadline
  `ceil(delayMs / 1000)`). Without a dead-letter policy, `deliveryAttempt` is 0 and the attempt is
  the one of the last retry the driver requested for that message id (bounded, per process).
  `retries` (driver option; under `'subscription'`, `@Consumer({ retries: 'znight' })` takes the
  ownership back, while `@Consumer({ retries: 'subscription' })` under `'znight'` is ZNIGHT011, since
  the in-process budget is driver-wide): `'znight'` publishes dead letters (attributes truncated to
  Pub/Sub limits) then acknowledges, and with `deadLetter: false` nacks (dead-letter policy present
  or unknown) or acknowledges (known to have none); `'subscription'` answers every retry and
  dead-letter request with a zero deadline (in-process budget 0), reports `nativeDeadLetter`, refuses
  a subscription known to have no dead-letter policy (ZNIGHT011) and warns when
  `maxDeliveryAttempts` differs from the consumer's attempts. A lease extension is sent every half
  deadline whatever the initial deadlines of new batches in flight (a tick is only skipped while the
  previous periodic extension is in flight). `NOT_FOUND` on the subscription or the Znight
  dead-letter topic fails the subscription (ZNIGHT011) unless `provision` (under `'subscription'`, a
  provisioned subscription gets a dead-letter policy to the consumer's dead-letter topic,
  `maxDeliveryAttempts` = its attempts clamped to 5–100); `PERMISSION_DENIED`
  logs a warning and skips the checks (ordering then assumed). Attributes (≤ 100, keys ≤ 256 bytes,
  values ≤ 1024 bytes, no `goog` prefix) are checked before publishing; `googclient_traceparent` is
  exposed as `traceparent` when absent. A Pull in flight when the subscription stops is abandoned
  (unary calls cannot be cancelled) and the messages it returns are released.
- **NATS JetStream** (RFC 0014 §4.2). `publish(queue)` publishes to the subject `subjects(queue)`
  (default: the queue name) with the Znight id as `Nats-Msg-Id` (deduplicated within the stream's
  duplicate window) and resolves on the `PubAck`; `JetStreamNotEnabled` / no responders means no
  stream captures the subject (ZNIGHT011, or a stream named after the subject with `provision`). At
  subscribe time the driver resolves the stream (`streams(queue)` or `@Consumer({ stream })`,
  verified to exist and to capture the subject through its `subjects`, unless a mirror or sources
  fill it; otherwise the stream capturing the subject), checks a stream captures the dead-letter
  subject (a mapped one through its `subjects`), then reads the durable (`@Consumer({ durable })` or `<durablePrefix>-<queue>`, characters
  outside `[A-Za-z0-9_-]` replaced by `_`): a missing one is created (`ack_policy: explicit`,
  `ack_wait: ackWaitMs`, `max_deliver: -1`, `deliver_policy: all`, then `consumerConfig`), an existing
  one is never updated and must be a pull consumer with explicit acks, filtering exactly the subject
  (`filter_subject`, or `filter_subjects` = `[subject]`), whose `max_deliver` is unlimited or ≥ the
  consumer's attempts (ZNIGHT011 otherwise). Back-pressure is per process: one
  fetch at a time asks for at most `concurrency − inflight` messages (`max_ack_pending` stays the
  consumer's, shared by every replica; a message nak'ed with a delay stays pending until its
  redelivery and holds one of those slots). Messages handed to the runtime get `working()` every half
  ack wait until their settlement. `ack` is `ackAck()` (confirmed); `release` is `nak()`; `retry`
  is `nak(max(1, delayMs))` (an explicit delay, so a consumer `backoff` never adds to it); `deadLetter`
  publishes the copy (transport headers, headers, dead-letter headers on one line each,
  `Nats-Msg-Id` `znight-dlq-<stream>-<durable>-<seq>`, so that consumers of one stream never
  deduplicate each other's copies) then `term(reason)`, or only `term()` with
  `deadLetter: false`. `nak` and `term` are fire-and-forget in NATS: each is followed by a
  connection flush, so it resolves once the server received it. When the consumer has a finite
  `max_deliver`, the driver subscribes to `$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.<stream>.<durable>`
  in a queue group: a message JetStream stopped delivering (deliveries spent by releases or expired
  ack waits) is read from the stream and dead-lettered with reason `max-attempts`, the same
  `Nats-Msg-Id` deduplicating it against a runtime dead letter (the stream message stays; without a
  dead-letter queue, an error is logged). Impl.: advisories are core NATS messages, so one published
  while no replica is subscribed is lost (the message stays in the stream, undelivered). Headers are
  NATS headers (values are single lines, trimmed); `Nats-*` headers reach JetStream on publish
  (`Nats-TTL`...) and are hidden from handlers; `key` travels in `x-znight-key`; the timestamp is
  the stream time. Cancel stops the fetch in flight (messages it still yields are given back with
  `nak()`); close waits for the deliveries in flight, then drains the connection it created, or
  flushes the one it was given.
- **Azure Service Bus** (RFC 0014 §4.1). A `@Consumer` queue maps (`subscriptions`, default: the
  queue name) to `queue`, `topic/subscription` (or `topic/subscriptions/subscription`), each optionally
  followed by `/$deadletterqueue` (a receiver with `subQueueType: 'deadLetter'`); a published queue maps
  (`entities`) to a queue or a topic; `InboundMessage.queue` and `x-znight-original-queue` keep the
  `@Consumer` queue. Receivers are peek-lock with `skipParsingBodyAsJson`; one `receiveMessages` at a
  time asks for the free concurrency slots (`maxWaitTimeMs`; a message held for a retry delay keeps its
  slot until it is abandoned), and is aborted on `cancel()` (messages it was receiving stay locked
  until their lock expires). Bodies are sent as bytes; the id is the
  `messageId`, the type the `subject`, `key` the `sessionId` and `partitionKey` (≤ 128 characters),
  headers application properties (`Diagnostic-Id` exposed as `traceparent` when absent); delayed
  publishing calls `scheduleMessages`. The attempt is `x-znight-attempt` (1 when absent) +
  `deliveryCount` − base; on a dead-letter sub-queue, base is the `x-znight-delivery-base` property the
  driver writes when it dead-letters a message (the sub-queue keeps the count), else the count of the
  first delivery this process saw (bounded memory); elsewhere base is 0 (the property is ignored: a
  dead letter resubmitted to its entity starts over). Under `retries: 'znight'`: `retry`
  abandons when `delayMs` is 0; otherwise, on a queue, schedules a copy (new `messageId`, the Znight id in
  `x-znight-id`, `x-znight-attempt` = the requested attempt) then completes the original (no
  transactions in the JS SDK: duplicate on a crash in between, never a loss); on a subscription (a copy
  sent to its topic would reach every subscription) or a dead-letter sub-queue, resolves at once, keeps
  the message locked (renewed by the SDK) and abandons it after the delay or when the subscription
  closes, which requires every native delay ≤ `maxAutoLockRenewalDurationInMs` (ZNIGHT011 otherwise).
  `deadLetter` with the driver's default name calls `deadLetterMessage()` (reason and error as the
  native `DeadLetterReason` / `DeadLetterErrorDescription`, the Znight dead-letter properties,
  `x-znight-attempt` cleared, `x-znight-delivery-base` = the delivery count), with another name sends a
  copy (built with `deadLetterHeaders`) then completes, and without destination completes. Under
  `retries: 'entity'` (driver option; `@Consumer({ retries: 'znight' })` takes the ownership back, the
  opposite is ZNIGHT011): `retry` abandons, `deadLetter` abandons for `max-attempts` and calls
  `deadLetterMessage()` for terminal reasons, `nativeDeadLetter` is reported, a warning is logged when
  `maxDeliveryCount` differs from the consumer's attempts, and a dead-letter sub-queue source is refused
  (it has no `maxDeliveryCount`). At subscribe time the administration client (default: built from the
  connection string or the namespace and credential; `false` disables it) reads the queue or
  subscription: missing (ZNIGHT011 unless `provision`, which creates it with `maxDeliveryCount` =
  the attempts under `'entity'`, at least 10 under `'znight'`), session-enabled (ZNIGHT011), or with a
  `maxDeliveryCount` below the attempts under `'znight'` (ZNIGHT011); a dead-letter queue named after
  another entity must exist as a queue or a topic. Any other administration failure (no Manage right)
  logs a warning; then, as with `administrationClient: false`, a first `receiveMessages` (wait ≤ 50 ms,
  its messages delivered as usual) attaches the receive link, which fails on a missing (ZNIGHT011) or
  session-enabled (ZNIGHT011) entity; `maxDeliveryCount` is then not checked. A receive refused later
  because the entity requires sessions stops the consumer with an error log (ZNIGHT011), no retry.
  `MessagingEntityNotFound` on a send fails the publication (ZNIGHT011) unless `provision` creates a
  queue. `close()` waits for the
  deliveries, abandons the held messages, then closes the receivers, the senders and the client it
  created.
- **Redis Streams** (RFC 0014 §4.3). Redis 7.0+ or Valkey: `connect()` reads `redis_version`
  (`INFO server`) and rejects an older server; a refused `INFO` skips the check. Fields: `id`, `type`,
  `key`, `content-type`, `timestamp`, `body` and `h:<header>` (`RedisStreamFields`); foreign entries
  fall back to the entry id and time, and expose their other fields as headers. A subscription reads
  the queue stream `<prefix><q>` and the retry stream of its group `<prefix><q>:retry:<group>` (both
  groups created with `MKSTREAM`) in one `XREADGROUP`; entries beyond the free slots wait in the
  process, kept claimed. The attempt of a delivery is `attemptFromHeaders()` plus the group's delivery
  count minus one (1 for `XREADGROUP ... >`, the `XPENDING` count for entries claimed with
  `XAUTOCLAIM`, run on both streams every `claimIdleMs / 2`). Settlements other than `ack` run one
  script that acknowledges the entry and, only when it was still pending, adds the copy: `retry` to the
  retry stream of the group (delay 0) or to its sorted set `<retry stream>:delayed` (member: `cmsgpack`
  of a unique token and the fields, score: server `TIME` + delay), `deadLetter` to the dead-letter
  stream (`deadLetterHeaders()`; `queue: undefined` only acknowledges), `release` to the retry stream
  with `x-znight-attempt` set to the current attempt. Copies never go back to the queue stream, which
  the other groups read. Delayed publishing goes to `<prefix><q>:delayed`. A script run every
  `delayPollIntervalMs` moves the due members of the delayed sets of the streams the driver consumes or
  published delayed messages to. Housekeeping, every `min(claimIdleMs / 2, 30 s)`, over the streams
  the driver consumes: a script removes the consumers of its groups without pending entries idle for
  `10 × max(claimIdleMs, blockMs)`, except the driver's own (`XINFO CONSUMERS`, `XGROUP DELCONSUMER`);
  a script trims each stream below the oldest, over its groups, of the oldest pending entry or the
  entry after the last delivered one (`XINFO GROUPS`, `XTRIM MINID ~ ... LIMIT 10000`, repeated while
  a run trims the limit), for the retry streams always and the queue streams unless
  `keepAcknowledged`. Scripts run with `EVALSHA`, then `EVAL` on `NOSCRIPT`. The `CLIENT ID` of the
  blocking connection is read before a blocking read when unknown, and forgotten on its `close` event.
  `cancel()` sends `CLIENT UNBLOCK` to the known id (repeated until the read loop ended; without a
  known id the read ends within `blockMs`) and gives back, to the retry stream, the entries of a read
  that completed meanwhile; `close()` waits for the deliveries, removes the consumer from its group on
  both streams with a script when it has no pending entry (`XGROUP DELCONSUMER`), and quits the
  blocking connection. With `replicas`, every write is followed by `WAIT`, and fewer replicas reject
  the operation.

### 9.3 Config (`@znight/config`)

```ts
interface ConfigMetadata {
  configs: { token; prefix?; fields: ConfigFieldDefinition[] }[] // sorted by token
}
interface ConfigFieldDefinition {
  property: string
  env: string // @Env(name) | @Secret(name) | CONSTANT_CASE(prefix_property)
  key: string // @Key(path) | '<prefix>.<property>'
  type: 'string' | 'number' | 'boolean' | 'string[]' | 'number[]' | 'url' | 'json'
  enum?: (string | number | boolean)[] // literal unions and TS enums
  default?: unknown // @Default only
  required: boolean // false with `?`, `| undefined`, @Default or any initializer
  secret: boolean
}
```

Config classes are singleton providers with dependency `{ token: '@znight/config#ConfigSource',
optional: true }` and factory `d => loadConfig(Class, d[0], Class$fields)` (`loadConfig(Class,
source | undefined, fields, { name?, env? })`). Type mapping: `string`/`number`/`boolean` (and
their literal unions, branded primitives), `string[]`/`number[]`, `URL` (`globalThis` or `node:url`)
→ `url`, objects, records, tuples, `unknown`/`any` → `json`; without annotation the type is inferred
from the initializer or `@Default`; anything else (incl. `boolean[]`, `URL[]`) is ZNIGHT012.
Properties of analysable base classes are included with the derived class prefix.

Resolution (normative), per field: (1) the env name in the source, whichever loader provided it;
(2) the key path, nested (`{ database: { password } }`) or flat (`{ "database.password": ... }`);
(3) `@Default`; (4) the initializer. Within the source, later loaders override earlier ones. An
invalid value is an error and never falls back to a lower level. Blank values count as unset for
every type except `string`. Coercion: strict decimal numbers; booleans `true/false/1/0/yes/no/on/off`;
arrays from comma-separated strings; `url` always produces a `URL` instance (absolute, a
scheme-less `localhost:5432` is rejected); `json` parses strings and deep-copies structured values;
enums are checked after coercion (every element for arrays).

`ConfigPlugin.configure({ loaders = [dotenv(), env()], cwd, env, validate = true })` (name `config`,
`.source`): `register()` runs the loaders in order (each sees the previous layers through
`ctx.source`), registers the `ConfigSource` external (`ConfigTokens.Source`) and validates every
config class at once, throwing `ConfigValidationError` (ZNIGHT006, every problem with the origin of
each value). **Impl.** validation runs before `overrides` are applied: a test overriding a config
class passes `validate: false` or supplies values with `inline()`. Without the plugin, each config
class reads a snapshot of `process.env` when created (failure: ZNIGHT015 caused by ZNIGHT006).

```ts
interface ConfigSource {
  get(key: string): unknown
  has(key: string): boolean
  keys(): readonly string[] // Impl.: built-in sources walk cycles once and at most 10 000 entries per layer
  origin(key: string): string | undefined // 'process.env', '.env.local', 'vault:secret/app'...
  describe?(): string
}
interface ConfigLoader {
  name: string
  load(ctx: { cwd; env; source: ConfigSource }): ConfigLayer | ConfigLayer[] | undefined | Promise<...>
}
interface ConfigLayer {
  origin: string // shown in messages: 'process.env', '.env.local', 'vault:secret/app'...
  values: Record<string, unknown>
  secret?: boolean // values masked in messages, as for @Secret fields
}
```

Loaders: `env({ prefix?, keepPrefix?, env? })`; `dotenv({ path?, nodeEnv?, optional?, populate?,
override? })` (default files `.env`, `.env.local` (skipped in `test`), `.env.<mode>`,
`.env.<mode>.local`, parsed with `node:util` `parseEnv`, no `${VAR}` expansion, `process.env`
untouched unless `populate`); `json(path, { optional?, key? })`, `yaml(...)` (optional peer `yaml`);
`inline(values, { name? })`; and the secret stores (RFC 0013): `vault({ path, address?, token?,
tokenFile?, mount?, kvVersion?: 1 | 2, namespace?, key?, optional?, timeoutMs? = 5000, retries?,
retryDelayMs?, fetch? })` (KV, token auth); `awsSecretsManager({ secretId, region?, client?,
clientConfig?, json?, optional?, timeoutMs? })` (optional peer `@aws-sdk/client-secrets-manager`);
`gcpSecretManager({ secretId, projectId?, location?, client?, clientConfig?, json?, optional?,
timeoutMs? })` (optional peer `@google-cloud/secret-manager`); `azureKeyVault({ secretId, vaultUrl?,
credential?, client?, clientConfig?, json?, optional?, timeoutMs? })` (optional peers
`@azure/keyvault-secrets`, `@azure/identity`); `ociVault({ secretId, vaultId?, region?, endpoint?,
auth?, configFile?, profile?, authenticationDetailsProvider?, client?, clientConfig?, json?,
optional?, timeoutMs? })` (optional peers `oci-secrets`, `oci-common`). A failing loader throws
`ConfigLoaderError` (ZNIGHT006); invalid options or metadata are ZNIGHT012. Loader errors never
quote values: a JSON or YAML syntax error gives the file, the line, the column and a fixed reason
(the YAML error code), never the parser message, which quotes the input (a secret, maybe), and the
parser error is not kept as `cause`; YAML warnings are re-emitted the same way (`YAMLWarning`).

Secret-store contract (normative for the five loaders above):

- **Secrets.** `path` (Vault) or `secretId` (the others): an identifier, an object
  `{ <path | secretId>, key?, optional?, json? (not Vault), <provider version fields> }`, or an
  array of them, in precedence order (one layer per secret, later layers override earlier ones). An
  empty list or an invalid entry is ZNIGHT012 when the loader is created. Version fields: AWS
  `versionStage` / `versionId`, GCP `version` (default `latest`, or the `/versions/<v>` of a
  resource name), Azure `version` (default current), OCI `versionNumber` / `stage` (default
  `CURRENT`).
- **Values.** With `json` (per secret, else the loader's, default `true`), a value whose trimmed text
  parses as a JSON object provides one value per entry, at the root or nested under the secret's
  `key`; any other value is stored under `key`, else the default key: AWS the `secretId` as written,
  GCP the secret id (last segment of a resource name), Azure `azureSecretKey(name)` (`--` → `.`,
  then `-` → `_`), OCI the `secretId` as written. Vault data is always a map, nested under the
  secret's `key`, else the loader `key`. Origins: `vault:<mount>/<path>`,
  `aws-secrets-manager:<secretId>`, `gcp-secret-manager:<secretId>`, `azure-key-vault:<name>`,
  `oci-vault:<secretId>`.
- **Missing secrets.** A not-found answer (Vault HTTP 404, AWS `ResourceNotFoundException`, GCP
  `NOT_FOUND`, Azure HTTP 404, OCI HTTP 404 `NotAuthorizedOrNotFound`) skips the secret when it is
  `optional` (per secret, else the loader's, default `false`) and fails otherwise; every other error
  fails. OCI cannot tell a missing secret from a missing policy (both are 404), so `ociVault()` MUST
  emit a `ZnightWarning` (`process.emitWarning`) naming each optional secret it skips. A response
  without payload is `secret "<id>" has no value`.
- **Requests.** Each request has a timeout (`timeoutMs`, default 10 000 ms, Vault 5 000 ms; an
  integer from 1 to 2^31 − 1, ZNIGHT012 otherwise), enforced even when the client ignores the abort
  signal. The secrets of a loader are read concurrently; once one read fails, the abort signal given
  to the others is aborted and the loader stops waiting for them. Vault retries network errors,
  timeouts, HTTP 429, 5xx and bodies that are not JSON (`retries`, `retryDelayMs`: finite numbers
  from 0, ZNIGHT012 otherwise; backoff capped at 30 s); the SDK loaders keep the retries of their SDK.
  Vault redirects (a standby answering with the address of the active server) are followed by the
  loader itself, token included, at most 3 per request; one from `https:` to another protocol MUST
  be refused before anything is sent there (a `ConfigLoaderError`, not retried).
- **Errors.** `cannot read secret "<id>": <provider status>: <message>` (or `timed out after <n>
  ms`), with the original error as `cause` and hints for permissions, credentials and missing
  secrets. Vault's provider status is `HTTP <status>`, and once its retries are spent the message
  ends with `, after <n> attempt(s)`. A loader created without an options object, or with invalid
  options, throws ZNIGHT012.
- **Clients.** The SDK is imported lazily (non-literal dynamic import) when the loader runs without
  `client`; a client the loader created is closed after loading, an injected one is not. Settings
  read from the context (`VAULT_ADDR`, `VAULT_TOKEN`, `VAULT_NAMESPACE`, `AWS_REGION` /
  `AWS_DEFAULT_REGION`, `GOOGLE_CLOUD_PROJECT` / `GCLOUD_PROJECT`, `AZURE_KEY_VAULT_URL`,
  `OCI_VAULT_ID`, `OCI_RESOURCE_PRINCIPAL_VERSION`, `OCI_CONFIG_FILE`, `OCI_CLI_PROFILE`) come from
  the option, then the previous layers, then the environment. A GCP loader reads the secrets of one
  location (`location` or global): a resource name of another location is ZNIGHT012. An OCI secret
  read by name without a vault (`vaultId`, `OCI_VAULT_ID`) is a `ConfigLoaderError`.
- **Masking and refresh.** Their layers are flagged `secret: true` (`ConfigLayer.secret`, also
  available to custom loaders): a field whose value comes from such a layer is masked like a
  `@Secret` field (in validation messages and on the instance, below) even without `@Secret`;
  `resolveFields` returns those properties in `secrets`. Secrets are read once, in `register()`;
  nothing is cached or refreshed afterwards.

`vault()` checks the token and the namespace before any request: a value `fetch` would refuse as a
header (line break, NUL, a character above U+00FF) is a `ConfigLoaderError` naming its origin
(option, token file, `VAULT_TOKEN`, `VAULT_NAMESPACE`), never the value.

**Impl.** Bun loads `.env`, `.env.<mode>`, `.env.local` (not in `test`) and `.env.<mode>.local` into
`process.env` before the application runs, with its own rules (mode `production` or `test` when
`NODE_ENV` is exactly that, `development` otherwise; `.env.local` over `.env.<mode>`; `${VAR}`
expanded). `env()` cannot tell those values from the real environment: they win over `dotenv()`
and are reported as `process.env`. On Bun, `env()` (reading the default `process.env`) emits a
`ZnightWarning` once per process naming the files Bun loaded, unless Bun's loading is disabled
(`env = false` in `bunfig.toml`, `bun --no-env-file`, `--env-file`); `env({ env: process.env })`
skips the check.

Secrets: `@Secret` values, and values read from a `secret` layer, are masked (`[REDACTED]`) by
non-enumerable `toJSON`, `toString` and `util.inspect.custom` installed on the instance (methods the class defines are kept) and in error
messages; the property itself keeps the real value. A `ConfigSource` never prints its values. The
error message of any other field hides the credentials of a connection string
(`postgres://user:password@host` is shown as `postgres://[REDACTED]@host`).

### 9.4 Observability (`@znight/observability`)

`ObservabilityPlugin.configure({ logging?, metrics?, tracing? })` (name `observability`) provides
`Logger`, `MetricsRegistry`, `Tracer`, `LoggedInterceptor`, `TracedInterceptor`,
`MetricInterceptor`, replaces the core logger (`app.setLogger`, `component: 'znight'`, unless
`logging.replaceCoreLogger: false`) and wraps `http:request` / `messaging:message` (request logs, RED
metrics, spans with W3C trace-context), `messaging:publish` (producer span, trace context
injected into the message headers) and `schedule:run` (one span `schedule <job>` per executed run,
the root of a new trace except for manual triggers; the `schedule_*` metrics: runs, duration,
lateness, active runs, last success, with the `job` label capped at `maxJobs` then `_OTHER`; one log
entry per run, written inside its span), and listens to `schedule:run` for the occurrences that did
not execute (counters, `job skipped` / `job not acquired` entries), and wraps `graphql:operation`
(RFC 0005 §8.10): one `INTERNAL` span per operation, child of the active (HTTP) span, named
`<type> <name>` (`<type>` when anonymous, `GraphQL Operation` when no operation was selected) with
the OpenTelemetry attributes `graphql.operation.type` and `graphql.operation.name` (never the
`operationName` a client sent when no operation was selected; truncated to 128 characters)
(`graphql.document` only with `tracing.graphql.document: true`), status `ERROR` for the `error` and
`rejected` outcomes; the metrics `graphql_operations_total{type, name, outcome}` and
`graphql_operation_duration_seconds{type, name}`, `type` being `unknown` when no operation was
selected and `name` being `anonymous` for an anonymous operation or when no operation was
selected, capped at `maxOperationNames` (default 100) distinct names then `_OTHER` (a name longer
than 128 characters is `_OTHER` without taking a slot); one log entry per operation only with
`logging.graphql` (off by default). It also wraps `websocket:message` and listens to
`websocket:connection` (RFC 0003 §8.10, `tracing` / `metrics` / `logging.websocket`): one `SERVER`
span `WS <path> <event>` per inbound message, the root of a new trace linked to the handshake's
span (attributes `znight.websocket.gateway`, `.event`, `.handler`, `.connection_id`, `.outcome`,
`znight.request.id`, `http.route`; status `ERROR` for the `error` and `timeout` outcomes); the
metrics `websocket_connections_active{gateway}`, `websocket_connections_total{gateway, initiator}`,
`websocket_messages_received_total` and `websocket_message_duration_seconds` (`gateway`, `event`,
`outcome`; `event` is `unmatched` without handler, `raw` on raw gateways, capped at `maxEvents`
(default 50) per gateway then `_OTHER`); one `websocket connection closed` entry per closed
connection, a `websocket message failed` entry per failed message, and a `debug` entry per message
with `logging.websocket.messages`. It also wraps `events:publish` and `events:listener` (RFC 0011
§5.12): an `INTERNAL` span `publish <Event>` around the inline phase and `<Event> → <Class.method>`
per listener (detached listeners start inside the publication span: children of it), the metrics
`znight_events_published_total{event}` and
`znight_event_listener_duration_seconds{event, listener, detached, outcome}`, and a `debug` entry
`event published` per publication (`tracing.events`, `metrics.events`, `logging.events`). It listens to
`cache:call` (RFC 0017 §4.9) for the metrics `cache_calls_total{cache, operation, outcome}` and
`cache_load_duration_seconds{cache}` (`metrics.cache`; no span nor log). A run vetoed by a
`schedule:run` wrapper (§8.3) is `skipped` wherever that wrapper sits relative to the plugin's own:
a `job skipped` entry at `warn` without `durationMs` nor `err`, counted `skipped` but neither timed
nor recorded as a success (`last success` keeps aging, so a staleness alert keeps firing), and, when
its span is already open, a span with outcome `skipped` and status `UNSET`; a wrapper that throws
before the job is `failed`. Inside a run, the logger adds
`job` and `runId` (from the request-scoped `@znight/schedule#JobContext`; `logging.jobContext`).
Each part can be turned off: `metrics: false`, `tracing: false`, `logging.requests` /
`logging.messages` / `logging.jobs: false`, and per hook (`tracing.http`, `metrics.messaging`,
`metrics.schedule`, `tracing.schedule`, `tracing.graphql`, `metrics.graphql`...). **Impl.** A hook whose parts are all off is not
registered (a registered `http:request` wrapper costs every request, see the fast lane of §9.1): with
object options, `register` registers only the needed hooks; options given as a function are not
known yet, so every hook is registered (keeping its position among plugins) and those of disabled
parts are removed in `onBootstrap`. `@znight/schedule`, `@znight/graphql`, `@znight/websocket`,
`@znight/events` and `@znight/cache` are not dependencies: the hook events are typed by core (§8.3).
`onStart`/`onStop` start and stop the `/metrics` server (`node:http`, default port 9464, only when
metrics are enabled; `metrics.server: false` disables it); `onDispose` removes the wrappers, closes
the server, flushes the tracer provider and the logger, then switches the logger to flushing every
entry as soon as it is written (once per tick, the pending request keeping the process alive), so
the final `Application stopped` / `The application stopped with errors` entries are delivered too
(`Logger.close()` does the same; the logger stays usable).

- **Externals registration** (normative for this plugin): the six externals are registered with
  `container.register()` as **transient definitions returning the plugin's single instance** (not
  `registerValue`): they are created on injection only, never lifecycle-managed nor disposed by the
  container, and a disabled feature (e.g. `MetricsRegistry` without `prom-client`) fails only where
  it is injected (ZNIGHT015). The manifest still declares them `singleton`.
- **Function options timing**: object options are validated (and the core logger replaced) in
  `register()`. Function options (`configure(c => ...)`) are evaluated when the first observability
  external is injected during `container.init()`, or in `onBootstrap` if nothing injects one — so
  the function may only use synchronous providers that do not depend on observability (typically
  config classes).
- `Logger` is pino-based (`trace` ... `fatal`, `log`, `child`, `isLevelEnabled`, `level`, `flush`),
  accepts `(message, context | Error)` and `(context, message)`, and adds `requestId` (from the
  current scope, token `@znight/http#RequestId`) and `traceId`/`spanId` (active span). Level:
  option, else `LOG_LEVEL`, else `info`. Transports: console (default), pretty (optional peer
  `pino-pretty`, development only; Impl.: one line per entry, a short message for the
  instrumentation entries, a `[name]` prefix for the `logger` / `component` field, `pid`,
  `hostname`, `traceId` and `spanId` hidden; it never changes the JSON entries), CloudWatch (stdout JSON), Datadog (HTTP intake, batching, retries; entry fields
  clashing with the reserved attributes are kept, never overwritten: an HTTP status code in `status`
  becomes `http.status_code`, another `status`, a `message` next to the log message and a
  `timestamp` next to the log time go under `attributes.*`).
- **Static loggers** (`getLogger(name, bindings?)`, outside DI; the injected `Logger` stays the
  default): the plugin registers its logger and container in a process-wide registry (shared by
  every copy of the package, `Symbol.for('@znight/observability#StaticLoggers')`) as soon as its
  logger is built, and removes them in `onDispose`. Each call writes through a child of the target
  logger with `{ logger: name, ...bindings }` (created once per target, held weakly), the target
  being, in this order: the registered application whose request scope is active (checked only when
  several are registered), the one registered last, the logger set with `setFallbackLogger()`, the
  logger of the application removed last while it is still reachable (weak reference). With no
  target, entries are buffered, the first `STATIC_LOG_BUFFER_SIZE` (1000) kept with the call time
  (`loggedAt`, ISO 8601) and the others counted; the buffer is written, at the target's level, to
  the next registered logger or fallback, followed by a `warn` entry with `dropped` when some were
  dropped. A disabled level allocates nothing. `getLogger('')` throws ZNIGHT005.
- Metrics (`prom-client`, optional peer) are enabled by default only when it is installed;
  `metrics: false` runs `@Metric` methods unmeasured. HTTP labels use the route pattern (`unmatched`
  when none), never the raw path. The messaging `type` label is `unmatched` when no handler matched
  (never a raw type chosen by producers), otherwise the type, capped at `maxTypesPerHandler` (50)
  distinct values per (queue, consumer, handler), then `_OTHER` (a type longer than 128 characters
  is `_OTHER` without taking a slot). The default process metrics are
  collected once per process and configuration (prom-client never releases their collectors) and
  shared by every `MetricsRegistry`, each with its own default labels, so registries of disposed
  applications are garbage collected. `MetricsRegistry` returns the existing metric for the same
  name and throws ZNIGHT005 when type or labels differ.
- Tracing uses `@opentelemetry/api` (spans are recorded by whatever SDK the application registers);
  without a global propagator a built-in W3C `traceparent` propagator is used, and when no context
  manager is registered by the time a context is first activated (request, delivery, publish,
  `withSpan()`, `@Traced`), a minimal `AsyncLocalStorage` one is registered, so incoming trace ids
  reach the logs and the published messages without SDK (an SDK registered later is refused by the
  OpenTelemetry API: register it before the first request). 5xx sets the span status to `ERROR`.
- Interceptors follow `invocation.isAsync`. Interceptor options in the metadata are validated in
  `register()` (a bad option fails `Application.create`). Instrumentation never changes the outcome
  of a request or method: a recording failure is reported once as a process warning and swallowed.

### 9.5 OpenAPI (`@znight/openapi`)

The compiler extension (`@znight/openapi/compiler`, RFC 0002) reads the data stored by
`@znight/http/compiler` (`graph.extensions`: routes, parameters with their coercion plans and
`defaultValue`, uploads, `sse`, effective metadata and groups), the JSDoc (`doc`), the decorator
type arguments (`typeArgs`) and the type shapes of the compiler (`ctx.types.shape()`, §6.5), and
generates `metadata.extensions.openapi` (format 1). Custom parameters (`source: 'custom'`, RFC
0010) are not request parameters: they are left out of `parameters` and `requestBody` (a decorator
reading a header or a cookie is documented with `@ApiHeader` / `@ApiSecurity`). Everything is JSON
except the `schema` values of the slots (Standard Schemas imported by the generated module):

```ts
interface OpenApiMetadata {
  version: 1
  fingerprint: string // SHA-256 (base64url) of the section, schema values replaced by their names
  document: OpenApiDocumentTemplate // openapi '3.1.1', info, servers?, tags?, externalDocs?, security?, x-*
  operations: { controller: Token; handler; route; method; path; operation: OperationTemplate }[] // by path, then method
  components: Record<string, SchemaTemplate> // JSON Schemas of TypeScript declarations, sorted
  securitySchemes: Record<string, SecuritySchemeObject>
  schemas: { name; schema: StandardSchemaV1; io: ('input' | 'output')[]; source? }[] // converted at assembly
  errors?: { contentType: string; schema?: string } // absent with errors: false
  tagDescriptions?: Record<string, string> // JSDoc of the controllers, by default tag
}
```

- Where a schema is expected the compiler writes JSON Schema 2020-12 or a placeholder
  `{ $znight: 'schema', name, io }`; in `parameters`, `{ $znight: 'parameters', in, name, io: 'input' }`
  stands for one parameter per property of an object schema. The `$znight` key is reserved
  (ZNIGHT030).
- Inference (normative summary): one operation per route and method (`@All`: GET, POST, PUT, PATCH,
  DELETE; automatic HEAD / OPTIONS are not documented); `:id` → `{id}`, `*` → `{wildcard}`
  (`{wildcard_1}` when the path has a `:wildcard` parameter, `{wildcard_2}` when it also has
  `:wildcard_1`, and so on); paths never contain the HTTP prefix. Routes of one path whose
  templates differ only by their parameter names (`/books/:id`, `/books/:bookId`) are documented
  under one template, OpenAPI forbidding two templates of one path: the first in code-point order,
  or the template of a whole-path `@Param(S)` schema (such operations keep theirs), the path
  parameters renamed by position, with a ZNIGHT035 warning. Parameters from `@Param` / `@Query` /
  `@Headers` / `@Cookie` / `@SignedCookie` (`in: cookie`) with the schema of their coercion plan and default value, or the
  **input** schema of their Standard Schema. Request bodies from `@Body(S)` / `@Validate(S)` (input
  schema) or the declared type, uploads as `multipart/form-data`.
- Success response (normative summary): the status is `@HttpCode`, else 201 for POST, else 200
  (204 when nothing but `void` / `undefined` / `never` is returned). The annotated return type
  (`Promise` unwrapped) is read member by member: `HttpResponse<T>` members are documented as `T`
  (`HttpResponse<A> | HttpResponse<B> | C` as `A | B | C`, repetitions removed) and make the status
  dynamic, so `@ApiResponse` may declare other 2XX statuses; an `undefined` member adds an empty 204
  response (not on POST nor with `@HttpCode`; `@ApiResponse(204)` is then accepted). The media
  types are the serialiser's: strings, string literals and string enums are `text/plain`, the other
  members `application/json` (a mixed union such as `string | null` gets both media types, each with
  its members); schema output aliases such as `z.output<typeof S>` give the **output** schema;
  a single bytes, `Blob` or stream type (or `HttpResponse<FileBody>`) is
  `application/octet-stream`; `@Sse` routes and a single `AsyncIterable` are `text/event-stream`
  with `x-znight-event-schema`; `HttpResponse<SseBody>` (`HttpResponse.sse()`) is a 200 (even on
  POST, unless `@HttpCode`) `text/event-stream` response (an event stream or another body:
  ZNIGHT031). A body on a bodyless status (`@HttpCode(204)`, `304`, 1xx) is a ZNIGHT035 error and
  the content is dropped; `HEAD` operations never have content. No annotation, `unknown`, a bare
  `HttpResponse`, a Web `Response` or `@Res()` is ZNIGHT031 unless `@ApiResponse` documents it.
  Standard errors: 400 on routes that coerce or validate, 413 on routes reading a body, 415 on
  upload routes, `HttpErrorBody` for declared 4XX / 5XX responses without schema.
- Components (compile time): a named declaration is named after it, a generic instantiation after
  the names of its arguments (`Page<Book>` → `Page_Book`); an argument that does not name itself
  (an object literal, a tuple, an opaque type, a generic reference) adds the first 8 hexadecimal
  characters of the SHA-256 of the instantiation key (`Page<{ id: string }>` →
  `Page_object_1a2b3c4d`), and so does an instantiation whose name another instantiation of the
  same declaration already has (`Box<Book[]>`, `Box<BookArray>`). Once every operation is built,
  a declaration named like a Standard Schema slot is ZNIGHT034 whatever the route order, except a
  declaration merged with the schema it is inferred from (`const User = z.object(…)` and
  `interface User extends z.infer<typeof User> {}`: one identity), documented by the schema (its
  output variant). A union of objects with a required string literal property of distinct values is a
  `oneOf`, with a `discriminator` (and its `mapping`) only when every member is a named component
  (tools would read the values as component names otherwise). A `bigint` first met in a request
  (warning) is reported again as an error when a response returns it.
- Security, first rule that applies: `@ApiSecurity` of the route, of the controller, the first
  `decisions` entry whose route decorator is in the effective metadata (`scopes: 'value'` turns a
  static string array value into scopes), else the document `security`.
- Diagnostics ZNIGHT030–036 (§4.8). The extension never runs application code.

`buildOpenApiDocument(metadata, options?)` (normative, pure, async) assembles the document: (1)
converts each schema slot with the first converter that answers (the `converters` option, then
Standard JSON Schema, then the `@valibot/to-json-schema` fallback, its options passed as
`libraryOptions`), input and output separately; dates are `date-time` strings in responses (Zod
`z.date()`, Valibot `v.date()`: `Date.prototype.toJSON`) and for coerced Zod dates in requests
(`z.coerce.date()`); failures are collected into one ZNIGHT037 (or `{}` and a warning with
`unrepresentable: 'warn'`); (2) names the converted schemas: each one is split into its root and
its `$defs` / `definitions` (at any depth), hoisted into `components.schemas` with every local
reference rewritten (`#` is the document in OpenAPI). A definition with a library id
(`.meta({ id: 'Address' })`) is named after it; anonymous definitions (Zod's `__schemaN` of a
recursive schema) are scoped to their slot (`Tree_schema0`); a root that only references one
definition (`{ $ref: '#/$defs/X' }`) is unwrapped when X is anonymous or named after the slot (a
root `.meta({ id })` equal to the export name), and stays an alias of X otherwise. Every name, slot
or definition, gets an `XInput` variant when its input and output JSON Schemas differ, directly or
through a definition it references (propagated to a fixed point); two different schemas of one io
under one name (or a clash with a TypeScript component) are ZNIGHT034; (3) adds the standard error
components; (4) replaces the placeholders: a property of a whole-object parameter schema that an
explicit parameter or another expansion of the operation already documents (same location and
name, header names case-insensitive) is dropped, with one ZNIGHT035 warning; (5) builds the
operations and applies `filter`, pruning unreferenced components; (6) builds the root (`info`
merged with the option, `servers`: the option, else the declared servers, else
`[{ url: prefix }]`, plus `x-znight-fingerprint`) and applies `transform`; (7) deep-freezes it and
serialises `json` (`JSON.stringify(document, null, 2)` plus a newline). It returns `{ document,
json, warnings, stats }`. The same function runs at boot, in `znight openapi` and in tests, so the
served document and the emitted file are byte-identical.

`OpenApiPlugin.configure(options | (container) => options)` (name `openapi`):

- `register` provides the `OpenApi` external (singleton: `document()`, `json()`, `yaml()`,
  `operations`); `initRoots()` returns the classes of the `guards` option.
- It serves its routes as **plugin routes** of `HttpPlugin` (`httpRoutes`, §9.1; no `http` plugin:
  ZNIGHT030): `path` (`/openapi.json`), `yaml` (optional peer `yaml`), and, only when `ui` is given
  (`'scalar'`, `'swagger'` or `{ scalar | swagger: config }`; it has no default, and omitted or
  `false` registers neither the page nor the asset route), the UI page at `uiPath`
  (`/docs`, Scalar or Swagger UI, both optional peers that are never bundled: local assets under
  `${uiPath}/_assets/` or a pinned CDN with Subresource Integrity, `assets: 'auto' | 'local' | 'cdn'`)
  with its own
  `content-security-policy` (inline script allowed by hash, CDN assets allowed by their exact URL,
  never the CDN origin, `connect-src` limited to the origins of
  the served document's servers, their variables expanded with their `default` and `enum` values
  (a URL still templated is left out), in every build mode: with `'first-request'` the first request of
  the page builds the document; when the build fails, the page allows the declared servers, static
  or from the `servers` option, and is not cached). The installed UI package is found from
  `@znight/openapi`, then from the working directory, through `<package>/package.json` when it
  resolves, else in the `node_modules` directories of the resolution paths (the manifest `name`
  checked), so a package whose exports map hides its manifest (`@scalar/api-reference`) is found on
  Node.js as on Bun. The routes take `meta` (route decisions, checked by the ZNIGHT023 boot check)
  and `guards`, and are listed with `source: 'openapi'`.
- The document is built in `onBootstrap` (`build: 'boot'`, a failure fails the boot) or on the first
  request (`'first-request'`: one shared promise, retried after a failure); with
  `document: { file }` it serves a prebuilt file instead (its `x-znight-fingerprint` differing from
  the metadata's is a ZNIGHT030 warning). The runtime options apply to a file as to a build:
  `filter` (operations matched by path and method, an operation unknown to the metadata kept; empty
  paths, unused tags and unreferenced components pruned), `info`, `servers`, else `[{ url: prefix }]`
  when the file declares no servers, then `transform`; the file is served byte for byte when none
  of them applies. Under an HTTP prefix, a file without `servers` is a ZNIGHT030 warning (emit it
  with `znight openapi --prefix` or `znight build --openapi-prefix`), and relative servers of the
  file that do not end with the prefix are one too. Bodies are precomputed bytes with a strong ETag
  (`if-none-match` → 304, `HEAD` included) and `cache-control` (`no-cache`). `enabled: false` serves
  and builds nothing.
- Emission (`@znight/openapi/emit`, used by `znight openapi`, `znight build --openapi` and the
  `openapi()` Vite plugin of `@znight/openapi/vite`): compiles the application like `znight
  generate`, loads the generated module in a child process (Bun: the compiler preload; Node.js: a
  Vite server in middleware mode) without instantiating anything (`NODE_ENV` defaults to
  `production`), runs `buildOpenApiDocument` (with the HTTP `prefix` of the options: `znight openapi
  --prefix`, `znight build --openapi-prefix`, `openapi({ prefix })`, so that the file has the
  `servers` of the served document) and writes the outputs atomically, only when they changed.
  `check: true` never writes and reports stale or missing outputs; `check: [...]` checks only the
  listed outputs (relative to the root, each one an output, ZNIGHT030 otherwise) and writes the
  others. With `check`, the Vite plugin checks the outputs outside `build.outDir` (the committed
  files) and always writes those inside it (build artifacts, emptied by every build), with a
  warning when that leaves nothing to check. `@znight/openapi/testing` exports
  `validateResponse(document, { method, path, response })` (optional peer `@cfworker/json-schema`).

### 9.6 Schedule (`@znight/schedule`)

The compiler extension (`@znight/schedule/compiler`, RFC 0004) owns `#Cron`, `#Interval` and
`#Timeout`, validates every literal with the runtime's own cron engine and duration parser
(import-free modules, §2), declares each host with `AnalyzeContext.addRoot()` (a singleton when
nothing else registers it; recorded in compiled libraries, §6.4) and generates
`metadata.extensions.schedule`:

```ts
interface ScheduleMetadata {
  jobs: ({
    name: string
    token: Token // the host
    method: string
    overlap?: 'queue' | 'allow' // absent: 'skip'; never on timeouts
    lock?: boolean // absent: the plugin rule
    maxDuration?: number // ms
    enabled?: false
    invoke: (host, ctx: JobContext) => unknown // (c: Host, j: JobContext) => c.method(j)
  } & (
    | { kind: 'cron'; cron: string; timeZone?: string; runOnStart?: true } // as written, whitespace collapsed
    | { kind: 'interval'; every: number; runOnStart?: true } // ms
    | { kind: 'timeout'; delay: number } // ms after the scheduler started
  ))[] // sorted by name; options equal to their default are omitted
}
```

`SchedulePlugin.configure(options | (container) => options)` (name `schedule`; options `enabled`,
`timeZone` (`'UTC'`), `lock` (a `ScheduleLockStore` or `{ store, keyPrefix?, ttl?, owner? }`), `jobs`
(overrides by name: `enabled`, `cron`, `timeZone`, `every`, `delay`, `overlap`, `lock`,
`maxDuration`), `drainTimeoutMs` (4 000), `clock`):

- `register` provides `SchedulerRegistry` (singleton) and `JobContext` (request-scoped);
  `initRoots(context)` returns the hosts of `context.metadata.extensions.schedule`.
- `onBootstrap` validates the options and the section (it may be hand-written: shapes, names,
  expressions, zones with the runtime's `Intl`, host tokens: ZNIGHT001 naming the job), applies the
  overrides (ZNIGHT040 for another kind, ZNIGHT042 with a suggestion for an unknown name), checks
  the locks (ZNIGHT043), resolves the singleton hosts and binds the registry, usable from then on
  (before: ZNIGHT021). An instance serves one running application at a time (ZNIGHT004).
- `onReady` arms the scheduler when `enabled` (jobs never run against a half-started application),
  runs the `runOnStart` jobs and logs the next occurrence; its timer keeps the process alive.
- **Occurrences** (normative): one timer for every job, capped at 60 s and resynchronised with the
  wall clock, a heap ordered by time then name, indexed by job (at most one entry per job: `remove`,
  `pause` and `reschedule` take it out at once, so nothing retains a removed job until its old
  deadline). A cron job fires at the first matching wall-clock
  second after the previous occurrence, in its zone (an IANA name, `UTC`, `local` read once at boot,
  or a fixed offset, kept as written): a local time skipped by a DST gap fires once at the first
  instant after the gap (also when the search starts in the last second before it), and `matches()`
  agrees with `next()`: the end of a gap is an occurrence of the wall times it skips; a repeated
  local time fires at its first occurrence only, unless the hour field matches every hour. Day of
  month and day of week are OR-ed when both are restricted. In the day of week, `a/s` runs up to
  Saturday and `7/s` is Sunday alone; `SUN` closing a range is 7 (`FRI-SUN`) except after Sunday
  (`SUN-SUN`, `0-SUN`: Sunday, like `0-0`). Occurrences before 1970 are computed like any other
  (`next()`, `nextRuns()`, `matches()`). Zones are shared by the identifier `Intl` resolves a name to
  and only the last 256 spellings are remembered, so zone names from user input keep memory
  bounded; Impl.: a zone caches the transitions of its last 128 years used, so dates from user
  input keep it bounded too. Intervals fire at the multiples of `every` since the Unix epoch; a timeout fires once,
  `delay` after the scheduler started. A late wake-up runs a job once, for its latest missed
  occurrence; an occurrence never runs twice in a process.
- **A run**: the overlap policy first (`skip`: outcome `skipped`; `queue`: one pending run, the
  latest occurrence; `allow`: concurrent, implies no lock), then the lock, then a new container scope
  seeded with its `JobContext` (`job`, `runId`, `trigger`, `scheduledAt`, `startedAt`, `previous`,
  `signal`), where request-scoped and transient hosts are created and disposed, and
  `hooks.run('schedule:run', event, invoke)` (§8.3); every occurrence is then emitted.
  `maxDuration` aborts `ctx.signal` with a `JobAbortedError` (ZNIGHT044, `reason: 'timeout'`)
  without freeing the slot. `HttpContext`, `RequestId` and `InboundMessage` do not exist in a run.
  A run **starts** when its job is called. Once its lease is acquired, and again when the hook
  wrappers call `next()` (both may wait), a run is dropped when its signal was aborted, the
  scheduler is stopping or disposed, the job was removed, or it was paused (manual runs excepted):
  outcome `skipped` (with `aborted` when its signal was aborted), logged at `debug`, its lease
  released (its job never started), and no timer is armed after the dispose. `pause()` also drops
  the queued occurrence of an `overlap: 'queue'` job, unless a queued `trigger()` waits for it (it
  then runs). A dropped queued occurrence (pause, remove, stop) is emitted with outcome `skipped`
  and trigger `queued`, recorded as `lastRun` and logged at `debug`.
- **Locks** (normative): with a store, jobs are locked unless `lock: false` or `overlap: 'allow'`.
  `acquire(key, { owner, occurrence, ttlMs })` MUST grant a lease only when no lease is live **and**
  no later-or-equal occurrence of the key was claimed (occurrence fencing: clock skew between
  instances never runs an occurrence twice); a refusal is the outcome `not-acquired`. The lease is
  extended every `ttl / 3`, one extension at a time, the first one at most halfway between the
  start of the run and `ttl` after the claim call (so a slow `acquire()` does not lose a healthy
  lease); it is lost when `extend()` answers `false`, or
  `ttl` after the call of the last successful extension, even while an extension hangs (a
  partitioned client queuing commands): the run is then aborted (`lock-lost`). A store failure
  fails closed (outcome `failed`, no run), and so does an `acquire()` that does not answer within
  `ttl` (a lease granted later is released at once); a `release()` that does not answer within `ttl`
  is logged at `warn` and frees the job (the lease expires). `release()` keeps the occurrence
  claimed. `memoryLockStore()` serves one process; `lockStoreScenarios`
  (`@znight/schedule/testing`) is the conformance suite of a store, and the package tests a Postgres
  and a Redis recipe against it (`test/integration`, `ZNIGHT_INTEGRATION=1`).
- **Shutdown**: `onStop` disarms the timer, drops queued runs, aborts every running run's signal at
  once (`shutdown`) and waits up to `drainTimeoutMs`; runs still in flight are abandoned (logged):
  their leases are neither released nor extended (a run whose job had not started yet, still
  waiting for its lease, is dropped at once, without waiting for the store, and releases a lease
  that comes later). A `stop()` called from inside a run does not wait for it. `onDispose` clears the timers and unbinds the registry; without a previous `onStop` (a
  failed start), it also aborts the runs in flight (`shutdown`): their lease is no longer extended
  nor watched, and is released when the run settles. List
  `SchedulePlugin` before `HttpPlugin`: plugins stop in reverse order, so HTTP drains first.
- `SchedulerRegistry`: `jobs()`, `get(name)`, `has(name)`, `addCron` / `addInterval` /
  `addTimeout(name, schedule, handler, options?)` (validated at once: ZNIGHT040, ZNIGHT041,
  ZNIGHT043), `remove(name, { abort? })` (runs not started yet are dropped, a running run goes on
  unless `abort`), `trigger(name)` (the whole pipeline, its own scope, even
  with `enabled: false`; resolves with the `JobRunResult`, never rejects for a job failure),
  `runDue(at)` (below), `idle()`;
  each `ScheduledJob` has `pause()`, `resume()`, `reschedule()` (same kind; a timeout is armed
  again at `max(now + delay, last occurrence + 1 ms)`, also from its own run, and a `done` job is
  scheduled again), `trigger()`, `nextRun`, `lastRun`, `nextRuns(count)`. Reschedules and dynamic
  jobs are not persisted.
- **External schedulers (normative, RFC 0016).** `runDue(at)` runs every cron job in state
  `scheduled` whose schedule, in its own time zone, has an occurrence in the minute of `at`
  (`[minute, minute + 60 s)`; the first one when the job has a seconds field), through the whole
  pipeline, with `trigger: 'schedule'` and the occurrence as `scheduledAt`. It MUST work without
  `app.start()` and with `enabled: false`. Paused and disabled jobs, intervals and timeouts are
  left out. An occurrence that already ran in the process, or older than the last one, is `skipped`
  (logged at `debug`). It resolves with one `JobRunResult` per due job, sorted by name, and never
  rejects for a job failure; it rejects with ZNIGHT021 when the scheduler is not bootstrapped or
  stopping, and with ZNIGHT040 for an invalid date.
- `parseCron(expression, { timeZone? })` (`next`, `nextRuns`, `matches`) and `parseDuration` expose
  the engine (ZNIGHT040 as `InvalidScheduleError` with `field`, `start`, `end`). `next`, `nextRuns`
  and `matches` MUST reject an instant outside the `Date` range (±8.64e15 epoch ms) with ZNIGHT040,
  and the search MUST stop at the end of that range.
  `@znight/schedule/testing` exports `createTestClock(start?, { settleTimeoutMs? })` (virtual time:
  `advance`, `advanceTo`, waiting for the runs it starts, real I/O included; a run that makes no
  progress for `settleTimeoutMs` of real time, default 1 000, is not waited for again during that
  call), `createJobContext()` and `lockStoreScenarios`.

### 9.7 GraphQL (`@znight/graphql`)

The compiler extension (`@znight/graphql/compiler`, RFC 0005) owns `#Resolver`, `#Query`,
`#Mutation`, `#Subscription`, `#ResolveField`, `#Args`, `#Parent`, `#Ctx`, `#Info`, `#Loader`,
`#UseGuard` and `#scalar` (§5). It only `import type`s from `@znight/compiler`, never imports
`graphql`, `dataloader` nor its runtime entry, and of `@znight/http` imports only the runtime-free
`@znight/http/compiler` (`readRouteMeta`, `effectiveRouteMeta`, `requiredRouteGroups`; enforced by
`tests/boundaries.test.ts`). In schema-first mode only, it loads lazily (`createRequire`, on the
first schema-first compile) the build-time modules of graphql-js: `graphql/language`,
`graphql/type` and `graphql/utilities`, never the `graphql` root entry nor `graphql/execution`
(RFC 0007 §7; graphql is a required peer). Code-first compiles never load graphql-js. Modules shared by both sides are import-free: the SDL printer
(`sdl.ts`), type references (`type-ref.ts`), names (`names.ts`), the metadata types (`metadata.ts`)
and `GraphQLException` (`errors.ts`).

- **`analyzeClass`** registers each `@Resolver` class as a provider (`{ scope }`, singleton by
  default), checks its field methods and parameters (ZNIGHT005, ZNIGHT062), binds `@UseGuard`
  classes and `Loader<L>` types with **lazy** edges (§6.5: they count for ZNIGHT019 and `prune`, not
  for ZNIGHT003) and reads route decorators with `readRouteMeta` / `effectiveRouteMeta` (method
  decisions replace class decisions per group). A `@Resolver` in library mode (`library: true`) is
  ZNIGHT062: the schema needs the sources.
- **`validate`** builds the schema model from the root fields, walking every reachable type through
  the type shapes API (`ctx.types.shape()`, members `'instance'`), memoised per compile by
  `graph.extensions`. It MUST apply the mapping below and report every diagnostic of §4.8
  (ZNIGHT060 to ZNIGHT065, and ZNIGHT023 for a root field without a decision of a required group),
  with the path from the root field as related information.
- **`generate`** emits `metadata.extensions.graphql` with the builders (omitted when the application
  has no resolver) and, when the option `sdl` is a path, the SDL followed by one newline through
  `GenerateContext.emitFile` (§6.5).
- **Options**: the default export is the extension with default options; `configure({ sdl?,
  number?, schema? })` returns a configured copy (options accumulate), which replaces the
  discovered extension when listed in `extensions` (§6.5). `sdl`: `false` (default) or a relative
  path; `number`: `'Float'` (default) or `'Int'`; `schema`: `false` (default, code-first) or a glob
  or a non-empty list of globs relative to the root (schema-first, below). An invalid option is a
  `TypeError`.

**Mapping (normative).** Output position: resolver return types (`Promise<T>` unwrapped) and fields
of object types; input position: arguments and fields of input types.

| TypeScript                                                                                       | GraphQL                                                 | Position          |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ----------------- |
| `string` / one string literal, `boolean` / `true` / `false`                                      | `String`, `Boolean`                                     | both              |
| `number` / one number literal                                                                    | `Float`, or `Int` with `number: 'Int'`                  | both              |
| `ID`, `Int`, `Float` (aliases, by identity)                                                      | `ID`, `Int`, `Float`                                    | both              |
| `Date`, `bigint`, `JSONValue` (by identity)                                                      | built-in scalars `DateTime`, `BigInt`, nullable `JSON`  | both              |
| the `T` of an exported `scalar<T>(name, definition)` (by alias identity, else by type)           | scalar `name`                                           | both              |
| `enum`; named alias of a union of string literals                                                | enum (member names → member values; literals, in order) | both              |
| class, interface, named alias of an object, intersection or utility type of an object type       | object type (output) or input object type (input)       | both, never both  |
| generic instance without alias                                                                   | named `<names of the type arguments><Name>`             | both              |
| named alias of a union of object types                                                           | union                                                   | output            |
| arrays (`T[]`, `readonly T[]`, `Array<T>`, `ReadonlyArray<T>`); `Set`, `ReadonlySet`, `Iterable` | `[T]`                                                   | both; sets output |
| `AsyncIterable<T>`, `AsyncGenerator<T>`, `AsyncIterableIterator<T>`                              | the field type `T`                                      | `@Subscription`   |
| `T \| null`, `T \| undefined`, `?`                                                               | nullable `T` (otherwise non-null, list items included)  | both              |

Anything else is ZNIGHT060. Fields are the public non-static properties (constructor parameter
properties included), getters (output only) and inherited members, in declaration order (base
members first), without methods, function-typed members, `#private` / `private` / `protected`,
symbol or computed keys and `@gqlHidden` members. A type's name is its declaration name, the alias
the annotation goes through, or `@gqlName`; nothing is case-converted; root, specified scalar,
`__`-prefixed and invalid names, and two identities with one name, are ZNIGHT061. Union
discriminators are chosen in this order: every member an exported class (`instanceof`, subclasses
first), `__typename`, a property with a distinct literal value per member; none is ZNIGHT064.
JSDoc gives `description`, `@param`, `@deprecated`, `@default`, `@gqlHidden`, `@gqlName`.

**Schema-first (RFC 0007, normative).** With `schema`, the `.graphql` files are the schema and the
TypeScript types are only checked against them; the two modes never mix (JSDoc, `@gqlName`,
`@gqlHidden`, `@default` and `number` are ignored).

- `validate` reads the files with `ValidateContext.inputFiles(schema)` (§6.5; none is ZNIGHT067),
  parses each with `graphql/language` (a syntax error is ZNIGHT067 at its position), checks the
  merged document (one definition per type, unique fields, values and arguments across extensions,
  known types and directives, directive locations, arguments and repetitions, extensions of a
  defined type of the same kind, one `schema` definition and one type per operation: ZNIGHT067
  with suggestions; files without definitions are skipped, and the `sdl` artifact is never read
  back), builds it with `buildASTSchema` and validates it with
  `validateSchema` (each error a ZNIGHT067 at its first AST node, the others related).
- A custom directive definition is a ZNIGHT067 warning (once), unless its name is listed in the
  `ignoredDirectives` option; the directive and its uses are left out of the served schema. `@oneOf` inputs are ZNIGHT067. A scalar binds the `scalar<T>()`
  declaration of its name (its description and `@specifiedBy` come from the SDL and are emitted in
  the metadata with `sdl: true`, replacing the definition's, absent ones included); without one, `DateTime`, `BigInt` and `JSON` are the built-in scalars (a description
  or another `@specifiedBy` on them is a ZNIGHT067 warning) and any other is ZNIGHT067.
- **Binding** (by name): `@Query`, `@Mutation`, `@Subscription` bind the field of the query,
  mutation or subscription root type (`schema { ... }` names included) named by the decorator or
  the method; `@ResolveField` binds the field of the object type named by `@Resolver('Type')`
  (ZNIGHT062 without it). ZNIGHT068: a root field no method names, a method naming no field (with
  a suggestion, or the root type declaring it), `@Resolver('X')` naming no type, an interface, a
  non-object type, or a root type holding `@ResolveField`s, `@Args('x')` naming no argument. Two
  methods bound to one field are ZNIGHT061. A method with an analysis error still counts as
  binding its field.
- **Conformance**: types are read through type shapes (`members: 'instance'`, the `T` of
  `scalar<T>()` kept). From every binding, the return type (`Promise<T>` unwrapped; the item type of
  the async iterable of a `@Subscription`, ZNIGHT062 when it returns none), the `@Args` parameters
  (not those validated by a Standard Schema) and the `@Parent()` type are compared with the SDL,
  following the fields without resolver through the properties of the TypeScript types (each SDL
  type and TypeScript declaration once). Output positions MUST be assignable: `T!` rejects `null`,
  `undefined` and optional properties; lists accept arrays, tuples, `Set`, `ReadonlySet`,
  `Iterable`; `String` strings, string literals and enums, branded strings; `ID` those and numbers;
  `Int` / `Float` numbers, number literals and enums, the aliases; `Boolean` booleans; `DateTime`
  `Date`; `BigInt` `bigint` and numbers; `JSON` anything; a custom scalar its `T` (the `T` of
  another declaration is accepted for `String` and `ID` only); an enum literals and enums whose values
  are SDL value names; an object type an object type with a conforming property for every field
  without resolver (a missing one is ZNIGHT068 at the SDL field); an abstract type each TypeScript
  member matched to a possible type by its `__typename` literal, else by its name (or, for an
  interface, a TypeScript type named like it, checked against its fields). Input positions MUST
  accept every value: a nullable argument or input field without default MUST accept `undefined`,
  one with a default `null` or `undefined`, a nullable list item `null`; `[T]` needs an array; a scalar a type accepting all its
  values (no literals); an enum every value; an input object an object type whose properties are
  fields of the input. `any`, `unknown`, opaque types and missing annotations are not checked.
  Each mismatch is one ZNIGHT068 on the TypeScript annotation, the SDL definition related.
- **Model**: every named type of the schema except introspection types, specified scalars and
  custom directives, sorted by name; fields, arguments, values and input fields in SDL order
  (extensions after the definition, files in path order); defaults as external values
  (`valueFromASTUntyped`); enum values `{ name, value: name }`; union members sorted; object and
  interface types with their `interfaces`. `nullAsUndefined` is set on a nullable argument or input
  field when every TypeScript type reading it accepts `undefined` but not `null` (mixed uses are
  ZNIGHT068). Abstract types use the `class` discriminator, listing every exported class the
  resolvers return for them (the runtime falls back to `__typename`), else `typename`; a member
  that is neither a class nor declares `__typename` is ZNIGHT064 (an optional `__typename`
  passes: the value must carry it at runtime). The SDL artifact and `schemaHash` are printed from the
  model.

**Metadata.**

```ts
interface GraphQLMetadata {
  version: 1 // GRAPHQL_METADATA_VERSION
  schemaHash: string // first 16 hex characters of the SHA-256 of printSdl(section) (no trailing newline)
  roots: { query: string; mutation?: string; subscription?: string }
  types: GraphQLTypeDefinition[] // every named type except the specified scalars, sorted by name (code units)
  groups?: Record<string, { keys: string[]; required: boolean }> // required groups, or groups of several keys
}

type GraphQLTypeDefinition = { name: string; description?: string } & ( // no description on built-in scalars
  | { kind: 'object'; interfaces?: string[]; fields: GraphQLFieldDefinition[] } // interfaces: schema-first
  | { kind: 'interface'; interfaces?: string[]; fields: GraphQLFieldDefinition[]; discriminator: GraphQLDiscriminator } // schema-first; fields without resolver
  | { kind: 'input'; fields: GraphQLInputFieldDefinition[] }
  | { kind: 'enum'; values: GraphQLEnumValueDefinition[] } // { name, value: string | number, description?, deprecationReason? }
  | { kind: 'union'; members: string[]; discriminator: GraphQLDiscriminator } // members sorted
  | { kind: 'scalar'; builtin: true } // DateTime, BigInt, JSON
  | { kind: 'scalar'; scalar: ScalarDefinition<unknown> | GraphQLScalarType; specifiedByURL?: string; sdl?: true } // imported from user code; description and specifiedByURL win over the definition's; with sdl (schema-first) they replace them, absent ones included
)

interface GraphQLFieldDefinition {
  name: string
  type: string // canonical graphql-js type reference: 'Book!', '[Book!]!'
  description?: string
  deprecationReason?: string
  args?: GraphQLArgumentDefinition[]
  resolver?: GraphQLResolverBinding // absent: graphql-js default resolver
}

interface GraphQLArgumentDefinition /* = GraphQLInputFieldDefinition */ {
  name: string
  type: string
  description?: string
  deprecationReason?: string
  defaultValue?: unknown // external value: JSON-compatible, enum values by GraphQL name
  nullAsUndefined?: true // the TypeScript type does not accept null
}

type GraphQLDiscriminator =
  | { by: 'property'; property: string; values: Record<string, string> } // literal (as a string) → member
  | { by: 'class'; classes: [Class, string][] } // subclasses first
  | { by: 'typename' }

interface GraphQLResolverBinding {
  token: Token
  method: string
  operation: 'query' | 'mutation' | 'subscription' | 'field'
  guards: Token[] // class @UseGuard, then method @UseGuard
  meta: Record<string, unknown> // effective route metadata; {} when none
  loaders?: Token[] // informational
  context?: true // custom parameters: the pipeline passes the ResolverContext (RFC 0010)
  paramResolvers?: Token[] // class resolvers of custom parameters, in order of first use
  invoke(resolver, parent, args, context: GraphQLContext, info: GraphQLResolveInfo, f?: ResolverContext, x?): unknown
}
```

**Contract rules (normative).**

- Data, not code, except `invoke` and the imported scalar definitions and discriminator classes.
  `invoke` only maps arguments: `@Args('x')` → `a['x']`, `@Args()` → `a`, `@Parent()` → `p`,
  `@Ctx()` → `c`, `@Info()` → `i`, `@Loader()` → `c.loader(token)`; unused middle parameters are
  `_`-prefixed and trailing ones omitted. A Standard Schema argument is `const vN =
  validateArgs(S, value, label)` (`@znight/graphql`; `label` the argument name or `'arguments'`);
  the arrow calls the method synchronously unless `isThenable(vN)` (`@znight/http`), and only then
  resumes in an `async` arrow. `validateArgs` MUST return synchronously for a synchronous schema and
  throw a `GraphQLException` `BAD_USER_INPUT` with `extensions.issues: [{ path, message }]`.
- **Custom parameters** (RFC 0010, §8.6): a parameter decorated with a custom parameter decorator
  that has a `graphql` resolver. The binding gets `context: true` and, for class resolvers,
  `paramResolvers` (tokens in order of first use); `invoke` gains `f` (the field's
  `ResolverContext`, not read by a class resolver whose `resolve()` takes no parameter) and `x`
  (the resolver instances), each declared only when used. The argument is
  `(D.resolvers.graphql as ParamFunctionOf<typeof D, 'graphql'>)(f, data)` or `x[i].resolve(f,
  data)` (data left out when the class's `resolve` declares one parameter, §8.6), evaluated like a
  validated argument (`const vN`, `isThenable` fallback). The pipeline builds the `ResolverContext`
  only for such fields, sharing the guards' instance when the field has guards, and passes the
  resolver instances (one frozen array at boot for singletons, resolved in the operation scope
  otherwise). Custom parameters are not GraphQL arguments: the code-first builder ignores them and
  the schema-first conformance skips them. A resolver error fails the field like a method error
  (`errors[]`, or the result mapper of RFC 0008).
- Fields: declaration order, base members first; a `@ResolveField` of the same name replaces the
  property in place (same GraphQL type, ZNIGHT061 otherwise), others are appended by resolver token
  then source order. Enum values in declaration order. Statically evaluable defaults (`@default`,
  parameter defaults) are emitted as `defaultValue`; an argument with such a default is non-null
  with a default, one with a default the compiler cannot evaluate is nullable with
  `nullAsUndefined`.
- `printSdl()` (`sdl.ts`) MUST print what graphql-js 17 `printSchema()` prints for the schema the
  runtime builds from the same section (interfaces and `implements` included); `schemaHash` and the
  SDL artifact derive from it. Code-first never emits interfaces, so its sections are unchanged.
- Determinism: byte-identical output in `build` and `serve`, on every OS, from sources or `dist`.

**Runtime.** `GraphQLPlugin.configure(options | (container) => options)` (name `graphql`; options
`path` (`'/graphql'`), `http` (`false` or `{ meta, guards, bodyLimit = '100kb', get = true }`),
`guards`, `errorMappers`, `resultMappers` (RFC 0008), `exposeErrors` (`false`), `introspection`
(`NODE_ENV !== 'production'`), `graphiql` (`NODE_ENV === 'development'`; with a driver, the driver's IDE), `limits` (`maxTokens`
2 000, `maxDepth` 12, `maxAliases` 30, `maxDirectives` 50, each `false`-able), `documentCache`
(1 000), `subscriptions` (`false` or `{ maxActive = 10 000, bufferSize = 100, heartbeat?,
maxDuration? }`), `pubsub`, `enforcement` (`'error'` | `'warn'`), `driver` (a `GraphQLDriver`,
below; absent: the built-in transport); unknown keys and invalid values are ZNIGHT066):

- `register` refuses a second running application (ZNIGHT004), validates static options and checks
  that a plugin named `http` exists unless `http: false` (ZNIGHT066), declares `GraphQLContext`
  (request external) and registers `PubSub` (the `pubsub` option, or a `MemoryPubSub` the plugin
  owns; a deferred delegate when options are a function) and the plugin. `initRoots(context)`
  returns the classes of `guards`, `errorMappers` and `resultMappers` and the resolver, guard and
  loader tokens of the section (§10).
- `httpRoutes(context)` (`PluginHttpRoutes`, §9.1) returns the routes of the driver with
  `http.meta` and `http.guards`, and `http.bodyLimit` on the routes that are not `GET`/`HEAD`; `[]`
  with `http: false` or a driver without `routes`. The built-in transport's are `POST` on `path`,
  and `GET` when `http.get` or `graphiql` is on, both named `handle`. Handlers read the runtime
  lazily.
- `onBootstrap` resolves the options, checks the section structurally (version, roots, names,
  kinds, type references and positions, bindings, interfaces (an interface field has no resolver),
  discriminators, scalars, groups), builds the
  schema with graphql-js constructors (every type in metadata order, defaults as
  `default: { value }`), validates it, and reports every problem in **one** ZNIGHT066 error. It
  resolves singleton resolvers, guards and mappers once (others per call, in the current scope),
  builds one resolve function per resolver-backed field, and runs the RFC 0001 enforcement check
  on the guard chain of every field with a decision (ZNIGHT023, or a warning with
  `enforcement: 'warn'`): as for HTTP routes, `known` also holds the groups enforced by the guard
  classes of the application (the classes of `metadata.providers` with a `canResolve()` or
  `canActivate()` method, in a GraphQL chain or not), so that a decision of a group only an
  HTTP-only guard enforces is reported, with a hint naming those guards. At run time only `true`
  (or a promise of `true`) lets a field through, as for HTTP and message guards: any other value is
  `FORBIDDEN`. A guard class without `canResolve()` is ZNIGHT066; a global guard or
  mapper class that is not a provider is ZNIGHT001. The `types` of every result mapper (a class's
  `static types`, an instance's `types` property or its class's) MUST be a non-empty array of names of
  object types of the section, ZNIGHT066 otherwise (every problem in one error).
- `onStart` logs `GraphQL endpoint ready` (path, types, schema hash). `GraphQLPlugin` implements
  `onHttpDrain()` (§9.1): when `HttpPlugin` starts draining, whatever the plugin order, it ends the
  subscriptions of the engine (a route-mounted driver serves them as streams `HttpPlugin` does not
  track). `onStop` aborts the plugin's signal, ends the subscriptions it owns (`plugin.subscribe()`
  and `engine.subscribe()`), then awaits `driver.stop()` for a server-mounted driver; once either
  ran, `engine.subscribe()` answers a new subscription with a `SERVICE_UNAVAILABLE` result
  (`The server is shutting down, retry later`). Requests and SSE streams of the built-in transport
  are drained and closed by `HttpPlugin.onStop` (RFC 0006: streams end without `complete`).
  `onDispose` awaits `driver.stop()` for a route-mounted driver (after `HttpPlugin` drained its
  requests: every `onStop` ran), closes the `MemoryPubSub` the plugin created and clears the
  document cache; for an application disposed without having started (no `onStop`), it first ends
  those subscriptions and stops the driver.
- **Resolver pipeline (normative, per call):** the resolver instance (the singleton, or
  `container.get(token)` in the current scope), then guards, global ones only on root fields and
  on field resolvers whose `meta` is not empty, then class and method `@UseGuard` (each resolved
  in the current scope; `false` is a `FORBIDDEN` error on that field; guards stay synchronous until
  one returns a promise), then null handling (`nullAsUndefined`, arguments and nested input
  fields: `null` → `undefined`), then `invoke`. A field without guards nor null handling MUST call
  `invoke` directly, with no extra closure nor `await`. Root subscription guards run once, when the
  subscription starts.
- **Execution:** one operation per request scope (no batching, on every driver: the Yoga driver
  refuses Yoga's `batching` and the Apollo driver `allowBatchedHttpRequests`, since the operations of
  a batch would share the request scope and its `GraphQLContext` entry); `plugin.execute()` /
  `subscribe()` run in the current scope or open one. A document is parsed with `maxTokens`,
  checked against `maxDepth` (introspection fields exempt), `maxAliases` and `maxDirectives` in one
  pass (aliases as written, and as each operation executes them: a fragment spread several times
  counts its aliases each time, memoised per fragment), then validated (specified rules, plus `NoSchemaIntrospectionCustomRule` and
  `hideSuggestions` when introspection is off); only valid documents enter the LRU document cache,
  keyed by the query text. Impl.: the cache is also bounded by size, since comments and white space
  do not count toward `maxTokens`: a text longer than 128 Ki characters (1/64 of the budget) is not kept (it is parsed
  and validated on every request), and the oldest entries go when the kept text would exceed
  8 MiB characters. The `GraphQLContext` is seeded in the scope and passed as
  `contextValue`, with the request's `ctx.signal` as `abortSignal` (Impl.: through a stand-in that
  follows `ctx.signal` only while graphql-js listens to it, from the moment the execution is pending,
  or from its start when an asynchronous `graphql:operation` wrapper delayed it, until it settles).
  Subscriptions use
  `createSourceEventStream` and `executeSubscriptionEvent` with fresh loaders per event; past
  `subscriptions.maxActive`, a subscription is rejected with 503. The source event stream MUST be
  started before the SSE response starts or `plugin.subscribe()` resolves (its first `next()` is
  requested at once, one event read ahead, the next ones on demand), so a generator resolver that
  calls `subscribe()` before its first `await` has subscribed when the client is connected; a subscription's `GraphQLContext.signal` also aborts when
  its stream ends (`return()` included), and `return()` does not wait for a source still awaiting
  an event.
- **Loaders:** per execution, `c.loader(token)` creates a DataLoader around the provider's
  `load(keys)` with its `options` (`maxBatchSize`, `cache`, `cacheKeyFn`), cached for the
  execution. A batch returning another number of values than keys fails every key with ZNIGHT065;
  a returned `Error` fails its key only.
- **Errors (normative order):** `GraphQLException` (or a `GraphQLError` thrown by user code) as is,
  rendered `{ message, locations, path, extensions: { ...extensions, code } }`, its `cause` logged
  once at `error` (with `requestId`, `coordinate`, `path` and `code`), never sent → the error mappers
  in order (`map(error, ctx)`, synchronous) → `HttpException` by status (`ValidationException` →
  `BAD_USER_INPUT` with `issues`; 400, 401, 403, 404, 409, 429 → `BAD_USER_INPUT`,
  `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `TOO_MANY_REQUESTS`; other 4xx
  `BAD_REQUEST`; 5xx masked) → masked `Unexpected error.` / `INTERNAL_SERVER_ERROR`, logged once at
  `error` with `requestId`, `coordinate` and `path` (unmasked with `exposeErrors`). The errors
  graphql-js raises while completing a resolver's value (a built-in scalar or an enum that cannot
  represent it, a list that is not iterable, an abstract type resolving to no member, a subscription
  resolver giving no event stream) are not user `GraphQLError`s: they hold the value and are masked and logged. Request errors
  carry `GRAPHQL_PARSE_FAILED`, `GRAPHQL_VALIDATION_FAILED`, `BAD_USER_INPUT`, `QUERY_TOO_COMPLEX`
  or `BAD_REQUEST` and are not logged above `debug`.
- **Errors as data (normative, RFC 0008):** a resolver-backed field _carries results_ when its
  type, without its non-null wrapper, is a union (not a list) holding an object type declared by a
  result mapper (`GraphQLResultMapper`: `toResult(error, ctx: ResolverContext)`, synchronous). This
  is decided at boot: a field that carries no result MUST keep the resolve function above, with no
  wrapper. A field that carries results gets one wrapper around its whole pipeline (resolver
  instance, guards, null handling, `invoke`): a synchronous throw is caught synchronously (a
  synchronous value stays synchronous), a promise gets one rejection handler. On an error, the
  mappers declaring a member of the field's union run in option order with the raw error (a
  `GraphQLException` included: `FORBIDDEN` for a guard returning `false`, `BAD_USER_INPUT` with
  `issues` for a Standard Schema failure); the first value that is neither `undefined` nor `null`
  and that the union's type resolution (discriminator, then `__typename`) maps to a member becomes
  the field's value, logged at `debug`. A value of another object type of the schema is skipped
  (`debug`), a value of no type is skipped (`warn`), a mapper that throws (or whose value the
  discriminator cannot read) or returns a promise is skipped (`error`, its rejection handled);
  when no mapper produces a member, the original error is rethrown and follows the order above.
  Only the field's own pipeline is concerned (an error of a child field stays the child's;
  completion errors are not caught). A value is never masked and does not count as an error for
  the hook's `outcome` and `errors`. On a root subscription field, a value produced when the
  subscription starts (guards, the method call) is a source stream of that single event (one
  `next`, then `complete`); errors of the source stream, including the body of an `async *`
  method, are not mapped.
- **GraphQL over HTTP** (GraphQL-over-HTTP draft): `POST` with `content-type: application/json`
  only (415 otherwise, or with a content encoding), no batching (400), `GET` for queries only (405
  with `allow: POST`), GraphiQL on `GET` with `accept: text/html` when enabled (its own
  `content-security-policy`). `accept` selects `application/graphql-response+json` (200, or 400
  for request errors), `application/json` (200 for every well-formed request; the default) or
  `text/event-stream` (GraphQL over SSE, distinct connections mode: `next` events then
  `complete`, through `HttpResponse.sse()` with the `subscriptions` heartbeat and `maxDuration`).
  Equal qualities prefer `application/graphql-response+json`, then `application/json`: an event
  stream serves any operation only when it has a strictly higher quality or is the only acceptable
  type, and otherwise, when acceptable, subscriptions only. A subscription without an acceptable
  event stream is a request error (400; 200 in `application/json`); an unacceptable `accept` is
  406; a body past the limit is 413 with a GraphQL error body.
- **Hook:** `graphql:operation` (§8.3) wraps every operation, and a subscription for its whole
  life, with `driver` set (`builtin` for the built-in transport and direct calls); the event is
  built only when the hook has wrappers or listeners. `outcome` is `success`,
  `partial`, `error` or `rejected` (rejected before execution). `@znight/observability` wraps it
  (spans, metrics, opt-in logs, §9.4).
- `PubSub` (abstract, `publish(topic, payload)`, `subscribe(topic, { signal })`) is a singleton
  external; `MemoryPubSub({ bufferSize })` gives each subscriber an `EventChannel` (§9.1, RFC 0006)
  that closes on overflow, ending that subscription with `SUBSCRIPTION_OVERFLOW`.
- `@znight/graphql/testing` (optional peer `@znight/testing`): `executeOperation(app, request)`
  (`POST` through `app.inject()`, or `plugin.execute()` without HTTP transport),
  `subscribeOperation(app, request)` (SSE through `app.injectStream()`, or `plugin.subscribe()`
  without HTTP transport and when the driver answers a subscription with a 406, having no event
  stream; resolves once the subscription is established; `next()` times out, 2 s by default),
  `fakeLoader<L>(values)` and `describeDriverConformance({ driver, test, adapters?,
  subscriptions? })` (the driver conformance scenarios of RFC 0009 §12, with the caller's
  `describe` / `it` / `beforeAll` / `afterAll` and `node:assert`).
- `@znight/graphql/yoga` (optional peer `graphql-yoga` 6, loaded by this entry only; the root and
  `/testing` entries never import it): `yogaDriver(options?)` and `yogaContext(ctx)`, see below.
- `@znight/graphql/apollo` (optional peer `@apollo/server` 6, loaded by this entry only, like
  `/yoga`): `apolloDriver(options?)` and `apolloContext(ctx)`, see below.

**Engine and drivers (normative, RFC 0009).** `plugin.engine` (after bootstrap) is the
`GraphQLEngine` of the plugin: graphql-js-shaped functions, bound, that any GraphQL server calls.

```ts
interface GraphQLEngine {
  readonly schema: GraphQLSchema
  readonly settings: GraphQLEngineSettings // { path (prefix included), introspection, ide, exposeErrors, maxTokens, subscriptions: false | { maxActive }, http: false | { get, bodyLimit } }
  parse(source: string | Source): DocumentNode
  validate(schema: GraphQLSchema, document: DocumentNode, rules?: readonly ValidationRule[]): readonly GraphQLError[]
  readonly rules: readonly ValidationRule[] // the limits (when any is on), NoSchemaIntrospectionCustomRule (introspection off)
  execute(args: ExecutionArgs, options?: EngineExecuteOptions): PromiseOrValue<ExecutionResult>
  subscribe(
    args: ExecutionArgs,
    options?: EngineExecuteOptions,
  ): PromiseOrValue<AsyncGenerator<ExecutionResult, void, void> | ExecutionResult>
}
interface EngineExecuteOptions {
  transport?: 'http' | 'sse' | 'ws'
  signal?: AbortSignal
  requestId?: string
}
interface GraphQLDriver {
  readonly name: string // GraphQLOperationEvent.driver; 'builtin' is reserved
  routes?(context: { path: string; endpoint: string }): readonly GraphQLDriverRoute[] // Pick<PluginRoute, 'method' | 'path' | 'name' | 'handler'>
  start(engine: GraphQLEngine, context: { logger; container; http: HttpPlugin | undefined }): void | Promise<void>
  stop?(): void | Promise<void>
}
```

- `parse` goes through the document cache (a validated text returns its cached `DocumentNode`),
  else graphql-js `parse` with `maxTokens`, then the depth, aliases and directives limits; it
  throws a `GraphQLError` with `GRAPHQL_PARSE_FAILED` or `QUERY_TOO_COMPLEX`. `validate` runs
  `rules` (default `specifiedRules`; a copy of it counts as the default) plus the engine's rules
  (the limits rule is skipped for documents `parse` checked), with `hideSuggestions` when
  introspection is off; with the default rules on the engine's schema, a cached document is not
  validated again and a valid one enters the cache. Its errors carry `GRAPHQL_VALIDATION_FAILED`
  (or the limit's code). Documents rejected by `parse` or `validate` are observed by the hook
  (`rejected`, `transport: 'http'`).
- `execute` and `subscribe` trust the document to be valid; `args.schema` MUST be the engine's
  (ZNIGHT066 otherwise). The operation runs in the current request scope (the HTTP scope of a
  route-mounted driver), else in a scope of its own (for a subscription, its whole life); the
  `GraphQLContext` is seeded in it and passed as `contextValue`; `args.contextValue` is
  `GraphQLContext.serverContext`, and its own symbol properties are copied to the `GraphQLContext`
  (servers instrument field resolvers through symbols of the context value: Apollo Server's
  `willResolveField`); `transport` defaults to `'http'`; the signal is
  `options.signal`, else `args.abortSignal`, else the HTTP request's, or the plugin's outside a
  request (followed by an execution only while it is pending, like the built-in transport: no
  listener stays on the signal once the execution settles). Resolver pipelines, loaders (renewed per
  subscription event), error mappers, result mappers and masking are those of the built-in
  transport; errors are returned as `GraphQLError` instances with the formatted message,
  `locations`, `path` and `extensions` and no `originalError`; variable errors give a result
  without `data` (`BAD_USER_INPUT`); operation selection errors and a subscription given to
  `execute` are `BAD_REQUEST` results. `subscribe` gives a query or a mutation its single result,
  a subscription that cannot start a single error result, a subscription past `maxActive` or sent
  while the application stops a `SERVICE_UNAVAILABLE` result (the cap is shared with every
  transport), and `subscriptions:
  false` a `BAD_REQUEST` result. One `graphql:operation` event per operation, with the driver's
  name.
- The `driver` option MUST be an object with a non-empty `name` other than `builtin`, a `start`
  function, and `routes` and `stop` functions when present; with a driver,
  `subscriptions.heartbeat` and `.maxDuration` are ZNIGHT066 (the driver's keep-alives apply), and
  a driver with `routes` and `http: false` is ZNIGHT066. `routes()` is called once, possibly before
  `start()` (handlers MUST NOT use the engine before the first request). `onBootstrap` builds the
  engine and awaits `driver.start()`; a throw or rejection fails the boot with ZNIGHT066
  (`the yoga driver failed to start`, the original error as `cause`). A driver without routes is
  server-mounted: it attaches itself to `context.http.adapter` and runs outside the HTTP
  pipeline.
- The built-in transport is the default driver (`builtin`): its handlers call the internal
  executor directly, never the engine functions, so an application without driver runs the same
  per-request code as before RFC 0009.
- **The Yoga driver** (`yogaDriver()`, `name: 'yoga'`) is route-mounted: `GET` and `POST` on
  `path`. `start()` creates the Yoga server with `schema: engine.schema`, `graphqlEndpoint:
  settings.path`, `graphiql` from `settings.ide` (GraphiQL options from the driver options),
  `maskedErrors: { maskError }` (below), `cors: false`, `maxRequestBodySize: false` (the Fetch
  bridge reads the body under `settings.http.bodyLimit`), `parserAndValidationCache: false`,
  `landingPage: false`, `batching: false`, `multipart: false`, Yoga's request id from
  `HttpContext.requestId`, Yoga's default Fetch API (the `@whatwg-node` ponyfills on Node.js, the
  runtime's own on Bun), `disposeOnProcessTerminate: false` and `logging: false` unless set; the
  options Znight owns (`schema`, `context`, `graphqlEndpoint`, `maskedErrors`, `cors`, `fetchAPI`, `maxRequestBodySize`,
  `parserAndValidationCache`, `requestId`, `healthCheckEndpoint`, `landingPage`,
  `disposeOnProcessTerminate`, `batching`, `multipart`, a non-object `graphiql`) are ZNIGHT066 when
  `yogaDriver()` is called (absent from `YogaDriverOptions`: a type error first). An Envelop plugin installed before the
  application's plugins sets the engine's `parse`, `validate`, `execute` and `subscribe`
  (`transport: 'sse'`) as Yoga's (Envelop's `useEngine`): Yoga's default `specifiedRules` reach
  `validate` as the default rules. A guard plugin installed after them refuses an operation that
  did not reach the engine (a plugin replacing the execution): its result becomes a ZNIGHT066 error
  (`INTERNAL_SERVER_ERROR`), logged once. A route handler calls `yoga.fetch(request, { znight:
  ctx })` with the Fetch bridge's request: on `honoAdapter()` and `bunAdapter()`, the native `Request` when its body
  was not read and is a `GET`, or declares a `content-length` within the body limit; otherwise a
  `Request` of Yoga's Fetch API built from the method, the absolute URL (`protocol`, `host` header,
  raw target), a copy of the headers, `ctx.signal` and the body of `ctx.rawBody()` (so the body
  limit is `HttpPlugin`'s 413). Yoga's `Response`, whatever Fetch API made it, is returned as an
  `HttpResponse` with its status and headers (each `set-cookie` line kept): a JSON, HTML or plain
  text body in UTF-8 (no `charset`, or `utf-8`) and not content-encoded (no `content-encoding`, or
  `identity`) as its text (with its `content-length`); any other body (GraphQL over SSE, incremental
  delivery, a body compressed by a Yoga plugin, another charset) as its bytes, in a native
  `ReadableStream` reading it as the client receives it, cancelled when the client leaves. The
  GraphiQL page (Yoga's, or the one of `renderGraphiQL`), and no other response, MUST be sent with a
  `content-security-policy` that lets it run (its inline scripts by hash), unless a Yoga plugin set one.
  `GET` without `http.get` answers 405 (`allow: POST`) unless it asks for GraphiQL (`accept: text/html`)
  with `graphiql` on; a mutation over `GET` is Yoga's 405 (`allow: POST`). A `POST` whose
  `content-type` is not JSON (the built-in transport's test: `application/json`, UTF-8) MUST be
  answered with the built-in transport's 415 before Yoga parses it, so that no form, multipart or
  text body (CORS simple requests) runs an operation. Yoga's `maskError` keeps a `GraphQLError`
  that wraps no other error (the engine's, or one thrown on purpose) and turns any other error
  (thrown outside the engine) into `Unexpected error.` (its message with `exposeErrors`) with code
  `INTERNAL_SERVER_ERROR` and the error as `originalError` (a 500 for a request error), logged
  once through the application logger. `stop()` awaits `yoga.dispose()`; a request reaching the
  driver once stopped is a 503 (`SERVICE_UNAVAILABLE`). `yogaContext(ctx)` returns
  `ctx.serverContext` when it is Yoga's context of the driver (ZNIGHT066 otherwise).
- **The Apollo driver** (`apolloDriver()`, `name: 'apollo'`) is route-mounted: `GET` and `POST` on
  `path`. `start()` creates the `ApolloServer` and awaits its `start()`; the engine is its `gateway`
  (`GatewayInterface`): `load()` gives `engine.schema` as the API schema and an executor calling
  `engine.execute()` with the document, the variables and the operation name Apollo Server parsed
  and validated, and its context value (`{ znight: HttpContext }`). Apollo Server validates with
  `validationRules: [...engine.rules, ...options.validationRules]`, `parseOptions.maxTokens` from
  `settings.maxTokens`, `hideSuggestions` when introspection is off, and `introspection: true` (the
  engine's rule refuses it, once). The options Znight owns (`schema`, `typeDefs`, `resolvers`,
  `gateway`, `rootValue`, `fieldResolver`, `executionOptions`, `parseOptions`, `introspection`,
  `dangerouslyDisableValidation`, `includeStacktraceInErrorResponses`, `allowBatchedHttpRequests`,
  `stopOnTerminationSignals`, `nodeEnv`) are ZNIGHT066 when `apolloDriver()` is called (absent from
  `ApolloDriverOptions`: a type error first). Documents Apollo Server rejects are not observed by the
  hook. A code set by an engine's rule (`QUERY_TOO_COMPLEX`) MUST reach the client, though Apollo
  Server gives every validation error `GRAPHQL_VALIDATION_FAILED`.
- A route handler of the Apollo driver calls `executeHTTPGraphQLRequest()` with the method, the
  headers, the query string, the parsed body and `ctx.signal`; a complete body is returned as text, a
  chunked one as a stream read as the client receives it and ended when the client leaves. A `POST`
  whose `content-type` is not JSON MUST be answered with the built-in transport's 415, and its body is
  read under `http.bodyLimit` like the built-in transport's. `GET` without `http.get` answers 405
  (`allow: POST`) unless it asks for the landing page (`accept: text/html`) with `graphiql` on, whose
  query string is then not handed over. `graphiql` serves Apollo Sandbox; off, Apollo Server's default
  landing page is disabled, and one the application installs is still served. An HTML page is sent
  with `content-security-policy: frame-ancestors 'none'` instead of `HttpPlugin`'s default, since it
  carries its own policy in a `<meta>` tag. A subscription is refused with a `BAD_REQUEST` error (400).
  An error thrown outside the engine is logged and masked as with the Yoga driver, before the
  application's `formatError`, whose own failure is masked too. `stop()` awaits `ApolloServer.stop()`;
  a request reaching the driver once stopped is a 503. `apolloContext(ctx)` returns
  `ctx.serverContext` when it is Apollo Server's context value of the driver (ZNIGHT066 otherwise).

**Impl.** Two concurrent `plugin.execute()` calls in one request scope share the scope's
`GraphQLContext` entry (`@Ctx()` gets the right one). The SDL of a `GraphQLScalarType` definition
lacks its `description` and `specifiedByURL` at build time (the compiler cannot evaluate it), so its
`schemaHash` may differ from the runtime's `printSchema()`.

### 9.8 Events (`@znight/events`)

The compiler extension (`@znight/events/compiler`, RFC 0011) owns `#OnEvent`, reads the event classes
from the parameter type of each listener (a union gives one entry per member; a member extending
another member is dropped with a ZNIGHT070 warning), declares each concrete host with
`AnalyzeContext.addRoot()` and generates `metadata.extensions.events` (absent without listener, so an
application without `@OnEvent` generates the same module as before):

```ts
interface EventsMetadata {
  listeners: {
    event: abstract new (
      ...args: never[]
    ) => object // the listened class, imported as a value
    eventName: string // its class name (logs, hooks)
    token: Token // the host provider; an abstract declaring class gives one entry per inheriting provider
    method: string
    order: number // integer, default 0
    detached: boolean
    invoke: (c: Host, e: Event) => unknown // (c: Mail, e: UserCreated) => c.send(e); Host is the provider class
  }[] // sorted by (order, token, method, eventName)
}
```

Validation (ZNIGHT070): the listener shape and options (§4.8); a **detached** listener whose host's
construction reaches a request-scoped external (`HttpContext`, `InboundMessage`, `JobContext`...)
outside `Lazy<T>` is an error; `@OnEvent` on an abstract class no concrete provider extends is a
warning. A listener of an abstract class gives one entry per concrete class provider whose `extends`
chain reaches the class without redeclaring the method (`implements` inherits nothing, as at runtime),
and `addRoot()` declares the `@Injectable` / `@Factory` classes inheriting it, so `prune` and
`reportUnused` keep them. Union members overlap through `extends` only.

Runtime (`EventsPlugin`):

- `register` supplies `EventPublisher` (singleton). `onBootstrap` builds a map from each listened
  class's prototype to its listeners (ZNIGHT070 for malformed metadata, ZNIGHT001 for a missing
  host); `publish()` and `emit()` reject with ZNIGHT021 before it and after `onDispose`.
- **Matching (normative).** At the first publication of an instance of `C`, the plugin walks `C`'s
  prototype chain, concatenates the listeners of each class on it, sorts them by (`order`, token,
  method) and memoises the plan per prototype. A plain object, an array or a primitive is a
  `TypeError`. Without listener, `publish()` returns a settled promise and no hook runs.
- **Inline (normative).** Inline listeners run in order in the caller's async context, so a
  request-scoped host is the publisher's instance; each is awaited before the next. When no scope is
  active and an inline host is request-scoped, the phase runs in a scope of its own. The first error
  stops the phase and rejects `publish()` with that error, unchanged; detached listeners are then
  not scheduled.
- **Detached (normative).** After a successful inline phase, detached listeners start on a macrotask
  (`setImmediate`), each in a fresh scope (`container.runInScope()`), concurrently. Their errors go to
  `EventsPlugin.configure({ onError })` (default: `logger.error`), never to the publisher. An async
  `onError` is part of the tracked work: `idle()` and the drain wait until it settles.
  `emit(event)` runs the whole publication on a macrotask in a fresh scope and reports every error.
- **Shutdown.** `onStop` waits for detached listeners and `emit()` work in flight, bounded by
  `drainTimeoutMs` (default 4 000, below the default `shutdown.hookTimeoutMs`), and logs those still running; from then on `publish()` awaits its
  detached listeners itself, so none outlives provider disposal. An application stopped without having
  started (or rolled back) runs no `onStop`: the plugin registers an internal singleton
  (`@znight/events#EventsShutdownDrain`, last in the resolution order, so disposed first) whose
  disposal runs the same drain before any other provider is disposed. `onDispose` waits (bounded by
  `drainTimeoutMs`) only for the work started after the drain began, never again for what the drain
  left running; an instance reused by a later application is not affected by a dispose that ends
  late. List `EventsPlugin` before
  `HttpPlugin`, `MessagingPlugin` and `SchedulePlugin` (plugins stop in reverse order).
- **Hooks.** `events:publish` wraps the inline phase of a publication with listeners
  (`failedListener` names the failing inline listener); `events:listener` wraps each invocation. The
  events are built only when wrappers or listeners exist (§8.3).
- **Testing.** `EventsPlugin.initRoots()` returns the listener hosts, so `TestApp` instantiates them;
  `@znight/events/testing` exports `recordEvents(app)` (`publications`, `of(Class)`, `failures()`,
  `idle()`).

### 9.9 WebSocket (`@znight/websocket`)

The compiler extension (`@znight/websocket/compiler`) owns the decorators of §5, registers each
`@Gateway` class as a provider (`singleton` or `request`), reports per class an invalid gateway
(several `@OnConnect` / `@OnDisconnect`, an event handled twice, several default handlers, events on
a `raw` gateway, invalid options: ZNIGHT050), an invalid path (ZNIGHT007) and a structured
`@Payload()` without schema (ZNIGHT017 warning, error with `strictValidation`), binds `@UseHandshakeGuard` and
`@UseMessageGuard` arguments with `resolveClassRef(arg, { from: gateway, role: 'guard' })` (edges
for ZNIGHT003 and ZNIGHT019), reads route decorators with `readRouteMeta` of
`@znight/http/compiler`, and only imports that entry and `@znight/http/path` from `@znight/http`
(`tests/boundaries.test.ts`). `validate` reports gateways sharing a path shape (ZNIGHT007), websocket
decorators on a class that is neither a gateway nor one of its bases (ZNIGHT005), and gateways
without a decision of a required route decorator group (ZNIGHT023, RFC 0001). It generates
`metadata.extensions.websocket`:

```ts
interface WebSocketMetadata {
  gateways: {
    token: Token
    path: string // normalised @Gateway path, WITHOUT the HttpPlugin prefix
    protocol: 'events' | 'raw'
    protocols?: string[]
    maxPayload?: number // bytes
    concurrency?: number
    rateLimit?: { messages: number; intervalMs: number; onLimit: 'reject' | 'close' }
    backpressure?: { limit?: number; onLimit?: 'close' | 'drop' } // bytes
    meta: Record<string, unknown> // route decorators of the class
    handshakeGuards: Token[]
    messageGuards: Token[] // @UseMessageGuard on the class
    onConnect?: { method: string; invoke: (g, c: WsConnection) => unknown } // (g: Chat, c: WsConnection) => g.open(c as never)
    onDisconnect?: { method: string; invoke: (g, c: WsConnection) => unknown }
    handlers: {
      method: string
      event?: string // absent: the default handler
      meta: Record<string, unknown> // route decorators of the method
      guards: Token[] // @UseMessageGuard on the method
      params: { index: number; source: 'payload' | 'connection' | 'context'; schema?: true }[] // informational
      invoke: (g, m: WsMessageContext) => unknown // async (g, m) => g.send(m.connection as never, await validatePayload(S, m.data))
    }[] // declaration order, bases first
  }[] // sorted by token
  groups?: Record<string, { keys: string[]; required: boolean }> // as extensions.http.groups
}
```

Optional fields are omitted when absent. `invoke` passes `@Payload()` as `m.data as never`,
`@Payload(S)` as `await validatePayload(S, m.data)` (the arrow is then `async`), `@Conn()` as
`m.connection as never` (`c as never` in lifecycle invokers), `@Ctx()` as `m`; unused parameters
are omitted. `validatePayload(schema, value)` (exported by `@znight/websocket`) returns the schema
output, synchronously for synchronous schemas, and throws `WsValidationException` (`BAD_REQUEST`,
`details: [{ path, message }]`).

`WebSocketPlugin.configure(options | (container) => options)` (name `websocket`; options
`transport` (`'auto'`), `origins` (`'same-origin'`), `maxPayload` (`'1mb'`), `maxConnections`
(`Infinity`), `maxPendingMessages` (32), `backpressure` (`{ limit: '1mb', onLimit: 'close' }`),
`heartbeat` (`{ intervalMs: 30_000 }` or `false`), `handshakeTimeoutMs` (10 000), `handlerTimeoutMs`
(30 000), `closeTimeoutMs` (2 000), `codec` (`jsonCodec`: `{ decode(frame, binary), encode(message) }`,
used for every frame of `events` gateways, broadcasts included), `messageGuards`, `exceptionMappers`, `exposeErrors`,
`shutdown` (`{ code: 1001, reason: 'Server shutting down', timeoutMs: 3_000 }`); invalid options
are ZNIGHT050):

- `register` refuses a second running application (ZNIGHT004, "Call WebSocketPlugin.configure() once
  per application") and an application without `HttpPlugin` (ZNIGHT051), declares `WsConnection`
  (request external) and registers `WsServer` and itself; `initRoots(context)` returns the classes
  of `messageGuards` and `exceptionMappers` and the gateways of the metadata with their guards.
- `httpUpgrades()` (the `PluginHttpUpgrades` contract of `@znight/http`, §9.1) returns one upgrade
  route per gateway (path, owner = gateway token, meta entries with the groups of
  `extensions.http.groups` and `extensions.websocket.groups`, handshake guards, `timeoutMs` =
  `handshakeTimeoutMs`) and the `Bun.serve()` settings of the transport; no route, and no
  transport, without gateways. `'auto'` selects Bun's native transport (`bunTransport()`,
  `@znight/websocket/bun`) for `bun` upgrades and `ws` (`wsTransport(options?)`,
  `@znight/websocket/ws`, optional peer, loaded lazily; Bun's built-in `ws` on Bun) for `node`
  upgrades; an explicit transport for the other kind, or an adapter without upgrade support, is
  ZNIGHT051.
- `precheck`: `503` (`retry-after: 1`) while draining or at `maxConnections` (open connections
  plus handshakes past their guards, which `accept` reserves synchronously); `403 Origin not
  allowed` for an `Origin` the `origins` policy refuses (requests without `Origin` are accepted);
  `400 Unsupported WebSocket subprotocol` when the gateway declares `protocols` and the client
  offers none of them (the first declared one the client offers is selected).
- `accept` creates the connection, sets it as `WsConnection` in the request scope of the
  handshake, creates a request-scoped gateway (a factory error answers `500`), completes the
  upgrade with the transport (an in-memory transport for `memory` upgrades), emits
  `websocket:connection` (`open`) and holds the request scope until the connection is fully closed.
  It checks `maxConnections` again and reserves a slot before its first `await`, and refuses
  without completing the upgrade when `upgrade.expired` (`408`), `upgrade.disconnected` (`400`)
  or the drain began (`503`) by the time the transport is called; a connection completed while the drain began is closed with
  `shutdown.code` / `shutdown.reason` at once. A transport's `accept` MUST settle: the `ws`
  transport rejects (`400`) when the socket closes before `ws` completes the handshake (client gone,
  header `ws` refuses), and hands `ws` only the selected subprotocol. Transports write only the
  `101` headers whose name is an RFC 9110 token and whose value has no control character (CR, LF,
  NUL...; the rule of `res.setHeader()`), and drop the others.
  Socket events run in the async context captured at the handshake (`AsyncLocalStorage.snapshot()`).
- Each connection handles its messages in order (`concurrency`), `@OnConnect` first, through
  `hooks.run('websocket:message')` (wrappers) then `hooks.emit` (listeners): decode (`$ping`
  answered before the hook), handler selection (`UNKNOWN_EVENT`, outcome `unhandled`), message
  guards (plugin, class, method; `FORBIDDEN`, outcome `rejected`), `invoke` bounded by
  `handlerTimeoutMs` (`TIMEOUT`), reply `{ id, data }` or `{ id, error }` / `$error`; the plugin
  `exceptionMappers` run first. Close codes and limits are those of RFC 0003 §5.8 and §8.6. A 5xx
  `HttpException` is an unexpected failure: without `exposeErrors`, its message and `details` are
  neither sent (`{ code: 'INTERNAL', message: 'Internal error' }`) nor used as the close reason of
  `@OnConnect` (whose code stays `4000 + status`). An
  inbound event name that does not match the event name grammar (other than `$ping`) is a
  `BAD_FRAME` ("Invalid event name"), whatever the codec: it never reaches a handler, and the hook
  event carries no `event`. A codec
  whose `decode` throws (instead of returning a failure) yields a `BAD_FRAME`, on the rate-limit
  path too (it runs in the transport's message callback, where nothing may throw), logged at `warn`
  at most once per connection (client input must not flood the logs); an `encode` failure of a runtime frame (reply, `$error`) is logged and the frame is not sent.
- A close frame MUST carry a code a server may send (`1000`–`1014` except `1004`–`1006`, or
  `3000`–`4999`; `1011` replaces any other) and a reason of at most 123 UTF-8 bytes (cut on a code
  point boundary): reasons come from exception messages, which may hold client input. The close
  timer is armed before the transport sends the frame, and a transport that refuses it (`ws`
  throws) terminates the socket. The in-memory transport refuses the same frames as `ws`.
- Outbound frames: above the gateway's `backpressure.limit` (buffer plus frame), `1013` or a drop
  (`onLimit`). A send the transport accepted returns `'queued'` when the transport says so or when
  the buffer is above half of the gateway's limit (transports are configured with the largest limit
  of the process), and `conn.drained()` resolves below a quarter of it.
- A heartbeat timer (one per plugin, `unref()`ed) pings the connections of `node` transports and
  terminates those silent since the previous tick (`initiator: 'heartbeat'`), except while the
  server paused their reading (`maxPendingMessages`: pongs cannot be read) and their handlers make
  progress: paused for more than two ticks in a row without a message dispatched or a handler
  settled, a connection is terminated too (`initiator: 'heartbeat'`); Bun pings by itself
  (`idleTimeout`, `sendPings`).
- `onHttpDrain()`, `onStop()` and `onDispose()` share one idempotent drain: refuse handshakes,
  close every connection with `shutdown.code` / `reason`, wait up to `shutdown.timeoutMs`, then
  terminate the rest; `onDispose` also closes the transports.
- `connect(path, options?)` runs the handshake in memory (`HttpPlugin.upgradeInMemory()`) and
  resolves with a `WsClient` (`request`, `next`, `send`, `sendRaw`, `nextRaw`, `frames`, `close`,
  `closed`), or rejects with `WsHandshakeError`; `stats()` returns `{ connections, opened, closed,
  messagesIn, messagesOut, bytesIn, bytesOut, dropped, slowConsumerCloses }`.

`@znight/websocket/testing` provides `createTestConnection()` (a `WsConnection` recording
`emitted`, `sent` and `broadcasts`) and `createTestServer({ paths? })` (a `WsServer` recording
broadcasts).

### 9.10 Cloudflare Workers (`@znight/cloudflare`)

RFC 0016. The package has no compiler extension: its manifest declares the external `WorkerContext`
(§7). It depends on `@znight/core` only; `@znight/http` and `@znight/schedule` are optional peers, of
which it imports types (their plugins are found with `app.getPlugin()`).

- `WorkerContext` is an abstract class: `env` (`Cloudflare.Env`, a global interface that the package
  declares empty and that `wrangler types` completes) and `waitUntil(promise)`.
- `CloudflarePlugin.configure({ env? })` (name `cloudflare`) supplies it in `register`. Without
  `env`, it loads `cloudflare:workers` at that time, never when the package is imported; a failure is
  ZNIGHT080. With `env` (tests), that module MUST NOT be loaded: `waitUntil()` tracks the promises,
  logs the rejected ones at `error`, and `onStop` (`onDispose` for an application that never started)
  waits for them, within the shutdown timeouts of §8.2.
- `createWorker(app)` takes an application that is created and **not started**, and returns an object
  with only the handlers that the application can serve:
  - `fetch(request, env, context)`, with `HttpPlugin`: the `fetch` of the adapter (§9.1), given the
    execution context and the `cf-connecting-ip` header as `connection.remoteAddress`;
  - `scheduled(controller)`, with `SchedulePlugin`: `runDue(controller.scheduledTime)` (§9.6). It MUST
    reject when a run failed, once every run is over: with the error of the run, or an
    `AggregateError` when several failed. A trigger without a due job is not an error (`debug` log).
- `createWorker()` throws ZNIGHT080 without either plugin, when the adapter has no `fetch`, and when an
  interval or a timeout is not `disabled`: no timer runs between two requests. The hints of these
  errors are part of their message, the only thing that Cloudflare prints when a Worker fails to load.

### 9.11 Cache (`@znight/cache`)

RFC 0017. A cache is a constant declared with `createCache<K, V>(name, { ttl, nullish?, codec? })`: `K` is
its key, a tuple, and `V` the type of its values. The compiler extension (`@znight/cache/compiler`) owns
`#Cacheable` and `#CacheEvict`, which add `CacheableInterceptor` and `CacheEvictInterceptor` (§6.5), and
generates their options:

```ts
interceptors: {
  ['save']: {
    async: true,
    chain: [{ dep: 2, options: { ['cache']: UserById, ['key']: (a: Parameters<UserService['save']>) => [a[0]['id']] } }],
  },
}
```

- `key` reads the elements of the key from the arguments; it is absent for `{ all: true }`. A parameter with a static default value gets it (`a[0] === undefined ? 20 : a[0]`): an
  interceptor sees the arguments before the defaults. The parameter of the function is typed `any[]`
  when `Parameters<...>` cannot name the method (generic or overloaded method, generic class).
- `@Cacheable({ ttl })` generates a constant of the module, `createCache('<Class>.<method>', ...)`, where
  the class is the provider: two subclasses of a cached base class have two caches.
- `metadata.extensions.cache` is `{ caches: CacheRef[], fingerprints?: { [name]: string } }`. `caches` has
  the exported `createCache()` constants and the caches above, sorted by name. The section is absent
  without cache, so an application that has none generates the same module as before.
- `fingerprints` identifies the type of the values of each cache: `V`, or the return type of the method
  for a cache of its own. It MUST depend on the structure of the type only, neither on the names of the
  types nor on the order of the properties, and be absent for a type that cannot be read (no
  annotation, `any`, `unknown`, a type parameter). **Impl.** 10 characters (base64url) of the SHA-256 of a
  text made from the type shape. A part of the type that is opaque counts by its source text.

**Validation** (ZNIGHT090, §4.8). The types of the decorators refuse a method whose parameters or result
do not agree with the cache; the extension checks what types cannot say, through type shapes with
`members: 'instance'` for the keys and `types.assignable()`. It reports only what is certainly wrong: a
type it cannot read (no annotation, `any`, `unknown`) is accepted. A class reaches a request when its
scope is `request`, or through transient providers. Eviction of a cache that nothing fills is a
warning, left out in library mode and when a provider injects `CacheManager`. **Impl.** Constants of
compiled libraries, and constants that are not exported, are used by `CacheManager` without being in the
metadata: they are registered at the first use, and `caches` overrides cannot name them.

**Runtime** (`CachePlugin`, name `cache`, options `store` (`memoryCacheStore()`), `prefix`, `timeout`
(`'500ms'`, at most 10 s) and `caches`, `{ [name]: { ttl?, enabled? } }`):

- `register` supplies `CacheManager` and both interceptors. `onBootstrap` validates the options and
  registers the caches, then opens the store: `onBootstrap` waits for `open()`, at most two seconds, or
  `timeout` if it is longer. An application MUST start when the store does not open. Before, a cached
  method runs without cache, and an eviction is kept, then done in `onBootstrap`. `onDispose` closes the
  store; the methods then run without cache.
- **Keys.** An element is a string, a number, a boolean, a bigint, a `Date`, `null`, `undefined`, or an
  array or a plain object of them; anything else is ZNIGHT090. The encoding keeps types apart, sorts the
  properties of objects, and leaves out `undefined` properties and trailing `undefined` elements. Above 200
  characters it is replaced by its SHA-256. The key in the store is `<prefix><name>:<encoded key>`.
- **Load (normative).** A call joins the load in flight for its key; else it reads the store, and on a
  miss runs the method in a **new request scope** (`container.runInScope()`, §8.1), then writes the
  value. An error reaches every caller that joined, and nothing is written. A load that asks for its own
  key runs the method instead of waiting for itself. On Cloudflare Workers, loads MUST NOT be shared
  between callers: a promise belongs to one request there.
- **Eviction (normative).** `@CacheEvict` evicts once the method succeeded, and before its result is
  returned; the key is read at that time. A value whose load started before the eviction MUST NOT be
  served to a call that starts after it in the same process, nor stay in the store: the engine forgets
  the load in flight, and the store refuses the write (below).
- **Store contract.** `read(key, groups)` returns `{ hit, value?, token }`; `write(key, { value, ttlMs,
  token, groups })` MUST be refused (`false`) when the key was written or evicted, or one of its groups
  invalidated, since the read that gave the token, even if that eviction removed nothing; `evict(key,
  groups)`; `invalidate(group)` makes every entry of a group a miss; `open?()`; `close?()`. A store that
  was closed may be opened again. Results may be synchronous. A store MUST remember an eviction for
  `EVICTION_MEMORY_MS` (one minute); the engine never writes the value of a longer load. `format` is `'reference'` (the values themselves) or `'string'` (text:
  `<fingerprint>:<text of the codec>`, the fingerprint being empty when the cache has none).
  `@znight/cache/testing` exports `cacheStoreScenarios`, the conformance suite of a store.
- **Values as text (normative).** An entry whose fingerprint is not the one of the running application is
  a miss. `jsonCodec()`, the default `codec`, writes plain data as JSON, and also gives back `Date`,
  `bigint`, `Map`, `Set`, binary data, `undefined`, `NaN` and the infinities. It throws on a function, a
  symbol and an instance of a class with methods. A codec that throws makes the operation a miss or a
  write that is not done, with one warning per cache.
- `memoryCacheStore({ maxEntries? })` keeps references, `maxEntries` (1 000) per cache, the least
  recently used leaving first. It belongs to one process: an eviction does not reach another instance.
- `redisCacheStore({ url?, redisOptions? } | { client })` (`@znight/cache/redis`, optional peer `ioredis`)
  shares the entries. It opens a connection of its own, also from the settings of a `client`, which it
  neither uses nor closes. A command MUST NOT wait for a connection nor be sent again after one: the
  operation fails at once while Redis is not connected. **Impl.** An entry is one key,
  `<prefix><name>:<key>`: a random id, its end, the stamp of its cache and the text. A script writes only if
  the id is still the one of the token; an eviction leaves another id without value for one minute; the
  stamp is the key `<prefix><name>#`. Each command has one key, so a Redis Cluster works.
- **Failures (normative).** A store that throws, rejects or exceeds `timeout` never makes a method
  fail: a read is a miss that writes nothing, a failed write is ignored, and a failed eviction is
  logged at `error` and sent to `error:report` (source `cache`), since the old value stays until its time
  to live ends. One warning per outage, not per call.
- `CacheManager` (`get`, `getOrLoad`, `set`, `evict`, `clear`) works on the same entries, loads in flight
  and options as the decorators.

## 10. Testing (`@znight/testing`)

```ts
const { instance, mocks, container } = await TestBed.create(UserService, { metadata })
mocks.get(UserRepository).findById.mockResolvedValue(null)

await using app = await TestApp.create({
  metadata,
  plugins: [HttpPlugin.configure({ adapter: fastifyAdapter(), port: 0 })],
  overrides: [[UserRepository, fakeRepo]],
})
const res = await app.inject({ url: '/users/1' }) // method defaults to GET
res.status
res.json()
```

- Metadata freshness: the `@znight/compiler/bun` preload (`bun test`) and the Vite plugin (Vitest)
  regenerate the module before the tests import it (§6.3); other runners run `znight generate`
  first.
  `@znight/testing` itself never compiles: it reads the metadata structurally (providers, aliases,
  externals, `extensions.config` / `http` / `messaging` / `schedule` / `graphql` / `websocket`) and does not
  depend on the feature packages.
- `TestBed.create(target, { metadata, provide?, overrides?, config?, mockFn?, deep?, aop? })` →
  `{ instance, mocks, container }`. The target (class, token, `TypedToken`, alias or unique display
  name) is built with its real generated factory (async factories awaited; factory errors →
  ZNIGHT015) and its **direct** dependencies are resolved by kind:

  | Dependency                                                        | Injected                                                                                                                                                                                       |
  | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | class / interface / `@Provides` value / external                  | deep auto-mock                                                                                                                                                                                 |
  | config class (`extensions.config`, read structurally)             | real instance: `new C()`, then `@Default` values (converted to the field type and winning over initializers, as in `loadConfig`), then `config` values (unknown class or property → ZNIGHT012) |
  | qualified value without class (`@Provides({ name })`, primitives) | the `provide` value, else ZNIGHT001                                                                                                                                                            |
  | optional / multi / `Lazy<T>`                                      | `undefined` / `[]` (plus provided members) / `{ get: () => mock }` (same mock as `mocks.get(T)`)                                                                                               |
  | interceptor dependencies                                          | not created, interceptors not applied — unless `aop: 'real'`                                                                                                                                   |

  `overrides` take values or provider definitions (built, their own deps resolved by the same
  rules) and win over `provide`. `mocks.get(key)` accepts classes, tokens, aliases and display names
  (typed `Mocked<T>` for classes and `TypedToken`s) and explains why a key was not auto-mocked; also
  `has`, `tokens`, `clearAll`, `resetAll`. TestBed never calls lifecycle hooks.
- Auto-mocks are non-thenable (`then`, `toJSON`, `asymmetricMatch`, `$$typeof`, `nodeType`,
  `tagName`, `__esModule`, `_isMockFunction`, `@@*` keys and symbols read as `undefined`);
  unconfigured methods return `undefined` (deep mocks with `deep: true`); with a class, `instanceof`
  works. Helpers: `createMock(Class?, partial?, { name, deep, mockFn })`, `isMock`, `clearMock`,
  `resetMock` (restores the initial implementation).
- The spy implementation is pluggable (`mockFn`, `setDefaultMockFn`) and auto-detected: Vitest
  (`globalThis.vi.fn`), Jest (`globalThis.jest.fn`), `bun:test` `mock` (on Bun), else the built-in
  Jest-compatible spy (`createSpy`).
- `TestApp.create({ metadata, plugins?, providers?, overrides?, only?, start?, logger?, shutdown? })`
  runs `Application.create` with signal handlers disabled, applies `overrides` last and, by default,
  instantiates only the closure of the HTTP controllers (with their guards, interceptors and
  parameter resolvers, RFC 0010), the message consumers (with their parameter resolvers), the hosts of scheduled jobs (`extensions.schedule.jobs[].token`, disabled jobs
  included: they can be triggered), the GraphQL resolvers with their guards, loaders and parameter resolvers (for every
  field of an object type bound to a resolver, `extensions.graphql.types[].fields[].resolver.token`,
  `guards`, `loaders` and `paramResolvers`; RFC 0005 §7.1), the WebSocket gateways with their handshake, class and
  handler guards (`extensions.websocket.gateways[]`, RFC 0003), the override keys and the **plugin roots** (everything
  when there is no controller, consumer, job, resolver nor gateway; `only: 'all' | keys`, keys to which the
  override keys and plugin roots are added; `'all'` ignores plugin roots). Plugin roots are the
  providers a plugin resolves in `onBootstrap` although the metadata does not reference them
  (`HttpPlugin`'s global `guards`, `interceptors`, `exceptionMappers`): the optional
  `Plugin.initRoots(context: { metadata })`
  of core (§8.2; `PluginInitRoots` in testing), called once per `TestApp.create()` before
  `Application.create` (it SHOULD NOT throw: invalid options are reported by `onBootstrap`; a
  non-array result is a `TypeError` naming the plugin); keys that designate providers of the
  metadata are added, others are left to the plugin to report. Plugin roots only complete the entry
  points: they never restrict the boot. Options computed
  from the container cannot be listed (`HttpPlugin` returns `[]` then): when such a provider has an
  async dependency, the boot fails with ZNIGHT015 ("on demand: its factory is async") and TestApp
  adds the hint to list it in `only` (or pass `only: 'all'`).
  It starts the app unless `start: false` (so pass `port: 0`). Members: `inject(request)` (through
  the plugin named `http`, method defaulting to `GET`; the plugin encodes the body: a `FormData` as
  `multipart/form-data` for uploads, a `Blob` with its type, strings and bytes as is, other values as
  JSON; `cookies` and `signedCookies` (signed by the plugin with its current secret) are forwarded
  to the plugin, which validates them), `get`, `close()` (idempotent), `[Symbol.asyncDispose]`,
  `app`, `container`. `inject()` resolves with `{ status, headers, body, bytes, cookies, json() }`
  (`bytes`: the raw body, derived from `body` when the plugin returns none; `cookies`: the parsed
  `set-cookie` headers by name, `SetCookieInfo`, `{}` when the plugin returns none).
  `connect(path, options?)` delegates structurally to the `connect` of the plugin named `websocket`
  (`WebSocketPlugin`, RFC 0003): an in-memory WebSocket connection resolving with a `TestWsClient`
  (`request`, `next`, `send`, `sendRaw`, `nextRaw`, `frames`, `close`, `closed`); a refused handshake
  rejects with an error matching `WsHandshakeError` (`instanceof` is structural: `name` and
  `status`). `connectWebSocket(url, { headers?, protocols? })` gives the same client over the
  global `WebSocket` (Node.js and Bun), for end-to-end tests.
  `injectStream(request)` and `injectSse(request)` (method defaulting to `GET`, plus an optional
  `signal`) delegate structurally to the `injectStream` / `injectSse` of the plugin named `http`
  (§9.1: the response at its headers with a `ReadableStream` body; an event stream read in memory
  like `EventSource`); a plugin without them is ZNIGHT001, hinting to register
  `HttpPlugin.configure({ adapter })` from `@znight/http` ≥ 0.1.0 (the release of `@znight/testing`).
  Default logger: console at `warn`.
- Metadata helpers for hand-written tests: `createMetadata(record)`, `defineTestMetadata(spec)`
  (class-first, tokens `test#Name`), `testToken`, `override(key, value)`, `overrideFactory(key,
  factory, { deps, scope, async, dispose })`.

## 11. CLI (`@znight/cli`)

| Command                       | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `znight new [name]`           | Scaffold a project, interactively or from `-y/--yes`, `--pm <bun\|npm\|pnpm\|yarn>` (default: the package manager running the CLI, else `bun` under Bun, else `npm`), `--adapter <fastify\|node\|express\|hono>` (default `fastify`, listed first), `--features <config,observability,messaging,schedule,openapi,graphql,websocket\|all\|none>` (default `config,observability`; `observability`, preselected in the prompt, adds `pino-pretty` to the devDependencies and configures `logging: { name: <project>, pretty }`, `metrics: false`, `tracing: false`, `pretty` being `container.get(AppConfig).environment === 'development'` with `config` (options as a function of the container; `AppConfig.environment` reads `NODE_ENV`, default `'production'`, so a bare `node dist/main.js` logs JSON) and `process.env['NODE_ENV'] === 'development'` otherwise, with `level: options.logLevel`; `schedule` adds `SchedulePlugin` before `HttpPlugin`, a sample job and its test on a virtual clock; `openapi` adds `OpenApiPlugin.configure({ ui })` after `HttpPlugin` (no `ui` option with `none`), `src/openapi.ts` with `@OpenApiDocument({ info: { title: <project>, description, version: '1.0.0' } })` and the `openapi` / `openapi:check` scripts; `graphql` adds `graphql`, `GraphQLPlugin` after `HttpPlugin`, a code-first resolver and its test; `websocket` adds `ws`, `WebSocketPlugin` after `HttpPlugin`, a gateway on `/ws` and its test), `--openapi-ui <scalar\|swagger\|none>` (default `scalar`, asked when `openapi` is selected; `none`: `/openapi.json` only, no `/docs`), `--no-docker` (default: a multi-stage `Dockerfile` for the runtime and package manager, and a `.dockerignore`), `--no-install`, `--no-git`, `--dir`, `--force`; `.` scaffolds into the current directory. Bun projects test with `bun test` + preload, others with Vitest, and run the application on Bun (`dev` / `start` scripts with `--runtime bun`: `bun run` honours the `node` shebang of the binary); the compiler options live in `znight.config.ts`, imported by `vite.config.ts` (`znight(options)`) and read by the preload and `znight generate`; `src/main.ts` is `createApplication({ plugins: plugins() })` (§8.2), and `src/app.ts` exports `plugins(options?: { port?, logLevel?, config? })` (`logLevel` with `observability`, `config`, the `ConfigPlugin` options, with `config`), the plugin list shared by `main.ts` and the `TestApp` tests, which pass `{ port: 0, logLevel: 'silent', config: { loaders: [inline({})] } }` (metrics stay off; no `.env` file nor environment variable reaches the tests); the tests import `{ metadata }` from the generated module |
| `znight generate`             | Write the generated container (compiler `generate`); `--check` (exit 1 when stale, never writes; names every missing or out-of-date file, the module first, then the extra files of the extensions, then the library manifest in library mode: the compiler's `staleFiles` when it reports them, else a comparison of the outputs with the disk), `-w/--watch` (incremental), `--root`, `--config`, `--config-loader <bundle\|runner\|native>`. Compiler options: `znight.config.*` / `ZNIGHT_CONFIG` (`loadZnightConfig()`, Vite not loaded; skipped with `--config`), else the options the `znight()` plugin compiles with: the Vite config is resolved like `znight build` does (`vite.resolveConfig`, `NODE_ENV` restored afterwards) and the CLI reads `plugin.api.options` (or `api.getOptions()`) with the `root`, `aliases` and `runtimeConditions` of `plugin.api.compiler.options` (without it, the Vite root and the string `resolve.alias` entries), else the defaults. Compiles in `serve` mode. `--watch` watches what the Vite plugin and the Bun preload watch: the `include` directories of the project and of its source libraries, the project root and the directories of `watchFiles`, recomputed after each compile (one watcher per target, real POSIX paths); only changes that can change the result compile (parseable sources, `.js` included; resolution config files; known files), and a directory created, deleted or moved under an include root triggers a rescan (`mv src/users src/accounts` → the old files removed, the new directory added). Stops on `SIGINT`, `SIGTERM`, `SIGHUP` and, on POSIX, `SIGQUIT`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `znight g <schematic> <name>` | `service`, `controller`, `consumer`, `config`, `guard` (with a commented `static enforces` line for route decisions), `interceptor` (`--aop` for a method interceptor), `factory`, `job` (`j`: `<name>.jobs.ts` with a `<Name>Jobs` class and a `@Cron` method named `<qualified>.daily`, where `<qualified>` is the directories of the file relative to `src/` (or to the project root for a `--path` outside it) and the kebab name, without the directory named after it: `g job reports/digest` → `reports.digest.daily`, `--path src/emails` → `emails.digest.daily`, so job names stay unique); `--path`, `--flat`, `-f/--force`, `-d/--dry-run`, `--root`. Aliases `generate <schematic>` and `generate:<schematic>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `znight dev`                  | `vite build --watch` (no Vite dev server) and a full process restart after every successful rebuild — no partial HMR of providers: SIGTERM, `--kill-timeout` (5 000 ms) then SIGKILL, `--debounce`d (100 ms) and never overlapping restarts; a failed build keeps the last good process, and so does a failed compilation: the watch build succeeds with the error module, so the CLI reads `plugin.api.result.ok` of `znight()` once the bundle is written, does not restart (a pending restart is cancelled) and reports `Compilation failed` (printing the diagnostics itself with `--log-level silent`). Termination: `SIGINT` (Ctrl+C), `SIGTERM`, `SIGHUP` (terminal closed: nothing more is printed) and, on POSIX, `SIGQUIT` close the watcher and stop the application gracefully (`SIGINT` after Ctrl+C, `SIGTERM` otherwise); a second signal kills it (130). The application runs detached, in its own session and process group, so it receives exactly one signal and never the terminal's. It runs with `NODE_ENV=development` unless the variable was set when the CLI started (the environment is copied before Vite, whose build sets `NODE_ENV`, runs). Also `--runtime <auto\|node\|bun>` (`auto`: the runtime running the CLI, i.e. Node.js under `bun run` / `bunx`, whose `node` shebang Bun honours: pass `--runtime bun`), `--entry` (default: the entry chunk of the build), `--inspect`, `--clear`, `--mode` (`development`), `--log-level` (`warn`), `--root`, `--config`, `--config-loader`; arguments after `--` go to the application                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `znight build`                | `vite build` with the Vite config (`--mode` default `production`, `--log-level`, `--root`, `--config`, `--config-loader`); compiler errors fail the build. `--openapi[=<path>]` adds the `openapi()` Vite plugin of `@znight/openapi` when the config registers none: the document is emitted after the bundle, to `dist/openapi.json` or the given path; `--openapi-prefix <path>` (with `--openapi` only, else a usage error; a path starting with `/`) passes the HTTP prefix of `HttpPlugin`, the `servers` default of the document, like `znight openapi --prefix`; when the Vite config registers its own `openapi()`, `--openapi=<path>` and `--openapi-prefix` do not apply and a warning says so. `build`, `dev` and `generate` resolve the Vite root like the Vite CLI run in the project directory: the `root` of the config file, relative to the project root (`--root`), set by a `config` hook in `order: 'pre'` (an inline `root` would override the config file's), else the project root; the config file is searched in the project root, in Vite's order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `znight start`                | Run the build (`--entry`, default `dist/main.js` then `dist/main.mjs`; `--runtime <auto\|node\|bun>`; arguments after `--` go to the application) with `NODE_ENV` defaulting to `production`; when the runtime running the CLI provides `process.execve` (POSIX), the CLI `execve`s into the application runtime (same PID, signals, exit code), otherwise it forwards `SIGINT`, `SIGTERM` and `SIGHUP` and returns the child's code (`128 + n` on signal)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `znight openapi`              | Write the OpenAPI document of the application with `@znight/openapi` (`emitOpenApi`, §9.5): `-o/--output <file>` (repeatable, default `openapi.json`; `.yaml` / `.yml` write YAML), `--check` (exit 1 when an output is missing or stale, never writes), `--prefix` (the `servers` default), `--runtime <auto\|node\|bun>` (the runtime loading the application modules in a child process), `--converters <file>` (a module default-exporting `SchemaConverter[]`), `--root`, `--config`, `--config-loader`. Compile errors are printed and exit 1 before any module runs; outputs are written only when they change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Global: `--help`, `--version`, `--color`/`--no-color` (`NO_COLOR`, `FORCE_COLOR`), `--debug`
(`ZNIGHT_DEBUG=1`). Exit codes: 0 success, 1 failure, 2 usage error (with a suggestion), 130
cancelled. `vite`, `@znight/compiler` and `@znight/openapi` are **optional** peers (so
`npx @znight/cli new` installs none of them); commands needing them fail with a clear error when
they are missing. The programmatic API
(`main(argv, options)`, `renderProject`, `planSchematic`, `SCHEMATICS`, `AppSupervisor`) takes
injectable services and never throws.

## 12. Release

Every `@znight/*` package is versioned in lockstep (§2, a `fixed` Changesets group) and packed with
`bun pm pack`, which rewrites the `workspace:` and `catalog:` ranges. The process, detailed in
[`RELEASING.md`](https://github.com/znight-org/znight/blob/main/RELEASING.md):

- every change reaches `main` through a pull request whose CI passes (lint, typecheck, build and
  pack, unit and example tests, docs build, end-to-end, Docker integration and packed-tarball smoke
  tests on Node.js 24, Node.js 26 and Bun); user-facing changes carry a changeset;
- changesets on `main` feed a "chore: version packages" pull request (versions and changelogs);
- merging it runs CI on that commit, like every push to `main`, then publishes the versions missing from npm
  after an approval in the `npm` environment (npm trusted publishing with provenance), tags
  `vX.Y.Z`, creates the GitHub release and deploys the documentation site to GitHub Pages;
- the release script refuses tarballs that are incomplete (README, LICENSE, `dist`, `exports`
  targets, `bin` shebangs), that keep a `workspace:` or `catalog:` range, or whose versions differ.
