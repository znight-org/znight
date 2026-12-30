/**
 * `Bun.serve()` shared by `bunAdapter()` and `honoAdapter()` (internal): its options and types, the
 * requests it receives (headers, bodies, WebSocket upgrades) and the idle timeout of its responses.
 */
import type { AdapterUpgrades, UpgradeHandlerOptions } from '../upgrade.ts'

import { BadRequestException } from '../exceptions.ts'
import { isWebSocketUpgrade } from '../upgrade.ts'
import { isBun } from '../utils.ts'
import { type BodyWait, exceedsDeclaredLength, payloadTooLarge } from './shared.ts'
import { bunWebSocketOption, FetchUpgradeRequest, refusalResponse } from './upgrade-io.ts'

/**
 * Options of `Bun.serve()` (see the Bun documentation; Bun types are not required). Defaults set by
 * the adapter: `maxRequestBodySize` unlimited (Znight enforces `bodyLimit` / `@BodyLimit` itself)
 * and Bun's `idleTimeout` (10 s), lifted while a request is handled and a streamed response is sent.
 */
export interface BunServeOptions {
  /**
   * Seconds a connection may stay idle, between two requests or in the middle of a request body (`0`:
   * never closed). The time a handler takes to answer does not count. Default: 10.
   */
  readonly idleTimeout?: number
  /** Request bodies above this size are refused by Bun (413). Default: unlimited. */
  readonly maxRequestBodySize?: number
  /** TLS options (`{ key, cert }`). */
  readonly tls?: unknown
  /** Any other `Bun.serve()` option. */
  readonly [option: string]: unknown
}

/** The parts of a Bun server used here (Bun types are not available to the package sources). */
export interface BunServer {
  readonly port: number
  readonly hostname: string
  stop(closeActiveConnections?: boolean): Promise<void> | void
  requestIP?(request: Request): { readonly address: string } | null
  /** Idle timeout of one request, in seconds (`0`: none). */
  timeout?(request: Request, seconds: number): void
}

/** The fetch handler of `Bun.serve()`: `undefined` once the request was upgraded. */
export type BunFetch = (request: Request, server: BunServer) => Response | undefined | Promise<Response | undefined>

interface BunRuntime {
  serve(options: BunServeOptions & { port: number; hostname: string; fetch: BunFetch; websocket?: unknown }): BunServer
}

/** The `Bun` global, `undefined` on other runtimes. */
export function bunRuntime(): BunRuntime | undefined {
  return isBun() ? (globalThis as { Bun?: BunRuntime }).Bun : undefined
}

/** Default `idleTimeout` of `Bun.serve()`, in seconds. */
const BUN_IDLE_TIMEOUT = 10

/**
 * Idle timeout of a request whose body Znight has not read, in seconds: the longest of Bun. Something else
 * may be reading it (a Hono middleware, a handler using the raw request): a client that never sends
 * the end is still cut, after about the 5 minutes the other servers give to receive a request.
 */
const UNREAD_BODY_TIMEOUT = 255

/** The `Bun.serve()` server of an adapter. */
export class BunListener {
  readonly server: BunServer
  /** Idle timeout of the connections, in seconds (`0`: none). */
  readonly #idleTimeout: number
  #closing: Promise<void> | undefined

  /**
   * Starts `Bun.serve()`. The requests upgraded to WebSocket (`upgrades`) never reach `fetch`: a
   * page and its socket may share a path.
   */
  constructor(
    bun: BunRuntime,
    options: BunServeOptions,
    upgrades: UpgradeHandlerOptions | undefined,
    port: number,
    host: string,
    fetch: BunFetch,
  ) {
    this.#idleTimeout = typeof options.idleTimeout === 'number' ? options.idleTimeout : BUN_IDLE_TIMEOUT
    this.server = bun.serve({
      // Znight enforces the body limits (route @BodyLimit, plugin bodyLimit): not Bun's 128 MiB default
      maxRequestBodySize: Number.MAX_SAFE_INTEGER,
      ...options,
      ...(upgrades === undefined ? {} : { websocket: bunWebSocketOption(upgrades.bunWebSocket) }),
      port,
      hostname: host,
      fetch:
        upgrades === undefined
          ? fetch
          : (request, server) => upgrade(upgrades, request, server) ?? fetch(request, server),
    })
  }

  /** Address of the client of `request`, `undefined` once its response was sent. */
  addressOf(request: Request): string | undefined {
    return this.server.requestIP?.(request)?.address ?? undefined
  }

  /**
   * The idle timeout of the connection of `request`, received by this server, with the
   * `content-length` and `transfer-encoding` headers that announce a body.
   */
  idleTimeoutOf(
    request: Request,
    contentLength: string | null | undefined,
    transferEncoding: string | null | undefined,
  ): RequestIdleTimeout {
    const hasBody = (contentLength != null && contentLength !== '0') || transferEncoding != null
    return new RequestIdleTimeout(this.server, this.#idleTimeout, request, hasBody)
  }

  /** Stops the server once its requests completed, or destroys the connections (`force`). Idempotent. */
  close(force: boolean): Promise<void> {
    if (force) this.#closing = Promise.resolve(this.server.stop(true))
    else this.#closing ??= Promise.resolve(this.server.stop(false))
    return this.#closing
  }
}

/**
 * Applies the idle timeout of `Bun.serve()` to the client of one request, not to its handler. Bun closes
 * a connection on which nothing moves, even while a handler works on the answer: the timeout only
 * runs while Znight waits for bytes of the body, and again once the answer is ready. Bun keeps the
 * last value for the next requests of the connection, so {@link replied} always has to be called.
 */
export class RequestIdleTimeout implements BodyWait {
  readonly #server: BunServer
  readonly #seconds: number
  readonly #request: Request
  #unreadBody: boolean
  #streaming = false
  #replied = false

  /** Starts lifted: the application works on the request. `unreadBody`: the request has a body. */
  constructor(server: BunServer, seconds: number, request: Request, unreadBody: boolean) {
    this.#server = server
    this.#seconds = seconds
    this.#request = request
    this.#unreadBody = unreadBody
    this.#work()
  }

  /** `read`, which waits for the body or its next chunk: the client has to send it. */
  async receiving<T>(read: Promise<T>): Promise<T> {
    this.#unreadBody = false
    // a streamed answer may pause, even one made from the body being read
    if (!this.#streaming && !this.#replied) this.#set(this.#seconds)
    try {
      return await read
    } finally {
      this.#work()
    }
  }

  /**
   * `body`, the stream of the answer: it may pause (SSE, slow producers), so the timeout stays lifted
   * until its end.
   */
  streaming(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    this.lift()
    return this.#seconds <= 0 ? body : observedStream(body, () => this.replied())
  }

  /** Lifts the timeout until {@link replied}, whatever is read from the body: the answer is a stream. */
  lift(): void {
    this.#streaming = true
    this.#unreadBody = false
    this.#work()
  }

  /** The answer is complete, or left to Bun: to call before its end (Bun ignores `timeout()` after it). */
  replied(): void {
    if (this.#replied) return
    this.#replied = true
    this.#set(this.#seconds)
  }

  #work(): void {
    // a read may end after the answer: the timeout is the one of the next request by then
    if (!this.#replied) this.#set(this.#unreadBody ? UNREAD_BODY_TIMEOUT : 0)
  }

  #set(seconds: number): void {
    // `idleTimeout: 0`: the connections have none, there is nothing to lift
    if (this.#seconds <= 0) return
    try {
      this.#server.timeout?.(this.#request, seconds)
    } catch {
      // the connection is gone
    }
  }
}

/** The upgrade capability of an adapter serving with `Bun.serve()` (RFC 0003). */
export class BunUpgrades implements AdapterUpgrades {
  readonly kind = 'bun' as const
  options: UpgradeHandlerOptions | undefined

  enable(options: UpgradeHandlerOptions): void {
    this.options = options
  }
}

/**
 * A WebSocket upgrade of a gateway path: `undefined` for any other request; otherwise the refusal,
 * or `undefined` once upgraded.
 */
function upgrade(
  options: UpgradeHandlerOptions,
  request: Request,
  server: BunServer,
): Promise<Response | undefined> | undefined {
  const header = request.headers.get('upgrade')
  if (header === null || !isWebSocketUpgrade({ upgrade: header })) return undefined
  const url = pathAndQuery(request.url)
  if (!options.match(pathOf(url))) return undefined
  const address = server.requestIP?.(request)?.address ?? undefined
  const adapterRequest = new FetchUpgradeRequest(request, url, fetchHeaders(request.headers), address)
  return options.handle(adapterRequest, { kind: 'bun', request, server }).then(
    reply => (reply === undefined ? undefined : refusalResponse(reply)),
    () => new Response(null, { status: 500 }),
  )
}

/** The headers of a Fetch request: lower-case names, repeated headers joined (`Headers` semantics). */
export function fetchHeaders(source: Headers): Record<string, string> {
  const { toJSON } = source as { toJSON?: () => Record<string, string | string[]> }
  if (typeof toJSON === 'function') {
    // Bun: the record is built natively; `set-cookie` (meaningless in a request) is an array there
    const headers = toJSON.call(source)
    const cookies = headers['set-cookie']
    if (Array.isArray(cookies)) headers['set-cookie'] = cookies.join(', ')
    return headers as Record<string, string>
  }
  const headers: Record<string, string> = {}
  // forEach: no iterator nor entry array per header
  source.forEach((value, name) => {
    headers[name] = value
  })
  return headers
}

/**
 * Whether the whole body can be read at once from `Bun.serve()` (see {@link readFramedBody}): its
 * length is declared (the HTTP parser then reads no more) and nothing read it yet.
 */
export function isFramed(request: Request, headers: Readonly<Record<string, string | undefined>>): boolean {
  return headers['content-length'] !== undefined && headers['transfer-encoding'] === undefined && !request.bodyUsed
}

/**
 * Reads at once (`request.bytes()`, no stream) the body of a request received by `Bun.serve()`
 * whose `content-length` is declared: Bun reads exactly that many bytes, so checking the declared
 * length enforces `limit`. Failures are those of `readWebStream`: 413 above `limit`, 400 when the
 * client aborts.
 */
export async function readFramedBody(
  request: Request,
  limit: number,
  contentLength: string | undefined,
): Promise<Uint8Array> {
  if (exceedsDeclaredLength(contentLength, limit)) throw payloadTooLarge(limit)
  let bytes: Uint8Array
  try {
    bytes = await request.bytes()
  } catch (error) {
    throw new BadRequestException('Failed to read the request body', undefined, { cause: error })
  }
  if (bytes.byteLength > limit) throw payloadTooLarge(limit)
  return bytes
}

/**
 * `source`, read as the server pulls it, calling `ended` once it was read to its end (before the
 * response completes), failed or was cancelled.
 */
export function observedStream(source: ReadableStream<Uint8Array>, ended: () => void): ReadableStream<Uint8Array> {
  const reader = source.getReader()
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let result: Awaited<ReturnType<typeof reader.read>>
        try {
          result = await reader.read()
        } catch (error) {
          ended()
          throw error
        }
        if (result.done) {
          ended() // before closing: the response completes then
          controller.close()
          return
        }
        controller.enqueue(result.value)
      },
      cancel(reason) {
        ended()
        return reader.cancel(reason)
      },
    },
    { highWaterMark: 0 },
  )
}

/** The path and query string of a URL (an absolute one, or a request target). */
export function pathAndQuery(url: string): string {
  if (url.startsWith('/')) return url
  const scheme = url.indexOf('://')
  const start = url.indexOf('/', scheme === -1 ? 0 : scheme + 3)
  return start === -1 ? '/' : url.slice(start)
}

/** The path of a request target. */
export function pathOf(url: string): string {
  const query = url.indexOf('?')
  return query === -1 ? url : url.slice(0, query)
}
