/** The sample application of the compression tests: one route per kind of reply. */
import type { Plugin, ZnightMetadata } from '@znight/core'
import type { PluginHttpRoutes } from '../src/index.ts'

import { HttpException, HttpResponse } from '../src/index.ts'
import { controller, metadata, provider, route, t } from './helpers.ts'

export const ITEMS: readonly { readonly id: number; readonly name: string }[] = Array.from(
  { length: 200 },
  (_, id) => ({ id, name: `Souhait n° ${id}` }),
)
/** The JSON of {@link ITEMS}: about 6 kB, less than 1 kB once compressed. */
export const ITEMS_JSON: string = JSON.stringify(ITEMS)
const BYTES = new TextEncoder().encode(ITEMS_JSON)
/** Bytes that gzip only makes longer. */
const RANDOM = crypto.getRandomValues(new Uint8Array(4096))

class ReplyController {}

const ENCODED = { 'content-type': 'application/json', 'content-encoding': 'br' }

export function compressionMetadata(): ZnightMetadata {
  return metadata({ [t('ReplyController')]: provider(ReplyController) }, [
    controller(t('ReplyController'), '/', [
      // compressed
      route('items', '/items', () => ITEMS),
      route('later', '/later', () => Promise.resolve(ITEMS)),
      route('create', '/items', () => ITEMS, { method: 'POST' }),
      route('text', '/text', () => ITEMS_JSON),
      route('cookie', '/cookie', () => HttpResponse.ok(ITEMS).withCookie('seen', '1')),
      route('tagged', '/tagged', () => HttpResponse.ok(ITEMS, { etag: '"v1"', vary: 'accept-language' })),
      route('weak', '/weak', () => HttpResponse.ok(ITEMS, { etag: 'W/"v1"' })),
      route('bytes', '/bytes', () => HttpResponse.ok(BYTES, { 'content-type': 'application/problem+json' })),
      route('refused', '/refused', () => {
        throw new HttpException(422, 'Invalid items', ITEMS)
      }),
      // never compressed
      route('small', '/small', () => ({ up: true })),
      route('none', '/none', () => undefined),
      route('binary', '/binary', () => BYTES),
      route('random', '/random', () => HttpResponse.ok(RANDOM, { 'content-type': 'text/plain' })),
      route('encoded', '/encoded', () => HttpResponse.ok(BYTES, ENCODED)),
      route('partial', '/partial', () =>
        HttpResponse.ok(ITEMS_JSON, { 'content-range': `bytes 0-${BYTES.length - 1}/99999` }).withStatus(206),
      ),
      route('secret', '/secret', () => ITEMS, { headers: { 'cache-control': 'private, no-transform' } }),
      route('file', '/file', () => HttpResponse.file(new Blob([BYTES], { type: 'application/json' }))),
      route('stream', '/stream', () =>
        HttpResponse.stream(new Blob([BYTES]).stream(), { contentType: 'application/json' }),
      ),
      route('events', '/events', () => [{ data: ITEMS_JSON }], { sse: {} }),
    ]),
  ])
}

/** A route of another plugin (what a GraphQL endpoint is): no interceptor wraps it. */
export class ReportPlugin implements Plugin, PluginHttpRoutes {
  readonly name = 'report'

  httpRoutes(): ReturnType<PluginHttpRoutes['httpRoutes']> {
    return [{ method: 'POST', path: '/report', name: 'report', handler: () => HttpResponse.ok(ITEMS) }]
  }
}
