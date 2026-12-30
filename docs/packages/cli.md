---
description: "@znight/cli - the znight command: scaffold projects, generate the container and code, run the development loop, build and start."
---

# @znight/cli <Badge type="tip" text="since 0.1.0" />

The `znight` command: create a project, generate code, run the development loop, build and start. It
runs on Node.js 24+ and Bun 1.3+.

```sh
npx @znight/cli new my-service                    # a new project
npm install -D @znight/cli @znight/compiler vite  # or in an existing one
```

`vite` and `@znight/compiler` are optional peer dependencies. The CLI uses the versions of your project,
and loads them only for the commands that need them (`generate`, `dev`, `build`).

::: tip Guide
This page is the reference. To see the commands in context, read
[Getting started](/guide/getting-started), [development workflow](/guide/compiler#development-workflow),
[Git and CI](/guide/compiler#git-and-ci) and [Deployment](/guide/deployment).
:::

## Commands

| Command                       | Description                                                                        |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| `znight new [name]`           | [Create a project](#create-a-project), interactively or from flags                 |
| `znight g <schematic> <name>` | [Generate code](#generate-code): a service, a controller, a job...                 |
| `znight generate`             | [Write the generated container](#generate-the-container), check it or watch it     |
| `znight dev`                  | [Rebuild and restart](#development-loop) on every change                           |
| `znight build`                | [Production build](#build-and-start): `src/main.ts` → `dist/main.js`               |
| `znight start`                | [Run the production build](#build-and-start)                                       |
| `znight openapi`              | Write the [OpenAPI document](/packages/openapi#emitting-openapi-json), or check it |

`znight <command> --help` prints the options of a command. Every flag is also in the
[package README](../../packages/cli/README.md).

Exit codes: `0` success, `1` failure, `2` invalid usage, `130` cancelled.

## Create a project

```sh
npx @znight/cli new my-service          # asks the questions
npx @znight/cli new my-service --yes    # takes the defaults
```

Each question has a flag that answers it up front:

| Question             | Flag           | Values                                                           | Default                 |
| -------------------- | -------------- | ---------------------------------------------------------------- | ----------------------- |
| Package manager      | `--pm`         | `bun`, `npm`, `pnpm`, `yarn`                                     | the one running the CLI |
| HTTP adapter         | `--adapter`    | `fastify`, `node`, `express`, `hono`                             | `fastify`               |
| Features             | `--features`   | a comma-separated list of [features](#features), `all` or `none` | `config,observability`  |
| OpenAPI reference UI | `--openapi-ui` | `scalar`, `swagger`, `none` (asked with the `openapi` feature)   | `scalar`                |
| Add a Dockerfile     | `--no-docker`  |                                                                  | yes                     |
| Install dependencies | `--no-install` |                                                                  | yes                     |
| Initialise git       | `--no-git`     |                                                                  | yes                     |

```sh
npx @znight/cli new my-service --yes --adapter node --features all
npx @znight/cli new my-service --yes --pm bun --features config,observability,openapi --openapi-ui swagger
npx @znight/cli new my-worker --yes --features config,observability,schedule --no-docker
```

### Features

| Feature         | Adds                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------- |
| `config`        | [`@znight/config`](/packages/config): a typed `@Config` class read from the environment         |
| `observability` | [`@znight/observability`](/packages/observability): request logs, pretty-printed in development |
| `messaging`     | [`@znight/messaging`](/packages/messaging): a consumer and an in-memory broker                  |
| `schedule`      | [`@znight/schedule`](/packages/schedule): a cron job and its test on a virtual clock            |
| `openapi`       | [`@znight/openapi`](/packages/openapi): `/openapi.json`, and an API reference on `/docs`        |
| `graphql`       | [`@znight/graphql`](/packages/graphql): `/graphql` and a code-first resolver                    |
| `websocket`     | [`@znight/websocket`](/packages/websocket): a gateway on `/ws` and its test                     |

You add the rest yourself, as each page shows: [`@znight/events`](/packages/events), [`@znight/cache`](/packages/cache),
[`@znight/cloudflare`](/packages/cloudflare) and the [Bun adapter](/packages/http#adapters).

### What the project contains

- A small **greeting API** with its tests, run by `bun test` in Bun projects and by Vitest otherwise.
  [Getting started](/guide/getting-started#create-a-project-with-the-cli) shows its files.
- **`znight.config.ts`**, the compiler options. The Vite plugin, the Bun preload and `znight generate`
  all read them there.
- **Logs** named after the project: readable in development, JSON in production. Metrics and tracing
  are off until you turn them on.
- A multi-stage **`Dockerfile`**. Its image holds `dist/` and the production dependencies only, runs as
  a non-root user and checks `GET /health` ([Deployment](/guide/deployment#docker)).

::: details How the logger knows the environment
`znight dev` sets `NODE_ENV=development`; `znight start` and the `Dockerfile` set
`NODE_ENV=production`. With the `config` feature, `AppConfig.environment` reads that variable and
defaults to `'production'`:

```ts
ObservabilityPlugin.configure(container => ({
  logging: { name: 'my-service', pretty: container.get(AppConfig).environment === 'development' },
  metrics: false,
  tracing: false,
}))
```

`pino-pretty` is a dev dependency, so the production image does not ship it.
:::

::: details Bun projects run on Bun
Their `dev` and `start` scripts pass `--runtime bun`. It is needed because the `znight` binary has a
`node` shebang: `bun run` starts it on Node.js.
:::

## Generate code

```sh
npx znight g service users/user      # src/users/user.service.ts, UserService
npx znight g controller users/user   # src/users/user.controller.ts, UserController
npx znight g job reports/digest      # src/reports/digest.jobs.ts, DigestJobs
```

The files are plain TypeScript with the right decorators. There is nothing to register afterwards: the
compiler discovers them.

Schematics: `service`, `controller`, `consumer`, `config`, `guard`, `interceptor`, `factory` and `job`.

| Option      | Effect                                                                    |
| ----------- | ------------------------------------------------------------------------- |
| `--path`    | Base directory (`--path src/emails`)                                      |
| `--flat`    | Do not create a directory for the element                                 |
| `--aop`     | `interceptor`: a method interceptor (`@Intercept`) instead of an HTTP one |
| `--force`   | Overwrite existing files                                                  |
| `--dry-run` | Print the files instead of writing them                                   |

Job names must be unique in the application ([`ZNIGHT041`](/reference/error-codes#znight041)), so the
CLI builds them from the directories under `src/`: `g job reports/digest` names its job
`reports.digest.daily`.

## Generate the container

```sh
npx znight generate            # ✓ Generated src/.znight/container.generated.ts (12 providers, 30 files, 48ms)
npx znight generate --check    # CI: exits with 1 when the file is missing or stale, never writes
npx znight generate --watch    # for tsc --watch and editors; re-parses only the changed files
```

`znight dev` and `znight build` generate the container themselves. Use this command when nothing else
does: before `tsc`, or in CI.

The compiler options come from the first of:

1. `znight.config.ts`, or the file named by `ZNIGHT_CONFIG`;
2. the `znight()` plugin of your Vite config (`--config <file>` to choose one), with the `root`, the
   aliases and the conditions of that config;
3. the defaults.

**`--check`** names every missing or stale file. That includes the files compiler extensions write next
to the module, such as an SDL schema. In library mode it also includes `dist/znight.providers.json`:
if your build cleans `dist/`, run `znight generate` after it.

**`--watch`** follows the `include` directories of the project and of its source libraries, the project
root and the files the compiler read.

## Development loop

```sh
npx znight dev
npx znight dev --runtime bun --inspect -- --verbose   # arguments after -- go to the application
```

`znight dev` runs `vite build --watch` and **restarts the whole process** after each successful build.
Providers are never replaced one by one: a restart is fast and always consistent.

- **A failed build** keeps the last good process running. So does a compiler error: the diagnostics are
  printed and the restart waits until the code compiles again.
- **`Ctrl+C`** stops the application gracefully, and a second one kills it. `SIGTERM`, `SIGHUP` and
  `SIGQUIT` do the same. The application receives exactly one signal, because it runs in its own
  process group.
- **On restart**, the old process gets `SIGTERM`, then `SIGKILL` after `--kill-timeout`.
- **`NODE_ENV`** is `development` in the application, unless you set it.

## Build and start

```sh
npx znight build                 # vite build with your Vite config; compiler errors fail the build
npx znight start                 # node --enable-source-maps dist/main.js, NODE_ENV=production
npx znight start --runtime bun
```

On Linux and macOS, `znight start` replaces itself with the runtime: same PID, signals and exit code.
That makes it a good container entry point.

The `root` of your Vite config is resolved against the project root (`--root`), as the Vite CLI does.
`znight dev` and `znight generate` follow the same rule.

### With the OpenAPI document

```sh
npx znight build --openapi                        # also writes dist/openapi.json
npx znight build --openapi --openapi-prefix /api  # with servers: [{ url: '/api' }]
```

Pass the `prefix` of your `HttpPlugin` with `--openapi-prefix`, so that the file has the same `servers`
as the document the application serves. `znight openapi` writes the document without a build: see
[Emitting `openapi.json`](/packages/openapi#emitting-openapi-json).

## In CI

```sh
npx znight generate --check   # the generated container is up to date
npx tsc --noEmit
npx znight build
```
