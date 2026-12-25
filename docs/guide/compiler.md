---
description: How the Znight compiler analyses your code, its options, the generated container module, the Vite plugin, the Bun preload, Git/CI policy and provider libraries.
---

# The compiler

`@znight/compiler` reads your TypeScript sources, binds every dependency, checks the graph and writes the
module that the runtime executes. You rarely call it yourself: it runs inside the tools you already use.

| You run                            | The compiler runs as                       |
| ---------------------------------- | ------------------------------------------ |
| `vite build`, `znight dev`, Vitest | [A Vite plugin](#the-vite-plugin)          |
| `bun test`, `bun --watch`          | [A Bun preload](#bun-preload)              |
| `znight generate`                  | [A command](#git-and-ci), for CI and `tsc` |

All of them take the same [options](#options) and produce the same container.

## How it works

![Compiler pipeline: 1 scan, 2 parse (cached per file), 3 resolve identities, 4 analyse classes, 5 bind, 6 validate (ZNIGHT diagnostics), 7 emit container.generated.ts, written only if its content changed](/diagrams/compiler-pipeline.svg)

1. **Scan** the files matched by `include` and `exclude`, plus the [provider libraries](#provider-libraries).
2. **Parse** them with [oxc](https://oxc.rs), a native parser. The result is cached by content, so a
   rebuild only parses what changed.
3. **Resolve identities.** Every class, interface and decorator gets one identity, such as
   `src/users/user.service.ts#UserService`, however it is imported. Renamed imports and barrel files work.
4. **Analyse classes**: decorators, constructor parameters, routes, consumers, config classes.
5. **Bind** every dependency to a provider
   ([algorithm](./dependency-injection#how-a-dependency-is-bound)).
6. **Validate** the graph ([error codes](/reference/error-codes)).
7. **Emit** the module, and write it only if its content changed.

### What the compiler reads

The compiler **reads** decorators and types, it never runs your code. This has one consequence for you:
the arguments of a decorator must be known at build time.

```ts
export const API_PREFIX = '/api/v1'

@Controller(`${API_PREFIX}/users`) // ✓ evaluated: '/api/v1/users'
export class UserController {}

@Controller(process.env.PREFIX) // ✗ ZNIGHT005: not known at build time
export class AdminController {}
```

- **Paths, names and scopes** can be literals, constants (even from another file or package), template
  literals or simple arithmetic.
- **Schemas, guards and option objects** can be any expression that the compiler can evaluate, or a
  reference to an **exported** constant, which the generated module imports.

## Options

Keep the options in a `znight.config.ts`, as `znight new` does. The Bun preload and `znight generate`
read this file, and `vite.config.ts` passes it to the plugin:

::: code-group

```ts [znight.config.ts]
import type { ZnightOptions } from '@znight/compiler'

export default {
  include: ['src/**/*.ts'],
  strictValidation: true,
} satisfies ZnightOptions
```

```ts [vite.config.ts]
import { znight } from '@znight/compiler'
import { defineConfig } from 'vite'

import options from './znight.config.ts'

export default defineConfig({ plugins: [znight(options)] })
```

:::

**Checks and output**

| Option             | Default | Description                                                                                |
| ------------------ | ------- | ------------------------------------------------------------------------------------------ |
| `strictValidation` | `false` | Report [unvalidated inputs](./validation#unvalidated-inputs) as errors instead of warnings |
| `reportUnused`     | `false` | Warn about providers that nothing uses ([`ZNIGHT019`](/reference/error-codes#znight019))   |
| `prune`            | `false` | Leave unused providers out of the generated module                                         |
| `stripDecorators`  | `true`  | Remove Znight decorators from the bundle                                                   |
| `sourceLocations`  | `'dev'` | Add the location of each provider, for runtime errors: `'dev'`, `'always'` or `false`      |

**Files**

| Option            | Default                                                | Description                                                            |
| ----------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- |
| `root`            | Vite root, or the current directory                    | Project root. Globs and `outFile` are relative to it                   |
| `include`         | `['src/**/*.{ts,tsx,mts}']`                            | Files to analyse                                                       |
| `exclude`         | `['**/*.{test,spec}.*', '**/*.d.ts', '**/.znight/**']` | Files to leave out, also in provider libraries                         |
| `outFile`         | `'src/.znight/container.generated.ts'`                 | The generated module                                                   |
| `importExtension` | `'js'`                                                 | Extension of its relative imports: `'js'`, `'ts'` or `'none'`          |
| `tsconfig`        | The nearest one of each file                           | The tsconfig that resolves `paths`, or `false` for none                |
| `conditions`      | `[]`                                                   | Extra export conditions to find sources, such as a workspace condition |
| `app`             | `{ entry: 'src/main.ts' }`                             | The [server build defaults](#the-vite-plugin), or `false`              |

**Libraries and extensions**

| Option              | Default | Description                                                                          |
| ------------------- | ------- | ------------------------------------------------------------------------------------ |
| `libraries`         | `[]`    | Packages analysed from their sources ([provider libraries](#provider-libraries))     |
| `library`           | `false` | Build a compiled library: also write `dist/znight.providers.json`                    |
| `externals`         | `[]`    | Types that your own plugins supply at runtime: `'src/clock.ts#Clock'`, `'@acme/x#Y'` |
| `trustedExtensions` | `[]`    | Third-party packages allowed to load a [compiler extension](#compiler-extensions)    |
| `extensions`        | `[]`    | Extension objects to add                                                             |

::: details The config file in detail
The file can be `znight.config.ts`, `.mts`, `.js` or `.mjs`. It exports the options, or a function that
returns them. The `ZNIGHT_CONFIG` environment variable names another file. A relative `root` is resolved
from the directory of the file.
:::

## The generated module

The compiler writes a regular TypeScript module with two exports:

- `createApplication(options)`, which `main.ts` calls;
- `metadata`, the compiled graph, which tests pass to `TestApp.create({ metadata })` and
  `TestBed.create(X, { metadata })`.

Here is the module of the [getting started](./getting-started) application, without its first lines:

::: code-group

```ts [src/.znight/container.generated.ts]
export const metadata: ZnightMetadata = {
  version: 1,
  compiler: '0.9.2',
  providers: {
    ['src/users/in-memory-user.repository.ts#InMemoryUserRepository']: {
      scope: 'singleton',
      class: InMemoryUserRepository,
      deps: [],
      factory: () => new InMemoryUserRepository(),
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
      deps: ['src/users/in-memory-user.repository.ts#InMemoryUserRepository'],
      factory: d => new UserService(d[0]),
    },
  },
  resolutionOrder: [
    'src/users/in-memory-user.repository.ts#InMemoryUserRepository',
    'src/users/user.service.ts#UserService',
    'src/users/user.controller.ts#UserController',
  ],
  aliases: {
    ['src/users/user.repository.ts#UserRepository']: 'src/users/in-memory-user.repository.ts#InMemoryUserRepository',
  },
  extensions: {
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

:::

How to read it:

- `providers` has one entry per class, with the `factory` that creates it from its `deps`;
- `resolutionOrder` is the order in which singletons are created;
- `aliases` maps each interface to its implementation;
- `extensions` holds what feature packages need, here the routes. `invoke` extracts and converts the
  parameters, then calls your method.

What you can rely on:

- **You can debug it.** Factories are ordinary `new X(...)` calls: put a breakpoint in one.
- **`tsc` checks it**, under the strictest settings. A handler whose signature does not match its
  decorators fails the type check.
- **It is deterministic.** The same sources give the same file, byte for byte, on every OS.

## The Vite plugin

`znight()` compiles the container before Vite bundles your code. Any error fails the build, and nothing
is written.

**It configures a server build.** The entry is `src/main.ts`, the output `dist`, the target `node24`, with
source maps. The values you set yourself are kept. With `app: false`, or your own `build.ssr` or
`build.lib`, the plugin leaves the Vite config alone.

**It removes Znight decorators** from the bundle, with accurate source maps. Your other decorators are
untouched.

**In watch mode**, it recompiles only the files that changed. While there are errors, it prints them and
`znight dev` keeps the last working process running.

**Under Vitest**, it compiles the container before the tests import it.

::: details How the module is served
The plugin serves the generated module from memory, so a fresh checkout works before the file exists. The
copy on disk is for `tsc` and your editor. It is written only when its content changes and never while
there are errors, and a read-only file system gives a warning. Import the module by a relative path, not
through an alias.

While there are errors, the plugin serves a module that throws a `ZnightError` with the diagnostics. A
broken graph never runs silently.

Tools can read `plugin.api`: `options`, `compiler`, `result` (the latest compile result) and `ready()`,
which compiles the pending changes.
:::

## Diagnostics

A problem is printed with its location, the code and hints:

```txt
✗ ZNIGHT001: Missing provider for 'EmailService' required by NotificationService
  --> src/notification/notification.service.ts:12:29
   |
12 |     private readonly email: EmailService,
   |                             ^^^^^^^^^^^^
   = hint: EmailService (src/email/email.service.ts:3) is not a provider: add @Injectable()
```

Errors fail the build. Warnings, such as [`ZNIGHT017`](/reference/error-codes#znight017), do not. The
[error reference](/reference/error-codes) explains every code.

## Git and CI

The generated module is derived from your sources: **do not commit it**. Ignore the `.znight` folder.

`tsc` needs the file to exist. When you do not go through Vite or the Bun preload, generate it first:

```sh
znight generate          # write src/.znight/container.generated.ts
znight generate --watch  # keep it up to date for your editor
znight generate --check  # exit 1 when the file is missing or stale
```

A typical CI pipeline:

```sh
znight generate
tsc --noEmit
bun test          # or vitest
vite build
```

## Development workflow

Run `znight dev`. It rebuilds on every change and **restarts the process** after every successful build.

Providers are never replaced inside a running process. A restart is fast, because there is no graph to
discover, and it always leaves you in a consistent state.

## Bun preload

Bun runs TypeScript directly, decorators included. The preload generates the container before your code
starts, and serves it from memory.

For `bun test`, declare it in `bunfig.toml`:

::: code-group

```toml [bunfig.toml]
[test]
preload = ["@znight/compiler/bun"]
```

:::

To run the application from its sources, pass it on the command line:

```sh
bun --preload @znight/compiler/bun --no-env-file --watch src/main.ts
```

`--no-env-file` stops Bun from loading `.env` files by itself
([why](/guide/configuration#bun-env-loading)).

When the compilation fails, the preload prints the diagnostics. `bun test` then exits with code 1, and
`bun --watch` waits for a fix.

::: details Good to know

- **New files.** `bun --watch` only watches files it has loaded. A provider file that you have just
  created is picked up at the next restart.
- **Container images.** The import of the generated module resolves only when the file exists. Run
  `znight generate` when you build the image. A read-only file system gives a warning.
- **Logs.** The `logLevel` option, in `znight.config.ts`, is `'warn'` by default. `'info'` adds a summary
  line, `'silent'` prints nothing.
  :::

::: details Writing your own preload file
Importing `@znight/compiler/bun` **runs** the preload. In your own preload file, use the functions of the
package root instead:

```ts
// preload.ts (bunfig.toml: preload = ["./preload.ts"])
import { createPreload, loadZnightConfig } from '@znight/compiler'

const { options } = await loadZnightConfig()
await createPreload({ ...options, logLevel: 'info' })
```
:::

## Programmatic API

`compile()` analyses a project in memory, and `generate()` also writes the file. Both are documented in the
[package reference](/packages/compiler#programmatic-api).

## Provider libraries

Providers can live in another package of your monorepo, or in a published library. Applications inject
them like their own.

**A source library** is analysed from its TypeScript sources. List the package in the `libraries` option,
or let it opt in from its manifest:

::: code-group

```json [packages/auth/package.json]
{
  "name": "@acme/auth",
  "exports": { ".": "./src/index.ts" },
  "znight": { "apiVersion": 1, "library": "source" }
}
```

:::

**A compiled library** is built with the option `library: true`. The build describes its providers in
`dist/znight.providers.json`, and the manifest points to this file:

```json
{
  "znight": { "apiVersion": 1, "providers": "./dist/znight.providers.json" }
}
```

A library provider must be exported from the public entry of its package: the generated module imports it
from there. Its token is `@acme/auth#JwtService`.

## Compiler extensions

Feature packages teach the compiler their decorators through **extensions**: `@znight/http` brings routes,
`@znight/messaging` consumers, `@znight/config` config classes. Installing the package is enough, because
its manifest declares the extension.

An extension from a third-party package must be listed in `trustedExtensions`, since it runs in your
build.

An extension may also write **extra files** next to the generated module, such as a GraphQL schema.
`znight generate --check` checks them too.

Writing an extension is an advanced topic: see the [specification](/contributing/architecture).
