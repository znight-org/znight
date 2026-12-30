/**
 * Helpers of the runtime tests: an application booted with `CachePlugin`, a capturing logger, a store
 * that answers later or fails, and promises resolved by the test.
 */
import type {
  CacheCallEvent,
  CoreLogger,
  ErrorReportEvent,
  LogContext,
  Plugin,
  PluginOptions,
  ProviderDefinition,
  Token,
  ZnightMetadata,
} from '@znight/core'
import type {
  CacheManager,
  CachePluginInstance,
  CachePluginOptions,
  CacheRead,
  CacheRef,
  CacheStore,
  CacheWrite,
} from '../src/index.ts'

import { Application } from '@znight/core'
import { createMetadata } from '@znight/testing'

import { CachePlugin, CacheTokens, memoryCacheStore } from '../src/index.ts'

/** Metadata with `providers` and the cache section of `caches` (sorted by name, like the compiler does). */
export function metadataWith(
  caches: readonly CacheRef[] = [],
  providers: Readonly<Record<Token, ProviderDefinition>> = {},
): ZnightMetadata {
  return createMetadata(providers, {
    externals: Object.values(CacheTokens),
    ...(caches.length === 0
      ? {}
      : { extensions: { cache: { caches: [...caches].sort((a, b) => (a.name < b.name ? -1 : 1)) } } }),
  })
}

export interface LogEntry {
  readonly level: 'debug' | 'info' | 'warn' | 'error'
  readonly message: string
  readonly context: LogContext | undefined
}

export interface CapturedLogger extends CoreLogger {
  readonly entries: LogEntry[]
  messages(level: LogEntry['level']): string[]
}

export function captureLogger(): CapturedLogger {
  const entries: LogEntry[] = []
  const log =
    (level: LogEntry['level']) =>
    (message: string, context?: LogContext): void => {
      entries.push({ level, message, context })
    }
  return {
    entries,
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    messages: level => entries.filter(entry => entry.level === level).map(entry => entry.message),
  }
}

/** An application booted with `CachePlugin`. */
export interface Booted extends AsyncDisposable {
  readonly app: Application
  readonly plugin: CachePluginInstance
  readonly caches: CacheManager
  readonly logs: CapturedLogger
  /** Events of `cache:call` (when `listen` is not `false`). */
  readonly calls: CacheCallEvent[]
  readonly reports: ErrorReportEvent[]
}

export interface BootOptions {
  readonly caches?: readonly CacheRef[]
  readonly providers?: Readonly<Record<Token, ProviderDefinition>>
  readonly metadata?: ZnightMetadata
  readonly cache?: PluginOptions<CachePluginOptions>
  readonly plugins?: readonly Plugin[]
  readonly listen?: boolean
}

export async function boot(options: BootOptions = {}): Promise<Booted> {
  const logs = captureLogger()
  const calls: CacheCallEvent[] = []
  const reports: ErrorReportEvent[] = []
  const plugin = CachePlugin.configure(options.cache)
  const listener: Plugin = {
    name: 'listener',
    register(ctx) {
      if (options.listen !== false) ctx.hooks.on('cache:call', event => void calls.push(event))
      ctx.hooks.on('error:report', event => void reports.push(event))
    },
  }
  const app = await Application.create({
    metadata: options.metadata ?? metadataWith(options.caches, options.providers),
    plugins: [listener, plugin, ...(options.plugins ?? [])],
    logger: logs,
    shutdown: { signals: false },
  })
  return {
    app,
    plugin,
    caches: plugin.caches,
    logs,
    calls,
    reports,
    [Symbol.asyncDispose]: () => app.stop(),
  }
}

/** A store that answers with promises, and does what the test asks: wait, fail, keep strings. */
export class RemoteStore implements CacheStore {
  readonly name = 'remote'
  readonly format: 'reference' | 'string'
  readonly operations: string[] = []
  readonly #memory = memoryCacheStore()
  /** Called before each operation: throw to fail, return a promise to wait. */
  before: (operation: string) => unknown = () => undefined

  constructor(format: 'reference' | 'string' = 'reference') {
    this.format = format
  }

  async read(key: string, groups: readonly string[]): Promise<CacheRead> {
    await this.#enter('read', key)
    return this.#memory.read(key, groups)
  }

  async write(key: string, entry: CacheWrite): Promise<boolean> {
    await this.#enter('write', key)
    return this.#memory.write(key, entry)
  }

  async evict(key: string, groups: readonly string[]): Promise<void> {
    await this.#enter('evict', key)
    await this.#memory.evict(key, groups)
  }

  async invalidate(group: string): Promise<void> {
    await this.#enter('invalidate', group)
    await this.#memory.invalidate(group)
  }

  close(): void {
    this.operations.push('close')
  }

  async #enter(operation: string, key: string): Promise<void> {
    this.operations.push(`${operation} ${key}`)
    await this.before(operation)
  }
}

/** A promise resolved by the test. */
export interface Deferred<T = void> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

export function deferred<T = void>(): Deferred<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  return { promise, resolve, reject }
}

/** Lets everything that waits for nothing run. */
export function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/** `operation outcome` of each event. */
export function outcomes(calls: readonly CacheCallEvent[]): string[] {
  return calls.map(call => `${call.operation} ${call.outcome}`)
}
