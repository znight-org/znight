---
description: "@znight/websocket - WebSocket gateways served by the HttpPlugin server: handshakes through the HTTP pipeline, validated events, replies, rooms, backpressure, heartbeats, checked at build time."
---

# @znight/websocket <Badge type="tip" text="since 0.6.0" />

WebSocket **gateways**, served on the port of `HttpPlugin`, with any adapter, on Node.js and Bun.

::: tip Guide
This page is the reference. To build gateways step by step, read the [WebSockets guide](/guide/websockets).
:::

## Install

```sh
npm install @znight/websocket @znight/http
npm install ws   # Node.js only: Bun provides its own
```

Without `ws` on Node.js, the boot fails with [`ZNIGHT051`](/reference/error-codes#znight051).

| Entry                       | Contents                                                          |
| --------------------------- | ----------------------------------------------------------------- |
| `@znight/websocket`         | The decorators, `WebSocketPlugin`, `WsServer`, `WsException`      |
| `@znight/websocket/ws`      | `wsTransport()`, the transport of `node:http` servers             |
| `@znight/websocket/bun`     | `bunTransport()`, the transport of `Bun.serve()`                  |
| `@znight/websocket/testing` | `createTestConnection()` and `createTestServer()`, for unit tests |

## A gateway

```ts
import { z } from 'zod'
import { Conn, Gateway, OnMessage, Payload, WsServer, type WsConnection } from '@znight/websocket'

export const JoinRoom = z.object({ room: z.string().regex(/^[a-z0-9-]{1,32}$/) })
export type JoinRoom = z.output<typeof JoinRoom>

@Gateway({ path: '/chat', protocols: ['chat.v1'] })
export class ChatGateway {
  constructor(private readonly ws: WsServer) {}

  @OnMessage('room.join')
  join(@Conn() conn: WsConnection, @Payload(JoinRoom) input: JoinRoom): { members: number } {
    conn.join(input.room)
    conn.to(input.room).emit('presence.joined', { room: input.room })
    return { members: this.ws.of(ChatGateway).members(input.room).size } // the reply
  }
}
```

A client sends an event, and receives a reply when it gave an `id`:

```txt
→ { "event": "room.join", "data": { "room": "general" }, "id": 1 }
← { "id": 1, "data": { "members": 1 } }
```

When the schema refuses the data, the reply is
`{ "id": 1, "error": { "code": "BAD_REQUEST", "details": [...] } }`.

## Decorators {#decorators}

| Decorator                   | On              | Description                                                                         |
| --------------------------- | --------------- | ----------------------------------------------------------------------------------- |
| `@Gateway(path \| options)` | Class           | Handles the connections of `path`, under the HTTP `prefix`                          |
| `@OnConnect()`              | Method          | Runs once the connection is open, before any message. Throwing closes it            |
| `@OnMessage(event?)`        | Method          | Handles an event. Without a name: unknown events, or every frame of a `raw` gateway |
| `@OnDisconnect()`           | Method          | Runs once the connection is closed, if `@OnConnect` completed                       |
| `@Payload(schema?)`         | Parameter       | The data of the message, validated                                                  |
| `@Conn()`                   | Parameter       | The `WsConnection`                                                                  |
| `@Ctx()`                    | Parameter       | The `WsMessageContext` of the message                                               |
| `@UseHandshakeGuard(...)`   | Class           | HTTP guards of the handshake                                                        |
| `@UseMessageGuard(...)`     | Class or method | `WsGuard`s that run before a handler                                                |

A mistake in a gateway fails the build with [`ZNIGHT050`](/reference/error-codes#znight050): a duplicate event, a
name that starts with `$`, an unknown option.

## Plugin options {#options}

Every limit has a default, so a gateway is protected without configuration:

| Option               | Default                              | Description                                                   |
| -------------------- | ------------------------------------ | ------------------------------------------------------------- |
| `origins`            | `'same-origin'`                      | Origins allowed to connect; the others receive `403`          |
| `maxPayload`         | `'1mb'`                              | Largest message accepted                                      |
| `maxConnections`     | `Infinity`                           | Open connections per process; above, `503`                    |
| `maxPendingMessages` | `32`                                 | Messages waiting per connection before reading pauses         |
| `backpressure`       | `{ limit: '1mb', onLimit: 'close' }` | Outbound buffer per connection; `'drop'` drops frames instead |
| `heartbeat`          | `{ intervalMs: 30_000 }`             | Detects dead connections; `false` disables it                 |
| `handshakeTimeoutMs` | `10_000`                             | Time for the guards to answer; then `408`                     |
| `handlerTimeoutMs`   | `30_000`                             | Time for a handler to answer; then `TIMEOUT`                  |
| `closeTimeoutMs`     | `2_000`                              | Time for the client to acknowledge a close                    |
| `messageGuards`      | `[]`                                 | `WsGuard`s of every gateway                                   |
| `exceptionMappers`   | `[]`                                 | Turn your errors into a `WsException`                         |
| `exposeErrors`       | `false`                              | Send the message of unexpected errors to the client           |
| `codec`              | `jsonCodec`                          | Wire format of the events                                     |
| `transport`          | `'auto'`                             | `wsTransport()` or `bunTransport()`                           |
| `shutdown`           | `{ code: 1001, timeoutMs: 3_000 }`   | How connections are closed on shutdown                        |

The [package README](../../packages/websocket/README.md) has the details, the options of `@Gateway()`, the wire
protocol with its error codes, and the API of `WsConnection` and `WsServer`.

## Testing

```ts
import { TestApp } from '@znight/testing'

await using app = await TestApp.create({
  metadata,
  plugins: [HttpPlugin.configure({ port: 0 }), WebSocketPlugin.configure()],
})
await using alice = await app.connect('/chat', { protocols: ['chat.v1'] }) // in memory, real handshake
expect(await alice.request('room.join', { room: 'general' })).toEqual({ members: 1 })
```

The [`@znight/testing` reference](/packages/testing) describes `connect()` and `connectWebSocket()`.

## Learn more

- [WebSockets guide](/guide/websockets): a complete chat, with tickets, rooms, guards and a binary feed.
- [`realtime-chat` example](/examples#realtime-chat): the same chat, ready to run.
- [`@znight/observability`](/packages/observability): the spans, metrics and logs of WebSockets.
- [RFC 0003](https://github.com/znight-org/znight/blob/main/rfcs/0003-websocket.md): the design.
