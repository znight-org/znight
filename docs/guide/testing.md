---
description: Test Znight applications - plain unit tests, TestBed with auto-mocked dependencies, TestApp for in-memory end-to-end tests, overrides, and keeping the generated metadata fresh.
---

# Testing

Providers are ordinary classes, so most tests need no framework at all. For the others, pick the lightest tool that
does the job:

| You want to test...                       | Use                                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| A class, with fakes that you write        | [`new MyService(fake)`](#plain-unit-tests)                                  |
| A class, with its dependencies mocked     | [`TestBed`](#testbed-unit-tests-with-auto-mocks)                            |
| Several real classes, with a few replaced | [`createApplication()` and `overrides`](#the-real-container-with-overrides) |
| The whole application, through HTTP       | [`TestApp`](#testapp-end-to-end-tests)                                      |

`TestBed` and `TestApp` come from `@znight/testing`, and work with `bun:test`, Vitest and Jest. The examples use
`bun:test`.

::: tip Interfaces do not exist at runtime
Here, `UserRepository` is an **abstract class**, so you can write `mocks.get(UserRepository)`. When your type is an
interface, use its name instead: `mocks.get('UserRepository')`, or its full token
`'src/users/user.repository.ts#UserRepository'`.
:::

## Keep the metadata fresh

Tests that use the container import the generated module, so it must be up to date before they run:

- **Bun**: register the [compiler preload](./compiler#bun-preload) in `bunfig.toml`:

  ::: code-group

  ```toml [bunfig.toml]
  [test]
  preload = ["@znight/compiler/bun"]
  ```

  :::

- **Vitest**: nothing to do. It reads your `vite.config.ts`, where the `znight()` plugin already is.
- **Anything else**: run `znight generate` before the tests.

## Plain unit tests

Build the provider yourself, with a fake:

::: code-group

```ts [test/users/user.service.test.ts]
import { describe, expect, it } from 'bun:test'
import { UserService } from '../../src/users/user.service.js'
import type { UserRepository } from '../../src/users/user.repository.js'

describe('UserService', () => {
  it('finds a user', async () => {
    const users: UserRepository = { findById: async id => ({ id, name: 'Ada' }) }
    const service = new UserService(users)

    expect(await service.findById(1)).toEqual({ id: 1, name: 'Ada' })
  })
})
```

:::

This is the fastest kind of test. Use the tools below when writing the fakes gets tedious.

## TestBed: unit tests with auto-mocks

`TestBed.create()` builds the **real** class, and replaces each of its dependencies with a mock:

```ts
import { describe, expect, it } from 'bun:test'
import { TestBed } from '@znight/testing'
import { metadata } from '../../src/.znight/container.generated.js'
import { UserRepository } from '../../src/users/user.repository.js'
import { UserService } from '../../src/users/user.service.js'

describe('UserService', () => {
  it('returns undefined for an unknown user', async () => {
    const { instance, mocks } = await TestBed.create(UserService, { metadata })
    mocks.get(UserRepository).findById.mockResolvedValue(undefined)

    expect(await instance.findById(42)).toBeUndefined()
    expect(mocks.get(UserRepository).findById).toHaveBeenCalledWith(42)
  })
})
```

Every method of a mock is a spy, which returns `undefined` until you configure it. Not every dependency is mocked:

| Dependency                                       | In the TestBed                                                |
| ------------------------------------------------ | ------------------------------------------------------------- |
| Class, interface, `@Provides` value, plugin type | A mock                                                        |
| `@Config()` class                                | A real instance, with its defaults, then your `config` values |
| Qualified value (`@Inject('apiUrl')`, primitive) | The value given in `provide`. An error if there is none       |
| Optional                                         | `undefined`, or the value given in `provide`                  |
| Array                                            | `[]`, or the members given in `provide`                       |
| `Lazy<T>`                                        | A handle that returns the mock of `T`                         |
| Method interceptors                              | Not applied, unless you set `aop: 'real'`                     |

All the options:

```ts
const { instance, mocks, container } = await TestBed.create(PaymentService, {
  metadata,
  provide: { 'AppFactory.apiUrl': 'http://test' }, // qualified values, optional and multi members
  overrides: [[Clock, fixedClock]], // values or { scope, deps, factory } definitions, win over provide
  config: { payment: { currency: 'EUR' } }, // values of @Config('payment') classes
  deep: true, // unconfigured methods return deep mocks instead of undefined
  aop: 'real', // apply the method interceptors
})
```

Good to know:

- The spies are those of your test runner: `vi.fn`, `jest.fn` or `mock` of `bun:test`.
- `mocks.clearAll()` forgets the calls. `mocks.resetAll()` also forgets the behaviours you configured.
- `createMock(MyClass)` creates a mock on its own, without `TestBed`.
- `TestBed` never calls the [lifecycle hooks](./lifecycle).

The [`@znight/testing` reference](/packages/testing) has the details.

## The real container with overrides

To test several real classes together, create the application and replace a few providers with `overrides`:

```ts
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { Application } from '@znight/core'
import { createApplication } from '../src/.znight/container.generated.js'
import { UserRepository } from '../src/users/user.repository.js'
import { UserService } from '../src/users/user.service.js'

const fakeUsers = new FakeUserRepository([{ id: 1, name: 'Ada' }]) // a hand-written fake
let app: Application

beforeAll(async () => {
  app = await createApplication({
    overrides: [[UserRepository, fakeUsers]], // keys: classes or tokens
    init: { only: [UserService] }, // only build what this test needs
    shutdown: { signals: false },
  })
  await app.start()
})

afterAll(() => app.stop())

it('uses the fake repository', async () => {
  expect(await app.get(UserService).findById(1)).toEqual({ id: 1, name: 'Ada' })
})
```

- **`init.only`** creates only the given providers and their dependencies. An unrelated database pool is never opened.
- **A replacement with dependencies** is a definition: `[[UserRepository, { scope, deps, factory }]]`.
- **For lower-level tests**, use `Container.create(metadata)`, with `override()`, `registerValue()`, `init()` and
  `get()`.

## TestApp: end-to-end tests

`TestApp` starts the real application with its plugins, and sends it requests **in memory**. Everything runs as in
production (routing, guards, validation, interceptors), without the network.

```ts
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { HttpPlugin } from '@znight/http'
import { fastifyAdapter } from '@znight/http/fastify'
import { TestApp } from '@znight/testing'
import { metadata } from '../src/.znight/container.generated.js'
import { UserRepository } from '../src/users/user.repository.js'

let app: TestApp

beforeAll(async () => {
  app = await TestApp.create({
    metadata,
    // port 0: the started application listens on a free port, so test files never collide
    plugins: [HttpPlugin.configure({ adapter: fastifyAdapter(), port: 0 })],
    overrides: [[UserRepository, new FakeUserRepository([{ id: 1, name: 'Ada' }])]],
  })
})

afterAll(() => app.close())

it('GET /users/:id', async () => {
  const res = await app.inject({ url: '/users/1' }) // method: GET by default
  expect(res.status).toBe(200)
  expect(res.json()).toEqual({ id: 1, name: 'Ada' })
})

it('validates the id', async () => {
  const res = await app.inject({ method: 'GET', url: '/users/abc' })
  expect(res.status).toBe(400)
})
```

**Closing.** `await using app = await TestApp.create(...)` closes the application at the end of the block, so you do
not need `afterAll`.

**Reading a provider.** `app.get(OrderHub)` returns a provider of the running application.

**Requests.** `inject()` accepts `method`, `url`, `headers`, `query`, `body`, `cookies` and `signedCookies`. The body
is encoded for you: an object as JSON, a `FormData` as `multipart/form-data`.

**Responses.** Read `status`, `headers`, `body` (text), `json()`, `bytes` (downloads) and `cookies`.

### What is created {#test-app-roots}

By default, `TestApp` creates what your application serves, and its dependencies: controllers, resolvers, gateways,
consumers, listeners, scheduled jobs, and the global guards of your plugins. Other providers are not created.

To choose, pass a list in `only`, or `only: 'all'` to create everything.

::: details The boot fails with ZNIGHT015: "its factory is async"
`TestApp` cannot read plugin options written as a function, `HttpPlugin.configure(c => ({ ... }))`, before the boot.
If a global guard declared there depends on an async provider, add it to the list, `only: [UserController, AuthGuard]`,
or pass `only: 'all'`.
:::

### Test the production wiring {#production-wiring}

If your tests have their own list of plugins, it will drift from the one of `main.ts`. Export a single list from
`src/app.ts`, as `znight new` does, and let the tests change only what differs:

::: code-group

```ts [src/app.ts]
import type { Plugin } from '@znight/core'
import { HttpPlugin } from '@znight/http'
import { type LoggerLevel, ObservabilityPlugin } from '@znight/observability'

/** What the tests change in the production wiring. */
export interface AppOptions {
  readonly port?: number
  readonly logLevel?: LoggerLevel
}

export function plugins(options: AppOptions = {}): Plugin[] {
  return [
    ObservabilityPlugin.configure({ logging: { level: options.logLevel }, metrics: false }),
    HttpPlugin.configure({ port: options.port ?? Number(process.env['PORT'] ?? 3000) }),
  ]
}
```

```ts [src/main.ts]
import { createApplication } from './.znight/container.generated.js'
import { plugins } from './app.js'

const app = await createApplication({ plugins: plugins() })
await app.start()
```

```ts [test/users.test.ts]
import { TestApp } from '@znight/testing'
import { metadata } from '../src/.znight/container.generated.js'
import { plugins } from '../src/app.js'

await using app = await TestApp.create({ metadata, plugins: plugins({ port: 0, logLevel: 'silent' }) })
```

:::

With `@znight/config`, do the same for the configuration: add `config` to `AppOptions`, and pass
`config: { loaders: [inline({})] }` in the tests. The environment and the `.env` files are then ignored, so a value in
your `.env.local` cannot change the result of a test.

### Cookies

Send cookies with `cookies`, or with `signedCookies` to sign them with the secret of the plugin. The cookies that a
response sets are parsed in `cookies`:

```ts
test('login sets a signed session cookie', async () => {
  await using app = await createTestApp()
  const login = await app.inject({ method: 'POST', url: '/auth/login', body: { email, password } })
  expect(login.cookies['__Host-uid']).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', path: '/' })

  const me = await app.inject({ url: '/auth/me', cookies: { '__Host-uid': login.cookies['__Host-uid']?.value ?? '' } })
  expect(me.status).toBe(200)
})
```

There is no cookie jar: pass the cookies of the next request yourself. To test routes protected by a token, keep the
real guard and create test tokens: see [testing authenticated routes](/guide/security#testing).

### Server-Sent Events

`inject()` waits for the end of a response, so it refuses event streams. Open them with `app.injectSse()`, and read
events when your test needs them:

```ts
test('order events follow the order', async () => {
  await using app = await createTestApp()
  await using stream = await app.injectSse({ url: '/orders/o-1/events' })
  expect(stream.status).toBe(200)

  app.get(OrderHub).publish({ orderId: 'o-1', sequence: 42, type: 'status', status: 'paid' })
  const event = await stream.next() // rejects after 2 000 ms by default
  expect(event).toMatchObject({ event: 'status', id: '42' })
  expect(event.json()).toMatchObject({ status: 'paid' })

  const resumed = await stream.reconnect() // sends last-event-id: 42, like EventSource
  await resumed.close() // a client disconnect: ctx.signal aborts on the server
})
```

For other streamed responses, `app.injectStream()` gives the body as a `ReadableStream`. See
[testing event streams](/guide/files-and-streaming#testing-event-streams).

### Uploads and downloads

Send files as a `FormData` body, read binary responses from `bytes`:

```ts
import { readFile } from 'node:fs/promises'

it('POST /profile/avatar stores the image', async () => {
  const form = new FormData()
  form.append('title', 'Me') // text fields: @Body() receives { title: 'Me' }
  form.append('avatar', new File([await readFile('test/fixtures/me.png')], 'me.png', { type: 'image/png' }))

  const res = await app.inject({ method: 'POST', url: '/profile/avatar', body: form })
  expect(res.status).toBe(201)
  expect(res.json()).toMatchObject({ title: 'Me', size: expect.any(Number) })
})

it('rejects other file types', async () => {
  const form = new FormData()
  form.append('avatar', new File(['hello'], 'me.txt', { type: 'text/plain' }))
  const res = await app.inject({ method: 'POST', url: '/profile/avatar', body: form })
  expect(res.status).toBe(415) // @UploadedFile('avatar', { mimeTypes: ['image/png', 'image/jpeg'] })
})

it('GET /reports/:name supports ranges', async () => {
  const res = await app.inject({ url: '/reports/q1.pdf', headers: { range: 'bytes=0-99' } })
  expect(res.status).toBe(206)
  expect(res.headers['content-range']).toMatch(/^bytes 0-99\//)
  expect(res.bytes.byteLength).toBe(100)
})
```

The [upload rules](/guide/files-and-streaming#files) of the route, such as `maxSize` and `mimeTypes`, apply.

### Messages

Use the in-memory driver of `@znight/messaging`. Your test sends the messages, waits, and looks at the result:

```ts
import { MessagingPlugin } from '@znight/messaging'
import { memory } from '@znight/messaging/memory'

const driver = memory()
await using app = await TestApp.create({ metadata, plugins: [MessagingPlugin.configure({ driver })] })

driver.send('orders', { payload: { id: 1 }, type: 'order.placed' }) // as an external producer
await driver.idle() // nothing in flight, scheduled or deliverable
expect(driver.settlements('orders')).toMatchObject([{ action: 'ack' }])
expect(driver.deadLetters('orders')).toEqual([])
```

### Scheduled jobs

**To test what a job does**, call its method with `TestBed`, and a context from `createJobContext()` of
`@znight/schedule/testing`.

**To test when it runs**, use a virtual clock. Time moves only when your test advances it, and advancing waits for the
jobs that it started:

```ts
import { SchedulePlugin } from '@znight/schedule'
import { createTestClock } from '@znight/schedule/testing'

test('the digest is sent at 08:00 in Paris', async () => {
  const clock = createTestClock('2027-03-26T06:00:00Z')
  const mailer = new FakeMailer()
  await using app = await TestApp.create({
    metadata,
    plugins: [SchedulePlugin.configure({ clock })],
    overrides: [[Mailer, mailer]],
  })

  await clock.advanceTo('2027-03-26T07:00:00Z')
  expect(mailer.sent).toHaveLength(1)
})
```

**In the other tests**, turn the schedule off with `SchedulePlugin.configure({ enabled: false })`. You can still run a
job with `app.get(SchedulerRegistry).trigger(name)`.

The [Scheduling guide](/guide/scheduling#testing) has more, including jobs that never settle.

### Cached methods

`TestBed` creates a class without its interceptors, so a [`@Cacheable()` method](./caching) runs each time.

With `TestApp`, the cache works as in production. A test can then receive a value that another one has cached. Clear
the cache between the two:

```ts
import { CacheManager } from '@znight/cache'

afterEach(() => app.get(CacheManager).clear(UserById))
```

### WebSockets, GraphQL, events and Workers {#websockets-graphql-and-events}

| To test            | Use                                                                                     | Guide                                                 |
| ------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| WebSockets         | `app.connect(path)`                                                                     | [WebSockets](/guide/websockets#testing)               |
| GraphQL            | `executeOperation(app, { query })`, `subscribeOperation()` of `@znight/graphql/testing` | [GraphQL](/guide/graphql#testing)                     |
| Application events | `recordEvents(app)` of `@znight/events/testing`                                         | [Events](/guide/events#testing)                       |
| Cloudflare Workers | `CloudflarePlugin.configure({ env })`, with your own bindings                           | [Cloudflare Workers](/guide/cloudflare-workers#tests) |

## Testing interceptors and plugins

**An interceptor** is a provider. Test it alone with
[`interceptMethod()`](./aop#interceptors-outside-of-the-container), or with the class that uses it, with `TestBed` and
`aop: 'real'`.

**A plugin** is an object. Create an `Application` with metadata written for the test, and check what the plugin did:

```ts
const metadata: ZnightMetadata = {
  version: 1,
  providers: {},
  resolutionOrder: [],
  externals: [{ token: ClockToken, providedBy: 'ClockPlugin' }],
}
const app = await Application.create({ metadata, plugins: [ClockPlugin.configure()], shutdown: { signals: false } })
expect(app.get(ClockToken).now()).toBeInstanceOf(Date)
await app.stop()
```

## Tips

- **Stop the application** after the tests, or the test runner may never exit.
- **Pass `shutdown: { signals: false }`** when you create an `Application` yourself.
- **Keep decorated fakes in `*.test.ts` or `*.spec.ts` files.** The compiler ignores these files. Elsewhere, a fake
  with `@Injectable()` becomes a provider of your application.
