/** What is specific to `bunAdapter()` (the behaviour shared by every adapter: `ADAPTERS` suites). */
import type { HttpContext } from '../src/index.ts'

import { fileURLToPath } from 'node:url'
import { ErrorCode, ZnightError } from '@znight/core'

import { bunAdapter } from '../src/adapters/bun.ts'
import { caught, controller, createApp, metadata, provider, route, t } from './helpers.ts'
import { describe, expect, it } from 'bun:test'

class NativeController {
  native(response: unknown) {
    return { response: String(response) }
  }
  request(ctx: HttpContext) {
    return { request: ctx.request instanceof Request, response: String(ctx.response) }
  }
  web() {
    return new Response('web', { status: 299, headers: { 'x-web': '1' } })
  }
}

const routes = [
  route('request', '/request', (c: NativeController, ctx) => c.request(ctx), {
    params: [{ index: 0, source: 'context' }],
  }),
  route('web', '/web', (c: NativeController) => c.web()),
]

function meta(extra: typeof routes = []) {
  return metadata({ [t('NativeController')]: provider(NativeController) }, [
    controller(t('NativeController'), '/', [...routes, ...extra]),
  ])
}

describe('bunAdapter()', () => {
  it('gives the native Request, and sends a Response returned by a handler', async () => {
    const app = await createApp(meta(), { adapter: bunAdapter() })
    const base = String(app.http.address)
    expect(await (await fetch(`${base}/request`)).json()).toEqual({ request: true, response: 'undefined' })
    const web = await fetch(`${base}/web`)
    expect(web.status).toBe(299)
    expect(web.headers.get('x-web')).toBe('1')
    expect(await web.text()).toBe('web')
    await app.stop()
  })

  it('refuses @Res() routes at boot: Bun has no response object', async () => {
    const native = route('native', '/native', (c: NativeController, ctx) => c.native(ctx.response), {
      rawResponse: true,
      params: [{ index: 0, source: 'response' }],
    })
    const error = await caught(() => createApp(meta([native]), { adapter: bunAdapter() }))
    expect(error).toBeInstanceOf(ZnightError)
    expect((error as ZnightError).code).toBe(ErrorCode.InvalidDecorator)
    expect((error as ZnightError).message).toContain(
      'NativeController.native injects the native response with @Res(), which the bun adapter does not have',
    )
  })

  it('passes serveOptions to Bun.serve(): its native routes come before those of Znight', async () => {
    const adapter = bunAdapter({ serveOptions: { routes: { '/web': new Response('from Bun') } } })
    const app = await createApp(meta(), { adapter })
    const base = String(app.http.address)
    expect(await (await fetch(`${base}/web`)).text()).toBe('from Bun')
    expect((await fetch(`${base}/request`)).status).toBe(200)
    await app.stop()
  })

  it('rejects listen() when the port is in use', async () => {
    const first = await createApp(meta(), { adapter: bunAdapter() })
    const port = first.http.address?.port as number
    const error = await caught(() => createApp(meta(), { adapter: bunAdapter(), port }))
    expect(String((error as { cause?: unknown }).cause ?? error)).toContain(`port ${port} in use`)
    await first.stop()
  })

  it('rejects listen() on Node.js, where inject() works', async () => {
    const adapter = fileURLToPath(new URL('../src/adapters/bun.ts', import.meta.url))
    const script = `
      import { bunAdapter } from ${JSON.stringify(adapter)}
      const adapter = bunAdapter()
      adapter.setFallbackHandler(async request => ({ status: 200, headers: {}, body: null, text: request.url }))
      const { body } = await adapter.inject({ method: 'GET', url: '/x?y=1' })
      const error = await adapter.listen(0, '127.0.0.1').catch(error => error.message)
      console.log(JSON.stringify({ body, error }))
    `
    const child = Bun.spawn(['node', '--conditions=@znight/source', '--input-type=module', '-e', script])
    expect(await new Response(child.stdout).json()).toEqual({
      body: '/x?y=1',
      error: 'bunAdapter() requires the Bun runtime: use nodeAdapter() or another adapter on Node.js',
    })
  })
})
