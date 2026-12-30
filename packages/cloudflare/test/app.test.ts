/**
 * End to end, on Bun: an application is compiled with `compile()` (`WorkerContext` comes from the
 * manifest of the package, without `externals` option), then called the way Cloudflare does.
 */
import type { CreateApplicationOptions, ZnightError, ZnightMetadata } from '@znight/core'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compile } from '@znight/compiler'
import { Application, silentLogger } from '@znight/core'
import { HttpPlugin } from '@znight/http'
import { honoAdapter } from '@znight/http/hono'
import { SchedulePlugin } from '@znight/schedule'
import { TestApp } from '@znight/testing'

import { CloudflarePlugin, createWorker } from '../src/index.ts'
import { caught, executionContext, trigger } from './helpers.ts'
import { afterAll, describe, expect, it } from 'bun:test'

const PACKAGES = path.resolve(import.meta.dir, '../..')
const roots: string[] = []

afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
})

const FILES: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({ name: 'worker-app', private: true, type: 'module' }),
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      module: 'preserve',
      moduleResolution: 'bundler',
      customConditions: ['@znight/source'],
      experimentalDecorators: true,
      strict: true,
      allowImportingTsExtensions: true,
      noEmit: true,
    },
  }),
  'src/log.ts': 'export const log: string[] = []\n',
  // one client per request, closed after the response
  'src/database.ts': `import type { WorkerContext } from '@znight/cloudflare'

import { Factory, Provides } from '@znight/core'
import { log } from './log.ts'

let opened = 0

export class Database {
  readonly id = ++opened

  constructor(readonly url: string) {
    log.push(\`open \${this.id}\`)
  }

  async close(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 5))
    log.push(\`close \${this.id}\`)
  }
}

@Factory()
export class DatabaseFactory {
  constructor(private readonly worker: WorkerContext) {}

  @Provides({ scope: 'request', dispose: 'close' })
  database(): Database {
    return new Database(this.worker.env.HYPERDRIVE.connectionString)
  }
}
`,
  'src/accounts.ts': `import type { Database } from './database.ts'

import { Injectable, type Lazy } from '@znight/core'
import { Controller, Ctx, Get, type HttpContext } from '@znight/http'

@Injectable()
export class AccountRepository {
  constructor(private readonly db: Lazy<Database>) {}

  read(): { url: string; client: number } {
    const db = this.db.get()
    return { url: db.url, client: db.id }
  }
}

@Controller('/accounts')
export class AccountController {
  constructor(private readonly accounts: AccountRepository) {}

  @Get('/')
  read(@Ctx() ctx: HttpContext): object {
    return { ...this.accounts.read(), ip: ctx.ip }
  }
}
`,
  'src/closing.ts': `import { Cron, type JobContext } from '@znight/schedule'
import { AccountRepository } from './accounts.ts'
import { log } from './log.ts'

export class ClosingJob {
  constructor(private readonly accounts: AccountRepository) {}

  @Cron('0 18 * * MON-FRI', { name: 'closing', timeZone: 'Europe/Paris' })
  run(ctx: JobContext): void {
    log.push(\`closing \${ctx.scheduledAt.toISOString()} with \${this.accounts.read().client}\`)
  }
}
`,
}

interface Compiled {
  readonly metadata: ZnightMetadata
  readonly log: string[]
  create(options: CreateApplicationOptions): Promise<Application>
}

/** Compiles the application, with `files` on top, and loads the generated module. */
async function compileApp(files: Readonly<Record<string, string>> = {}): Promise<Compiled> {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'znight-cloudflare-')))
  roots.push(root)
  fs.mkdirSync(path.join(root, 'node_modules/@znight'), { recursive: true })
  for (const name of ['cloudflare', 'core', 'http', 'schedule']) {
    fs.symlinkSync(path.join(PACKAGES, name), path.join(root, 'node_modules/@znight', name), 'dir')
  }
  fs.mkdirSync(path.join(root, 'src'))
  for (const [file, content] of Object.entries({ ...FILES, ...files })) fs.writeFileSync(path.join(root, file), content)
  const result = await compile({ root, app: false, conditions: ['@znight/source'] })
  expect(result.diagnostics.map(diagnostic => `${diagnostic.code} ${diagnostic.message}`)).toEqual([])
  fs.mkdirSync(path.dirname(result.outFile), { recursive: true })
  fs.writeFileSync(result.outFile, result.code)
  const { metadata } = (await import(result.outFile)) as { metadata: ZnightMetadata }
  const { log } = (await import(path.join(root, 'src/log.ts'))) as { log: string[] }
  return {
    metadata,
    log,
    create: options => Application.create({ metadata, logger: silentLogger, shutdown: { signals: false }, ...options }),
  }
}

const cloudflare = () => CloudflarePlugin.configure({ env: { HYPERDRIVE: { connectionString: 'postgres://test' } } })
const http = () => HttpPlugin.configure({ adapter: honoAdapter() })

describe('a compiled application', () => {
  it('answers requests and triggers, each with its own client, closed after the response', async () => {
    const { create, log } = await compileApp()
    const app = await create({ plugins: [cloudflare(), SchedulePlugin.configure(), http()] })
    const worker = createWorker(app)
    expect(log).toEqual([]) // nothing is opened while the Worker loads

    for (const client of [1, 2]) {
      const context = executionContext()
      const request = new Request('http://worker/accounts', { headers: { 'cf-connecting-ip': '203.0.113.7' } })
      const response = await worker.fetch?.(request, {}, context)
      expect(await response?.json()).toEqual({ url: 'postgres://test', client, ip: '203.0.113.7' })
      expect(await context.settled()).toBe(1)
      expect(log.splice(0)).toEqual([`open ${client}`, `close ${client}`])
    }

    // 18:00 in Paris is 17:00 UTC in winter, 16:00 UTC in summer
    for (const iso of [
      '2027-01-04T16:00:00Z',
      '2027-01-04T17:00:00Z',
      '2027-07-05T16:00:00Z',
      '2027-07-05T17:00:00Z',
    ]) {
      await worker.scheduled?.(trigger(iso, '0 16,17 * * MON-FRI'))
    }
    expect(log).toEqual([
      'open 3',
      'closing 2027-01-04T17:00:00.000Z with 3',
      'close 3',
      'open 4',
      'closing 2027-07-05T16:00:00.000Z with 4',
      'close 4',
    ])
    await app.stop()
  })

  it('refuses the jobs that would never run, unless they are disabled', async () => {
    const { create } = await compileApp({
      'src/refresh.ts': `import { Interval, Timeout } from '@znight/schedule'

export class RefreshJobs {
  @Interval('1m', { name: 'refresh' })
  refresh(): void {}

  @Timeout('5s', { name: 'warm-up' })
  warmUp(): void {}
}
`,
    })
    const app = await create({ plugins: [cloudflare(), SchedulePlugin.configure()] })
    const error = (await caught(() => createWorker(app))) as ZnightError
    expect(error.code).toBe('ZNIGHT080')
    expect(error.message).toMatchInlineSnapshot(`
      "ZNIGHT080: createWorker(): 'refresh' (every 1m), 'warm-up' (once after 5s) would never run: Cloudflare Workers has no timer between two requests
        hint: Make it a @Cron() job, run by a Cron Trigger of wrangler.jsonc (every minute at most)
        hint: Or disable it there: SchedulePlugin.configure({ jobs: { 'refresh': { enabled: false } } })"
    `)

    const disabled = { refresh: { enabled: false }, 'warm-up': { enabled: false } }
    const other = await create({ plugins: [cloudflare(), SchedulePlugin.configure({ jobs: disabled })] })
    expect(Object.keys(createWorker(other))).toEqual(['scheduled'])
  })

  it('runs in a TestApp, with the bindings of the test', async () => {
    const { metadata, log } = await compileApp()
    {
      await using app = await TestApp.create({
        metadata,
        plugins: [cloudflare(), SchedulePlugin.configure({ enabled: false }), HttpPlugin.configure({ port: 0 })],
        logger: silentLogger,
      })
      const response = await app.inject({ method: 'GET', url: '/accounts' })
      expect(response.json()).toMatchObject({ url: 'postgres://test' })
    }
    expect(log).toEqual(['open 1', 'close 1'])
  })
})
