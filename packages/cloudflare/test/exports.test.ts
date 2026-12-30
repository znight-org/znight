import * as entry from '../src/index.ts'
import { expect, it } from 'bun:test'

it('exports the public API, without loading cloudflare:workers', () => {
  expect(Object.keys(entry).sort()).toEqual([
    'CLOUDFLARE_PLUGIN_NAME',
    'CloudflarePlugin',
    'CloudflareTokens',
    'WorkerContext',
    'createWorker',
  ])
})
