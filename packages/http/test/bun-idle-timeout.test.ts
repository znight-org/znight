/**
 * The `idleTimeout` of `Bun.serve()` applies to clients, not to handlers (Bun and Hono adapters): a slow
 * handler answers, a client that stops sending its body or keeps an unused connection is still cut.
 * Bun checks idle timeouts every 4 s: `idleTimeout: 1` closes a connection within about 5 s.
 */
import type { HttpAdapter, HttpContext } from '../src/index.ts'

import net from 'node:net'
import { Hono } from 'hono'

import { type BunAdapterOptions, bunAdapter } from '../src/adapters/bun.ts'
import { BunListener, type BunServer } from '../src/adapters/bun-io.ts'
import { honoAdapter } from '../src/adapters/hono.ts'
import { controller, createApp, metadata, provider, route, sleep, t } from './helpers.ts'
import { describe, expect, it } from 'bun:test'

/** Longer than `idleTimeout: 1`, whenever Bun checks it. */
const WORK_MS = 6_000

class SlowController {
  quick() {
    return { quick: true }
  }
  async work() {
    await sleep(WORK_MS)
    return { done: true }
  }
  async read(ctx: HttpContext) {
    const body = new TextDecoder().decode(await ctx.rawBody())
    await sleep(WORK_MS)
    return { body }
  }
  async chunks(ctx: HttpContext) {
    let size = 0
    for await (const chunk of ctx.bodyStream()) {
      if (size === 0) await sleep(WORK_MS)
      size += chunk.byteLength
    }
    return { size }
  }
}

const context = { params: [{ index: 0, source: 'context' as const }] }
const meta = metadata({ [t('SlowController')]: provider(SlowController) }, [
  controller(t('SlowController'), '/', [
    route('quick', '/quick', (c: SlowController) => c.quick()),
    route('work', '/work', (c: SlowController) => c.work()),
    route('ignore', '/ignore', (c: SlowController) => c.work(), { method: 'POST' }),
    route('read', '/read', (c: SlowController, ctx) => c.read(ctx), { method: 'POST', ...context }),
    route('chunks', '/chunks', (c: SlowController, ctx) => c.chunks(ctx), { method: 'POST', ...context }),
  ]),
])

interface Exchange {
  /** What the server sent. */
  readonly received: string
  /** Time between the last bytes received (or the connection) and the end of the connection, `undefined` when still open. */
  readonly closedAfterMs: number | undefined
}

/** Sends raw bytes on a new connection, never closed by the client, for at most `wait` ms. */
function exchange(app: { http: { address?: { port: number } | undefined } }, request: string): Promise<Exchange> {
  return new Promise(resolve => {
    const socket = net.connect(app.http.address?.port as number, '127.0.0.1')
    let received = ''
    let last = performance.now()
    socket.on('connect', () => socket.write(request))
    socket.on('data', data => {
      received += data.toString('latin1')
      last = performance.now()
    })
    const timer = setTimeout(() => {
      socket.destroy()
      resolve({ received, closedAfterMs: undefined })
    }, WORK_MS + 8_000)
    socket.on('close', () => {
      clearTimeout(timer)
      resolve({ received, closedAfterMs: performance.now() - last })
    })
    socket.on('error', () => undefined)
  })
}

const post = (path: string, body: string, length = body.length): string =>
  `POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Length: ${length}\r\n\r\n${body}`

const VARIANTS: readonly (readonly [string, (options: BunAdapterOptions) => HttpAdapter])[] = [
  ['bunAdapter()', options => bunAdapter(options)],
  ['honoAdapter(), without middleware', options => honoAdapter(options)],
  [
    'honoAdapter(), with middleware',
    options => honoAdapter({ ...options, app: new Hono().use('*', (_, next) => next()) }),
  ],
]

describe('idle timeout of Bun.serve()', () => {
  it.concurrent.each(VARIANTS)(
    'never cuts a slow handler, still cuts an idle client (%s)',
    async (_, adapter) => {
      const app = await createApp(meta, { adapter: adapter({ serveOptions: { idleTimeout: 1 } }) })
      const [work, ignored, read, chunks, stalled] = await Promise.all([
        exchange(app, 'GET /work HTTP/1.1\r\nHost: x\r\n\r\n'),
        exchange(app, post('/ignore', 'unread')),
        exchange(app, post('/read', 'hello')),
        exchange(app, post('/chunks', 'x'.repeat(100_000))),
        exchange(app, post('/read', 'incomplete', 100)),
      ])
      expect(work.received).toEndWith('{"done":true}')
      expect(ignored.received).toEndWith('{"done":true}')
      expect(read.received).toEndWith('{"body":"hello"}')
      expect(chunks.received).toEndWith('{"size":100000}')
      // the timeout applies again to the connection, kept alive after the answer
      for (const { closedAfterMs } of [work, ignored, read, chunks]) expect(closedAfterMs).toBeLessThan(6_000)
      // a client that does not send the end of the body is cut long before the end of any handler
      expect(stalled.received).not.toContain('HTTP/1.1 201')
      expect(stalled.closedAfterMs).toBeLessThan(6_000)
      await app.stop()
    },
    30_000,
  )

  it.concurrent('covers the Hono middleware and the routes of the application', async () => {
    const native = new Hono()
    native.use('/quick', async (_, next) => {
      await next()
      await sleep(WORK_MS)
    })
    native.get('/own', async c => {
      await sleep(WORK_MS)
      return c.text('own')
    })
    const app = await createApp(meta, { adapter: honoAdapter({ app: native, serveOptions: { idleTimeout: 1 } }) })
    const [quick, own] = await Promise.all([
      exchange(app, 'GET /quick HTTP/1.1\r\nHost: x\r\n\r\n'),
      exchange(app, 'GET /own HTTP/1.1\r\nHost: x\r\n\r\n'),
    ])
    expect(quick.received).toEndWith('{"quick":true}')
    expect(own.received).toEndWith('own')
    for (const { closedAfterMs } of [quick, own]) expect(closedAfterMs).toBeLessThan(6_000)
    await app.stop()
  }, 30_000)
})

describe('RequestIdleTimeout', () => {
  /** The values given to `server.timeout()` for a request. */
  function setup(idleTimeout: number, contentLength?: string) {
    const calls: number[] = []
    const server: BunServer = { port: 0, hostname: '', stop: () => undefined, timeout: (_, n) => void calls.push(n) }
    const listener = new BunListener({ serve: () => server }, { idleTimeout }, undefined, 0, '', () => undefined)
    const request = new Request('http://localhost/')
    return { calls, idle: listener.idleTimeoutOf(request, contentLength, undefined) }
  }

  it('is lifted without a body, and restored once', () => {
    const { calls, idle } = setup(30)
    idle.replied()
    idle.replied()
    expect(calls).toEqual([0, 30])
  })

  it('keeps the longest timeout of Bun while a body is unread', async () => {
    const { calls, idle } = setup(30, '5')
    expect(calls).toEqual([255])
    await idle.receiving(Promise.resolve())
    idle.replied()
    expect(calls).toEqual([255, 30, 0, 30])
  })

  it('stays the one of the connection when a read ends after the answer', async () => {
    const { calls, idle } = setup(30, '5')
    const { promise, resolve } = Promise.withResolvers<void>()
    const read = idle.receiving(promise)
    idle.replied()
    resolve()
    await read
    expect(calls).toEqual([255, 30, 30])
  })

  it('stays lifted while a streamed answer reads the body', async () => {
    const { calls, idle } = setup(30, '5')
    const body = idle.streaming(new Blob(['x']).stream())
    await idle.receiving(Promise.resolve())
    expect(calls).toEqual([255, 0, 0])
    await new Response(body).text()
    expect(calls).toEqual([255, 0, 0, 30])
  })

  it('never sets a timeout when connections have none', async () => {
    const { calls, idle } = setup(0, '5')
    await idle.receiving(Promise.resolve())
    idle.replied()
    expect(calls).toEqual([])
  })
})
