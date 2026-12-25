/**
 * Path-scoped middleware of Fastify, Express and Hono in front of Znight routes, over a real socket
 * (`fetch()` would normalise the targets): whatever the request target, a route is never served
 * without the middleware covering its path. Run on Node.js and Bun by `middleware-runtime.test.ts`.
 */
import type { HttpAdapter, HttpContext } from '../../src/index.ts'

import net from 'node:net'
import express from 'express'
import Fastify from 'fastify'
import { Hono } from 'hono'

import { expressAdapter } from '../../src/adapters/express.ts'
import { fastifyAdapter } from '../../src/adapters/fastify.ts'
import { honoAdapter } from '../../src/adapters/hono.ts'
import { nodeAdapter } from '../../src/adapters/node.ts'
import { controller, createApp, metadata, provider, route, t } from '../helpers.ts'

class TenantController {
  secret(ctx: HttpContext) {
    return { served: ctx.params }
  }
}

const meta = metadata({ [t('TenantController')]: provider(TenantController) }, [
  controller(t('TenantController'), '/tenants', [
    route('secret', '/:tenant/secret/:id', (c: TenantController, ctx) => c.secret(ctx)),
    route('secret', '/:tenant/files/*', (c: TenantController, ctx) => c.secret(ctx)),
  ]),
])

/** The middleware refuses every request it sees: no request may reach a route (but on `node`, which has none). */
const DENIED = 'denied by the middleware'

function guardedAdapters(): Record<string, HttpAdapter> {
  const fastify = Fastify()
  fastify.addHook('onRequest', async (request, reply) => {
    if (!request.is404) await reply.code(401).send(DENIED)
  })
  const app = express()
  const hono = new Hono()
  for (const scope of ['secret', 'files']) {
    app.use(`/tenants/:tenant/${scope}`, (_request, response) => {
      response.status(401).send(DENIED)
    })
    hono.use(`/tenants/:tenant/${scope}/*`, async c => c.text(DENIED, 401))
  }
  return {
    node: nodeAdapter(),
    fastify: fastifyAdapter({ instance: fastify }),
    express: expressAdapter({ app }),
    hono: honoAdapter({ app: hono }),
  }
}

const TARGETS = [
  '/tenants/a/secret/1',
  '/tenants/../secret/1',
  '/tenants/%2e%2e/secret/1',
  '/tenants/./secret/1',
  '/tenants/a/secret/%2E%2e',
  '/tenants/a/files/../../x',
  '/tenants/a#/secret/1',
  '/tenants/a\\#/files/x',
  '/tenants/a/files/x%0Ay',
  '/tenants/a%2F..%2F/secret/1',
]

function get(port: number, target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let received = ''
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)
    })
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      received += chunk
    })
    socket.on('close', () => resolve(received))
    socket.on('error', reject)
  })
}

const results: Record<string, Record<string, string>> = {}
for (const [name, adapter] of Object.entries(guardedAdapters())) {
  const app = await createApp(meta, { adapter })
  const port = app.http.address?.port ?? 0
  const answers: Record<string, string> = {}
  for (const target of TARGETS) {
    const response = await get(port, target)
    answers[target] = response.includes('"served"') ? 'SERVED' : response.slice(9, 12)
  }
  results[name] = answers
  await app.stop()
}
process.stdout.write(JSON.stringify(results))
process.exit(0)
