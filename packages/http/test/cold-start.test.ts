/**
 * What an application loads on Node.js before its first reply: undici (`fetch`, `Response`,
 * `WebSocket`) takes 15 to 20 ms, a good part of a cold start. An ES import of `node:http` loads it
 * (see `adapters/node-http.ts`), and so does naming the `Response` global (see `isWebResponse`).
 */
import { fileURLToPath } from 'node:url'

import { isWebResponse } from '../src/utils.ts'
import { describe, expect, it } from 'bun:test'

const SCRIPT = fileURLToPath(new URL('./fixtures/cold-start-check.ts', import.meta.url))

describe('cold start on Node.js', () => {
  for (const adapter of ['node', 'fastify', 'express']) {
    it(`answers a first request without loading undici (${adapter})`, async () => {
      const child = Bun.spawn(['node', '--conditions=@znight/source', SCRIPT, adapter], {
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
      expect(JSON.parse(stdout)).toEqual({ status: 'HTTP/1.1 200 OK', body: '[{"id":1}]', undici: false })
    })
  }
})

describe('isWebResponse()', () => {
  it('accepts the Web Response and its subclasses only', () => {
    class Custom extends Response {}
    expect(isWebResponse(new Response('a'))).toBe(true)
    expect(isWebResponse(new Custom('a'))).toBe(true)
    expect(isWebResponse(Response.json({}))).toBe(true)
    // tagged like a Response (a library's own class): not one
    expect(isWebResponse({ [Symbol.toStringTag]: 'Response' })).toBe(false)
    for (const value of [undefined, null, 'Response', 1, {}, [], new Request('http://localhost')]) {
      expect(isWebResponse(value)).toBe(false)
    }
  })
})
