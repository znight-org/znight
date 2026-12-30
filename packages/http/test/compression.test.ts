/** The `compression` option: which replies are compressed, for which clients, and their headers. */
import type { HttpCompressionOptions, HttpPluginOptions, InjectResponse } from '../src/index.ts'

import { gunzipSync } from 'node:zlib'
import { ErrorCode, ZnightError } from '@znight/core'

import { type HonoAdapter, honoAdapter } from '../src/adapters/hono.ts'
import { acceptsGzip, resolveCompression } from '../src/compression.ts'
import { compressionMetadata, ITEMS_JSON, ReportPlugin } from './compression-app.ts'
import { ADAPTERS, createApp, type TestApp } from './helpers.ts'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'

describe('resolveCompression', () => {
  it('is off by default', () => {
    expect(resolveCompression(undefined)).toBeUndefined()
    expect(resolveCompression(false)).toBeUndefined()
  })

  it('compresses from 1 KiB, or from the given size', () => {
    expect(resolveCompression(true)).toEqual({ threshold: 1024 })
    expect(resolveCompression({})).toEqual({ threshold: 1024 })
    expect(resolveCompression({ threshold: '4kb' })).toEqual({ threshold: 4096 })
    expect(resolveCompression({ threshold: 0 })).toEqual({ threshold: 0 })
  })

  it.each([
    ['gzip', 'option "compression" must be true, false or an object'],
    [null, 'option "compression" must be'],
    [[], 'option "compression" must be'],
    [{ level: 9 }, 'unknown key \\"level\\"'],
    [{ threshold: -1 }, 'option "compression.threshold" must be a size in bytes'],
    [{ threshold: '1 potato' }, 'option "compression.threshold"'],
  ])('rejects %p (ZNIGHT005)', (value, message) => {
    let error: unknown
    try {
      resolveCompression(value as HttpCompressionOptions)
    } catch (thrown) {
      error = thrown
    }
    expect(error).toBeInstanceOf(ZnightError)
    expect((error as ZnightError).code).toBe(ErrorCode.InvalidDecorator)
    expect((error as ZnightError).message).toContain(message)
  })
})

describe('acceptsGzip', () => {
  it.each([
    'gzip',
    'gzip, deflate, br, zstd',
    'br;q=1.0, GZIP;q=0.5',
    'x-gzip',
    '*',
    'deflate, *;q=0.1',
    'gzip;q=0.5, identity;q=0.5',
    'gzip ; q=0.001',
  ])('accepts %p', header => {
    expect(acceptsGzip(header)).toBe(true)
  })

  it.each([
    undefined,
    '',
    'identity',
    'br, deflate',
    'gzip;q=0',
    'gzip; q=0.000, br',
    '*, gzip;q=0',
    '*;q=0',
    'gzip;q=0.5, identity',
    'gzip;q=oops',
    'gzip;q=',
    'not-gzip',
  ])('refuses %p', header => {
    expect(acceptsGzip(header)).toBe(false)
  })
})

const GZIP = { 'accept-encoding': 'gzip, deflate, br' }

/** The body of a compressed reply, once its headers were checked. */
function unzipped(response: InjectResponse): string {
  expect(response.headers).toMatchObject({
    'content-encoding': 'gzip',
    'content-length': String(response.bytes.byteLength),
  })
  expect(response.bytes.byteLength).toBeLessThan(ITEMS_JSON.length)
  return gunzipSync(response.bytes).toString()
}

/** The application of these tests on the default adapter, closed at the end of the block. */
function withApp(options: HttpPluginOptions, prepare?: (app: TestApp) => void): () => TestApp {
  let app: TestApp
  beforeAll(async () => {
    app = await createApp(compressionMetadata(), options, { plugins: [new ReportPlugin()] })
    prepare?.(app)
  })
  afterAll(async () => {
    await app.stop()
  })
  return () => app
}

describe('compression: true', () => {
  const app = withApp({ compression: true })

  it.each([
    ['GET', '/items', 200],
    ['GET', '/later', 200],
    ['POST', '/items', 201],
    ['GET', '/text', 200],
    ['GET', '/cookie', 200],
    ['GET', '/bytes', 200],
    ['POST', '/report', 200],
  ])('compresses %s %s', async (method, url, status) => {
    const response = await app().http.inject({ method, url, headers: GZIP })
    expect(response.status).toBe(status)
    expect(unzipped(response)).toBe(ITEMS_JSON)
    expect(response.headers['vary']).toBe('accept-encoding')
  })

  it('compresses an error reply', async () => {
    const response = await app().http.inject({ method: 'GET', url: '/refused', headers: GZIP })
    expect(response.status).toBe(422)
    expect(JSON.parse(unzipped(response))).toMatchObject({ statusCode: 422, details: JSON.parse(ITEMS_JSON) })
  })

  it('keeps the other headers of the reply', async () => {
    const plain = await app().http.inject({ method: 'GET', url: '/cookie', headers: { 'x-request-id': 'r1' } })
    const response = await app().http.inject({
      method: 'GET',
      url: '/cookie',
      headers: { ...GZIP, 'x-request-id': 'r1' },
    })
    expect(response.headers).toEqual({
      ...plain.headers,
      'content-encoding': 'gzip',
      'content-length': String(response.bytes.byteLength),
    })
    expect(response.cookies['seen']?.value).toBe('1')
  })

  it('sends the plain reply to a client that does not accept gzip, marked as varying', async () => {
    for (const encoding of [undefined, 'br', 'gzip;q=0']) {
      const headers: Record<string, string> = encoding === undefined ? {} : { 'accept-encoding': encoding }
      const response = await app().http.inject({ method: 'GET', url: '/items', headers })
      expect(response.body).toBe(ITEMS_JSON)
      expect(response.headers['content-encoding']).toBeUndefined()
      expect(response.headers['vary']).toBe('accept-encoding')
    }
  })

  it('weakens a strong etag and completes vary', async () => {
    const tagged = await app().http.inject({ method: 'GET', url: '/tagged', headers: GZIP })
    expect(tagged.headers).toMatchObject({ etag: 'W/"v1"', vary: 'accept-language, accept-encoding' })
    const weak = await app().http.inject({ method: 'GET', url: '/weak', headers: GZIP })
    expect(weak.headers['etag']).toBe('W/"v1"')
    const plain = await app().http.inject({ method: 'GET', url: '/tagged' })
    expect(plain.headers).toMatchObject({ etag: '"v1"', vary: 'accept-language, accept-encoding' })
  })

  it.each(['/small', '/none', '/binary', '/encoded', '/partial', '/secret', '/file', '/stream', '/missing'])(
    'leaves %s as it is',
    async url => {
      const plain = await app().http.inject({ method: 'GET', url, headers: { 'x-request-id': 'r1' } })
      const response = await app().http.inject({ method: 'GET', url, headers: { ...GZIP, 'x-request-id': 'r1' } })
      expect(response.headers).toEqual(plain.headers)
      expect(response.headers['vary']).toBeUndefined()
      expect(response.bytes).toEqual(plain.bytes)
    },
  )

  it('leaves event streams as they are', async () => {
    const response = await app().http.injectStream({ url: '/events', headers: GZIP })
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.headers['vary']).toBeUndefined()
    expect(await new Response(response.body).text()).toContain(ITEMS_JSON)
  })

  it('sends the plain reply when gzip makes it longer', async () => {
    const response = await app().http.inject({ method: 'GET', url: '/random', headers: GZIP })
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.headers).toMatchObject({ 'content-length': '4096', vary: 'accept-encoding' })
    expect(response.bytes.byteLength).toBe(4096)
  })

  it('answers HEAD with the headers of the plain reply', async () => {
    const head = await app().http.inject({ method: 'HEAD', url: '/items', headers: GZIP })
    expect(head.bytes.byteLength).toBe(0)
    expect(head.headers['content-encoding']).toBeUndefined()
    expect(head.headers['content-length']).toBe(String(Buffer.byteLength(ITEMS_JSON)))
  })
})

describe('compression: { threshold }', () => {
  const app = withApp({ compression: { threshold: '1mb' } })

  it('leaves smaller replies as they are', async () => {
    const response = await app().http.inject({ method: 'GET', url: '/items', headers: GZIP })
    expect(response.body).toBe(ITEMS_JSON)
    expect(response.headers['vary']).toBeUndefined()
  })
})

describe('without the option', () => {
  const app = withApp({})

  it('never compresses', async () => {
    const response = await app().http.inject({ method: 'GET', url: '/items', headers: GZIP })
    expect(response.body).toBe(ITEMS_JSON)
    expect(response.headers['content-encoding']).toBeUndefined()
    expect(response.headers['vary']).toBeUndefined()
  })
})

describe('with CORS and http:request hooks', () => {
  const events: { status: number | undefined; path: string }[] = []
  const app = withApp({ compression: true, cors: { origin: ['https://app.example.com'] } }, ({ app: { hooks } }) => {
    hooks.wrap('http:request', async (event, next) => {
      if (event.path === '/later') event.responseHeaders['x-wrapped'] = 'yes'
      await next()
    })
    hooks.on('http:request', event => {
      events.push({ status: event.status, path: event.path })
    })
  })

  it.each(['/items', '/later', '/cookie'])('compresses %s once the reply is complete', async url => {
    events.length = 0
    const headers = { ...GZIP, origin: 'https://app.example.com' }
    const response = await app().http.inject({ method: 'GET', url, headers })
    expect(unzipped(response)).toBe(ITEMS_JSON)
    expect(response.headers).toMatchObject({
      'access-control-allow-origin': 'https://app.example.com',
      vary: 'origin, accept-encoding',
    })
    if (url === '/later') expect(response.headers['x-wrapped']).toBe('yes')
    expect(events).toEqual([{ status: 200, path: url }])
  })
})

describe('on Cloudflare Workers', () => {
  // workerd compresses a body after its `content-encoding`, unless `encodeBody` is 'manual'
  const inits: (ResponseInit & { encodeBody?: string })[] = []
  const NativeResponse = globalThis.Response
  const app = withApp({ compression: true, adapter: honoAdapter() })

  beforeAll(() => {
    globalThis.Response = class extends NativeResponse {
      constructor(body?: ConstructorParameters<typeof Response>[0], init: ResponseInit = {}) {
        super(body, init)
        inits.push(init)
      }
    } as typeof Response
  })
  afterAll(() => {
    globalThis.Response = NativeResponse
  })

  it.each([
    ['/items', 'manual'], // compressed by the option
    ['/encoded', 'manual'], // by the handler
    ['/small', undefined],
  ])('sends the bytes of %s as they are', async (url, encodeBody) => {
    inits.length = 0
    const adapter = app().http.adapter as HonoAdapter
    await adapter.fetch(new Request(`http://localhost${url}`, { headers: GZIP }))
    expect(inits.map(init => init.encodeBody)).toEqual([encodeBody])
  })
})

describe('shutdown', () => {
  for (const adapter of ADAPTERS) {
    it(`waits for a reply being compressed (${adapter.name})`, async () => {
      const app = await createApp(compressionMetadata(), { adapter: adapter.create(), compression: true })
      // the wrappers end just before the compression starts
      const handled = new Promise<void>(resolve => {
        app.app.hooks.wrap('http:request', async (_event, next) => {
          await next()
          resolve()
        })
      })
      const pending = fetch(`${String(app.http.address)}/later`, { headers: GZIP })
      await handled
      await app.stop()
      expect(await (await pending).text()).toBe(ITEMS_JSON)
    })
  }
})
