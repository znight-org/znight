/**
 * Compression check executed by `test/compression-runtime.test.ts` with Node.js
 * (`node --conditions=@znight/source`) and Bun: sends the same requests to the compression sample
 * application on every adapter, over the network and in memory, and prints what was received as JSON,
 * the bytes as they were sent (`node:http` decodes nothing, unlike `fetch`).
 */
import type { InjectRequest } from '../../src/index.ts'

import http from 'node:http'
import { gunzipSync } from 'node:zlib'
import { Application, silentLogger } from '@znight/core'

import { HttpPlugin } from '../../src/index.ts'
import { compressionMetadata, ReportPlugin } from '../compression-app.ts'
import { ADAPTERS } from '../helpers.ts'

const PATHS = ['/items', '/cookie', '/tagged', '/bytes', '/refused', '/small', '/secret', '/file', '/encoded']
const HEADERS = ['content-type', 'content-encoding', 'content-length', 'vary', 'etag', 'set-cookie']

const REQUESTS: readonly (InjectRequest & { readonly headers: Record<string, string> })[] = [
  ...PATHS.map(url => ({ method: 'GET', url, headers: { 'accept-encoding': 'gzip' } })),
  { method: 'GET', url: '/items', headers: { 'accept-encoding': 'br' } },
  { method: 'HEAD', url: '/items', headers: { 'accept-encoding': 'gzip' } },
  { method: 'POST', url: '/report', headers: { 'accept-encoding': 'gzip' } },
]

interface Received {
  readonly status: number | undefined
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly bytes: Uint8Array
}

function receive(base: string, { method, url, headers }: (typeof REQUESTS)[number]): Promise<Received> {
  return new Promise((resolve, reject) => {
    const request = http.request(`${base}${url}`, { method, headers, agent: false }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () =>
        resolve({ status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) }),
      )
    })
    request.on('error', reject)
    request.end()
  })
}

function observe(request: InjectRequest, { status, headers, bytes }: Received): object {
  const gzip = headers['content-encoding'] === 'gzip' && bytes.byteLength > 0
  return {
    request: `${request.method} ${request.url} ${request.headers?.['accept-encoding']}`,
    status,
    headers: Object.fromEntries(HEADERS.map(name => [name, headers[name] ?? null])),
    // Node.js and Bun do not compress to the same bytes
    exactLength: headers['content-length'] === String(bytes.byteLength),
    body: Buffer.from(gzip ? gunzipSync(bytes) : bytes).toString(),
  }
}

const results: Record<string, { network: object[]; inject: object[] }> = {}
for (const { name, create } of ADAPTERS) {
  const plugin = HttpPlugin.configure({ adapter: create(), compression: true, port: 0, host: '127.0.0.1' })
  const app = await Application.create({
    metadata: compressionMetadata(),
    plugins: [plugin, new ReportPlugin()],
    logger: silentLogger,
    shutdown: { signals: false },
  })
  await app.start()
  const network: object[] = []
  const inject: object[] = []
  for (const request of REQUESTS) {
    network.push(observe(request, await receive(String(plugin.address), request)))
    inject.push(observe(request, await plugin.inject(request)))
  }
  await app.stop()
  results[name] = { network, inject }
}

process.stdout.write(JSON.stringify(results))
