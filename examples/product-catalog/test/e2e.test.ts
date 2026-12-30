/**
 * End-to-end test (opt-in, `ZNIGHT_E2E=1`, `bun run test:e2e`): builds the application for production,
 * starts the bundle with Node.js and with Bun as separate processes configured through environment
 * variables, talks to it over real HTTP, reads its metrics, then stops it with SIGTERM.
 *
 * `ZNIGHT_E2E_REDIS_URL` runs it on a Redis server: the Bun process then finds the entries that the
 * Node.js process has written. Without it, each process has its own cache in memory.
 *
 * In this repository the build imports the @znight/* packages from their `dist` (like packages
 * installed from npm): run `bun run build` at the repository root first.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, test as it } from 'bun:test'

const ENABLED = process.env.ZNIGHT_E2E === '1'
const REDIS_URL = process.env.ZNIGHT_E2E_REDIS_URL
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const TIMEOUT = 60_000

interface LogEntry {
  readonly level: number
  readonly msg: string
  readonly url?: string
  readonly metricsUrl?: string
  readonly cache?: string
}

/** The application in a child process, and its JSON logs. */
class AppProcess {
  readonly #child: Bun.Subprocess<'ignore', 'pipe', 'inherit'>
  readonly #reading: Promise<void>
  #output = ''

  constructor(runtime: 'node' | 'bun', env: Record<string, string>) {
    this.#child = Bun.spawn([runtime, 'dist/main.js'], {
      cwd: ROOT,
      env: { ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0', METRICS_PORT: '0', ...env },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'inherit',
    })
    this.#reading = this.#read()
  }

  async #read(): Promise<void> {
    const decoder = new TextDecoder()
    for await (const chunk of this.#child.stdout) this.#output += decoder.decode(chunk, { stream: true })
  }

  logs(): LogEntry[] {
    const lines = this.#output.split('\n').slice(0, -1)
    return lines.filter(line => line.startsWith('{')).map(line => JSON.parse(line) as LogEntry)
  }

  async waitForLog(message: string): Promise<LogEntry> {
    const deadline = Date.now() + TIMEOUT
    while (Date.now() < deadline) {
      const entry = this.logs().find(log => log.msg === message)
      if (entry !== undefined) return entry
      if (this.#child.exitCode !== null) break
      await Bun.sleep(25)
    }
    throw new Error(`The application did not log "${message}":\n${this.#output}`)
  }

  /** Sends SIGTERM and gives the exit code. */
  async stop(): Promise<number> {
    this.#child.kill('SIGTERM')
    const code = await this.#child.exited
    await this.#reading
    return code
  }

  kill(): void {
    if (this.#child.exitCode === null) this.#child.kill('SIGKILL')
  }
}

/** The calls of one cache, from `/metrics`: `{ 'load hit': 2 }`. */
async function callsOf(metricsUrl: string, cache: string): Promise<Record<string, number>> {
  const text = await (await fetch(metricsUrl)).text()
  const calls: Record<string, number> = {}
  for (const line of text.split('\n')) {
    if (!line.startsWith('cache_calls_total{') || !line.includes(`cache="${cache}"`)) continue
    const label = (name: string): string => new RegExp(`${name}="([^"]*)"`).exec(line)?.[1] ?? ''
    calls[`${label('operation')} ${label('outcome')}`] = Number(line.slice(line.lastIndexOf(' ')))
  }
  return calls
}

describe.skipIf(!ENABLED)('end to end (production build)', () => {
  const running: AppProcess[] = []
  // both processes share it, and no other run does
  const prefix = `e2e-${Date.now()}:`

  beforeAll(async () => {
    const cli = join(ROOT, 'node_modules/@znight/cli/dist/cli.mjs')
    if (!existsSync(cli)) {
      throw new Error('The @znight/* packages are not built: run `bun run build` at the repository root')
    }
    const build = Bun.spawn(['node', cli, 'build'], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' })
    const [code, ...output] = await Promise.all([
      build.exited,
      new Response(build.stdout).text(),
      new Response(build.stderr).text(),
    ])
    if (code !== 0) throw new Error(`znight build failed:\n${output.join('\n')}`)
  }, TIMEOUT)

  afterAll(() => {
    for (const app of running) app.kill()
  })

  for (const runtime of ['node', 'bun'] as const) {
    it(
      `serves the catalog on ${runtime}`,
      async () => {
        const app = new AppProcess(runtime, {
          CACHE_PREFIX: prefix,
          ...(REDIS_URL === undefined ? {} : { REDIS_URL }),
        })
        running.push(app)
        const ready = await app.waitForLog('Product catalog ready')
        expect(ready.cache).toBe(REDIS_URL === undefined ? 'memory of the process' : 'Redis')

        const url = `${ready.url}/products/aeropress`
        const answers: unknown[] = []
        for (let request = 0; request < 3; request++) answers.push(await (await fetch(url)).json())
        expect(answers[0]).toMatchObject({ id: 'aeropress', name: 'AeroPress' })
        expect(answers).toEqual(Array(3).fill(answers[0]))
        // with Redis, the second process starts with the entries of the first one
        const warm = REDIS_URL !== undefined && runtime === 'bun'
        expect(await callsOf(String(ready.metricsUrl), 'products.by-id')).toEqual(
          warm ? { 'load hit': 3 } : { 'load miss': 1, 'load hit': 2 },
        )

        if (runtime === 'bun') {
          const body = JSON.stringify({ name: 'AeroPress Go', category: 'coffee', priceCents: 4490, stock: 60 })
          const headers = { 'content-type': 'application/json' }
          expect((await fetch(url, { method: 'PUT', headers, body })).status).toBe(200)
          expect(await (await fetch(url)).json()).toMatchObject({ name: 'AeroPress Go' })
        }

        expect(await app.stop()).toBe(0)
        expect(app.logs().filter(log => log.level >= 40)).toEqual([])
      },
      TIMEOUT,
    )
  }
})
