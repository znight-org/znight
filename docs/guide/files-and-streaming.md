---
description: Upload and download files with @znight/http, stream responses with backpressure, receive large files, serve content from a database lazily, and push Server-Sent Events, with their lifecycle, shutdown and tests.
---

# Files and streaming

Uploads, downloads, streamed responses and Server-Sent Events are built into `@znight/http`. You need neither
`multer`, nor `@fastify/multipart`, nor an SSE library, and the behaviour is the same on every adapter.

| You want to                                   | Use                                                   |
| --------------------------------------------- | ----------------------------------------------------- |
| Receive a file from a form                    | [`@UploadedFile()`](#uploads)                         |
| Send a file from the disk                     | [`HttpResponse.file()`](#downloads)                   |
| Send a file from a database or object storage | [A lazy file](#lazy-files)                            |
| Send data as it is produced                   | [`HttpResponse.stream()`](#streaming-responses)       |
| Receive a file of several gigabytes           | [Presigned URLs, or `ctx.bodyStream()`](#large-files) |
| Push updates to a browser                     | [`@Sse()`](#server-sent-events)                       |

The [package reference](/packages/http) lists the options and the limits.

## Files {#files}

### Uploads {#uploads}

Declare each file with `@UploadedFile()`, or several with `@UploadedFiles()`, along with their limits. The
text fields of the form arrive through `@Body()`:

```ts
import { Body, Controller, Post, UploadedFile, UploadedFiles } from '@znight/http'
import { z } from 'zod'

export const AvatarForm = z.object({ title: z.string().min(1) })

@Controller('/profile')
export class ProfileController {
  @Post('/avatar')
  avatar(
    @UploadedFile('avatar', { maxSize: '2mb', mimeTypes: ['image/png', 'image/jpeg'] }) avatar: File,
    @Body(AvatarForm) form: z.output<typeof AvatarForm>, // the text fields of the form
  ) {
    return { size: avatar.size, type: avatar.type, title: form.title }
  }

  @Post('/documents')
  add(
    @UploadedFiles('documents', { maxFiles: 5, maxSize: '20mb' }) documents: File[],
    @UploadedFile('cover') cover?: File, // optional: undefined when absent
  ) {}
}
```

- An uploaded file is a standard `File` object: `name`, `type`, `size`, `arrayBuffer()`, `text()`,
  `stream()`. It is **held in memory**.
- An invalid upload is refused as soon as the problem shows up, without reading the rest of the body: a file
  too large (`413`), a refused type (`415`), a file in an undeclared field (`400`).
- You can also set limits for the whole application, with the `uploads` option of the plugin
  ([options and statuses](/packages/http#uploads)).

### Downloads {#downloads}

Return `HttpResponse.file()` to send a file from the disk:

```ts
@Get('/reports/*')
download(@Param('*') name: string) {
  return HttpResponse.file(name, { root: REPORTS_DIR }) // '../../etc/passwd' → 404
}

@Get('/invoices/:id')
async invoice(@Param('id') id: string) {
  return HttpResponse.file(await this.invoices.pathOf(id), { filename: `Facture ${id}.pdf` }) // attachment
}
```

::: danger Pass `root` when the path comes from the request
With `root`, a path that leaves the directory is answered with `404`: `..`, an absolute path, a symbolic
link. So is a dotfile such as `.env`.
:::

The file is streamed. Znight sets its headers and handles caching and resumed downloads for you:

- `Content-Type` comes from the extension;
- `ETag` and `Last-Modified` let a client that has the file receive a `304`;
- a range request receives a `206` with the bytes it asked for;
- `filename` makes the browser download the file under this name, accents included.

### Content stored elsewhere: lazy files {#lazy-files}

For a file in a database or in object storage, pass a **lazy file**: its metadata now, its bytes behind
`load()`. Znight calls `load()` only when it sends a body, so never for a `304` or a `HEAD` request:

```ts
@Get('/books/:id/cover')
async cover(@Param('id') id: number) {
  const cover = await this.covers.info(id) // type, size and date, without the bytes
  return HttpResponse.file({
    size: cover.size,
    lastModified: cover.updatedAt, // or etag: '"v42"'
    type: cover.contentType,
    load: () => this.covers.bytes(id, cover.updatedAt), // Uint8Array, Blob or stream: the whole content
  })
}
```

`load()` runs after your handler. Someone may have changed the file in between, so read the version that the
metadata describes: the content must have the declared `size`. In that case, the `rest-api` example answers
`503` with `retry-after`.

An error in `load()` goes through the [exception mappers](./http#exception-mappers). The
[package README](../../packages/http/README.md#lazy-files) has the details.

### Streaming responses {#streaming-responses}

Return `HttpResponse.stream()` to send data as it is produced: an export, a report, a proxied
download.

```ts
@Get('/export.csv')
export() {
  async function* lines(users: UserService) {
    yield 'id,email\n'
    for await (const user of users.iterate()) yield `${user.id},${user.email}\n`
  }
  return HttpResponse.stream(lines(this.users), { filename: 'users.csv' })
}
```

- **The source** is an async iterable, a Web `ReadableStream` or a Node.js `Readable`, of `Uint8Array` or
  `string` chunks.
- **Backpressure** is handled: the source is read as fast as the client receives the data.
- **When the client leaves**, the source is cancelled.
- **The request scope** stays open until the stream ends, and a graceful shutdown waits for it.

### Large files {#large-files}

::: tip Recommended
Let clients upload **directly to object storage** (S3, GCS, R2...) with a presigned URL. Your API authorises
the upload and returns the URL, and your servers never carry the bytes.
:::

To receive a large file through the API, have the client send it as the raw body, and stream it with
`ctx.bodyStream()`. Nothing is buffered, and the body limit of the route still applies:

```ts
@Put('/files/:id')
@BodyLimit('5gb')
async store(@Param('id', FileId) id: string, @Ctx() ctx: HttpContext) {
  await pipeline(Readable.fromWeb(ctx.bodyStream()), createWriteStream(join(UPLOADS_DIR, id)))
}
```

### Security {#file-security}

Never trust what the client sends:

- **The name.** The client chooses `File.name`: never use it as a path. Store the file under an identifier
  that you generate, and keep the name as metadata.
- **The type.** `File.type` and `mimeTypes` use the type that the client declares. When it matters, check the
  first bytes of the content.
- **The path.** Always pass `root` to `HttpResponse.file()` when the path comes from the request.
- **The content.** An uploaded HTML or SVG file served inline runs scripts in your origin. Serve user files as
  an `attachment`, or from another domain, and keep the default
  [security headers](/packages/http#security-headers).
- **The size.** Uploaded files live in memory: keep `maxSize`, `maxFiles` and `@BodyLimit` tight.

### Testing uploads and downloads {#testing-files}

`inject()` accepts a `FormData` body, and returns binary responses in `bytes`:

```ts
const form = new FormData()
form.append('title', 'Me')
form.append('avatar', new File([await readFile('test/fixtures/me.png')], 'me.png', { type: 'image/png' }))
const res = await app.inject({ method: 'POST', url: '/profile/avatar', body: form })
expect(res.status).toBe(201)

const range = await app.inject({ url: '/reports/q1.pdf', headers: { range: 'bytes=0-99' } })
expect(range.status).toBe(206)
expect(range.bytes.byteLength).toBe(100)
```

More cases in the [Testing guide](./testing#uploads-and-downloads).

## Server-Sent Events {#server-sent-events}

`@Sse()` declares a `GET` route that sends events to the client as they happen. Browsers read it with
`EventSource`, which reconnects by itself:

```ts
import {
  Controller,
  Ctx,
  Headers,
  type HttpContext,
  HttpResponse,
  NotFoundException,
  Param,
  Sse,
  type SseEvent,
} from '@znight/http'

@Controller('/orders')
export class OrderEventsController {
  constructor(
    private readonly orders: OrderService,
    private readonly hub: OrderHub,
  ) {}

  /** An async method checks first, then returns the source of events. */
  @Sse('/:id/events', { retry: 5_000, maxDuration: 30 * 60_000 })
  async events(
    @Param('id') id: string,
    @Headers('last-event-id') lastEventId: string | undefined, // sent by EventSource when it reconnects
    @Ctx() ctx: HttpContext,
  ): Promise<AsyncIterable<SseEvent<OrderEvent>> | HttpResponse> {
    const order = await this.orders.find(id)
    if (order === undefined) throw new NotFoundException(`Order ${id} not found`) // EventSource stops
    if (order.closed) return HttpResponse.noContent() // 204: EventSource stops reconnecting
    return this.hub.subscribe(id, { after: lastEventId, signal: ctx.signal })
  }
}
```

**Return an iterable of events.** An event is `{ data, event, id, retry, comment }`. `data` is sent as JSON
unless it is a string.

**Check first, then stream.** Write an `async` method that returns the source, not an `async *` generator. The
body of a generator only runs after the `200` is sent, too late to answer `404`.

**Let clients resume.** Give each event an `id`. When it reconnects, `EventSource` sends the last one back in
the `last-event-id` header, and your source continues from there.

**Connect an event bus** with `EventChannel`. It gives each client a buffer of limited size (`capacity`).
Choose what happens when it is full with `overflow`: `'drop-oldest'`, `'drop-newest'` or `'close'`.

**Stream from another method**, such as a `POST` read by `fetch()`, by returning `HttpResponse.sse(source)`.

The [reference](/packages/http#server-sent-events) has the options `heartbeat`, `retry` and `maxDuration`, and
their defaults for the application.

### Stream lifecycle {#stream-lifecycle}

1. **It opens.** Guards run once, before the stream. Set `maxDuration` to make clients of a long stream
   authenticate again. `EventSource` cannot send an `Authorization` header, so authenticate browsers with a
   [cookie](./http#cookies).
2. **It runs.** Events are read from your source one at a time, at the pace of the client.
3. **It ends**, for one of these reasons:
   - **the client leaves**: `ctx.signal` aborts. Pass this signal to your source, so that it stops;
   - **the source throws**: the error is logged, the stream ends, and the client reconnects;
   - **`maxDuration` is reached, or the server stops**: `ctx.signal` aborts, and your source has
     `sse.shutdownGraceMs` to send its last events. The client then reconnects after a random delay, to
     another instance during a rolling deployment.

Keep `sse.shutdownGraceMs` below the `drainTimeoutMs` of the plugin. Proxies need no special setting
([event streams behind a proxy](./deployment#event-streams-behind-a-proxy)).

### Testing event streams {#testing-event-streams}

Use `injectSse()` of [`TestApp`](./testing#server-sent-events). It reads the stream in memory, like
`EventSource`:

```ts
await using stream = await app.injectSse({ url: '/orders/o-1/events' })
expect(stream.status).toBe(200)

hub.publish({ orderId: 'o-1', sequence: 42, type: 'status', status: 'paid' })
const event = await stream.next() // rejects after 2 000 ms by default
expect(event).toMatchObject({ event: 'status', id: '42' })
expect(event.json()).toMatchObject({ status: 'paid' })

const resumed = await stream.reconnect() // sends last-event-id: 42, like EventSource
```

- `next()`, `take(n)` and `for await` read events on demand, so the test sets the pace of the client.
- `close()`, or the end of the `await using` block, disconnects the client.
- A test never hangs: every wait has a limit of 2 seconds by default.

`injectStream()` gives the raw `ReadableStream` instead.

## Other real-time options {#other-real-time}

Server-Sent Events only go from the server to the client. For messages in both directions, use
[WebSocket gateways](./websockets). [GraphQL subscriptions](./graphql) use Server-Sent Events too.
