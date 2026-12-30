---
description: Build and run Znight applications in production on Node.js 24 or Bun, in Docker and Kubernetes, and on serverless platforms where cold starts matter.
---

# Deployment

A Znight application builds to a plain JavaScript file. It runs anywhere Node.js 24+ or Bun 1.3+ runs:

```sh
znight build
NODE_ENV=production node --enable-source-maps dist/main.js
```

## Build

`znight build` and `vite build` do the same thing: they compile `src/main.ts` to `dist/main.js`, with its source map.
A Znight error fails the build, so a broken dependency graph never reaches production.

The dependencies in `node_modules` are **not** in the bundle: install them next to `dist/`. To get a single file
instead, for a serverless function for example, bundle them:

::: code-group

```ts [vite.config.ts]
export default defineConfig({
  plugins: [znight()],
  ssr: { noExternal: true }, // bundle node_modules too (native addons must stay external)
})
```

:::

## Run

::: code-group

```sh [Node.js]
NODE_ENV=production node --enable-source-maps dist/main.js
```

```sh [Bun]
NODE_ENV=production bun --no-env-file dist/main.js
```

:::

- `NODE_ENV=production` turns off the checks made for development.
- `--enable-source-maps` makes the stack traces of Node.js point to your TypeScript files.
- `--no-env-file` stops Bun from loading `.env` files by itself. `@znight/config` loads them the same way on Bun and
  Node.js: see [Bun and `.env` files](/guide/configuration#bun-env-loading).

## Docker

`znight new` creates this `Dockerfile`, for your package manager, with a `.dockerignore`. The final image contains
only the bundle and the production dependencies:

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

If you write your own, keep these points in mind:

- **Write `CMD` as a JSON array.** The runtime then receives `SIGTERM` directly. With `CMD node dist/main.js`, a shell
  receives it, and your application is killed without a graceful shutdown.
- **Install the production dependencies in their own stage.** The build needs the dev dependencies: the compiler, Vite
  and TypeScript.
- **Commit the lockfile**, since `npm ci` and `--frozen-lockfile` need it.
- **Probe `/health` with the runtime.** The official images have neither `curl` nor `wget`.

::: details Why `npm pkg delete devDependencies` and `--omit=peer`?
The `@znight/*` packages declare the compiler as an optional peer dependency. When it is also in your dev
dependencies, npm and Bun keep it in a production install. These two commands leave it out.

With Bun, `--omit=peer` skips all the peer dependencies: list the ones that you need in `dependencies`.
:::

::: details With pnpm or Yarn
Enable Corepack in the base stage: `RUN corepack enable && corepack install --global pnpm@10`. Then install the
production dependencies with:

- pnpm: `pnpm install --frozen-lockfile --prod`. The compiler stays in the image, which works but makes it larger;
- Yarn 4: `yarn workspaces focus --all --production`, with `.yarnrc.yml` copied next to `yarn.lock`.
  :::

## Graceful shutdown in orchestrators

On `SIGTERM`, Znight stops accepting work, finishes what is running, then closes your providers and connections. See
[Lifecycle](./lifecycle#graceful-shutdown-app-stop).

Your platform gives it a limited time before it kills the process. Set `timeoutMs` below this limit:

```ts
const app = await createApplication({
  plugins,
  shutdown: { timeoutMs: 25_000, hookTimeoutMs: 10_000 },
})
```

| Platform               | Time before the process is killed                 | Suggested `timeoutMs` |
| ---------------------- | ------------------------------------------------- | --------------------- |
| Kubernetes             | `terminationGracePeriodSeconds` (30 s by default) | 25 s                  |
| Docker (`docker stop`) | `--time` (10 s by default)                        | 8 s                   |
| AWS ECS                | `stopTimeout` (30 s by default)                   | 25 s                  |

**On Kubernetes**, a pod can still receive requests for a short time after `SIGTERM`. Add a `preStop` sleep of a few
seconds to avoid it.

**Exit codes.** A failed shutdown exits with the code `1`. A second signal stops the process at once, with the code
`130`.

### Order of the plugins {#plugin-order}

Plugins stop in the reverse order of the list. Put the ones that receive work last, so that they stop first:

```ts
plugins: [
  ObservabilityPlugin.configure(),
  EventsPlugin.configure({ drainTimeoutMs: 8_000 }), // stops after the plugins that publish events
  SchedulePlugin.configure(),
  HttpPlugin.configure(), // stops first
]
```

### How long each plugin waits {#plugin-timeouts}

Each plugin stops accepting work, then waits for what is running. Most of them have a limit of their own:

| Plugin            | On shutdown                                                                    | Waits up to                |
| ----------------- | ------------------------------------------------------------------------------ | -------------------------- |
| `HttpPlugin`      | Finishes the requests, and ends the event streams (`sse.shutdownGraceMs`, 1 s) | `drainTimeoutMs` (4 s)     |
| `WebSocketPlugin` | Closes the connections with `1001`                                             | `shutdown.timeoutMs` (3 s) |
| `SchedulePlugin`  | Aborts the `signal` of the running jobs, and waits for them                    | `drainTimeoutMs` (4 s)     |
| `EventsPlugin`    | Waits for the detached listeners                                               | `drainTimeoutMs` (4 s)     |
| `MessagingPlugin` | Waits for the handlers of the messages in progress                             | No limit of its own        |

Two limits of the application apply on top: `hookTimeoutMs` (5 s by default) cuts each plugin, and `timeoutMs` (10 s)
cuts them all together.

Each default fits in `hookTimeoutMs`. When you raise the limit of a plugin, raise the ones of the application too: in
the samples above, the 8 s of `EventsPlugin` fit in a `hookTimeoutMs` of 10 s.

### Event streams behind a proxy

Server-Sent Events work behind nginx, AWS load balancers and Cloudflare without configuration. Znight sends the
headers that disable buffering, and a heartbeat every 8 s so that the connection is never idle.

Over HTTP/1.1, a browser opens at most 6 connections per origin. If your pages open several streams, serve HTTP/2.

### Compression {#compression}

Let your proxy or your CDN compress the responses, if it can. Otherwise, turn on the
[`compression`](./http#compression) option of `HttpPlugin`. Znight does not compress anything by default.

## Configuration and secrets

Configuration classes of [`@znight/config`](/packages/config) are validated at boot. If a value is missing or invalid,
the process stops before it accepts traffic, and lists all the problems
([`ZNIGHT006`](/reference/error-codes#znight006)). A rolling deployment then keeps the previous version.

## Serverless and cold starts

A Znight application starts fast, because the work was done by the build. At startup, it only calls the generated
factories, in an order that is already computed. Independent async singletons start at the same time.

To start even faster:

- **Create the application once**, outside the handler, to reuse it between calls.
- **Create only what the function needs**, with `init.only`.
- **Remove the unused providers** from the bundle, with the `prune` option of the compiler.
- **Bundle the dependencies**, with `ssr.noExternal: true`.
- **Keep the code that V8 compiled** from one start to the next, on Node.js. Set
  [`NODE_COMPILE_CACHE`](https://nodejs.org/api/module.html#module-compile-cache) to a directory that outlives the
  process. You can also fill it while building the image, by starting the application once.

This function handles the messages of a queue, on AWS Lambda with SQS:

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

### HTTP functions {#http-functions}

::: tip On Cloudflare Workers
Use [`@znight/cloudflare`](./cloudflare-workers) instead of the code below. It also gives you the bindings, the Cron
Triggers and `waitUntil()`.
:::

On a platform that calls a `fetch` function, use the Hono adapter: its `fetch` method takes a `Request` and returns a
`Response`. Do not call `app.start()`, which would listen on a port:

::: code-group

```ts [src/function.ts]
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

Without `app.start()`, the `onStart` and `onReady` hooks do not run. Do this work in a factory instead.

Your `@Cron()` jobs do not run either. Let the scheduler of your platform call the application every minute: see
[External schedulers](./scheduling#external-schedulers).

## Checklist

1. The build passes without Znight error.
2. `NODE_ENV=production` is set.
3. The process receives signals: `CMD` is a JSON array.
4. `shutdown.timeoutMs` is below the limit of your platform.
5. Secrets come from the environment or from a secret store, not from the image.
6. [Logs, metrics and traces](/guide/observability) are set up.
7. With several instances, [database migrations](./data-access#migrations) run once per release, not at every boot.
