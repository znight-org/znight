/** `WorkerContext`: what Cloudflare gives to the Worker, injectable. */
import type { TypedToken } from '@znight/core'

declare global {
  namespace Cloudflare {
    /**
     * The bindings of the Worker. `wrangler types` generates this interface from `wrangler.jsonc`:
     * its members are merged with this empty declaration, which keeps the type valid without it.
     */
    interface Env {}
  }
}

/**
 * What Cloudflare gives to the Worker, supplied by `CloudflarePlugin`. Inject it instead of importing
 * `cloudflare:workers`: the application then runs in tests, on Node.js or Bun.
 *
 * ```ts
 * @Factory()
 * export class DatabaseFactory {
 *   constructor(private readonly worker: WorkerContext) {}
 *
 *   @Provides({ scope: 'request', dispose: 'close' })
 *   database(): Database {
 *     return new Database(postgres(this.worker.env.HYPERDRIVE.connectionString))
 *   }
 * }
 * ```
 */
export abstract class WorkerContext {
  /** The bindings, variables and secrets of the Worker, typed by `wrangler types`. */
  abstract readonly env: Cloudflare.Env
  /**
   * Keeps the Worker alive until `promise` settles, although the current request or trigger is over
   * (30 seconds at most, a limit of Cloudflare). Call it during a request or a trigger.
   */
  abstract waitUntil(promise: Promise<unknown>): void
}

/** Tokens of the externals provided by `CloudflarePlugin` (declared in the package manifest). */
export const CloudflareTokens: {
  /** The {@link WorkerContext} singleton. */
  readonly WorkerContext: TypedToken<WorkerContext>
} = Object.freeze({
  WorkerContext: '@znight/cloudflare#WorkerContext',
})
