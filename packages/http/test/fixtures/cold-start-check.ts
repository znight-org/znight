/**
 * Boots an application on the adapter named by the first argument, answers one request over a socket
 * (`fetch` would load undici), and prints whether Node.js loaded undici meanwhile. It imports nothing
 * but the adapter: `helpers.ts` loads them all.
 */
import type { ZnightMetadata } from '@znight/core'
import type { HttpAdapter, HttpRouteDefinition } from '../../src/index.ts'

import net from 'node:net'
import { Application } from '@znight/core'

import { HttpPlugin, nodeAdapter } from '../../src/index.ts'

async function adapterOf(name: string | undefined): Promise<HttpAdapter> {
  if (name === 'express') return (await import('../../src/adapters/express.ts')).expressAdapter()
  if (name === 'fastify') return (await import('../../src/adapters/fastify.ts')).fastifyAdapter()
  return nodeAdapter()
}

class Items {}

const TOKEN = 'src/app.ts#Items'
const list: HttpRouteDefinition = {
  method: 'GET',
  path: '/items',
  fullPath: '/items',
  handler: 'list',
  meta: {},
  guards: [],
  interceptors: [],
  params: [],
  invoke: () => [{ id: 1 }],
}
const metadata: ZnightMetadata = {
  version: 1,
  compiler: '0.1.0',
  providers: { [TOKEN]: { scope: 'singleton', class: Items, deps: [], factory: () => new Items() } },
  resolutionOrder: [TOKEN],
  externals: [
    { token: '@znight/http#HttpContext', scope: 'request', providedBy: 'HttpPlugin' },
    { token: '@znight/http#RequestId', scope: 'request', providedBy: 'HttpPlugin' },
  ],
  extensions: {
    http: { controllers: [{ token: TOKEN, basePath: '/', guards: [], interceptors: [], meta: {}, routes: [list] }] },
  },
}

const http = HttpPlugin.configure({ adapter: await adapterOf(process.argv[2]), port: 0, host: '127.0.0.1' })
const silent = (): void => undefined
const app = await Application.create({
  metadata,
  plugins: [http],
  shutdown: { signals: false },
  logger: { debug: silent, info: silent, warn: silent, error: silent },
})
await app.start()

const response = await new Promise<string>((resolve, reject) => {
  let text = ''
  const socket = net.connect(http.address?.port as number, '127.0.0.1', () => {
    socket.write('GET /items HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n\r\n')
  })
  socket.setEncoding('utf8')
  socket.on('data', chunk => {
    text += chunk
  })
  socket.on('end', () => resolve(text))
  socket.on('error', reject)
})
// internal to Node.js: the modules and bindings loaded so far
const loaded = (process as unknown as { readonly moduleLoadList: readonly string[] }).moduleLoadList
const undici = loaded.some(entry => entry.includes('undici'))
console.log(JSON.stringify({ status: response.split('\r\n')[0], body: response.split('\r\n\r\n')[1], undici }))
await app.stop()
