/**
 * `@znight/http/bun`: serves Znight routes with `Bun.serve()` directly, zero dependencies (Bun
 * only). Requests are routed by the segment trie of the built-in Node.js adapter.
 */
import type {
  AdapterCloseOptions,
  AdapterHandler,
  AdapterReply,
  AdapterRequest,
  AdapterRoute,
  FallbackHandler,
  HttpAdapter,
  HttpServerAddress,
  InjectRequest,
  InjectResponse,
  InjectStreamRequest,
  InjectStreamResponse,
} from '../adapter.ts'
import type { HeaderValue } from '../exceptions.ts'

import { RouteTable } from '../router.ts'
import { discardStream } from '../stream.ts'
import {
  BunListener,
  type BunServeOptions,
  BunUpgrades,
  bunRuntime,
  fetchHeaders,
  isFramed,
  pathAndQuery,
  pathOf,
  type RequestIdleTimeout,
  readFramedBody,
} from './bun-io.ts'
import { bufferInjectStream, injectFetchStream, readWebStream, serverAddress, webBodyStream } from './shared.ts'
import { onSignalAbort } from './upgrade-io.ts'

export type { BunServeOptions } from './bun-io.ts'

/** Options of {@link bunAdapter}. */
export interface BunAdapterOptions {
  /**
   * Options of `Bun.serve()` (`tls`, `idleTimeout`, `development`...); Znight sets `port`,
   * `hostname` and `fetch`.
   */
  readonly serveOptions?: BunServeOptions
}

/** The Bun adapter. */
export interface BunAdapter extends HttpAdapter {
  readonly name: 'bun'
}

/**
 * Creates a `Bun.serve()` adapter: a segment-trie router (static > `:param` > `*`, with
 * backtracking), zero dependencies. `listen()` rejects on another runtime than Bun.
 *
 * ```ts
 * import { bunAdapter } from '@znight/http/bun'
 *
 * HttpPlugin.configure({ adapter: bunAdapter() })
 * ```
 */
export function bunAdapter(options: BunAdapterOptions = {}): BunAdapter {
  return new BunHttpAdapter(options)
}

class BunHttpAdapter implements BunAdapter {
  readonly name = 'bun' as const
  /** `Bun.serve()` has no response object: handlers return a `Response`. */
  readonly nativeResponse = false as const
  /** WebSocket upgrades (RFC 0003), checked before the routes. */
  readonly upgrades: BunUpgrades = new BunUpgrades()
  readonly #routes = new RouteTable<AdapterHandler>()
  readonly #serveOptions: BunServeOptions
  #fallback: FallbackHandler | undefined
  #listener: BunListener | undefined

  constructor(options: BunAdapterOptions) {
    this.#serveOptions = options.serveOptions ?? {}
  }

  registerRoute(route: AdapterRoute): void {
    if (this.#routes.add(route.method, route.path, route.handler) !== undefined) {
      throw new Error(`Duplicate route ${route.method} ${route.path.path}`)
    }
  }

  setFallbackHandler(handler: FallbackHandler): void {
    this.#fallback = handler
  }

  /** Runs a request (`listener`: the server that received it, `undefined` for `inject()`). */
  #serve(raw: Request, listener: BunListener | undefined): Response | Promise<Response> {
    const request = new BunAdapterRequest(raw, listener)
    const handler = this.#routes.find(request.method, pathOf(request.url)) ?? this.#fallback
    if (handler === undefined) {
      request.idleTimeout?.replied()
      return failure()
    }
    return handler(request).then(
      reply => respond(reply, raw, request.idleTimeout),
      () => {
        request.idleTimeout?.replied()
        return failure()
      },
    )
  }

  listen(port: number, host: string): Promise<HttpServerAddress> {
    // `Bun.serve()` throws at once (port in use, invalid option): the promise rejects
    return new Promise(resolve => resolve(this.#start(port, host)))
  }

  #start(port: number, host: string): HttpServerAddress {
    const bun = bunRuntime()
    if (bun === undefined) {
      throw new Error('bunAdapter() requires the Bun runtime: use nodeAdapter() or another adapter on Node.js')
    }
    const listener: BunListener = new BunListener(
      bun,
      this.#serveOptions,
      this.upgrades.options,
      port,
      host,
      (request): Response | Promise<Response> => this.#serve(request, listener),
    )
    this.#listener = listener
    return serverAddress(listener.server.hostname, listener.server.port)
  }

  close(options: AdapterCloseOptions = {}): Promise<void> {
    return this.#listener?.close(options.force === true) ?? Promise.resolve()
  }

  inject(request: InjectRequest): Promise<InjectResponse> {
    return bufferInjectStream(stream => this.injectStream(stream), request)
  }

  injectStream(request: InjectStreamRequest): Promise<InjectStreamResponse> {
    return injectFetchStream(raw => this.#serve(raw, undefined), request)
  }
}

/** A Fetch request as an {@link AdapterRequest} (a class: no closure per request). */
class BunAdapterRequest implements AdapterRequest {
  readonly method: string
  /** Bun only gives the WHATWG-normalised URL (`/a/../b` is `/b`), the one that is routed. */
  readonly url: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly ip: string | undefined
  readonly remoteAddress: string | undefined
  readonly encrypted: boolean
  readonly raw: Request
  readonly rawResponse: undefined = undefined
  /** Received by `Bun.serve()` (its body is framed by the HTTP parser): `undefined` for `inject()`. */
  readonly idleTimeout: RequestIdleTimeout | undefined
  #body: Promise<Uint8Array> | undefined

  constructor(request: Request, listener: BunListener | undefined) {
    const url = request.url
    // asked now: Bun no longer knows it once the response is sent (`inject()`: like the other adapters)
    const address = listener === undefined ? '127.0.0.1' : listener.addressOf(request)
    this.method = request.method
    this.url = pathAndQuery(url)
    this.headers = fetchHeaders(request.headers)
    this.ip = address
    this.remoteAddress = address
    this.encrypted = url.startsWith('https:')
    this.raw = request
    this.idleTimeout = listener?.idleTimeoutOf(
      request,
      this.headers['content-length'],
      this.headers['transfer-encoding'],
    )
  }

  readBody(limit: number): Promise<Uint8Array> {
    const length = this.headers['content-length']
    const idle = this.idleTimeout
    this.#body ??=
      idle !== undefined && isFramed(this.raw, this.headers)
        ? idle.receiving(readFramedBody(this.raw, limit, length))
        : readWebStream(() => this.raw.body, limit, length, idle)
    return this.#body
  }

  streamBody(limit: number): ReadableStream<Uint8Array> {
    return webBodyStream(() => this.raw.body, limit, this.headers['content-length'], this.idleTimeout)
  }

  hasBody(): boolean {
    return this.raw.body !== null
  }

  /** The signal of the request: Bun aborts it when the client leaves before the end of the response. */
  onAbort(listener: () => void): () => void {
    return onSignalAbort(this.raw.signal, listener)
  }
}

/** The response of a reply to `request`, with the idle timeout of its connection (`undefined` for `inject()`). */
function respond(reply: AdapterReply, request: Request, idle: RequestIdleTimeout | undefined): Response {
  const { status, body } = reply
  const stream = body instanceof ReadableStream ? body : null
  try {
    const headers = responseHeaders(reply.headers)
    if (stream === null || idle === undefined) {
      idle?.replied()
      return new Response(reply.text ?? body, { status, headers })
    }
    if (request.signal.aborted) {
      // the client left before the reply was ready: Bun 1.3 would neither read nor cancel the stream
      discardStream(stream)
      return new Response(null, { status, headers })
    }
    if (reply.blob !== undefined) {
      // a Blob is sent by Bun itself (sendfile, exact Content-Length; a stream would be chunked). Bun
      // opens its file as soon as it takes the response: release the stream (and with it the request
      // scope, which may delete the file) right after
      idle.replied()
      const response = new Response(reply.blob, { status, headers })
      setImmediate(() => discardStream(stream))
      return response
    }
    return new Response(idle.streaming(stream), { status, headers })
  } catch {
    // a header Bun refuses (the plugin validates them): like writeNodeReply
    idle?.replied()
    discardStream(stream)
    return failure()
  }
}

/** The headers of a `Response`: the record itself, unless a header is repeated (`set-cookie`). */
function responseHeaders(source: Readonly<Record<string, HeaderValue>>): Headers | Record<string, string> {
  const names = Object.keys(source)
  let index = 0
  while (index < names.length && typeof source[names[index] as string] === 'string') index++
  if (index === names.length) return source as Record<string, string>
  const headers = new Headers()
  for (const name of names) {
    const value = source[name] as HeaderValue
    if (typeof value === 'string') headers.set(name, value)
    else for (const item of value) headers.append(name, item)
  }
  return headers
}

/** The reply to a request the pipeline could not answer (never expected). */
function failure(): Response {
  return new Response('{"statusCode":500,"error":"Internal Server Error"}', {
    status: 500,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}
