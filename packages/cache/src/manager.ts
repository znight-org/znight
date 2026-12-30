import type { CacheRef } from './cache.ts'

/**
 * The caches by hand: conditions, evictions after a commit, warm-up. Inject it anywhere: it is supplied
 * by `CachePlugin`. It shares everything with the decorators: the entries, the loads in flight, the
 * options of the plugin.
 *
 * ```ts
 * @Injectable()
 * export class UserService {
 *   constructor(private readonly db: Database, private readonly caches: CacheManager) {}
 *
 *   async rename(id: string, name: string): Promise<void> {
 *     await this.db.transaction(tx => tx.update(users).set({ name }).where(eq(users.id, id)))
 *     await this.caches.evict(UserById, [id])
 *   }
 * }
 * ```
 *
 * A store that fails never makes a method reject: a read is a miss, and an eviction that is lost is
 * logged and sent to the `error:report` hook.
 */
export abstract class CacheManager {
  /** The value of an entry, `undefined` when there is none. */
  abstract get<K extends readonly unknown[], V>(
    cache: CacheRef<K, V>,
    key: K,
  ): Promise<{ readonly value: V } | undefined>

  /**
   * The value of an entry, or the result of `load`, which is then stored: what `@Cacheable` does.
   * Rejects with the error of `load`.
   */
  abstract getOrLoad<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K, load: () => Promise<V>): Promise<V>

  /**
   * Writes an entry. Prefer {@link evict} after an update: two concurrent updates can write in the wrong
   * order. The value is not stored when the entry changes during the call.
   */
  abstract set<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K, value: V): Promise<void>

  /** Removes an entry. A load that started before cannot write it back. */
  abstract evict<K extends readonly unknown[], V>(cache: CacheRef<K, V>, key: K): Promise<void>

  /** Removes every entry of a cache, in one operation of the store. */
  abstract clear(cache: CacheRef<readonly unknown[], unknown>): Promise<void>
}
