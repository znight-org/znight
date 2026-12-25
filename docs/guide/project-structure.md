---
description: How a Znight application is laid out, which files the compiler scans, where the generated container lives and how to share providers between applications.
---

# Project structure

Znight imposes no structure: the compiler finds providers by their decorators, wherever the files
are. This page shows the layout we recommend, then the few rules that do matter.

## Recommended layout

Group code by **feature**, not by technical layer:

```txt
my-service/
├─ src/
│  ├─ main.ts                      # entry point: creates and starts the application
│  ├─ .znight/
│  │  └─ container.generated.ts    # generated, git-ignored
│  ├─ config/
│  │  └─ app.config.ts             # @Config classes
│  ├─ db/
│  │  └─ db.factory.ts             # @Factory: database pools, clients
│  ├─ users/
│  │  ├─ user.controller.ts        # @Controller
│  │  ├─ user.service.ts           # @Injectable
│  │  ├─ user.repository.ts        # interface UserRepository
│  │  ├─ pg-user.repository.ts     # @Injectable, implements UserRepository
│  │  └─ user.schemas.ts           # validation schemas (Zod, Valibot...)
│  ├─ orders/
│  │  ├─ order.consumer.ts         # @Consumer
│  │  └─ order.service.ts
│  └─ shared/
│     ├─ auth.guard.ts
│     └─ timing.interceptor.ts
├─ test/
│  ├─ users/user.service.test.ts
│  └─ e2e/users.e2e.test.ts
├─ vite.config.ts                  # the build, with the znight() plugin
├─ znight.config.ts                # compiler options
├─ bunfig.toml                     # Bun only: the preload for bun test
├─ tsconfig.json
└─ package.json
```

File names such as `*.service.ts` are a convention for humans. The compiler never looks at them.

The [example applications](/examples) follow this layout. [Data access](./data-access) details the
`db/` folder and the repositories.

## What the compiler scans

The compiler analyses the files that match `include`, minus those that match `exclude`. Both are
relative to the project root:

| Option    | Default                                                |
| --------- | ------------------------------------------------------ |
| `include` | `['src/**/*.{ts,tsx,mts}']`                            |
| `exclude` | `['**/*.{test,spec}.*', '**/*.d.ts', '**/.znight/**']` |

`node_modules`, dot-directories and the generated file are always excluded. So are your tests: a test
double never becomes a provider by accident.

A class must be **exported** to be a provider, because the generated module imports it:

```ts
@Injectable()
class Hidden {} // ✗ ZNIGHT005: not exported

@Injectable()
export class Visible {} // ✓
```

## The entry point

`src/main.ts` creates the application, chooses its plugins and starts it. Apart from tests, it is the
only file that imports the generated module:

::: code-group

```ts [src/main.ts]
import { ConfigPlugin } from '@znight/config'
import { HttpPlugin } from '@znight/http'
import { ObservabilityPlugin } from '@znight/observability'
import { AppConfig } from './config/app.config.js'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [
    ObservabilityPlugin.configure({ logging: { level: 'info' } }), // first: its hooks wrap everything
    ConfigPlugin.configure(), // .env files, then the environment
    HttpPlugin.configure(container => ({ port: container.get(AppConfig).port })),
  ],
})

await app.start()
```

:::

`HttpPlugin` receives a function here. Znight calls it once the config classes exist, so a plugin can
read its options from the configuration
([plugin options](./configuration#plugin-options)).

To use another entry file, set the `app.entry` [compiler option](./compiler#options).

::: tip Share the plugin list with the tests
`znight new` puts the plugins in `src/app.ts`, imported by `main.ts` and by the tests. The tests then
run the production wiring ([how](./testing#production-wiring)).
:::

::: danger Never import the generated module from a provider
`container.generated.ts` imports every provider. If a provider imports it back, directly or through
`main.ts`, the import cycle leaves classes undefined at load time. The compiler reports it as
[`ZNIGHT020`](/reference/error-codes#znight020). Inject the `Container` instead.
:::

## The generated module

The compiler writes `src/.znight/container.generated.ts`. Do not edit it and do not commit it: it is
rebuilt from your sources by `vite build`, `znight dev`, Vitest, the Bun preload and
`znight generate`.

`tsc` needs the file to exist. In CI, run `znight generate` before it ([Git and CI](./compiler#git-and-ci)).

## Sharing providers between applications

In a monorepo, a package can hold providers used by several applications. There are two ways to do it.

**A source library** is analysed from its TypeScript sources, like your own code. It is the simplest
choice inside a monorepo. The package opts in from its manifest:

::: code-group

```json [packages/auth/package.json]
{
  "name": "@acme/auth",
  "exports": { ".": "./src/index.ts" },
  "znight": { "apiVersion": 1, "library": "source" }
}
```

:::

**A compiled library** is built first, with the compiler option `library: true`. The build writes
`dist/znight.providers.json`, and the manifest points to it. Choose it for a package you publish:

```json
{
  "znight": { "apiVersion": 1, "providers": "./dist/znight.providers.json" }
}
```

Either way, applications inject the providers of the package like their own. Details are in
[Provider libraries](./compiler#provider-libraries), and the [monorepo example](/examples#monorepo) runs
both.

## Tests

Put tests in `test/`, or next to the code as `*.test.ts` or `*.spec.ts`: neither is scanned.

```txt
test/
├─ users/user.service.test.ts     # TestBed: real UserService, mocked dependencies
└─ e2e/users.e2e.test.ts          # TestApp: the real application, in-memory HTTP requests
```

[Testing](./testing) covers both tools.
