/**
 * Runs `fixtures/middleware-check.ts` in a Node.js 24 process and a Bun process: a Znight route is
 * never served without the path-scoped middleware of the native application, whatever the request
 * target (dot segments, `#`, backslashes, percent-encoding).
 */
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'bun:test'

const SCRIPT = fileURLToPath(new URL('./fixtures/middleware-check.ts', import.meta.url))

type Answers = Record<string, string>
type Results = Record<'node' | 'fastify' | 'express' | 'hono', Answers>

async function run(command: string): Promise<Results> {
  const child = Bun.spawn([command, '--conditions=@znight/source', SCRIPT], { stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`${command} exited with ${code}: ${stderr}`)
  return JSON.parse(stdout) as Results
}

/** Fastify and Express route the raw path, like Znight: their middleware sees every target but the malformed ones. */
const RAW: Answers = {
  '/tenants/a/secret/1': '401',
  '/tenants/../secret/1': '401',
  '/tenants/%2e%2e/secret/1': '401',
  '/tenants/./secret/1': '401',
  '/tenants/a/secret/%2E%2e': '401',
  '/tenants/a/files/../../x': '401',
  '/tenants/a#/secret/1': '400',
  '/tenants/a\\#/files/x': '400',
  '/tenants/a/files/x%0Ay': '401',
  '/tenants/a%2F..%2F/secret/1': '401',
}

/** Znight's 404, or the 400 that `@hono/node-server` 2.2 answers itself to an encoded dot segment. */
const REFUSED = expect.stringMatching(/^40[04]$/)

/** Hono chooses its middleware from the WHATWG-normalised path: Znight routes the same one. */
const NORMALISED: Answers = {
  ...RAW,
  '/tenants/../secret/1': '404',
  '/tenants/%2e%2e/secret/1': REFUSED,
  '/tenants/./secret/1': '404',
  '/tenants/a/secret/%2E%2e': REFUSED,
  '/tenants/a/files/../../x': '404',
}

/** Without middleware, every well-formed target reaches its route. */
const UNGUARDED: Answers = Object.fromEntries(
  Object.entries(RAW).map(([target, answer]) => [target, answer === '401' ? 'SERVED' : answer]),
)

for (const runtime of ['node', 'bun']) {
  describe(`${runtime} runtime`, () => {
    it('serves no route without the middleware covering its path', async () => {
      const results = await run(runtime)
      expect(results.node).toEqual(UNGUARDED)
      expect(results.fastify).toEqual(RAW)
      expect(results.express).toEqual(RAW)
      expect(results.hono).toEqual(NORMALISED)
    }, 30_000)
  })
}
