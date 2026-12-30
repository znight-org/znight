/**
 * What runs behind the decorators and `CacheManager` (RFC 0017 §4.3 to §4.9): one engine per application.
 *
 * - **A load** reads the store, and on a miss runs the method in a new request scope, then writes the
 *   value. The concurrent callers of a key share it (not on Cloudflare Workers, where a promise belongs
 *   to one request).
 * - **An eviction** also forgets the load in flight, before and after the store did it: a call that
 *   starts later runs the method again. In the store, the token of the read refuses the late write.
 * - **The store may fail**: a read that fails or takes too long is a miss that writes nothing, a write
 *   that fails is ignored, an eviction that fails is logged and reported.
 */
import type { CacheCallOutcome, CacheOperation, Container, CoreLogger, Hooks } from '@znight/core'
import type { CacheCodec, CacheRef } from './cache.ts'
import type { CacheMetadata } from './metadata.ts'
import type { ResolvedCacheOptions } from './options.ts'
import type { CacheRead, CacheStore } from './store.ts'

import { AsyncLocalStorage } from 'node:async_hooks'

import { ttlOf } from './cache.ts'
import { CacheTimeoutError, invalidCache } from './errors.ts'
import { jsonCodec } from './json.ts'
import { encodeKey } from './key.ts'
import { EVICTION_MEMORY_MS } from './store.ts'

/** What the engine needs from the application. */
export interface EngineHost {
  readonly container: Pick<Container, 'runInScope'>
  readonly hooks: Hooks
  readonly logger: CoreLogger
}

/** A load in progress. */
interface Flight {
  promise: Promise<unknown>
  /** The value was in the store: the callers that joined have a hit too. */
  hit: boolean
  /** The entry was evicted since: the value is returned to its callers, and not written. */
  forgotten: boolean
}

/** A cache of the application, with the options of the plugin applied. */
interface CacheState {
  readonly name: string
  readonly keyPrefix: string
  readonly groups: readonly string[]
  readonly ttlMs: number
  readonly enabled: boolean
  readonly nullish: boolean
  /** How a store that keeps strings gets the values. */
  readonly codec: CacheCodec
  /**
   * Starts the text of the values: the fingerprint of their type. An entry written by another version of
   * the application, in which the type was different, is a miss.
   */
  readonly signature: string
  readonly flights: Map<string, Flight>
  /** A value could not be encoded or decoded: said once. */
  codecFailed: boolean
}

interface Running extends EngineHost {
  readonly store: CacheStore
  readonly options: ResolvedCacheOptions
}

/** The loads in which the current code runs, innermost first. */
interface LoadContext {
  readonly flight: Flight
  readonly parent: LoadContext | undefined
}
const LOADS = new AsyncLocalStorage<LoadContext>()

/** A store that fails again within this time is still in the same outage: one warning for both. */
const OUTAGE_QUIET_MS = 10_000

/** Shortest time given to a store to connect when the application starts. */
const OPEN_TIMEOUT_MS = 2_000

/** On Cloudflare Workers, awaiting a promise created by another request fails. */
const SHARES_LOADS: boolean =
  (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent !== 'Cloudflare-Workers'

export class CacheEngine {
  #running: Running | undefined
  /** Set once the application is disposed. */
  #stopped: Running | undefined
  #states = new Map<CacheRef, CacheState>()
  #names = new Map<string, CacheRef>()
  /** Fingerprint of the type of the values, by cache name. */
  #fingerprints: ReadonlyMap<string, string> = new Map()
  /** Evictions asked before the plugin is bootstrapped (by a provider that starts). */
  #early: (() => Promise<void>)[] = []
  #failing = false
  #lastFailure = 0

  /** Starts serving the caches of `metadata`; until then the methods run without cache. */
  async start(host: EngineHost, options: ResolvedCacheOptions, metadata: CacheMetadata): Promise<void> {
    this.#stopped = undefined
    this.#failing = false
    this.#states = new Map()
    this.#names = new Map()
    this.#fingerprints = new Map(Object.entries(metadata.fingerprints ?? {}))
    const running: Running = { ...host, store: options.store, options }
    for (const cache of metadata.caches) this.#stateOf(running, cache)
    for (const name of options.caches.keys()) {
      if (this.#names.has(name)) continue
      throw invalidCache(`CachePlugin.configure(): 'caches' names '${name}', which is not a cache of the application`, [
        this.#names.size === 0
          ? 'The application has no exported createCache() constant and no @Cacheable({ ttl }) method'
          : `Caches: ${[...this.#names.keys()].sort().join(', ')}`,
      ])
    }
    await this.#open(running)
    this.#running = running
    for (const evict of this.#early.splice(0)) await evict()
  }

  /** Connects the store. A store that cannot be reached does not prevent the application from starting. */
  async #open(running: Running): Promise<void> {
    try {
      const opened = running.store.open?.()
      if (isThenable(opened)) {
        await bounded(running, 'open', opened, Math.max(OPEN_TIMEOUT_MS, running.options.timeoutMs))
      }
    } catch (error) {
      this.#failed(running, 'open', error)
    }
  }

  /** The methods run without cache from now on. */
  stop(): void {
    this.#stopped = this.#running
    this.#running = undefined
    this.#early = []
  }

  /** The value of the entry, else the result of `run`, which is written. */
  load<V>(cache: CacheRef, readKey: () => readonly unknown[], run: () => Promise<V>): Promise<V> {
    const running = this.#running
    if (running === undefined) return run()
    let state: CacheState
    let key: string
    try {
      state = this.#stateOf(running, cache)
      if (!state.enabled) return run()
      key = encodeKey(readKey(), state.name)
    } catch (error) {
      return Promise.reject(error)
    }
    const started = startOf(running)
    const current = state.flights.get(key)
    if (current !== undefined) {
      // a load that asks for its own key would wait for itself: it runs the method, as without cache
      if (isInside(current)) return run()
      return this.#join(running, state, current, started) as Promise<V>
    }
    const read = this.#read(running, state, key)
    if (read !== undefined && !isThenable(read) && read.hit) {
      emit(running, state, 'load', 'hit', started)
      return Promise.resolve(read.value as V)
    }
    const flight: Flight = { promise: NEVER, hit: false, forgotten: false }
    if (SHARES_LOADS) state.flights.set(key, flight)
    const promise = this.#fly(running, state, key, flight, read, run, started)
    flight.promise = promise
    return promise as Promise<V>
  }

  async get(cache: CacheRef, parts: readonly unknown[]): Promise<{ readonly value: unknown } | undefined> {
    const key = encodeKey(parts, cache.name)
    const running = this.#running
    if (running === undefined) return undefined
    const state = this.#stateOf(running, cache)
    if (!state.enabled) return undefined
    const started = startOf(running)
    const read = await this.#read(running, state, key)
    if (read?.hit !== true) {
      emit(running, state, 'get', read === undefined ? 'error' : 'miss', started)
      return undefined
    }
    emit(running, state, 'get', 'hit', started)
    return { value: read.value }
  }

  async set(cache: CacheRef, parts: readonly unknown[], value: unknown): Promise<void> {
    const key = encodeKey(parts, cache.name)
    const running = this.#running
    if (running === undefined) return
    const state = this.#stateOf(running, cache)
    if (!state.enabled) return
    // the entry must not survive a value that the cache does not keep
    if (!keeps(state, value)) return this.evict(cache, () => parts)
    const started = startOf(running)
    forget(state, key)
    const read = await this.#read(running, state, key)
    const written = read !== undefined && (await this.#write(running, state, key, read, value))
    forget(state, key)
    emit(running, state, 'set', written ? 'done' : 'error', started)
  }

  /** Removes an entry. With `afterMethod`, a key that cannot be read is a lost eviction, not an error. */
  async evict(cache: CacheRef, readKey: () => readonly unknown[], afterMethod = false): Promise<void> {
    let key: string
    try {
      key = encodeKey(readKey(), cache.name)
    } catch (error) {
      const running = this.#running ?? this.#stopped
      if (!afterMethod || running === undefined) throw error
      this.#lost(running, cache.name, 'evict', error, startOf(running))
      return
    }
    await this.#remove(cache, 'evict', state => {
      forget(state, key)
      return key
    })
  }

  /** Removes every entry of a cache. */
  async clear(cache: CacheRef): Promise<void> {
    await this.#remove(cache, 'clear', state => {
      for (const flying of [...state.flights.keys()]) forget(state, flying)
      return undefined
    })
  }

  /** `forgetLoads` forgets the loads in flight that the eviction concerns, and returns the key, if any. */
  async #remove(
    cache: CacheRef,
    operation: 'evict' | 'clear',
    forgetLoads: (state: CacheState) => string | undefined,
  ): Promise<void> {
    const running = this.#running
    if (running === undefined) {
      const stopped = this.#stopped
      if (stopped === undefined) this.#early.push(() => this.#remove(cache, operation, forgetLoads))
      // the store is closed: only the entries in the memory of the process went with it
      else if (stopped.store.format === 'string') {
        this.#lost(stopped, cache.name, operation, new Error('The application is disposed'))
      }
      return
    }
    const state = this.#stateOf(running, cache)
    const started = startOf(running)
    const { store } = running
    const key = forgetLoads(state)
    try {
      const removed =
        key === undefined
          ? store.invalidate(state.groups[0] as string)
          : store.evict(state.keyPrefix + key, state.groups)
      if (isThenable(removed)) await bounded(running, operation, removed)
      this.#answered(running)
    } catch (error) {
      this.#failed(running, operation, error)
      this.#lost(running, state.name, operation, error, started)
      return
    } finally {
      // a load that started in the meantime may have read the old entry
      forgetLoads(state)
    }
    emit(running, state, operation, 'done', started)
  }

  /** Reads the store, then runs the method on a miss and writes its result. */
  async #fly(
    running: Running,
    state: CacheState,
    key: string,
    flight: Flight,
    pending: CacheRead | undefined | Promise<CacheRead | undefined>,
    run: () => Promise<unknown>,
    started: number | undefined,
  ): Promise<unknown> {
    const readAt = performance.now()
    let loadAt: number | undefined
    let read: CacheRead | undefined
    try {
      read = isThenable(pending) ? await pending : pending
      if (read?.hit === true) {
        flight.hit = true
        emit(running, state, 'load', 'hit', started)
        return read.value
      }
      loadAt = performance.now()
      const context: LoadContext = { flight, parent: LOADS.getStore() }
      const value = await running.container.runInScope(() => LOADS.run(context, run))
      const loadMs = performance.now() - loadAt
      // the store has forgotten the evictions that a longer load may have missed
      const recent = performance.now() - readAt + running.options.timeoutMs < EVICTION_MEMORY_MS
      if (read !== undefined && recent && !flight.forgotten && keeps(state, value)) {
        await this.#write(running, state, key, read, value)
      }
      emit(running, state, 'load', read === undefined ? 'error' : 'miss', started, { loadMs })
      return value
    } catch (error) {
      emit(running, state, 'load', read === undefined ? 'error' : 'miss', started, {
        error,
        ...(loadAt === undefined ? {} : { loadMs: performance.now() - loadAt }),
      })
      throw error
    } finally {
      if (state.flights.get(key) === flight) state.flights.delete(key)
    }
  }

  async #join(running: Running, state: CacheState, flight: Flight, started: number | undefined): Promise<unknown> {
    if (started === undefined) return flight.promise
    try {
      const value = await flight.promise
      emit(running, state, 'load', flight.hit ? 'hit' : 'shared', started)
      return value
    } catch (error) {
      emit(running, state, 'load', 'shared', started, { error })
      throw error
    }
  }

  /** `undefined` when the store failed. A synchronous store is read synchronously. */
  #read(running: Running, state: CacheState, key: string): CacheRead | undefined | Promise<CacheRead | undefined> {
    try {
      const read = running.store.read(state.keyPrefix + key, state.groups)
      if (!isThenable(read)) return this.#decoded(running, state, read)
      return bounded(running, 'read', read).then(
        found => this.#decoded(running, state, found),
        error => this.#failed(running, 'read', error),
      )
    } catch (error) {
      return this.#failed(running, 'read', error)
    }
  }

  #decoded(running: Running, state: CacheState, read: CacheRead): CacheRead {
    this.#answered(running)
    if (!read.hit || running.store.format === 'reference') return read
    const text = read.value as string
    if (!text.startsWith(state.signature)) return { hit: false, token: read.token }
    try {
      return { ...read, value: state.codec.decode(text.slice(state.signature.length)) }
    } catch (error) {
      this.#codecFailed(running, state, 'decode', error)
      return { hit: false, token: read.token }
    }
  }

  async #write(running: Running, state: CacheState, key: string, read: CacheRead, value: unknown): Promise<boolean> {
    const { store } = running
    let stored = value
    if (store.format === 'string') {
      try {
        stored = state.signature + state.codec.encode(value)
      } catch (error) {
        this.#codecFailed(running, state, 'encode', error)
        return false
      }
    }
    try {
      const entry = { value: stored, ttlMs: state.ttlMs, token: read.token, groups: state.groups }
      const written = store.write(state.keyPrefix + key, entry)
      if (isThenable(written)) await bounded(running, 'write', written)
      this.#answered(running)
      return true
    } catch (error) {
      this.#failed(running, 'write', error)
      return false
    }
  }

  // -------------------------------------------------------------------------------------- caches

  #stateOf(running: Running, cache: CacheRef): CacheState {
    return this.#states.get(cache) ?? this.#register(running, cache)
  }

  #register(running: Running, cache: CacheRef): CacheState {
    const name = cache?.name
    if (typeof name !== 'string' || typeof cache.options !== 'object') {
      throw invalidCache('Expected a cache declared with createCache()')
    }
    if (this.#names.has(name)) {
      throw invalidCache(`Two caches are named '${name}'`, ['Their entries would mix: rename one of them'])
    }
    const { options } = running
    const override = options.caches.get(name)
    const group = options.prefix + name
    const state: CacheState = {
      name,
      keyPrefix: `${group}:`,
      groups: Object.freeze([group]),
      ttlMs: override?.ttlMs ?? ttlOf(cache.options.ttl, `The cache '${name}'`),
      enabled: override?.enabled ?? true,
      nullish: cache.options.nullish ?? true,
      codec: cache.options.codec ?? jsonCodec(),
      signature: `${this.#fingerprints.get(name) ?? ''}:`,
      flights: new Map(),
      codecFailed: false,
    }
    this.#names.set(name, cache)
    this.#states.set(cache, state)
    return state
  }

  // ------------------------------------------------------------------------------------ failures

  /** One warning per outage of the store, whatever the number of calls. */
  #failed(running: Running, operation: string, error: unknown): undefined {
    this.#lastFailure = performance.now()
    if (this.#failing) return undefined
    this.#failing = true
    running.logger.warn(`Cache store '${running.store.name}' failed: the methods run without cache`, {
      operation,
      err: error,
    })
    return undefined
  }

  #answered(running: Running): void {
    if (!this.#failing || performance.now() - this.#lastFailure < OUTAGE_QUIET_MS) return
    this.#failing = false
    running.logger.info(`Cache store '${running.store.name}' answers again`)
  }

  #codecFailed(running: Running, state: CacheState, action: 'encode' | 'decode', error: unknown): void {
    if (state.codecFailed) return
    state.codecFailed = true
    running.logger.warn(`The codec of the cache '${state.name}' cannot ${action} a value: it is not cached`, {
      cache: state.name,
      err: error,
    })
  }

  /** The method has done its work: the old value stays until its time to live ends, and somebody must know. */
  #lost(running: Running, cache: string, operation: 'evict' | 'clear', error: unknown, started?: number): void {
    running.logger.error(`Cache '${cache}': an eviction was lost, old values may be served until they expire`, {
      cache,
      operation,
      err: error,
    })
    if (running.hooks.hasListeners('error:report')) {
      running.hooks.emit('error:report', {
        error,
        source: 'cache',
        operation: `${operation} ${cache}`,
        requestId: undefined,
        tags: { cache, operation, store: running.store.name },
        context: undefined,
      })
    }
    emit(running, { name: cache }, operation, 'error', started, { error })
  }
}

/** A promise nobody awaits: replaced before anything can join the flight. */
const NEVER = new Promise<never>(() => {})

/** Whether the store keeps this value. */
function keeps(state: CacheState, value: unknown): boolean {
  return state.nullish || (value !== null && value !== undefined)
}

function forget(state: CacheState, key: string): void {
  const flight = state.flights.get(key)
  if (flight === undefined) return
  flight.forgotten = true
  state.flights.delete(key)
}

/** `true` in the code that `flight` is running. */
function isInside(flight: Flight): boolean {
  for (let context = LOADS.getStore(); context !== undefined; context = context.parent) {
    if (context.flight === flight) return true
  }
  return false
}

/** Start of an operation, `undefined` when nobody listens to `cache:call`. */
function startOf(running: Running): number | undefined {
  return running.hooks.hasListeners('cache:call') ? performance.now() : undefined
}

function emit(
  running: Running,
  cache: { readonly name: string },
  operation: CacheOperation,
  outcome: CacheCallOutcome,
  started: number | undefined,
  details: { readonly loadMs?: number; readonly error?: unknown } = {},
): void {
  if (started === undefined) return
  running.hooks.emit('cache:call', {
    cache: cache.name,
    operation,
    outcome,
    durationMs: performance.now() - started,
    ...details,
  })
}

/** Rejects when the store does not answer in time; its late answer is ignored. */
function bounded<T>(
  running: Running,
  operation: string,
  result: PromiseLike<T>,
  timeoutMs: number = running.options.timeoutMs,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CacheTimeoutError(running.store.name, operation, timeoutMs)), timeoutMs)
    result.then(
      value => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function'
}
