import type { Context } from '@opentelemetry/api'

import { context, ROOT_CONTEXT, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { Hooks, silentLogger } from '@znight/core'

import { Logger, Tracer, traceHttpRequests, traceMessagePublish } from '../src/index.ts'
import { FallbackContextManager } from '../src/tracing/context.ts'
import { capture, enableContextManager, httpEvent, PARENT_SPAN_ID, sleep, TRACE_ID, TRACEPARENT } from './helpers.ts'
import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'

/** The registered global context manager (OpenTelemetry API internals). */
function globalContextManager(): unknown {
  return (context as unknown as { _getContextManager(): unknown })._getContextManager()
}

const FORKED = Symbol('forked')

describe('without a registered context manager (no OpenTelemetry SDK)', () => {
  // other test files register one in this process: start from the API's no-op manager
  beforeEach(() => context.disable())
  afterEach(() => context.disable())
  afterAll(() => enableContextManager())

  it('correlates the logs and the published messages of a request with its incoming trace context', async () => {
    expect(context.with(ROOT_CONTEXT.setValue(Symbol('probe'), 1), () => context.active())).toBe(ROOT_CONTEXT)
    const { stream, entries } = capture()
    const logger = new Logger({ destination: stream, base: null })
    const tracer = new Tracer()
    const hooks = new Hooks({ logger: silentLogger })
    hooks.wrap('http:request', traceHttpRequests(tracer))
    const publish = traceMessagePublish(tracer)
    const message = { queue: 'orders', headers: {} as Record<string, string> }
    const event = httpEvent({ headers: { traceparent: TRACEPARENT } })

    await hooks.run('http:request', event, async () => {
      await sleep(1)
      logger.info('inside handler')
      await publish(message, async () => undefined)
    })

    expect(entries[0]).toMatchObject({ msg: 'inside handler', traceId: TRACE_ID, spanId: PARENT_SPAN_ID })
    expect(message.headers['traceparent']).toBe(TRACEPARENT)
    expect(event.responseHeaders['traceresponse']).toBe(TRACEPARENT)
    expect(globalContextManager()).toBeInstanceOf(FallbackContextManager)
  })

  it('keeps the context manager registered by the application', async () => {
    const registered = new AsyncLocalStorageContextManager().enable()
    context.setGlobalContextManager(registered)
    const tracer = new Tracer()
    const hooks = new Hooks({ logger: silentLogger })
    hooks.wrap('http:request', traceHttpRequests(tracer))
    let traceId: string | undefined
    await hooks.run('http:request', httpEvent({ headers: { traceparent: TRACEPARENT } }), () => {
      traceId = trace.getSpanContext(context.active())?.traceId
      return Promise.resolve()
    })
    expect(traceId).toBe(TRACE_ID)
    expect(globalContextManager()).toBe(registered)
  })

  it('activates contexts through Tracer.withSpan() and withContext()', async () => {
    const tracer = new Tracer()
    const parent = tracer.extract({ traceparent: TRACEPARENT })
    const seen = await tracer.withContext(parent, () =>
      tracer.withSpan('child', async () => {
        await sleep(1)
        return tracer.traceContext()?.traceId
      }),
    )
    expect(seen).toBe(TRACE_ID)
  })

  it('activates each context once when a context manager is registered, twice to register one', async () => {
    const hooks = new Hooks({ logger: silentLogger })
    hooks.wrap('http:request', traceHttpRequests(new Tracer()))
    const handle = (): Promise<unknown> => hooks.run('http:request', httpEvent(), async () => context.active())
    expect(await handle()).not.toBe(ROOT_CONTEXT)
    const manager = globalContextManager() as FallbackContextManager
    const activated = spyOn(manager, 'with')
    expect(await handle()).not.toBe(ROOT_CONTEXT)
    expect(activated).toHaveBeenCalledTimes(1)
    // unregistered (`context.disable()`): registered again
    context.disable()
    expect(await handle()).not.toBe(ROOT_CONTEXT)
    expect(globalContextManager()).not.toBe(manager)
  })

  it('leaves a context manager that activates its own context alone', () => {
    // like the one of the Sentry SDK, which forks its scopes into every activated context
    class Forking extends AsyncLocalStorageContextManager {
      override with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
        ctx: Context,
        fn: F,
        thisArg?: ThisParameterType<F>,
        ...args: A
      ): ReturnType<F> {
        return super.with(ctx.setValue(FORKED, true), fn, thisArg, ...args)
      }
    }
    const registered = new Forking().enable()
    context.setGlobalContextManager(registered)
    const activated = spyOn(registered, 'with')
    const seen = new Tracer().withContext(ROOT_CONTEXT.setValue(Symbol('a'), 1), () =>
      context.active().getValue(FORKED),
    )
    expect(seen).toBe(true)
    expect(activated).toHaveBeenCalledTimes(1)
    expect(globalContextManager()).toBe(registered)
  })
})

describe('FallbackContextManager', () => {
  const manager = new FallbackContextManager().enable()
  const key = Symbol('key')
  const ctx = ROOT_CONTEXT.setValue(key, 'value')

  it('runs functions with a context, a this and arguments, and binds functions', () => {
    expect(manager.active()).toBe(ROOT_CONTEXT)
    const self = { factor: 2 }
    const result = manager.with(
      ctx,
      function (this: typeof self, value: number) {
        return [manager.active().getValue(key), this.factor * value]
      },
      self,
      21,
    )
    expect(result).toEqual(['value', 42])
    const bound = manager.bind(ctx, (suffix: string) => `${String(manager.active().getValue(key))}${suffix}`)
    expect(bound('!')).toBe('value!')
    const target = { name: 'not a function' }
    expect(manager.bind(ctx, target)).toBe(target)
    expect(manager.active()).toBe(ROOT_CONTEXT)
  })
})
