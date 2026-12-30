/** Errors of `@znight/cloudflare`. */
import { ErrorCode, ZnightError } from '@znight/core'

/**
 * ZNIGHT080: the application cannot run on Cloudflare Workers as it is set up. The hints are part of
 * the message: a Worker that fails to load only prints the message, `wrangler deploy` included.
 */
export function invalidSetup(message: string, hints: readonly string[], cause?: unknown): ZnightError {
  return new ZnightError(
    ErrorCode.InvalidCloudflareSetup,
    [message, ...hints.map(hint => `  hint: ${hint}`)].join('\n'),
    cause === undefined ? {} : { cause },
  )
}
