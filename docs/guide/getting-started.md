---
description: Create a Znight application with the CLI or by hand, write a first service and controller, then build and run it on Node.js or Bun.
---

# Getting started

There are two ways to start:

- [with the CLI](#create-a-project-with-the-cli): a running API in one minute;
- [by hand](#manual-setup): the same thing file by file, to understand each piece.

You need [Node.js](https://nodejs.org) 24 or later, or [Bun](https://bun.sh) 1.3 or later. Znight is
ESM only.

## Create a project with the CLI

::: code-group

```sh [npm]
npx @znight/cli new my-service
```

```sh [pnpm]
pnpm dlx @znight/cli new my-service
```

```sh [bun]
bunx @znight/cli new my-service
```

:::

The CLI asks a few questions: package manager, HTTP adapter, features. The defaults are fine for a
first project, and `--yes` accepts them all. Then start the application:

```sh
cd my-service
npm run dev # rebuilds and restarts on every change
```

```sh
curl http://localhost:3000/greetings/Ada
# {"message":"Hello, Ada."}
```

With the defaults, the project contains:

```txt
my-service/
├─ src/
│  ├─ main.ts                    # entry point: creates and starts the application
│  ├─ app.ts                     # the list of plugins, shared by main.ts and the tests
│  └─ app/
│     ├─ app.config.ts           # typed configuration, read from the environment
│     ├─ greeting.schemas.ts     # Zod schema of the request body
│     ├─ greeting.service.ts     # a service
│     ├─ greeting.controller.ts  # GET /greetings/:name, POST /greetings
│     └─ health.controller.ts    # GET /health
├─ test/                         # a unit test and an in-memory HTTP test
├─ vite.config.ts                # the build, with the znight() plugin
├─ znight.config.ts              # compiler options
├─ Dockerfile                    # production image
├─ tsconfig.json
└─ package.json                  # scripts: dev, build, start, generate, typecheck, test
```

Messaging, scheduling, OpenAPI, GraphQL and WebSockets are optional features: pick them when the CLI
asks, or pass `--features`. The [CLI reference](/packages/cli#create-a-project) lists the features and
every flag.

You can stop here and explore the project, or read on to build one yourself.

## Manual setup

This part builds a small users API: a repository behind an interface, a service and a controller.

### 1. Install the packages

::: code-group

```sh [npm]
npm install @znight/core @znight/http fastify
npm install -D @znight/compiler @znight/cli vite typescript @types/node
```

```sh [pnpm]
pnpm add @znight/core @znight/http fastify
pnpm add -D @znight/compiler @znight/cli vite typescript @types/node
```

```sh [bun]
bun add @znight/core @znight/http fastify
bun add -d @znight/compiler @znight/cli vite typescript @types/node
```

:::

| Package            | Role                                                                |
| ------------------ | ------------------------------------------------------------------- |
| `@znight/core`     | The runtime: container, lifecycle, plugins, decorators              |
| `@znight/http`     | Controllers and the HTTP server, here on Fastify                    |
| `@znight/compiler` | Generates the container, as a Vite plugin. Build time only.         |
| `@znight/cli`      | The `znight` command: `dev`, `generate`, code generators. Optional. |

### 2. Configure TypeScript

::: code-group

```json [tsconfig.json]
{
  "compilerOptions": {
    "target": "ES2024",
    "lib": ["ES2024", "ESNext.Disposable"],
    "module": "preserve",
    "moduleResolution": "bundler",
    "strict": true,
    "experimentalDecorators": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["src"]
}
```

:::

`experimentalDecorators` is required: it enables parameter decorators such as `@Param()`. You need
neither `emitDecoratorMetadata` nor `reflect-metadata`.

### 3. Add the Vite plugin

::: code-group

```ts [vite.config.ts]
import { znight } from '@znight/compiler'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [znight()],
})
```

:::

The plugin compiles the container. It also sets Vite up to build a server: the entry is
`src/main.ts`, the output is `dist/` and the target is Node.js 24.

You will not need [compiler options](./compiler#options) for this page.

### 4. Scripts and ignored files

Add these fields to the `package.json` of step 1, and ignore the build outputs in git:

::: code-group

```json [package.json]
{
  "type": "module",
  "scripts": {
    "dev": "znight dev",
    "build": "vite build",
    "start": "node dist/main.js",
    "typecheck": "znight generate && tsc --noEmit"
  }
}
```

```txt [.gitignore]
node_modules
dist
.znight
```

:::

`.znight` holds the generated container. It is rebuilt from your sources every time, so do not commit
it.

## Write your first provider

A **provider** is a class that the container creates for you. Mark it with `@Injectable()`, export it,
and declare what it needs in its constructor.

Start with a model and a repository **interface**:

::: code-group

```ts [src/users/user.repository.ts]
export interface User {
  id: number
  name: string
}

export interface UserRepository {
  findById(id: number): Promise<User | undefined>
}
```

:::

Implement it in memory. The `implements UserRepository` clause tells the compiler which class to use
for the interface:

::: code-group

```ts [src/users/in-memory-user.repository.ts]
import { Injectable } from '@znight/core'
import type { User, UserRepository } from './user.repository.js'

@Injectable()
export class InMemoryUserRepository implements UserRepository {
  readonly #users = new Map<number, User>([[1, { id: 1, name: 'Ada Lovelace' }]])

  async findById(id: number): Promise<User | undefined> {
    return this.#users.get(id)
  }
}
```

:::

Then write a service that depends on the interface, not on the implementation:

::: code-group

```ts [src/users/user.service.ts]
import { Injectable } from '@znight/core'
import type { User, UserRepository } from './user.repository.js'

@Injectable()
export class UserService {
  constructor(private readonly users: UserRepository) {}

  findById(id: number): Promise<User | undefined> {
    return this.users.findById(id)
  }
}
```

:::

::: tip Nothing to register
There is no module and no `providers` array to update. The compiler finds these classes because they
are decorated and exported ([Automatic wiring](./automatic-wiring)).
:::

`import type` is fine for an injected interface or class: the compiler reads types from the source.

## Add a controller

A controller is a provider whose methods serve routes:

::: code-group

```ts [src/users/user.controller.ts]
import { Controller, Get, NotFoundException, Param } from '@znight/http'
import type { User } from './user.repository.js'
import { UserService } from './user.service.js'

@Controller('/users')
export class UserController {
  constructor(private readonly users: UserService) {}

  @Get('/:id')
  async getUser(@Param('id') id: number): Promise<User> {
    const user = await this.users.findById(id)
    if (user === undefined) throw new NotFoundException(`User ${id} not found`)
    return user
  }
}
```

:::

`id` is declared as a `number`, so it arrives as a number. A request to `/users/abc` is answered with
`400 Bad Request` before your method runs.

## Bootstrap the application

::: code-group

```ts [src/main.ts]
import { HttpPlugin } from '@znight/http'
import { fastifyAdapter } from '@znight/http/fastify'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [HttpPlugin.configure({ adapter: fastifyAdapter(), port: 3000 })],
})

await app.start() // Ctrl+C (SIGINT) or SIGTERM stops it gracefully
```

:::

The compiler writes `createApplication()` from your decorated classes. You only list the **plugins**:
they add runtime features, here an HTTP server.

::: warning Only entry points import the generated module
Import `container.generated` from `main.ts` and from tests, never from a provider: that would create
an import cycle ([`ZNIGHT020`](/reference/error-codes#znight020)).
:::

## Build and run

```sh
npm run build   # compiles the container, then bundles to dist/
npm start       # node dist/main.js
```

```sh
curl http://localhost:3000/users/1
# {"id":1,"name":"Ada Lovelace"}
curl -i http://localhost:3000/users/abc
# HTTP/1.1 400 Bad Request
```

While you develop, use `npm run dev`: it rebuilds and restarts the process on every change.

::: details Running on Bun
The build output runs on Bun as is:

```sh
bun --no-env-file dist/main.js
```

Bun can also run your sources without a build. The compiler's preload generates the container first
and serves it from memory:

```sh
bun --preload @znight/compiler/bun --no-env-file --watch src/main.ts
```

`--no-env-file` stops Bun from loading `.env` files by itself, so that `@znight/config` reads them the
same way as on Node.js ([why](/guide/configuration#bun-env-loading)). For `bun test`, declare the
preload in `bunfig.toml` ([Bun preload](./compiler#bun-preload)).
:::

::: details Why not `node src/main.ts`?
Node.js runs TypeScript by stripping types, and decorators cannot be stripped that way. Run the build
output with Node.js, or run the sources with Bun.
:::

## Look at what the compiler generated

Open `src/.znight/container.generated.ts`. This is the part that wires your classes:

```ts
export const metadata: ZnightMetadata = {
  // ...
  providers: {
    ['src/users/in-memory-user.repository.ts#InMemoryUserRepository']: {
      scope: 'singleton',
      class: InMemoryUserRepository,
      deps: [],
      factory: () => new InMemoryUserRepository(),
    },
    ['src/users/user.service.ts#UserService']: {
      scope: 'singleton',
      class: UserService,
      deps: ['src/users/in-memory-user.repository.ts#InMemoryUserRepository'],
      factory: d => new UserService(d[0]),
    },
    // UserController...
  },
  resolutionOrder: [
    'src/users/in-memory-user.repository.ts#InMemoryUserRepository',
    'src/users/user.service.ts#UserService',
    'src/users/user.controller.ts#UserController',
  ],
  // ...
}
```

`UserService` asked for a `UserRepository`, and the compiler bound it to `InMemoryUserRepository`. In
NestJS, you would write this wiring by hand, in modules.

## Break it on purpose

Remove `@Injectable()` from `InMemoryUserRepository` and build again:

```txt
✗ ZNIGHT001: Missing provider for 'UserRepository' required by UserService
 --> src/users/user.service.ts:6:39
  |
6 |   constructor(private readonly users: UserRepository) {}
  |                                       ^^^^^^^^^^^^^^
  = hint: InMemoryUserRepository (src/users/in-memory-user.repository.ts:5) implements UserRepository but is not a provider: add @Injectable()

Build failed with 1 error
```

The build stops, with the location and the fix. The [error reference](/reference/error-codes) explains
every code.

## Next steps

Learn the core ideas, in this order:

1. [Automatic wiring](./automatic-wiring): what replaces modules.
2. [Dependency injection](./dependency-injection): interfaces, qualifiers, factories.
3. [Project structure](./project-structure): how to organise a growing application.

Then pick what your application needs:

- [Controllers and routes](./http), and [Validation](./validation) with schemas.
- [Data access](./data-access): replace the in-memory repository with a database.
- [Security](./security): access rules checked at build time.
- [Testing](./testing): unit tests with automatic mocks, HTTP tests without a network.

Working with an AI assistant? Give it [llms.txt](/llms.txt): the index of this documentation, with what
makes Znight different from NestJS. Every page also exists as Markdown, at its address followed by `.md`.
