/**
 * Runs `fixtures/compression-check.ts` in a Node.js 24 process and a Bun process: the `compression`
 * option gives the same replies on every adapter, over the network and in memory, on both runtimes.
 */
import { fileURLToPath } from 'node:url'

import { ITEMS_JSON } from './compression-app.ts'
import { adapterNames } from './helpers.ts'
import { describe, expect, it } from 'bun:test'

const SCRIPT = fileURLToPath(new URL('./fixtures/compression-check.ts', import.meta.url))

interface Observed {
  readonly request: string
  readonly status: number
  readonly headers: Record<string, string | string[] | null>
  readonly exactLength: boolean
  readonly body: string
}

async function run(command: string): Promise<Record<string, { network: Observed[]; inject: Observed[] }>> {
  const child = Bun.spawn([command, '--conditions=@znight/source', SCRIPT], { stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`${command} exited with ${code}: ${stderr}`)
  return JSON.parse(stdout) as Record<string, { network: Observed[]; inject: Observed[] }>
}

for (const runtime of ['node', 'bun']) {
  describe(`${runtime} runtime`, () => {
    it('answers the same on every adapter, over the network and in memory', async () => {
      const results = await run(runtime === 'node' ? 'node' : process.execPath)
      expect(Object.keys(results)).toEqual(adapterNames(runtime))
      const reference = results['node']?.network ?? []
      expect(reference.map(reply => [reply.request, reply.status, reply.headers['content-encoding']])).toEqual([
        ['GET /items gzip', 200, 'gzip'],
        ['GET /cookie gzip', 200, 'gzip'],
        ['GET /tagged gzip', 200, 'gzip'],
        ['GET /bytes gzip', 200, 'gzip'],
        ['GET /refused gzip', 422, 'gzip'],
        ['GET /small gzip', 200, null],
        ['GET /secret gzip', 200, null],
        ['GET /file gzip', 200, null],
        ['GET /encoded gzip', 200, 'br'],
        ['GET /items br', 200, null],
        ['HEAD /items gzip', 200, null],
        ['POST /report gzip', 200, 'gzip'],
      ])
      expect(reference[0]?.body).toBe(ITEMS_JSON)
      for (const [adapter, observed] of Object.entries(results)) {
        expect({ adapter, network: observed.network }).toEqual({ adapter, network: reference })
        expect({ adapter, inject: observed.inject }).toEqual({ adapter, inject: reference })
      }
    }, 30_000)
  })
}
