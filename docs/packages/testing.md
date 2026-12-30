---
description: "@znight/testing - TestBed with auto-mocked dependencies for unit tests and TestApp for in-memory end-to-end tests, with Vitest, Jest or bun:test."
---

# @znight/testing <Badge type="tip" text="since 0.1.0" />

Two tools to test a Znight application:

- **`TestBed`** builds one provider and mocks its dependencies, for unit tests.
- **`TestApp`** runs the whole application and sends it requests in memory, for end-to-end tests.

They work with Vitest, Jest and `bun:test`, on Node.js and Bun.

```sh
npm install -D @znight/testing
```

::: tip Guide
This page is the reference. To test an application step by step, read the [Testing guide](/guide/testing).
:::

## TestBed

```ts
import { TestBed } from '@znight/testing'

const { instance, mocks } = await TestBed.create(UserService, { metadata })
mocks.get(UserRepository).findById.mockResolvedValue({ id: 1, name: 'Ada' })

expect(await instance.findById(1)).toEqual({ id: 1, name: 'Ada' })
```

The target runs its **real** code. Its **direct** dependencies are replaced:

| Dependency                                                              | What the target receives                                                   |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| A class, an interface, a `@Provides` value, a type supplied by a plugin | an auto-mock                                                               |
| A `@Config()` class                                                     | a real instance: initializers, `@Default` values, then the `config` option |
| A qualified value (`@Inject('apiUrl')`) or a primitive                  | the value of `provide`; an error without one                               |
| An optional dependency                                                  | `undefined`                                                                |
| An array of implementations                                             | `[]`                                                                       |
| `Lazy<T>`                                                               | a handle over the mock of `T`                                              |

Interceptors are not applied unless you ask for them, and lifecycle hooks are never called.

### Options

`TestBed.create(Target, options)`. Keys are classes, tokens, aliases or unique display names.

| Option      | Description                                                              |
| ----------- | ------------------------------------------------------------------------ |
| `metadata`  | The generated metadata                                                   |
| `provide`   | Values injected instead of mocks; required for qualified values          |
| `overrides` | Like `provide`, and accepts `{ scope, deps, factory }` definitions; wins |
| `config`    | Values of `@Config()` classes                                            |
| `mockFn`    | The [spy factory](#spy-implementation)                                   |
| `deep`      | Unconfigured methods return a deep mock instead of `undefined`           |
| `aop`       | `'real'` applies the method interceptors                                 |

### Mocks

- `mocks.get(key)` returns a mock by class, token, alias or display name
  (`mocks.get<Logger>('Logger')`).
- `mocks.clearAll()` and `mocks.resetAll()` act on all of them.
- `createMock(Class?, partial?)` creates one yourself. With a class, `instanceof` works.
- A mock is not thenable (`then` is `undefined`), so an async function can safely return one.

### Spy implementation

The spies come from your test runner, detected automatically: `vi.fn` (Vitest), `jest.fn` (Jest) or
`mock` (`bun:test`). Without one, a built-in Jest-compatible spy is used. Pass `mockFn` to choose.

## TestApp

```ts
import { HttpPlugin } from '@znight/http'
import { TestApp } from '@znight/testing'

await using app = await TestApp.create({
  metadata,
  plugins: [HttpPlugin.configure({ port: 0 })], // any adapter; port 0: a free port
  overrides: [[UserRepository, fakeRepo]],
})

const res = await app.inject({ url: '/users/1' }) // method: GET by default
expect(res.status).toBe(200)
expect(res.json()).toEqual({ id: 1, name: 'Ada' })

const form = new FormData()
form.append('avatar', new File([png], 'me.png', { type: 'image/png' }))
const upload = await app.inject({ method: 'POST', url: '/profile/avatar', body: form })
const download = await app.inject({ url: '/reports/q1.pdf' })
download.bytes // Uint8Array: the raw body
```

`TestApp.create()` creates the application and starts it. `close()`, or `await using`, stops it.
Signal handlers are disabled.

| Option      | Description                                                                     |
| ----------- | ------------------------------------------------------------------------------- |
| `metadata`  | The generated metadata                                                          |
| `plugins`   | The plugins of the application                                                  |
| `providers` | Values, like the option of [`Application.create()`](/packages/core#application) |
| `overrides` | Replacements, applied last                                                      |
| `only`      | [What to create](#what-is-created): `'all'`, or a list of keys                  |
| `start`     | `false` creates the application without starting it                             |
| `logger`    | The logger of the application                                                   |
| `shutdown`  | Shutdown budgets                                                                |

`app.get(key)`, `app.container` and `app.app` give access to the application itself.

### What is created {#what-is-created}

By default, `TestApp` creates only what your entry points need: they and their dependencies. The entry
points are:

- controllers, with their guards and interceptors;
- message consumers and the classes that host scheduled jobs;
- GraphQL resolvers, with their guards and loaders;
- WebSocket gateways, with their guards;
- the providers you override;
- the providers that plugins resolve at boot, such as the global guards of `HttpPlugin` or the
  listeners of `EventsPlugin` ([`initRoots()`](/packages/core#plugins)).

An application without any controller, consumer, job, resolver or gateway creates every provider.
`only: 'all'` does the same on demand.

The other providers are created on first use, which works for synchronous factories only. List a provider
in `only` when it, or one of its dependencies, has an async factory.

### HTTP requests

`inject({ method?, url, headers?, body?, query?, cookies?, signedCookies? })` goes through the HTTP
plugin without the network. It resolves with `{ status, headers, body, bytes, cookies, json() }`.

- **Bodies.** Objects are sent as JSON, strings and bytes as is, `FormData` as `multipart/form-data`,
  a `Blob` or a `File` with its type.
- **Cookies.** `cookies` go in a `cookie` header. `signedCookies` are signed by the plugin first.
  `response.cookies` holds the `set-cookie` headers, parsed and by name.

### Event streams

```ts
await using stream = await app.injectSse({ url: '/orders/o-1/events' })
hub.publish({ orderId: 'o-1', sequence: 42, type: 'status', status: 'paid' })
expect(await stream.next()).toMatchObject({ event: 'status', id: '42' })
```

`injectSse(request)` opens an event stream and reads it like `EventSource`:

| Member                         | Description                                                   |
| ------------------------------ | ------------------------------------------------------------- |
| `status`, `headers`, `cookies` | Of the response                                               |
| `next()`, `take(n)`            | The next events, each with `event`, `data`, `id` and `json()` |
| `for await`                    | Every event until the end                                     |
| `reconnect()`                  | A new connection with `last-event-id`                         |
| `close()`, or `await using`    | Disconnects                                                   |

It resolves at the first chunk, or after 2 000 ms when the stream has sent nothing yet. Without response
headers within 2 000 ms, it rejects and names the request.

`injectStream(request)` gives the body of any response as a `ReadableStream`, as soon as the headers
arrive. Both accept a `signal`. `inject()` rejects an event stream instead of waiting for its end.

### WebSocket connections

```ts
await using alice = await app.connect('/chat', { protocols: ['chat.v1'] })
expect(await alice.request('room.join', { room: 'general' })).toEqual({ members: 1 })
```

`connect(path, { query?, headers?, protocols?, origin?, cookies? })` opens a connection in memory, with
the real handshake: guards and origin check included. A refused handshake rejects with a
`WsHandshakeError`.

| Member of `TestWsClient` | Description                                                                     |
| ------------------------ | ------------------------------------------------------------------------------- |
| `send(event, data?)`     | Sends an event                                                                  |
| `request(event, data?)`  | Sends an event and resolves with the `data` of the reply, or a `WsRequestError` |
| `next(event?)`           | The oldest server event not taken yet; events are buffered from the start       |
| `sendRaw()`, `nextRaw()` | The same with raw frames                                                        |
| `frames`, `protocol`     | Every frame received, the negotiated subprotocol                                |
| `close()`, `closed`      | Closes the connection; a promise of its end                                     |

A wait times out after 1 000 ms, and `request()` after 5 000 ms.
`connectWebSocket(url, { headers?, protocols?, timeoutMs? })` gives the same client over the network.

::: details `ZNIGHT001` from `connect()` or `injectSse()`
`connect()` needs the plugin named `'websocket'` (`WebSocketPlugin`). `injectSse()` and
`injectStream()` need `HttpPlugin`: another plugin registered under the name `'http'` does not implement
them. Both fail with [`ZNIGHT001`](/reference/error-codes#znight001) otherwise.
:::

## Keeping metadata fresh

Tests import the generated container, so it must be up to date when they run. The
`@znight/compiler/bun` preload regenerates it for `bun test`, and the Vite plugin for Vitest. With
another runner, run `znight generate` first. See
[Testing](/guide/testing#keep-the-metadata-fresh).
