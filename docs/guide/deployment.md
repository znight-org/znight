---
description: Build and run Znight applications in production on Node.js 24 or Bun, in Docker and Kubernetes, and on serverless platforms where cold starts matter.
---

# Deployment

A Znight application builds to a plain ESM bundle. There is no runtime compiler, no reflection and no
decorator code left: the output runs anywhere Node.js 24+ or Bun 1.3+ runs.

## Build

```sh
vite build   # or: znight build
```

With the default `app` options, the Vite plugin produces a server build:

| Setting                   | Value                              |
| ------------------------- | ---------------------------------- |
| Entry                     | `src/main.ts`                      |
| Output                    | `dist/main.js`                     |
| Target                    | `node24`                           |
| Source maps               | on (`dist/main.js.map`)            |
| Provider source locations | omitted (`sourceLocations: 'dev'`) |

Like any Vite server build, dependencies from `node_modules` stay **external** by default: install
production dependencies next to `dist/` at runtime. To ship a single self-contained file (handy for
serverless), bundle them:

::: code-group

```ts [vite.config.ts]
export default defineConfig({
  plugins: [znight()],
  ssr: { noExternal: true }, // bundle node_modules too (native addons must stay external)
})
```

:::

The build fails on any Znight error, so a broken dependency graph never reaches an artifact.

## Run

::: code-group

```sh [Node.js]
NODE_ENV=production node --enable-source-maps dist/main.js
```

```sh [Bun]
NODE_ENV=production bun --no-env-file dist/main.js
```

:::

- `NODE_ENV=production` disables development-only checks (such as the interceptor sync/async check).
- `--enable-source-maps` makes Node.js stack traces point to your TypeScript sources.
- `--no-env-file` stops Bun from loading `.env`, `.env.production` and `.env.local` into
  `process.env` by itself (with its own precedence and `${VAR}` expansion): with
  [`@znight/config`](/guide/configuration#bun-env-loading), `dotenv()` loads them, the same way
  as on Node.js. `env = false` in `bunfig.toml` does the same for every `bun` command of the project.
- Bun can also run the sources directly (`bun src/main.ts`) if you generate the container first
  (`znight generate` or the [Bun preload](./compiler#bun-preload)); the build output is still the most
  predictable artifact.

## Docker

A multi-stage image that builds with the full toolchain and ships only the bundle and production
dependencies. `znight new` generates it (with a `.dockerignore` leaving out `node_modules`, `dist`,
`.znight`, `.env` files and `.git`) for the package manager of the project; `--no-docker` skips it.

::: code-group

```dockerfile [Node.js]
FROM node:24-slim AS base
WORKDIR /app

# production dependencies only, at the versions of the lockfile
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm pkg delete devDependencies && npm ci --omit=dev

# every dependency: the Znight compiler, Vite and TypeScript run in the build
FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/main.js"]
```

```dockerfile [Bun]
FROM oven/bun:1 AS base
WORKDIR /app

FROM base AS deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production --omit=peer

FROM base AS build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER bun
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "--no-env-file", "dist/main.js"]
```

:::

- The build stage runs the compiler: it needs the dev dependencies (`@znight/compiler`, Vite,
  TypeScript), so the production install happens in its own stage, never before the build.
- The `@znight/*` packages declare the compiler as an optional peer dependency. Installed as a dev
  dependency, it would satisfy that peer and survive `npm prune --omit=dev` (npm marks it
  `devOptional`) or `bun install --production`: hence `npm pkg delete devDependencies` before
  `npm ci --omit=dev`, and `--omit=peer` for Bun (keep the required peers of your dependencies in
  `dependencies`).
- Installs are frozen (`npm ci`, `--frozen-lockfile`): commit the lockfile. With pnpm or Yarn, enable
  Corepack in the base stage (`RUN corepack enable && corepack install --global pnpm@10`) and use
  `pnpm install --frozen-lockfile --prod` or `yarn workspaces focus --all --production` (Yarn 4,
  with `.yarnrc.yml` copied next to `yarn.lock`). pnpm keeps the compiler in its store as the
  optional peer its lockfile resolved for the `@znight/*` packages: the image works, it is only
  larger.
- The official images ship neither `curl` nor `wget`: the runtime itself probes `GET /health`.
- `bun --no-env-file`: the image has no `.env` file, and the environment of the container is the
  configuration.

Use the **exec form** of `CMD` (a JSON array) so the runtime is PID 1 and receives `SIGTERM`
directly. With the shell form, the signal goes to `/bin/sh` and your application is killed without a
graceful shutdown.

## Graceful shutdown in orchestrators

On `SIGTERM`, Znight stops ingress first (the HTTP server stops accepting connections and drains
in-flight requests, consumers stop pulling and finish their messages), then stops your providers,
then closes infrastructure. See [Lifecycle](./lifecycle#graceful-shutdown-app-stop).

Align the timeouts with your platform:

```ts
const app = await createApplication({
  plugins,
  shutdown: { timeoutMs: 25_000, hookTimeoutMs: 10_000 },
})
```

| Platform               | Grace period before `SIGKILL`                     | Suggested `timeoutMs` |
| ---------------------- | ------------------------------------------------- | --------------------- |
| Kubernetes             | `terminationGracePeriodSeconds` (30 s by default) | 25 s                  |
| Docker (`docker stop`) | 10 s by default (`--time`)                        | 8 s                   |
| AWS ECS                | `stopTimeout` (30 s by default)                   | 25 s                  |

On Kubernetes, endpoints are removed asynchronously: a short `preStop` sleep (a few seconds) before
`SIGTERM` avoids sending new requests to a pod that is already draining.

When a signal-triggered shutdown fails, the process exits with code `1`; a second signal forces exit
code `130`.

Event streams and scheduled jobs never finish by themselves, so they are stopped actively:
`HttpPlugin` closes the open [Server-Sent Events](/guide/files-and-streaming#server-sent-events) streams first
(their sources get `sse.shutdownGraceMs`, 1 s, to send final events, then the clients receive a
jittered `retry` and reconnect to another instance), and `SchedulePlugin` aborts the `ctx.signal` of
the running [jobs](/packages/schedule) and waits for them up to its `drainTimeoutMs`. Keep
`sse.shutdownGraceMs` < `drainTimeoutMs` (4 s) < `shutdown.hookTimeoutMs` (5 s), and list
`SchedulePlugin` before `HttpPlugin`: plugins stop in reverse order, so HTTP stops taking requests
before the jobs drain.

`WebSocketPlugin` closes every connection with `1001` and waits for the running handlers up to its
`shutdown.timeoutMs` (3 s by default), and `EventsPlugin` waits for detached listeners up to its
`drainTimeoutMs` (10 s by default). Each plugin's stop step is cut at `shutdown.hookTimeoutMs` and at
what is left of the application's `shutdown.timeoutMs`, shared by all the stop steps. List `EventsPlugin` first so
that it stops last; its drain must then fit in both: raise `hookTimeoutMs` and `timeoutMs`
above `drainTimeoutMs`, or lower `drainTimeoutMs`, for example
`EventsPlugin.configure({ drainTimeoutMs: 8_000 })` with the sample's
`{ timeoutMs: 25_000, hookTimeoutMs: 10_000 }`.

### Event streams behind a proxy

Server-Sent Events go through proxies without special configuration: the plugin flushes the headers
at once, sends `x-accel-buffering: no` (nginx) and `cache-control: no-cache, no-transform`
(caches and compression), and a heartbeat comment every 8 s, below the idle timeouts of
`Bun.serve()` (10 s), nginx and AWS load balancers (60 s) and Cloudflare (100 s). Browsers open at
most 6 HTTP/1.1 connections per origin: serve HTTP/2 at the edge when pages open several streams.

## Configuration and secrets

Configuration classes from [`@znight/config`](/packages/config) are validated when the application
boots: every missing or invalid value is reported at once
([`ZNIGHT006`](/reference/error-codes#znight006)) and the process fails before accepting traffic,
which is exactly what a rolling deployment needs to stop a bad release.

## Serverless and cold starts

Cold starts are where compile-time DI pays off most. At startup, a Znight application:

- imports the bundle (no `reflect-metadata` polyfill, no decorator side effects);
- reads a precomputed resolution order (no graph discovery, no sorting of user code);
- calls generated factories, starting independent async singletons **concurrently**.

Make the most of it:

- **Create the application once**, outside the handler, and reuse it across invocations.
- **Instantiate only what the function needs** with `init.only`.
- **Prune** providers unreachable from your entry points with the compiler's `prune` option.
- **Bundle dependencies** (`ssr.noExternal: true`) to avoid resolving `node_modules` at startup.
- **Keep V8's compiled code** between starts on Node.js: set
  [`NODE_COMPILE_CACHE`](https://nodejs.org/api/module.html#module-compile-cache) to a directory that
  outlives the process, or that you fill by starting the application once while building the image.
- Disable signal handlers (`shutdown.signals: false`) where the platform manages the process.

A queue-triggered function (AWS Lambda with SQS) using a single service:

::: code-group

```ts [src/lambda.ts]
import type { SQSEvent } from 'aws-lambda'
import { createApplication } from './.znight/container.generated.js'
import { OrderService } from './orders/order.service.js'

const app = await createApplication({
  init: { only: [OrderService] }, // build OrderService and its dependencies only
  shutdown: { signals: false },
})
await app.start()
const orders = app.get(OrderService)

export async function handler(event: SQSEvent): Promise<void> {
  for (const record of event.Records) await orders.process(JSON.parse(record.body))
}
```

:::

::: code-group

```ts [vite.config.ts]
export default defineConfig({
  plugins: [znight({ app: { entry: 'src/lambda.ts' }, prune: true })],
  ssr: { noExternal: true },
})
```

:::

For HTTP functions and edge runtimes, use the Hono adapter: `adapter.fetch` is a Fetch handler
(`(request: Request) => Promise<Response>`) running the whole Znight pipeline. Routes are registered
when the application is created (`onBootstrap`), so the handler works without `app.start()`, which
would listen on a port:

::: code-group

```ts [src/worker.ts]
import { HttpPlugin } from '@znight/http'
import { honoAdapter } from '@znight/http/hono'
import { createApplication } from './.znight/container.generated.js'

const adapter = honoAdapter()
await createApplication({
  plugins: [HttpPlugin.configure({ adapter })],
  shutdown: { signals: false },
})

export default { fetch: adapter.fetch }
```

:::

Without `app.start()`, the `onStart` / `onReady` hooks of providers and plugins do not run: keep the
work they would do in factories (or lazy) for such deployments.

## Checklist

1. `vite build` passes (no `ZNIGHT` errors); run `znight generate --check` in CI if `tsc` runs before
   the build.
2. `NODE_ENV=production` is set.
3. The runtime is PID 1 or otherwise receives signals (exec form `CMD`).
4. `shutdown.timeoutMs` is below the platform's grace period.
5. Configuration is validated at boot (`@znight/config`); secrets come from the environment or a
   secret store.
6. Logs, metrics and traces are wired with [`@znight/observability`](/guide/observability).
7. With several instances, database migrations run once per release, not at every boot
   ([Data access](./data-access#migrations)).
