/** `CloudflarePlugin`: `WorkerContext` on Workers (a mocked `cloudflare:workers`) and in tests. */
import type { WorkerEnvInput } from '../src/index.ts'

import { ZnightError } from '@znight/core'

import { CloudflarePlugin, CloudflareTokens, WorkerContext } from '../src/index.ts'
import { captureLogger, caught, createApp } from './helpers.ts'
import { describe, expect, it, mock } from 'bun:test'

const env = { HYPERDRIVE: { connectionString: 'postgres://localhost/test' }, API_URL: 'http://localhost' }

describe('CloudflarePlugin away from Workers', () => {
  it('needs the bindings', async () => {
    const error = await caught(() => createApp({ plugins: [CloudflarePlugin.configure()] }))
    expect(error).toBeInstanceOf(ZnightError)
    expect((error as ZnightError).code).toBe('ZNIGHT080')
    expect((error as ZnightError).message).toContain('"cloudflare:workers", which only exists on Cloudflare Workers')
    expect((error as ZnightError).message).toContain('CloudflarePlugin.configure({ env: { ... } })')
    expect((error as ZnightError).cause).toBeDefined()
  })

  it('supplies the bindings of a test, complete or not', async () => {
    const app = await createApp({ plugins: [CloudflarePlugin.configure({ env })] })
    const worker = app.get(WorkerContext)
    expect(worker).toBeInstanceOf(WorkerContext)
    expect(worker).toBe(app.get(CloudflareTokens.WorkerContext))
    expect(worker.env.HYPERDRIVE.connectionString).toBe('postgres://localhost/test')
    await app.stop()
  })

  it('types the bindings', () => {
    const partial: WorkerEnvInput = { API_URL: 'http://localhost' }
    // @ts-expect-error: an unknown binding
    const unknown: WorkerEnvInput = { API_URI: 'http://localhost' }
    // @ts-expect-error: a member of the wrong type
    const wrong: WorkerEnvInput = { HYPERDRIVE: { connectionString: 5432 } }
    expect([partial, unknown, wrong]).toHaveLength(3)
  })

  it.each([null, 'production', () => ({})])('refuses env: %p', async value => {
    const error = await caught(() => CloudflarePlugin.configure({ env: value as never }))
    expect((error as ZnightError).code).toBe('ZNIGHT080')
    expect((error as ZnightError).message).toContain("'env' must be an object")
  })

  it.each([true, false])('awaits the work of waitUntil() when the application stops (started: %p)', async started => {
    const logger = captureLogger()
    const app = await createApp({ plugins: [CloudflarePlugin.configure({ env })], logger })
    if (started) await app.start()
    const worker = app.get(WorkerContext)
    const done: string[] = []
    worker.waitUntil(
      Bun.sleep(5).then(() => {
        done.push('first')
        worker.waitUntil(Bun.sleep(5).then(() => done.push('second')))
      }),
    )
    worker.waitUntil(Promise.reject(new Error('mail refused')))
    await app.stop()
    expect(done).toEqual(['first', 'second'])
    const errors = logger.entries.filter(entry => entry.level === 'error')
    expect(errors.map(entry => [entry.message, String(entry.context?.err)])).toEqual([
      ['Cloudflare: a promise given to waitUntil() rejected', 'Error: mail refused'],
    ])
  })
})

describe('CloudflarePlugin on Workers', () => {
  it('reads the bindings and waitUntil() from cloudflare:workers', async () => {
    const waitUntil = mock((_promise: Promise<unknown>) => {})
    await mock.module('cloudflare:workers', () => ({ env, waitUntil }))
    const app = await createApp({ plugins: [CloudflarePlugin.configure()] })
    const worker = app.get(WorkerContext)
    expect(worker.env.API_URL).toBe('http://localhost')
    const work = Promise.resolve()
    worker.waitUntil(work)
    expect(waitUntil.mock.calls).toEqual([[work]])
    await app.stop()
  })
})
