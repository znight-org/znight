/** Runtime errors of `@znight/cache`. */
import { ErrorCode, ZnightError } from '@znight/core'

/** ZNIGHT090: an invalid cache, key, option or metadata. */
export function invalidCache(message: string, hints: readonly string[] = []): ZnightError {
  return new ZnightError(ErrorCode.InvalidCache, message, hints.length === 0 ? {} : { hints })
}

/** The failure of a store that did not answer within `timeout`. */
export class CacheTimeoutError extends Error {
  constructor(store: string, operation: string, timeoutMs: number) {
    super(`Cache store '${store}' did not answer to ${operation} within ${timeoutMs} ms`)
    this.name = 'CacheTimeoutError'
  }
}

/** Short description of a value for messages. */
export function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}...` : value)
    case 'object':
      return 'an object'
    case 'function':
      return 'a function'
    case 'bigint':
      return `${value}n`
    default:
      return String(value)
  }
}
