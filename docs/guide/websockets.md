---
description: Real time with Znight - WebSocket gateways on the HTTP server, the handshake as an HTTP request, validated events, replies, rooms, tickets for browsers, guards, backpressure, testing and observability, from the realtime-chat example.
---

# WebSockets

With [`@znight/websocket`](/packages/websocket), a **gateway** handles the messages of a WebSocket the way a
controller handles requests:

```ts
import { Gateway, OnMessage, Payload } from '@znight/websocket'
import { z } from 'zod'

export const Greet = z.object({ name: z.string() })

@Gateway('/ws')
export class GreetingGateway {
  @OnMessage('greet')
  greet(@Payload(Greet) input: z.output<typeof Greet>) {
    return { message: `Hello, ${input.name}` } // the reply
  }
}
```

The client sends an event with an `id`, and receives the reply with the same `id`:

```txt
→ { "event": "greet", "data": { "name": "Ada" }, "id": 1 }
← { "id": 1, "data": { "message": "Hello, Ada" } }
```

This page first shows how to set up gateways, then builds a chat with rooms, authentication and moderation. The
chat is the [`realtime-chat`](../../examples/realtime-chat/README.md) example: you can run it, and read its
tests.

If you only push updates to the client, [Server-Sent Events](./files-and-streaming#server-sent-events) are
simpler.

## Gateways are served by the HTTP server

```sh
npm install @znight/core @znight/http @znight/websocket zod
npm install ws   # Node.js only: Bun serves WebSockets natively
```

Add `WebSocketPlugin`. It serves your gateways on the server and the port of `HttpPlugin`, with any adapter:

```ts
import { HttpPlugin } from '@znight/http'
import { WebSocketPlugin } from '@znight/websocket'

const plugins = [
  HttpPlugin.configure({ port: 3000, guards: [AuthGuard] }),
  WebSocketPlugin.configure({ maxPayload: '64kb' }),
]
```

**The handshake is an HTTP request.** Your global guards and [access decisions](/guide/security) protect it, and
it appears in your logs and traces.

**The request scope lasts as long as the connection.** What a guard stores in a request-scoped provider during
the handshake, such as the current user, is there for every message.

**The middleware of your `app` does not see handshakes.** Express, Hono and Fastify only route ordinary requests.
Protect gateways with Znight guards.

## The chat gateway

This gateway lets users join rooms, send messages and kick each other. Read the comments first; the points
below explain the rest.

```ts [src/chat/chat.gateway.ts]
import type { Lazy } from '@znight/core'
import type { RequestUser } from '../auth/request-user.js'
import type { MessageService } from './message.service.js'

import {
  Conn,
  Gateway,
  type GatewayChannel,
  OnConnect,
  OnDisconnect,
  OnMessage,
  Payload,
  UseHandshakeGuard,
  UseMessageGuard,
  WsException,
  type WsServer,
} from '@znight/websocket'

import { Authenticated, Roles, TicketAuth } from '../auth/access.js'
import {
  type ChatConnection,
  type ChatEvents,
  type ChatMessage,
  JoinRoom,
  KickUser,
  SendMessage,
} from './chat.protocol.js'
import { ConnectionQuotaGuard, MAX_TABS } from './connection-quota.guard.js'
import { ModeratorGuard } from './moderator.guard.js'

/** Chat rooms a connection may join, besides its `user:<name>` room. */
export const MAX_ROOMS_PER_CONNECTION = 20

@Gateway({ path: '/chat', protocols: ['chat.v1'], rateLimit: { messages: 30, intervalMs: 1_000 } })
@Authenticated() // the handshake's access decision, enforced by the global AuthGuard
@TicketAuth() // browsers connect with a ticket (`/chat?ticket=...`)
@UseHandshakeGuard(ConnectionQuotaGuard) // after the global guards: at most 5 tabs per user
export class ChatGateway {
  readonly #chat: GatewayChannel<ChatEvents>

  constructor(
    ws: WsServer,
    private readonly user: Lazy<RequestUser>,
    private readonly messages: MessageService,
  ) {
    this.#chat = ws.of<ChatEvents>(ChatGateway) // a lazy handle: usable once the plugin is bootstrapped
  }

  @OnConnect()
  connected(@Conn() conn: ChatConnection): void {
    // the guards ran in this connection's scope: RequestUser is the authenticated caller
    conn.data.user = this.user.get().principal
    const tabs = `user:${conn.data.user.name}`
    conn.join(tabs) // one room per user: every tab of a user
    // concurrent handshakes all pass ConnectionQuotaGuard: count again once in the room (synchronously)
    if (this.#chat.members(tabs).size > MAX_TABS) {
      throw new WsException('RATE_LIMITED', `At most ${MAX_TABS} chat connections per user`, undefined, { close: 4429 })
    }
  }

  @OnMessage('room.join')
  join(@Conn() conn: ChatConnection, @Payload(JoinRoom) input: JoinRoom): { members: number } {
    if (!conn.rooms.has(input.room) && conn.rooms.size > MAX_ROOMS_PER_CONNECTION) {
      throw new WsException('FORBIDDEN', `At most ${MAX_ROOMS_PER_CONNECTION} rooms per connection`)
    }
    conn.join(input.room)
    conn.to(input.room).emit('presence.joined', { room: input.room, user: conn.data.user.name })
    return { members: this.#chat.members(input.room).size } // the reply, when the client sent an id
  }

  @OnMessage('message.send')
  send(@Conn() conn: ChatConnection, @Payload(SendMessage) input: SendMessage): ChatMessage {
    if (!conn.rooms.has(input.room)) throw new WsException('FORBIDDEN', `Join "${input.room}" first`)
    const message = this.messages.post(conn.data.user, input)
    this.#chat.to(input.room).emit('message.new', message) // encoded once, sent to every member
    return message
  }

  @OnMessage('room.kick')
  @Roles(['moderator']) // message-level decision...
  @UseMessageGuard(ModeratorGuard) // ...enforced by a message guard reading Roles.get(ctx)
  kick(@Payload(KickUser) input: KickUser): void {
    const target = this.#chat.to(`user:${input.user}`)
    target.emit('kicked', { room: input.room })
    target.leave(input.room)
  }

  @OnDisconnect()
  disconnected(@Conn() conn: ChatConnection): void {
    for (const room of conn.rooms) {
      if (!room.startsWith('user:')) this.#chat.to(room).emit('presence.left', { room, user: conn.data.user.name })
    }
  }
}
```

- **Replies.** The value that a handler returns is the reply to a message that has an `id`.
- **Validation.** An invalid payload is answered with `BAD_REQUEST` and the list of problems. The handler does
  not run.
- **Rooms.** A room is a name, and belongs to one gateway. `this.#chat.to(room).emit(...)` sends an event to all
  its members.
- **Errors.** `throw new WsException('FORBIDDEN', message)` answers with this code. If the message had no `id`,
  the client receives an `$error` event instead of a reply.
- **Limits.** Clients choose the names of the rooms, so limit whatever you keep per room. Here, a connection
  joins at most 20 rooms, and `MessageService` keeps the history of the 1,000 most recent ones.

The schemas and the types of the events live in one file, shared by the gateway and the tests:

```ts [src/chat/chat.protocol.ts]
import type { WsConnection } from '@znight/websocket'
import type { Principal } from '../auth/request-user.js'

import { z } from 'zod'

export const RoomName = z.string().regex(/^[a-z0-9-]{1,32}$/)
export const JoinRoom = z.object({ room: RoomName })
export type JoinRoom = z.output<typeof JoinRoom>
export const SendMessage = z.object({ room: RoomName, text: z.string().trim().min(1).max(2000) })
export type SendMessage = z.output<typeof SendMessage>
export const KickUser = z.object({ room: RoomName, user: z.string().min(1) })
export type KickUser = z.output<typeof KickUser>

export interface ChatMessage {
  readonly id: string
  readonly room: string
  readonly author: string
  readonly text: string
  readonly at: string
}

/** Events the server sends on `/chat` (typed `emit`). */
export interface ChatEvents {
  'message.new': ChatMessage
  'presence.joined': { readonly room: string; readonly user: string }
  'presence.left': { readonly room: string; readonly user: string }
  kicked: { readonly room: string }
}

/** Per-connection data, set in `@OnConnect`. */
export interface ChatData {
  user: Principal
}

export type ChatConnection = WsConnection<ChatData, ChatEvents>
```

## Authentication: API keys and tickets

The global `AuthGuard` protects routes **and** handshakes.

A server-side client sends its API key in a header. A browser cannot set headers on a WebSocket, so it uses a
**ticket**:

1. it calls `POST /ws/tickets` with its usual credentials, and receives a ticket that works once, for 30 seconds;
2. it connects to `/chat?ticket=...`.

Two precautions make tickets safe:

- **Accept them on gateways only.** Tickets end up in URLs, so they must not open ordinary routes. The guard
  accepts one only when the matched route has the `@TicketAuth()` decorator. Do not check the `upgrade` header
  instead: the client controls it.
- **Limit how many you keep.** A client may never use its ticket.
  [`TicketStore`](../../examples/realtime-chat/src/auth/tickets.ts) drops the expired ones, and keeps at most ten
  per user.

```ts [src/auth/auth.guard.ts]
import type { ApiKeys } from './api-keys.js'
import type { RequestUser } from './request-user.js'
import type { TicketStore } from './tickets.js'

import { Injectable, type Lazy } from '@znight/core'
import { type CanActivate, type HttpContext, UnauthorizedException } from '@znight/http'

import { Authenticated, Public, TicketAuth } from './access.js'

/**
 * The global guard of `HttpPlugin`: it protects routes **and** WebSocket handshakes, which are HTTP
 * requests. An API key (`x-api-key`), or a ticket on the handshakes of `@TicketAuth()` gateways only.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  static readonly enforces = [Public, Authenticated]

  constructor(
    private readonly keys: ApiKeys,
    private readonly tickets: TicketStore,
    private readonly user: Lazy<RequestUser>,
  ) {}

  canActivate(ctx: HttpContext): boolean {
    if (Public.get(ctx) === true) return true
    const principal = this.#identify(ctx)
    if (principal === undefined) throw new UnauthorizedException('Missing or invalid credentials')
    this.user.get().authenticate(principal)
    return Authenticated.get(ctx) === true
  }

  #identify(ctx: HttpContext) {
    const key = ctx.header('x-api-key')
    if (key !== undefined) return this.keys.identify(key)
    // tickets end up in URLs: accept them on the handshakes of @TicketAuth() gateways only, decided by
    // the matched route (an `upgrade` header is client-controlled and also reaches ordinary routes)
    const ticket = ctx.query['ticket']
    return TicketAuth.get(ctx) === true && typeof ticket === 'string' ? this.tickets.consume(ticket) : undefined
  }
}
```

### Origins {#origins}

WebSockets have no CORS, and a browser sends cookies even when another site opens the connection. So
`WebSocketPlugin` checks the `Origin` header before any guard, and refuses other sites with `403`. To accept
other origins, list them in the `origins` option.

### Handshake guards {#handshake-guards}

`@UseHandshakeGuard()` runs an HTTP guard before the connection opens, after the global ones. Here,
`ConnectionQuotaGuard` refuses a sixth tab with `429`.

Several handshakes of the same user can pass this guard at the same time. That is why `@OnConnect` counts again,
once the connection is in its `user:<name>` room, and closes the extra ones with `4429`.

If a guard calls another service, pass it `ctx.signal`: it aborts when the client leaves before the connection
opens, or when the handshake takes too long. You can let the resulting `AbortError` propagate.

### Message guards {#message-guards}

`@UseMessageGuard()` runs a `WsGuard` before a handler. This one reads the `@Roles` of the handler:

```ts [src/chat/moderator.guard.ts]
import type { WsGuard, WsMessageContext } from '@znight/websocket'
import type { RequestUser } from '../auth/request-user.js'

import { Injectable, type Lazy } from '@znight/core'

import { Roles } from '../auth/access.js'

/** A message guard: the handler's `@Roles`, checked against the caller authenticated at the handshake. */
@Injectable()
export class ModeratorGuard implements WsGuard {
  constructor(private readonly user: Lazy<RequestUser>) {}

  canHandle(ctx: WsMessageContext): boolean {
    const roles = Roles.get(ctx)
    return roles === undefined || roles.some(role => this.user.get().principal.roles.includes(role))
  }
}
```

## Raw gateways and backpressure

With `protocol: 'raw'`, a gateway exchanges plain frames, without events nor replies. Use it for binary data or
for an existing protocol. `conn.send()` sends a frame as is, and one `@OnMessage()` handler receives them all.

A client may be slower than your data. Follow its pace: when `send()` returns `'queued'`, wait for
`conn.drained()` before you send more.

If you do not, the connection is closed with `1013` once its buffer reaches `backpressure.limit`. For a feed that
can lose frames, `onLimit: 'drop'` drops them instead.

```ts [src/ticker/ticker.gateway.ts]
import { Conn, Gateway, OnConnect, type WsConnection, WsException } from '@znight/websocket'

import { Public } from '../auth/access.js'
import { encodeTick, type PriceFeed } from './price-feed.js'

/** A raw gateway: binary ticks at the client's pace (`drained()`), a `4404` close for an unknown symbol. */
@Gateway({ path: '/ticker/:symbol', protocol: 'raw', backpressure: { limit: '64kb' } })
@Public()
export class TickerGateway {
  constructor(private readonly prices: PriceFeed) {}

  @OnConnect()
  start(@Conn() conn: WsConnection): void {
    const symbol = conn.params['symbol'] ?? ''
    if (!this.prices.has(symbol)) {
      throw new WsException('NOT_FOUND', `Unknown symbol ${symbol}`, undefined, { close: 4404 })
    }
    // not awaited: @OnConnect must return for the connection to receive messages
    this.#pump(conn, symbol).catch(() => conn.close(1011, 'Feed failed'))
  }

  async #pump(conn: WsConnection, symbol: string): Promise<void> {
    for await (const tick of this.prices.ticks(symbol, conn.signal)) {
      if (conn.send(encodeTick(tick)) === 'queued') await conn.drained()
    }
  }
}
```

## Errors and close codes

What the client receives depends on where the error is thrown:

| Error           | In a handler or a message guard | In `@OnConnect`                                   |
| --------------- | ------------------------------- | ------------------------------------------------- |
| `WsException`   | Its code                        | A close with its `close` code (`1008` by default) |
| `HttpException` | A code that matches its status  | A close with `4000 + status`                      |
| Anything else   | `INTERNAL`, and a log entry     | A close with `1011`, and a log entry              |

**A 5xx `HttpException` is masked.** The client gets `Internal error`, without the message or the `details` of the
exception, unless `exposeErrors` is set.

**A browser cannot read why a handshake was refused.** The server answers with an HTTP error (`401`, `403`,
`429`), but the browser only sees a close with `1006`. If your front-end must tell "unauthorized" from "network
error", authenticate in `@OnConnect` and close with `4401`.

**On shutdown**, connections are closed with `1001` once their running handlers are done, and `@OnDisconnect`
runs.

## Scaling out

Rooms belong to one process. To reach the members connected to other instances, publish to a topic that every
instance consumes with [`@znight/messaging`](/packages/messaging). Each consumer then broadcasts to its own
connections with `WsServer`.

## Testing

`app.connect()` of [`TestApp`](/packages/testing) opens a connection in memory, with the real handshake: guards,
origin and subprotocols. The client keeps every frame it receives, so a test never misses one:

```ts [test/chat.ws.test.ts]
import type { ChatMessage } from '../src/chat/chat.protocol.js'

import { ALICE_KEY, BOB_KEY, createApp, ticket } from './support/app.js'
import { describe, expect, test as it } from 'bun:test'

describe('/chat', () => {
  it('members chat in a room: replies, presence and broadcasts', async () => {
    await using app = await createApp()
    await using alice = await app.connect('/chat', {
      query: { ticket: await ticket(app, ALICE_KEY) },
      protocols: ['chat.v1'],
    })
    await using bob = await app.connect('/chat', { headers: { 'x-api-key': BOB_KEY }, protocols: ['chat.v1'] })
    expect(alice.protocol).toBe('chat.v1')

    expect(await alice.request('room.join', { room: 'general' })).toEqual({ members: 1 })
    expect(await bob.request('room.join', { room: 'general' })).toEqual({ members: 2 })
    expect(await alice.next('presence.joined')).toEqual({ room: 'general', user: 'bob' })

    const sent = await alice.request<ChatMessage>('message.send', { room: 'general', text: ' hi ' })
    expect(sent).toMatchObject({ room: 'general', author: 'alice', text: 'hi' })
    expect(await bob.next('message.new')).toEqual(sent) // frames are buffered: no race
    expect(await alice.next('message.new')).toEqual(sent)

    const rooms = await app.inject({ url: '/rooms', headers: { 'x-api-key': BOB_KEY } })
    expect(rooms.json()).toEqual([{ room: 'general', members: 2 }])
    const history = await app.inject({ url: '/rooms/general/messages', headers: { 'x-api-key': BOB_KEY } })
    expect(history.json()).toEqual([sent])
  })

  it('answers errors with stable codes', async () => {
    await using app = await createApp()
    await using bob = await app.connect('/chat', { headers: { 'x-api-key': BOB_KEY }, protocols: ['chat.v1'] })
    await expect(bob.request('message.send', { room: 'general', text: '' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      details: [{ path: 'text', message: expect.any(String) }],
    })
    await expect(bob.request('message.send', { room: 'general', text: 'hi' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Join "general" first',
    })
    await expect(bob.request('nope')).rejects.toMatchObject({ code: 'UNKNOWN_EVENT' })
    expect(await bob.request('$ping')).toEqual({ t: expect.any(Number) })
    bob.send('room.join', { room: 'NOT VALID' }) // without id: the error comes as a $error event
    expect(await bob.next('$error')).toMatchObject({ event: 'room.join', code: 'BAD_REQUEST' })
  })

  it('lets moderators kick users (a message guard reading @Roles)', async () => {
    await using app = await createApp()
    await using alice = await app.connect('/chat', { headers: { 'x-api-key': ALICE_KEY }, protocols: ['chat.v1'] })
    await using bob = await app.connect('/chat', { headers: { 'x-api-key': BOB_KEY }, protocols: ['chat.v1'] })
    await bob.request('room.join', { room: 'general' })
    await expect(bob.request('room.kick', { room: 'general', user: 'alice' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await alice.request('room.kick', { room: 'general', user: 'bob' })
    expect(await bob.next('kicked')).toEqual({ room: 'general' })
    await expect(bob.request('message.send', { room: 'general', text: 'hi' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
  })
})
```

- To test over the network, `connectWebSocket(url)` of `@znight/testing` gives the same client.
- To unit test a gateway or a service, `@znight/websocket/testing` has `createTestConnection()` and
  `createTestServer()`.

## Observability

A handshake is logged and traced like any request, with the status `101`. With
[`@znight/observability`](/packages/observability), you also get:

- a trace per message, linked to the one of the handshake;
- the `websocket_*` metrics, which count connections and messages;
- a log entry for each closed connection.
