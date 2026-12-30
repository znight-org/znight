/** Helpers: a capturing logger, an application without provider, and the arguments of a Worker. */
import type { ApplicationOptions, CoreLogger, LogContext, ZnightMetadata } from '@znight/core'
import type { WorkerExecutionContext, WorkerScheduledController } from '../src/index.ts'

import { Application } from '@znight/core'
import { createMetadata } from '@znight/testing'

/** Bindings of the tests, declared the way `wrangler types` writes them. */
declare global {
  namespace Cloudflare {
    interface Env {
      HYPERDRIVE: { readonly connectionString: string; connect(): unknown }
      API_URL: string
    }
  }
}

export interface LogEntry {
  readonly level: 'debug' | 'info' | 'warn' | 'error'
  readonly message: string
  readonly context: LogContext | undefined
}

/** A logger recording every entry. */
export function captureLogger(): CoreLogger & { readonly entries: LogEntry[] } {
  const entries: LogEntry[] = []
  const log =
    (level: LogEntry['level']) =>
    (message: string, context?: LogContext): void => {
      entries.push({ level, message, context })
    }
  return { entries, debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') }
}

/** Metadata without provider, with the external of `CloudflarePlugin`. */
export function metadata(extensions?: ZnightMetadata['extensions']): ZnightMetadata {
  return createMetadata(
    {},
    {
      externals: ['@znight/cloudflare#WorkerContext'],
      ...(extensions === undefined ? {} : { extensions: extensions as never }),
    },
  )
}

/** Creates an application, not started, like a Worker does. */
export function createApp(options: Partial<ApplicationOptions>): Promise<Application> {
  return Application.create({
    metadata: metadata(),
    logger: captureLogger(),
    shutdown: { signals: false },
    ...options,
  })
}

/** The execution context of a request: `settled()` waits for the work given to `waitUntil()`. */
export function executionContext(): WorkerExecutionContext & { settled(): Promise<number> } {
  const work: Promise<unknown>[] = []
  return {
    waitUntil: promise => {
      work.push(promise)
    },
    settled: async () => (await Promise.all(work)).length,
  }
}

/** The controller of a trigger due at `iso`. */
export function trigger(iso: string, cron = '* * * * *'): WorkerScheduledController {
  return { scheduledTime: Date.parse(iso), cron }
}

/** What `fn` throws or rejects with. */
export async function caught(fn: () => unknown): Promise<unknown> {
  try {
    await fn()
  } catch (error) {
    return error
  }
  throw new Error('expected a failure')
}
