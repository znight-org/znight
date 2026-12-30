/**
 * Durations of `@Interval`, `@Timeout` and `maxDuration` (RFC 0004 §4.2): the ones of `@znight/core`,
 * with a hint of this package.
 */
import type { DurationResult } from '@znight/core'

import { checkDuration as check } from '@znight/core'

export { type Duration, type DurationResult, formatDuration, MAX_DURATION_MS } from '@znight/core'

/** `checkDuration()` of `@znight/core`; the hint of a duration that is too long names `@Cron`. */
export function checkDuration(value: unknown): DurationResult {
  const result = check(value)
  if (result.ok || result.hint === undefined) return result
  return { ...result, hint: `${result.hint}; use @Cron for longer periods` }
}
