import { createRequire } from 'node:module'

/**
 * `node:http`, loaded on first use with `require()` rather than an `import`: an adapter served by
 * another server never loads it, and on Node.js an ES import reads every export of a built-in module,
 * including the `WebSocket` of `node:http`, a getter that loads undici (about 20 ms of cold start).
 */
export function nodeHttp(): typeof import('node:http') {
  return createRequire(import.meta.url)('node:http') as typeof import('node:http')
}
