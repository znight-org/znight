import type { Plugin, PluginContext } from '@znight/core'

import { CloudflareTokens, WorkerContext } from './context.ts'
import { invalidSetup } from './errors.ts'

/**
 * Bindings given by a test: any subset of the bindings of the Worker, each of them complete or
 * reduced to the members that the application uses (`{ HYPERDRIVE: { connectionString } }`).
 */
export type WorkerEnvInput = {
  readonly [Name in keyof Cloudflare.Env]?: Cloudflare.Env[Name] | Partial<Cloudflare.Env[Name]>
}

/** Options of {@link CloudflarePlugin}. */
export interface CloudflarePluginOptions {
  /**
   * The bindings, **for tests** on Node.js or Bun. `cloudflare:workers` is not loaded then, and the
   * promises given to `waitUntil()` are awaited when the application stops.
   *
   * Default: the bindings of the Worker, read from `cloudflare:workers`.
   */
  readonly env?: WorkerEnvInput
}

/** The plugin returned by {@link CloudflarePlugin.configure}. */
export interface CloudflarePluginInstance extends Plugin {
  readonly name: 'cloudflare'
}

/** Name of the plugin (`app.getPlugin('cloudflare')`). */
export const CLOUDFLARE_PLUGIN_NAME = 'cloudflare'

/**
 * Supplies {@link WorkerContext}, the bindings and `waitUntil()` of a Cloudflare Worker.
 *
 * ```ts
 * const app = await createApplication({
 *   plugins: [CloudflarePlugin.configure(), HttpPlugin.configure({ adapter: honoAdapter() })],
 * })
 *
 * export default createWorker(app)
 * ```
 *
 * `cloudflare:workers` is loaded when the application is created, never when this package is imported.
 * Away from Workers, that fails with ZNIGHT080: give `env` in the tests.
 */
export const CloudflarePlugin: {
  readonly name: 'cloudflare'
  configure(options?: CloudflarePluginOptions): CloudflarePluginInstance
} = Object.freeze({
  name: CLOUDFLARE_PLUGIN_NAME,
  configure: (options: CloudflarePluginOptions = {}): CloudflarePluginInstance => new CloudflarePluginImpl(options),
})

class CloudflarePluginImpl implements CloudflarePluginInstance {
  readonly name = CLOUDFLARE_PLUGIN_NAME
  readonly #env: WorkerEnvInput | undefined
  /** The context of an application that runs outside Workers. */
  #local: LocalContext | undefined

  constructor(options: CloudflarePluginOptions) {
    const env: unknown = options?.env
    if (env !== undefined && (typeof env !== 'object' || env === null)) {
      throw invalidSetup(
        `CloudflarePlugin.configure(): 'env' must be an object, got ${env === null ? 'null' : typeof env}`,
        ["Give the bindings by name: CloudflarePlugin.configure({ env: { API_URL: 'http://localhost' } })"],
      )
    }
    this.#env = options?.env
  }

  async register(ctx: PluginContext): Promise<void> {
    let context: WorkerContext
    if (this.#env === undefined) {
      const { env, waitUntil } = await loadWorkers()
      context = new RuntimeContext(env, waitUntil)
    } else {
      this.#local = new LocalContext(this.#env as Cloudflare.Env, ctx)
      context = this.#local
    }
    ctx.container.registerValue(CloudflareTokens.WorkerContext, context)
  }

  async onStop(): Promise<void> {
    await this.#local?.idle()
  }

  /** An application that never started has no `onStop`. */
  async onDispose(): Promise<void> {
    await this.#local?.idle()
  }
}

/** The part of `cloudflare:workers` used here. */
interface WorkersModule {
  readonly env: Cloudflare.Env
  waitUntil(promise: Promise<unknown>): void
}

async function loadWorkers(): Promise<WorkersModule> {
  try {
    // A literal specifier: bundlers know this module and leave it to the runtime.
    // @ts-expect-error: declared by `wrangler types`, in the applications only
    return (await import('cloudflare:workers')) as WorkersModule
  } catch (cause) {
    throw invalidSetup(
      'CloudflarePlugin reads the bindings from "cloudflare:workers", which only exists on Cloudflare Workers',
      [
        'In a test, give the bindings: CloudflarePlugin.configure({ env: { ... } })',
        'To run the application locally in the Workers runtime, use @cloudflare/vite-plugin or wrangler dev',
      ],
      cause,
    )
  }
}

/** On Workers: both members come from the runtime, which knows the current request. */
class RuntimeContext extends WorkerContext {
  readonly env: Cloudflare.Env
  readonly #waitUntil: WorkersModule['waitUntil']

  constructor(env: Cloudflare.Env, waitUntil: WorkersModule['waitUntil']) {
    super()
    this.env = env
    this.#waitUntil = waitUntil
  }

  waitUntil(promise: Promise<unknown>): void {
    const waitUntil = this.#waitUntil
    waitUntil(promise)
  }
}

/** Outside Workers: nothing stops the process, so the work is only tracked until the application stops. */
class LocalContext extends WorkerContext {
  readonly env: Cloudflare.Env
  readonly #plugin: PluginContext
  readonly #pending = new Set<Promise<void>>()

  constructor(env: Cloudflare.Env, plugin: PluginContext) {
    super()
    this.env = env
    this.#plugin = plugin
  }

  waitUntil(promise: Promise<unknown>): void {
    const work: Promise<void> = Promise.resolve(promise).then(
      () => {
        this.#pending.delete(work)
      },
      (error: unknown) => {
        this.#pending.delete(work)
        this.#plugin.logger.error('Cloudflare: a promise given to waitUntil() rejected', { err: error })
      },
    )
    this.#pending.add(work)
  }

  /** Resolves once the work given so far, and the work that it gave, is over. */
  async idle(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all(this.#pending)
  }
}
