/**
 * Response compression (the `compression` option): gzip for the replies whose body is text held in
 * memory (JSON, strings, bytes with a textual type), decided once the reply is complete, so that it
 * is the same on every adapter and for every route, plugin routes and errors included. Streams, event
 * streams and files are never compressed.
 */
import type { AdapterReply, AdapterRequest } from './adapter.ts'
import type { HeaderValue } from './exceptions.ts'

import { mergeVary } from './cors.ts'
import { invalidOption } from './option-error.ts'
import { type ByteSize, parseByteSize } from './size.ts'

/** The plugin option `compression`. */
export interface HttpCompressionOptions {
  /**
   * Smallest body compressed: bytes or a size with a unit (`'2kb'`; `kb` = 1024 bytes). Below it, a
   * reply fits in one network packet either way. Default: `'1kb'`.
   */
  readonly threshold?: ByteSize
}

/** The resolved `compression` option (internal). */
export interface CompressionPolicy {
  readonly threshold: number
}

const DEFAULT_THRESHOLD = 1024

/** The policy of a `compression` option, `undefined` when it is off (the default). Throws ZNIGHT005. */
export function resolveCompression(value: boolean | HttpCompressionOptions | undefined): CompressionPolicy | undefined {
  if (value === undefined || value === false) return undefined
  if (value === true) return { threshold: DEFAULT_THRESHOLD }
  const expected = 'true, false or an object { threshold? }'
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidOption('compression', expected, value)
  }
  for (const key of Object.keys(value)) {
    if (key !== 'threshold') throw invalidOption('compression', expected, `unknown key "${key}"`)
  }
  const threshold = parseByteSize(value.threshold ?? DEFAULT_THRESHOLD)
  if (threshold === undefined) {
    throw invalidOption('compression.threshold', "a size in bytes (1024, '2kb')", value.threshold)
  }
  return { threshold }
}

/**
 * The reply to send: `reply` itself when it is not compressible, the same with `vary:
 * accept-encoding` for a client that does not accept gzip, otherwise its compressed version. A `HEAD`
 * reply has no body: it keeps the headers of the plain reply.
 */
export function compressReply(
  policy: CompressionPolicy,
  request: AdapterRequest,
  reply: AdapterReply,
): AdapterReply | Promise<AdapterReply> {
  const body = reply.body
  if (!(body instanceof Uint8Array) || body.byteLength < policy.threshold || !isCompressible(reply.headers)) {
    return reply
  }
  const headers: Record<string, HeaderValue> = { ...reply.headers }
  // for every client: a cache must not give the compressed reply to one that cannot read it
  mergeVary(headers, 'accept-encoding')
  const plain: AdapterReply = { ...reply, headers }
  return acceptsGzip(request.headers['accept-encoding']) ? gzipped(plain, body) : plain
}

/** `node:zlib`, loaded for the first compressed reply: applications without compression start 2 to 3 ms faster. */
let zlib: Promise<typeof import('node:zlib')> | undefined

/** The compressed version of a reply, or the reply itself when compressing it fails or is not worth it. */
async function gzipped(plain: AdapterReply, body: Uint8Array): Promise<AdapterReply> {
  let bytes: Uint8Array
  try {
    zlib ??= import('node:zlib')
    const { gzip } = await zlib
    // in the thread pool: a large reply does not block the event loop
    bytes = await new Promise((resolve, reject) => {
      gzip(body, (error, result) => (error === null ? resolve(result) : reject(error)))
    })
  } catch {
    return plain
  }
  if (bytes.byteLength >= body.byteLength) return plain
  const headers: Record<string, HeaderValue> = {
    ...plain.headers,
    'content-encoding': 'gzip',
    'content-length': String(bytes.byteLength),
  }
  // a strong validator names exact bytes, those of the plain reply (RFC 9110 §8.8.3.3)
  const etag = headers['etag']
  if (typeof etag === 'string' && etag.startsWith('"')) headers['etag'] = `W/${etag}`
  // without `text`, which adapters may send instead of the body
  return { status: plain.status, headers, body: bytes }
}

/** Whether these reply headers describe a whole text that nothing encoded nor protects from it. */
function isCompressible(headers: Readonly<Record<string, HeaderValue>>): boolean {
  return (
    headers['content-encoding'] === undefined &&
    headers['content-range'] === undefined &&
    TEXTUAL.test(String(headers['content-type'])) &&
    !NO_TRANSFORM.test(String(headers['cache-control']))
  )
}

/** Media types of text: `text/*`, JSON, XML, JavaScript and the `+json`, `+xml` types (SVG, problem details...). */
const TEXTUAL = /^(?:text\/|application\/(?:json|javascript|xml)\b|[^;]+\+(?:json|xml)\b)/i

/** `cache-control: no-transform`: the opt-out of a route, which compression middleware honours too. */
const NO_TRANSFORM = /(?:^|[\s,])no-transform(?:$|[\s,])/i

/**
 * Whether an `accept-encoding` header accepts gzip (by name or with `*`), and does not prefer the
 * reply as it is (`identity`), see RFC 9110 §12.5.3. Without the header, the reply is not compressed.
 */
export function acceptsGzip(header: string | undefined): boolean {
  if (header === undefined) return false
  let gzip: number | undefined
  let any = 0
  let identity = 0
  for (const item of header.split(',')) {
    const [name = '', ...parameters] = item.split(';')
    const coding = name.trim().toLowerCase()
    if (coding === 'gzip' || coding === 'x-gzip') gzip = quality(parameters)
    else if (coding === '*') any = quality(parameters)
    else if (coding === 'identity') identity = quality(parameters)
  }
  const accepted = gzip ?? any
  return accepted > 0 && accepted >= identity
}

/** The `q` of a coding: 1 without one, 0 (refused) when it is malformed. */
function quality(parameters: readonly string[]): number {
  for (const parameter of parameters) {
    const [name = '', value = ''] = parameter.split('=')
    if (name.trim().toLowerCase() === 'q') return Number(value.trim() || Number.NaN) || 0
  }
  return 1
}
