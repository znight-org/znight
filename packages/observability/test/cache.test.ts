/**
 * `cache:call` (RFC 0017 §4.9): metrics, driven through the hook the way `@znight/cache` produces it
 * (no dependency on the package).
 */
import type { CacheCallEvent } from '@znight/core'

import { Application } from '@znight/core'

import { ObservabilityPlugin } from '../src/index.ts'
import { meta } from './helpers.ts'
import { describe, expect, it } from 'bun:test'

function call(app: Application, event: Partial<CacheCallEvent>): void {
  app.hooks.emit('cache:call', { cache: 'users.by-id', operation: 'load', outcome: 'hit', durationMs: 1, ...event })
}

async function start(plugin: ReturnType<typeof ObservabilityPlugin.configure>): Promise<Application> {
  return await Application.create({ metadata: meta({}), plugins: [plugin], shutdown: { signals: false } })
}

describe('cache metrics', () => {
  it('counts the operations and measures the loads', async () => {
    const plugin = ObservabilityPlugin.configure({ metrics: { server: false } })
    const app = await start(plugin)
    call(app, {})
    call(app, {})
    call(app, { outcome: 'miss', loadMs: 20 })
    call(app, { operation: 'evict', outcome: 'done' })
    call(app, { outcome: 'error', loadMs: 2000, error: new Error('down') })

    const body = (await plugin.metrics?.metrics()) ?? ''
    expect(body).toContain('cache_calls_total{cache="users.by-id",operation="load",outcome="hit"} 2')
    expect(body).toContain('cache_calls_total{cache="users.by-id",operation="load",outcome="miss"} 1')
    expect(body).toContain('cache_calls_total{cache="users.by-id",operation="load",outcome="error"} 1')
    expect(body).toContain('cache_calls_total{cache="users.by-id",operation="evict",outcome="done"} 1')
    expect(body).toContain('cache_load_duration_seconds_count{cache="users.by-id"} 2')
    expect(body).toContain('cache_load_duration_seconds_sum{cache="users.by-id"} 2.02')
    await app.stop()
  })

  it('takes buckets and a filter, whose failure never reaches the cache', async () => {
    const plugin = ObservabilityPlugin.configure({
      metrics: {
        server: false,
        cache: {
          buckets: [0.5],
          ignore: event => {
            if (event.cache === 'broken') throw new Error('broken filter')
            return event.cache === 'sessions'
          },
        },
      },
    })
    const app = await start(plugin)
    call(app, { cache: 'sessions' })
    call(app, { cache: 'broken' })
    call(app, { outcome: 'miss', loadMs: 100 })

    const body = (await plugin.metrics?.metrics()) ?? ''
    expect(body).not.toContain('sessions')
    expect(body).not.toContain('broken')
    expect(body).toContain('cache_load_duration_seconds_bucket{le="0.5",cache="users.by-id"} 1')
    await app.stop()
  })

  it('listens to nothing when it is disabled', async () => {
    const plugin = ObservabilityPlugin.configure({ metrics: { server: false, cache: false } })
    const app = await start(plugin)
    expect(app.hooks.hasListeners('cache:call')).toBe(false)
    await app.stop()
  })
})
