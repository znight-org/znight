/**
 * Metrics of the `cache:call` hook of `@znight/cache` (RFC 0017 §4.9). `@znight/cache` emits it once
 * per operation, and only when it is observed. The event never holds the key, which may be personal
 * data. Read structurally: no dependency on `@znight/cache`.
 */
import type { CacheCallEvent, HookListener } from '@znight/core'
import type { MetricsRegistry } from '../metrics/registry.ts'

import { guard } from '../internal/safe.ts'

/** Options of {@link measureCacheCalls}. */
export interface CacheMetricsOptions {
  /** Buckets of `cache_load_duration_seconds`. Default: {@link DEFAULT_CACHE_LOAD_BUCKETS}. */
  readonly buckets?: readonly number[]
  /** Operations that are not measured. */
  readonly ignore?: (event: CacheCallEvent) => boolean
}

/** Default buckets of cache load durations, in seconds. */
export const DEFAULT_CACHE_LOAD_BUCKETS: readonly number[] = Object.freeze([
  0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30,
])

/**
 * Metrics of cache operations (prefixed with the registry prefix):
 *
 * | Metric | Type | Labels |
 * | --- | --- | --- |
 * | `cache_calls_total` | counter | `cache`, `operation`, `outcome` |
 * | `cache_load_duration_seconds` | histogram | `cache` (time spent in the cached method, when it ran) |
 *
 * Labels are cache names, bounded by the code.
 */
export function measureCacheCalls(
  registry: MetricsRegistry,
  options: CacheMetricsOptions = {},
): HookListener<'cache:call'> {
  const calls = registry.counter('cache_calls_total', {
    help: 'Number of cache operations, by outcome',
    labelNames: ['cache', 'operation', 'outcome'],
  })
  const loads = registry.histogram('cache_load_duration_seconds', {
    help: 'Time spent computing the values missing from a cache, in seconds',
    labelNames: ['cache'],
    buckets: options.buckets ?? DEFAULT_CACHE_LOAD_BUCKETS,
  })
  const ignore = options.ignore
  const record = guard('Recording cache metrics')
  return event => {
    record(() => {
      if (ignore?.(event) === true) return
      calls.inc({ cache: event.cache, operation: event.operation, outcome: event.outcome })
      if (event.loadMs !== undefined) loads.observe({ cache: event.cache }, event.loadMs / 1000)
    })
  }
}
