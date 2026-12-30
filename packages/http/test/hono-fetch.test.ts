/**
 * `honoAdapter().fetch` called by a platform (Cloudflare Workers): the end of a request is given to
 * `waitUntil()`, whatever the lane of the pipeline; execution context, bindings and client address.
 */
import type { HonoAdapter } from '../src/adapters/hono.ts'
import type { HttpContext, HttpRouteDefinition } from '../src/index.ts'
import type { TestApp } from './helpers.ts'

import { Hono } from 'hono'

import { honoAdapter } from '../src/adapters/hono.ts'
import { HttpResponse } from '../src/index.ts'
import { caught, controller, createApp, metadata, provider, route, sleep, t } from './helpers.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'

const events: string[] = []

/** A request-scoped client, slow to close. */
class Client {
  async close(): Promise<void> {
    await sleep(10)
    events.push('closed')
  }
}

class BrokenClient {
  async close(): Promise<void> {
    await sleep(1)
    throw new Error('close failed')
  }
}

// biome-ignore lint/suspicious/noExplicitAny: the hand-written routes reach the container
type Any = any

let current: TestApp

/** Creates the request-scoped instance of `name`, like `Lazy<T>.get()` in a singleton. */
function use(name: string): void {
  current.app.container.get(t(name))
}

class Api {}

/** Routes using a request-scoped client. */
function scopedRoutes(method: 'GET' | 'ALL'): HttpRouteDefinition[] {
  return [
    route(
      'sync',
      '/sync',
      () => {
        use('Client')
        return { ok: true }
      },
      { method },
    ),
    route(
      'async',
      '/async',
      async () => {
        await sleep(1)
        use('Client')
        return { ok: true }
      },
      { method },
    ),
    route(
      'stream',
      '/stream',
      () => {
        use('Client')
        return HttpResponse.stream(
          (async function* () {
            yield 'a'
            await sleep(5)
            events.push('streamed')
            yield 'b'
          })(),
        )
      },
      { method },
    ),
    route(
      'failing',
      '/failing',
      () => {
        use('Client')
        throw new Error('handler failed')
      },
      { method },
    ),
  ]
}

const META = metadata(
  {
    [t('Api')]: provider(Api),
    [t('Client')]: provider(Client, [], 'request', { dispose: 'close' } as Any),
    [t('BrokenClient')]: provider(BrokenClient, [], 'request', { dispose: 'close' } as Any),
  },
  [
    controller(t('Api'), '/', [
      route('plain', '/plain', () => ({ plain: true })),
      route('broken', '/broken', () => {
        use('BrokenClient')
        return { ok: true }
      }),
      route('ip', '/ip', (_: Api, ctx: HttpContext) => ({ ip: ctx.ip ?? null })),
      ...scopedRoutes('GET'),
    ]),
    // the fast lane never serves a route of every method
    controller(t('Api'), '/general', scopedRoutes('ALL')),
  ],
)

/** An execution context recording what must keep the Worker alive. */
class FakeExecutionContext {
  readonly promises: Promise<unknown>[] = []
  waitUntil(promise: Promise<unknown>): void {
    this.promises.push(promise)
  }
}

const get = (path: string, headers: Record<string, string> = {}): Request =>
  new Request(`http://localhost${path}`, { headers })

describe('honoAdapter().fetch with an execution context', () => {
  let adapter: HonoAdapter

  beforeAll(async () => {
    adapter = honoAdapter()
    current = await createApp(META, { adapter }, { start: false })
  })
  afterAll(() => current.stop())
  beforeEach(() => {
    events.length = 0
  })

  const LANES = [
    { lane: 'fast lane', base: '', wrapped: false },
    { lane: 'fast lane with a hook wrapper', base: '', wrapped: true },
    { lane: 'general pipeline', base: '/general', wrapped: false },
  ]

  for (const { lane, base, wrapped } of LANES) {
    for (const [name, status, body] of [
      ['sync', 200, '{"ok":true}'],
      ['async', 200, '{"ok":true}'],
      ['stream', 200, 'ab'],
      ['failing', 500, undefined],
    ] as const) {
      it(`keeps the runtime alive until the scope is disposed (${name}, ${lane})`, async () => {
        const off = wrapped ? current.app.hooks.wrap('http:request', (_event, next) => next()) : undefined
        try {
          const context = new FakeExecutionContext()
          const response = await adapter.fetch(get(`${base}/${name}`), {}, context)
          expect(response.status).toBe(status)
          const text = await response.text()
          if (body !== undefined) expect(text).toBe(body)
          expect(events).not.toContain('closed') // the response does not wait for it
          expect(context.promises).toHaveLength(1)
          await context.promises[0]
          expect(events).toEqual(name === 'stream' ? ['streamed', 'closed'] : ['closed'])
          expect(current.http.inflight).toBe(0)
        } finally {
          off?.()
        }
      })
    }
  }

  it('releases an abandoned stream', async () => {
    const context = new FakeExecutionContext()
    const response = await adapter.fetch(get('/stream'), {}, context)
    await response.body?.cancel()
    await Promise.all(context.promises)
    expect(events).toEqual(['closed'])
    expect(current.http.inflight).toBe(0)
  })

  it('has nothing to wait for when the request is over with its response', async () => {
    const context = new FakeExecutionContext()
    expect((await adapter.fetch(get('/plain'), {}, context)).status).toBe(200)
    expect(context.promises).toHaveLength(0)
  })

  it('never gives a promise that rejects', async () => {
    const context = new FakeExecutionContext()
    expect((await adapter.fetch(get('/broken'), {}, context)).status).toBe(200)
    expect(await Promise.allSettled(context.promises)).toEqual([{ status: 'fulfilled', value: undefined }])
    const failures = current.logger.entries.filter(
      entry => entry.message === 'Failed to dispose request-scoped providers',
    )
    expect(failures).toHaveLength(1)
  })

  it('serves requests without an execution context, before and after one with it', async () => {
    const fresh = honoAdapter()
    const app = await createApp(META, { adapter: fresh }, { start: false })
    try {
      expect((await fresh.fetch(get('/plain'))).status).toBe(200)
      expect((await fresh.fetch(get('/plain'), {}, new FakeExecutionContext())).status).toBe(200)
      expect((await fresh.fetch(get('/plain'))).status).toBe(200)
      expect((await app.http.inject({ method: 'GET', url: '/plain' })).status).toBe(200)
    } finally {
      await app.stop()
    }
  })

  it('gives the client address to ctx.ip', async () => {
    const ip = async (...args: Parameters<HonoAdapter['fetch']>): Promise<unknown> =>
      ((await (await adapter.fetch(...args)).json()) as { ip: unknown }).ip
    expect(await ip(get('/ip'), {}, undefined, { remoteAddress: '203.0.113.7' })).toBe('203.0.113.7')
    expect(await ip(get('/ip'), {}, undefined, { remoteAddress: undefined })).toBeNull()
    // a header alone is never trusted: any client can send it
    expect(await ip(get('/ip', { 'cf-connecting-ip': '203.0.113.7' }), {}, new FakeExecutionContext())).toBeNull()
  })
})

describe('honoAdapter().fetch with middleware', () => {
  it('gives the bindings and the execution context to Hono, and survives a replaced request', async () => {
    const hono = new Hono()
    const seen: unknown[] = []
    hono.use(async (c, next) => {
      seen.push((c.env as { NAME?: string }).NAME, c.executionCtx)
      c.req.raw = new Request(c.req.raw)
      await next()
    })
    const adapter = honoAdapter({ app: hono })
    current = await createApp(META, { adapter }, { start: false })
    events.length = 0
    try {
      const context = new FakeExecutionContext()
      expect((await adapter.fetch(get('/sync'), { NAME: 'budget' }, context)).status).toBe(200)
      expect(seen[0]).toBe('budget')
      expect(seen[1]).toBe(context)
      expect(context.promises).toHaveLength(1)
      await context.promises[0]
      expect(events).toEqual(['closed'])
    } finally {
      await current.stop()
    }
  })
})

describe('honoAdapter().listen on Cloudflare Workers', () => {
  it('tells to export the Fetch handler', async () => {
    const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Cloudflare-Workers' },
      configurable: true,
      writable: true,
    })
    try {
      const error = await caught(() => honoAdapter().listen(0, '127.0.0.1'))
      expect(String(error)).toContain('honoAdapter cannot listen on Cloudflare Workers')
      expect(String(error)).toContain('export default { fetch: adapter.fetch }')
    } finally {
      if (navigator === undefined) Reflect.deleteProperty(globalThis, 'navigator')
      else Object.defineProperty(globalThis, 'navigator', navigator)
    }
  })
})
