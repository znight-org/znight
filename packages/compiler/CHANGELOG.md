# @znight/compiler

## 0.9.7

### Patch Changes

- aba59c9: `@znight/cache/redis` shares the entries and the evictions of `@znight/cache` between the instances of an application, on Redis, Valkey or a Redis Cluster (`redisCacheStore({ url })`, with `ioredis`). `jsonCodec()` writes the values of a shared store, dates, maps, sets, `bigint` and binary data included, and an entry written by a previous version of the application is ignored when the type of its values has changed (RFC 0017, milestone 2). For the authors of compiler extensions, `types.shape()` accepts `{ definition, typeArgument }`.
- @znight/core@0.9.7

## 0.9.6

### Patch Changes

- @znight/core@0.9.6

## 0.9.5

### Patch Changes

- 0a60a55: New package `@znight/cache` (RFC 0017, milestone 1): cache the results of methods with typed caches. `createCache()` declares a cache, `@Cacheable()` fills it, `@CacheEvict()` empties it, and the compiler checks the keys and the values (`ZNIGHT090`). Concurrent calls share one load, and a load that started before an eviction is never stored. In-memory store, `CacheManager`, and a conformance suite to write a store of your own. `@znight/observability` adds the metrics `cache_calls_total` and `cache_load_duration_seconds`. Compiler extensions can now add method interceptors with generated options (`DecoratorSpec.interceptor`, `CompilerExtension.interceptorOptions`). `Duration` moves to `@znight/core`, and `@znight/schedule` still exports it.
- Updated dependencies [0a60a55]
  - @znight/core@0.9.5

## 0.9.4

### Patch Changes

- fa4b8dd: Update @clack/prompts from ^1.9.0 to ^1.9.1, magic-string from ^1.5.3 to ^1.5.4, oxc-parser from ^0.164.0 to ^0.165.1.
- Updated dependencies [5693c09]
- Updated dependencies [714a9ce]
  - @znight/core@0.9.4

## 0.9.3

### Patch Changes

- 1e493a5: Compile faster: only the declaration files of the package entries an application needs are read, and resolved paths and `export *` targets are reused (examples/rest-api: 500 ms to 310 ms).
- 49e8700: Update magic-string from ^1.4.5 to ^1.5.3, oxc-parser from ^0.158.0 to ^0.164.0, oxc-resolver from ^11.24.2 to ^11.25.1.
- 49e8700: Packages are resolved with the conditions of the compiler only, whatever version of oxc-resolver is installed: since 11.25, it also applied the `customConditions` of the nearest tsconfig, so a project setting them could have the sources of a package analysed instead of its declarations, and providers went missing (ZNIGHT001).
- Updated dependencies [afadd62]
  - @znight/core@0.9.3

## 0.9.2

### Patch Changes

- 5dda63f: Update @clack/prompts from ^1.8.1 to ^1.9.0, oxc-parser from ^0.157.0 to ^0.158.0.
- @znight/core@0.9.2

## 0.9.1

### Patch Changes

- 5e828fc: Bun's own modules (`bun`, `bun:sqlite`...) are builtins like `node:*`: a type imported from them (`SQL` from `bun`) is a token (`bun#SQL`) instead of an unresolved type (ZNIGHT010), so a `@Provides` method can return it.
- @znight/core@0.9.1

## 0.9.0

### Minor Changes

- 394c247: Breaking: the `__ZNIGHT_METADATA__` export of the generated module is renamed `metadata` (the compiled graph), with no deprecated alias and no default export, and the module also exports `createApplication(options)`, which is `Application.create({ ...options, metadata })`: `main.ts` becomes `const app = await createApplication({ plugins: [...] })` and tests pass `{ metadata }` (RFC 0015). `@znight/core` exports the `CreateApplicationOptions` type (`ApplicationOptions` without `metadata`). The error module exports the same two names, and the ZNIGHT020 diagnostic hints at editor auto-imports of `metadata` and `createApplication`. To migrate: `sed -i '' -e 's/__ZNIGHT_METADATA__ as metadata/metadata/g; s/metadata: __ZNIGHT_METADATA__/metadata/g; s/__ZNIGHT_METADATA__/metadata/g' src/main.ts test/**/*.ts`, then optionally switch `main.ts` to `createApplication`.

### Patch Changes

- Updated dependencies [394c247]
  - @znight/core@0.9.0

## 0.8.0

### Patch Changes

- @znight/core@0.8.0

## 0.7.3

### Patch Changes

- Updated dependencies [bb1c8f1]
  - @znight/core@0.7.3

## 0.7.2

### Patch Changes

- @znight/core@0.7.2

## 0.7.1

### Patch Changes

- 3cbfd77: The `homepage` of every package points to its page of the documentation site.
- Updated dependencies [3cbfd77]
  - @znight/core@0.7.1

## 0.7.0

### Patch Changes

- @znight/core@0.7.0

## 0.6.6

### Patch Changes

- d85b11b: Update oxc-parser from ^0.156.0 to ^0.157.0.
- @znight/core@0.6.6

## 0.6.5

### Patch Changes

- @znight/core@0.6.5

## 0.6.4

### Patch Changes

- 74b6b04: Vite plugin: a dev server restart that fails no longer detaches the plugin from the server still running; the new server replaces the old one only when Vite closes it for the restart.
- Updated dependencies [74b6b04]
  - @znight/core@0.6.4

## 0.6.3

### Patch Changes

- 0eeac37: Fix `export =` cycles that hung the compiler, stale or retained parses of files no compile reads, slow `export *` cycles, the Vite plugin losing its dev server listeners after a restart, and extension load failures cached for the whole session.
- Updated dependencies [dede0c2]
  - @znight/core@0.6.3

## 0.6.2

### Patch Changes

- @znight/core@0.6.2

## 0.6.1

### Patch Changes

- @znight/core@0.6.1

## 0.6.0

### Patch Changes

- Updated dependencies [f6cbef6]
  - @znight/core@0.6.0

## 0.5.1

### Patch Changes

- @znight/core@0.5.1

## 0.5.0

### Patch Changes

- Updated dependencies [469d6bf]
  - @znight/core@0.5.0

## 0.4.0

### Minor Changes

- 3bb4597: Custom parameter decorators (RFC 0010): `createParamDecorator<T, D>({ http, graphql, messaging })` defines a `@CurrentUser()` of your own, checked at build time (target, transport, data argument, value type) and called directly by the generated `invoke` of routes, GraphQL fields and message handlers; resolvers are functions or `ParamResolver` providers in any scope. The compiler adds `AnalyzeContext.paramDecorator` and `TypeHelpers.assignable` to the extension API; `TestApp` instantiates parameter resolvers with the controllers, resolvers and consumers.

### Patch Changes

- Updated dependencies [3bb4597]
  - @znight/core@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [75f4b8c]
  - @znight/core@0.3.0

## 0.2.2

### Patch Changes

- @znight/core@0.2.2

## 0.2.1

### Patch Changes

- 1ecae4f: Schema-first GraphQL (RFC 0007): `graphql.configure({ schema: 'src/**/*.graphql' })` makes the SDL files the schema, binds resolvers by name (`@Resolver('Type')`, `@ResolveField()`), checks coverage and type conformance at build time (ZNIGHT067, ZNIGHT068) and supports GraphQL interfaces; the compiler gains `ValidateContext.inputFiles()`.
- Updated dependencies [1ecae4f]
  - @znight/core@0.2.1

## 0.2.0

### Patch Changes

- b6119e6: `NamedShape.literals` also lists the literals of an alias whose union holds `null` or `undefined` (`type Sort = 'title' | 'newest' | null` gives `['title', 'newest']`), so a nullable literal union keeps its source order.
- @znight/core@0.2.0

## 0.1.4

### Patch Changes

- c21ef01: Type shapes gain instance members (getters, visibility), enum members and literal order; extensions can declare lazy edges and emit extra files, which `znight generate --check` reports when stale.
- Updated dependencies [c21ef01]
  - @znight/core@0.1.4

## 0.1.3

### Patch Changes

- 39f7f5f: Faster validated routes: the generated `invoke` of a route validating arguments with schemas stays synchronous while the schemas validate synchronously (no promise and no `await` per request), and falls back to awaiting them, in parameter order, for asynchronous schemas. `coerce.number`, `coerce.integer` and `coerce.boolean` read plain values without a regular expression, `validate` reads `~standard` once, `isThenable` is exported for the generated code, and code generators get the `block` builder.
- Updated dependencies [39f7f5f]
  - @znight/core@0.1.3

## 0.1.2

### Patch Changes

- @znight/core@0.1.2

## 0.1.1

### Patch Changes

- dc8ac11: Depend on `oxc-parser` 0.156 (`^0.156.0`): the 0.1.0 range (`^0.155.0`) kept applications on 0.155.x.
- @znight/core@0.1.1

## 0.1.0

### Initial release

- First public release of `@znight/compiler`. Znight compiler: Vite plugin that analyzes your code and generates the DI container at build time.
