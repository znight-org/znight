/**
 * Contract between the HTTP plugin and the server adapters (`@znight/http/node`, `/fastify`,
 * `/express`, `/hono`, `/bun`). Adapters only route requests to handlers (with their native router)
 * and translate I/O; everything else (parameters, query and body parsing, guards, serialisation, errors)
 * is done by the plugin so that every adapter behaves the same.
 */
import type { SetCookieInfo } from './cookies.ts'
import type { HeaderValue } from './exceptions.ts'
import type { HttpMethod } from './metadata.ts'
import type { RoutePath } from './path.ts'
import type { AdapterUpgrades } from './upgrade.ts'

/** A request, as seen by the plugin. */
export interface AdapterRequest {
  /** Upper-case method. */
  readonly method: string
  /** Raw request target: path and query string, percent-encoded (`/users/a%20b?page=2`). */
  readonly url: string
  /** Request headers with lower-case names (repeated headers joined with `, `). */
  readonly headers: Readonly<Record<string, string | undefined>>
  /**
   * Client address, when known: the socket peer, or the address the server framework derives from
   * its own proxy settings (Fastify `trustProxy`, Express `trust proxy`). This is `ctx.ip` unless
   * the plugin option `trustProxy` is set.
   */
  readonly ip: string | undefined
  /**
   * Address of the socket peer, **never** taken from headers: where the plugin starts walking
   * `x-forwarded-for` with `trustProxy`. Optional (`ip` is used without it); the built-in adapters
   * set it.
   */
  readonly remoteAddress?: string | undefined
  /** `true` when the connection uses TLS (`ctx.protocol` without a trusted proxy). Optional. */
  readonly encrypted?: boolean
  /** Native request object (`@Req()`). */
  readonly raw: unknown
  /** Native response object (`@Res()`), `undefined` without one (see {@link HttpAdapter.nativeResponse}). */
  readonly rawResponse: unknown
  /**
   * Reads the whole body (once). Rejects with a `PayloadTooLargeException` when it exceeds `limit`
   * bytes (checked on `content-length` first, then while reading).
   */
  readBody(limit: number): Promise<Uint8Array>
  /**
   * The body as a Web stream, read as the consumer pulls it (once; exclusive with `readBody`). It
   * errors with a `PayloadTooLargeException` past `limit` bytes (`content-length` checked first) and
   * with a `BadRequestException` when the client aborts. Cancelling it discards the rest of the body
   * without closing the connection before the response is written. Optional: without it the plugin
   * streams the result of `readBody` (multipart uploads are then buffered before being parsed).
   */
  streamBody?(limit: number): ReadableStream<Uint8Array>
  /**
   * Whether the request has a body, asked only when its headers declare none (neither
   * `content-length` nor `transfer-encoding`: Web `Request`s built in memory). Return `false` for
   * requests read from an HTTP/1.1 connection (without those headers they have no body). Optional:
   * no body is assumed otherwise.
   */
  hasBody?(): boolean
  /** Status written by a handler that took over the response with `@Res()`, when known. */
  rawStatus?(): number | undefined
  /**
   * Registers a listener called once when the client disconnects before the response was fully
   * written. When it already happened, the listener is called on the next microtask. Never called
   * after a complete response. Optional: without it, `ctx.signal` only aborts when the response
   * body is cancelled or an event stream is closed by the server.
   *
   * May return a function removing the listener (any other return value is ignored): the plugin
   * calls it when it stops listening (the transport took the connection of a WebSocket handshake,
   * or the handshake was answered). The plugin ignores a listener called after that, so returning
   * nothing only keeps the listener attached to the native object until it is collected.
   */
  onAbort?(listener: () => void): unknown
  /**
   * Keeps the runtime alive until `promise` settles, although the response was sent. The plugin
   * calls it at most once per request, with a promise that never rejects and settles once the
   * request is over: response body sent or abandoned, request scope disposed of. Optional: only
   * platforms that stop a request once it is answered (Cloudflare Workers) need it.
   */
  waitUntil?(promise: Promise<void>): void
}

/**
 * Body of a reply: bytes, a stream or nothing. Adapters MUST either read a stream to its end or
 * cancel it (client disconnected, response not sent...): the request scope and the in-flight count
 * are released then. A `Blob` is sent with its size; the plugin itself never passes one: it sends
 * files as a stream reading the `Blob`, given in {@link AdapterReply.blob}.
 */
export type ReplyBody = Uint8Array | ReadableStream<Uint8Array> | Blob | null

/** A response computed by the plugin, written by the adapter. */
export interface AdapterReply {
  readonly status: number
  /** Response headers, lower-case names (validated: every name and value can be sent). */
  readonly headers: Readonly<Record<string, HeaderValue>>
  /** `null` for HEAD requests and bodyless statuses (headers such as `content-length` are kept). */
  readonly body: ReplyBody
  /**
   * The text `body` holds encoded as UTF-8, for a body serialised from a string (JSON, text).
   * Adapters writing strings MAY send it instead of `body`, which writes the same bytes: Node.js then
   * writes the headers and the body at once (bytes take a second write).
   */
  readonly text?: string
  /**
   * The `Blob` (file) that `body` streams, for adapters able to send it natively (`sendfile`, exact
   * length: `new Response(blob)` on `Bun.serve()`). An adapter sending it instead of reading `body`
   * MUST cancel `body` once the server holds the blob (file opened): that releases the request
   * scope, which may delete the file. Headers (`content-length`...) are the same either way.
   */
  readonly blob?: Blob
  /** The handler wrote the response itself through `@Res()`: write nothing. */
  readonly raw?: boolean
  /**
   * The body is a long-lived event stream (a streamed `text/event-stream` body: `@Sse`,
   * `HttpResponse.sse()`, a proxied `fetch()` response...). Adapters MUST send the headers without
   * waiting for the first chunk (a quiet stream may send nothing for a while), MUST NOT apply idle or
   * inactivity timeouts to the response while it is sent, and MUST write each chunk as soon as it is
   * read (no buffering, no compression).
   */
  readonly eventStream?: boolean
}

/** Handles one request. Never rejects: errors are already mapped to a reply. */
export type AdapterHandler = (request: AdapterRequest) => Promise<AdapterReply>

/**
 * Handles requests no route matched (`404`/`405`, automatic `OPTIONS`) and errors raised by the
 * server framework before a route handler ran (`error`, e.g. a malformed URL). Never rejects.
 */
export type FallbackHandler = (request: AdapterRequest, error?: unknown) => Promise<AdapterReply>

/** A concrete route to register (the plugin expands `ALL` and adds `HEAD` for `GET` routes). */
export interface AdapterRoute {
  readonly method: Exclude<HttpMethod, 'ALL'>
  /** Parsed full path (plugin prefix included). Translate it with the helpers of `@znight/http/path`. */
  readonly path: RoutePath
  readonly handler: AdapterHandler
}

/** Address of a listening server. Converts to its URL (`String(address)`). */
export interface HttpServerAddress {
  /** Host the server is bound to (`0.0.0.0`, `::`, `127.0.0.1`...). */
  readonly host: string
  readonly port: number
  /** `IPv4` or `IPv6`. */
  readonly family: string
  /** Base URL usable by clients (`http://127.0.0.1:3000`; wildcard hosts become loopback addresses). */
  readonly url: string
  toString(): string
}

/** A request for {@link HttpAdapter.inject} (in-memory, no network). */
export interface InjectRequest {
  readonly method: string
  /** Path and optional query string (`/users?page=2`). */
  readonly url: string
  readonly headers?: Readonly<Record<string, string>>
  /**
   * Request body: a string or bytes are sent as is (`text/plain` / `application/octet-stream` when
   * no `content-type` is given), a `FormData` as `multipart/form-data` (files included), a `Blob` /
   * `File` with its type, anything else as JSON (`application/json`).
   */
  readonly body?: unknown
  /** Query parameters appended to `url`. */
  readonly query?: Readonly<Record<string, string | readonly string[]>>
  /**
   * Request cookies (name → value), sent in a `cookie` header after any `cookie` header of
   * `headers`. Values are encoded like the values of `serializeCookie`, so a value read from
   * `response.cookies` can be sent back as is (signed values included).
   */
  readonly cookies?: Readonly<Record<string, string>>
  /**
   * Cookies signed by `HttpPlugin` with its first secret (`cookies.secrets`) and merged into
   * `cookies` before dispatch: the way to send a valid `@SignedCookie`. Adapters never receive this
   * field.
   */
  readonly signedCookies?: Readonly<Record<string, string>>
}

/** A request for {@link HttpAdapter.injectStream}: an {@link InjectRequest} that can be aborted. */
export interface InjectStreamRequest extends InjectRequest {
  /** Aborting it disconnects the client (like cancelling the response body). */
  readonly signal?: AbortSignal
}

/**
 * A request for `HttpPlugin.injectStream()` / `injectSse()`: an {@link InjectStreamRequest} whose
 * method defaults to `GET`.
 */
export type InjectStreamOptions = Omit<InjectStreamRequest, 'method'> & { readonly method?: string }

/** The response of {@link HttpAdapter.inject}. */
export interface InjectResponse {
  readonly status: number
  /**
   * Lower-case header names; repeated headers are joined with `, `, except `set-cookie`: an array
   * with one entry per cookie (cookie values may contain `, `).
   */
  readonly headers: Record<string, string | string[]>
  /** Body decoded as UTF-8. */
  readonly body: string
  /** Raw body bytes (binary downloads). */
  readonly bytes: Uint8Array
  /** `JSON.parse(body)`. */
  json<T = unknown>(): T
  /** `set-cookie` parsed, by cookie name (the last one wins). */
  readonly cookies: Readonly<Record<string, SetCookieInfo>>
}

/**
 * The response of {@link HttpAdapter.injectStream}: available as soon as the headers are sent, its
 * body read as it is produced.
 */
export interface InjectStreamResponse {
  readonly status: number
  /** Like {@link InjectResponse.headers} (`set-cookie` as an array). */
  readonly headers: Record<string, string | string[]>
  readonly cookies: Readonly<Record<string, SetCookieInfo>>
  /** The body as it is produced. Cancelling it disconnects the client (the server sees `onAbort` and a cancelled reply body). */
  readonly body: ReadableStream<Uint8Array>
}

/** Options of {@link HttpAdapter.close}. */
export interface AdapterCloseOptions {
  /** Destroy open connections instead of waiting for in-flight requests. */
  readonly force?: boolean
}

/**
 * A server implementation. Create one with `nodeAdapter()` (default), `fastifyAdapter()`,
 * `expressAdapter()`, `honoAdapter()` or `bunAdapter()`. An adapter instance serves one plugin.
 */
export interface HttpAdapter {
  /** `node`, `fastify`, `express`, `hono`, `bun`... (exposed as `ctx.adapter`). */
  readonly name: string
  /**
   * `false` when the server has no response object a handler could write (`Bun.serve()`):
   * `HttpPlugin` refuses `@Res()` routes at boot (ZNIGHT005). Optional: there is one by default.
   */
  readonly nativeResponse?: boolean
  /** Registers a route. Called during `onBootstrap`, before `listen`/`inject`. */
  registerRoute(route: AdapterRoute): void
  /** Sets the handler of unmatched requests and framework errors. Called once, before `listen`/`inject`. */
  setFallbackHandler(handler: FallbackHandler): void
  /** Starts listening. `port` 0 picks a free port. */
  listen(port: number, host: string): Promise<HttpServerAddress>
  /**
   * Stops accepting connections, closes idle ones and resolves once in-flight requests completed and
   * every connection is closed (`force`: destroys them). Idempotent; also releases what the adapter
   * created when it never listened.
   */
  close(options?: AdapterCloseOptions): Promise<void>
  /**
   * Sends a request in memory (no socket), through the same routing and pipeline, and reads the
   * whole response. The built-in adapters reject an event stream (`text/event-stream`, which would
   * never end) with a hint to `injectSse()` / `injectStream()`.
   */
  inject(request: InjectRequest): Promise<InjectResponse>
  /**
   * In-memory request whose response body is returned as it is produced (resolves at the headers).
   * Cancelling `body` (or aborting `signal`) disconnects the client. Optional for third-party
   * adapters; the built-in adapters implement it.
   */
  injectStream?(request: InjectStreamRequest): Promise<InjectStreamResponse>
  /**
   * WebSocket upgrades (RFC 0003): the adapter routes the upgrade requests `HttpPlugin` asks for
   * to the pipeline, before its own routing. Optional: an adapter without it cannot serve
   * `@znight/websocket` gateways. The built-in adapters implement it.
   */
  readonly upgrades?: AdapterUpgrades
  /**
   * Describes the server framework setting that trusts every proxy hop (Fastify `trustProxy: true`,
   * Express `trust proxy` set to `true`...), when one is set: the adapter's `ip` is then the leftmost
   * `x-forwarded-for` entry, which any client chooses. `HttpPlugin` refuses it (ZNIGHT005) unless
   * its own `trustProxy` option is set, since `ctx.ip` then ignores the adapter's address. Optional.
   */
  trustsEveryProxy?(): string | undefined
}
