/**
 * `@znight/cache/redis`: a store shared by the instances of an application, on Redis 6.2+ or Valkey,
 * with ioredis 5 or 6 (optional peer dependency). Design: RFC 0017 §4.4, §4.5 and §4.7.
 *
 * - **An entry** is one key, `<prefix><cache>:<key>`: a random id, the end of the entry, the stamp of its
 *   cache and the value. The token of a read is the id that it found, and the stamp.
 * - **A write** is a script that replaces the key only when it still has the id of the token.
 * - **An eviction** replaces the entry with a tombstone: a new id, without value, that Redis keeps for one
 *   minute. The write of a load that started before finds another id, and is refused.
 * - **Every key lives one minute at least**, with its real end inside: an entry with a short time to live
 *   takes the place of the tombstone, and must not leave before it.
 * - **Clearing a cache** changes its stamp, the key `<prefix><cache>#`: the entries with another stamp
 *   are misses. A stamp that Redis has lost is created again, with a new value.
 *
 * Every command has one key, so a Redis Cluster works too. A connection that is lost fails the commands
 * at once: nothing waits in a queue, where a write could land minutes later.
 */
import type { Cluster, RedisOptions } from 'ioredis'
import type { CacheRead, CacheStore, CacheWrite } from './store.ts'

import { randomBytes } from 'node:crypto'
import { Redis } from 'ioredis'

import { describe, invalidCache } from './errors.ts'
import { EVICTION_MEMORY_MS } from './store.ts'

/** Options of {@link redisCacheStore}. */
export interface RedisCacheStoreOptions {
  /** Connection URL (`redis://`, `rediss://`). Default: `redis://localhost:6379`. Not with `client`. */
  readonly url?: string
  /** Options of the ioredis client created by the store (password, TLS, Sentinel...). Not with `client`. */
  readonly redisOptions?: RedisOptions
  /**
   * An existing ioredis client, or a `Cluster`: the store copies its settings to open a connection of its
   * own, which never replays a command after a reconnection. The client itself is neither used nor closed.
   */
  readonly client?: Redis | Cluster
}

const OPTION_KEYS: readonly string[] = ['url', 'redisOptions', 'client']
const DEFAULT_URL = 'redis://localhost:6379'

/**
 * A {@link CacheStore} on Redis or Valkey, shared by every instance of the application.
 *
 * ```ts
 * CachePlugin.configure({ store: redisCacheStore({ url: 'redis://localhost:6379' }), prefix: 'shop:' })
 * ```
 */
export function redisCacheStore(options: RedisCacheStoreOptions = {}): CacheStore {
  const where = 'redisCacheStore()'
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw invalidCache(`${where}: options must be an object, got ${describe(options)}`, ["{ url: 'redis://...' }"])
  }
  for (const key of Object.keys(options)) {
    if (!OPTION_KEYS.includes(key)) {
      throw invalidCache(`${where}: unknown option '${key}'`, [`Options: ${OPTION_KEYS.join(', ')}`])
    }
  }
  const { url, redisOptions, client } = options
  if (client !== undefined && (url !== undefined || redisOptions !== undefined)) {
    throw invalidCache(`${where}: 'client' excludes 'url' and 'redisOptions'`)
  }
  if (client !== undefined && typeof (client as Partial<Redis> | null)?.duplicate !== 'function') {
    throw invalidCache(`${where}: 'client' must be a client of ioredis, got ${describe(client)}`)
  }
  if (url !== undefined && (typeof url !== 'string' || url === '')) {
    // the value may hold a password
    throw invalidCache(`${where}: 'url' must be a connection URL`, ["{ url: 'redis://localhost:6379' }"])
  }
  return new RedisCacheStore(() =>
    client === undefined ? new Redis(url ?? DEFAULT_URL, { ...redisOptions, ...FAIL_FAST }) : copyOf(client),
  )
}

/** A command that Redis has not answered when the connection is lost must not be sent again later. */
const FAIL_FAST = Object.freeze({
  lazyConnect: true,
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  maxRetriesPerRequest: 0,
} satisfies RedisOptions)

function copyOf(client: Redis | Cluster): Redis | Cluster {
  if (!client.isCluster) return (client as Redis).duplicate(FAIL_FAST)
  // the connections to the nodes are lazy, and need their queue for the first command
  const { lazyConnect, enableOfflineQueue, ...nodes } = FAIL_FAST
  // merged here: older versions of ioredis replace the options of the nodes, password included
  const redisOptions = { ...(client as Cluster).options.redisOptions, ...nodes }
  return (client as Cluster).duplicate([], { lazyConnect, enableOfflineQueue, redisOptions })
}

// ------------------------------------------------------------------------------------------- entries

/** Characters of an id or a stamp: 96 random bits. */
const ID_LENGTH = 16
const TOMBSTONE = '-'
/** Kind of an entry, and version of its format. */
const ENTRY = '1'
/** Digits of the end of an entry, in epoch milliseconds. Zero: Redis removes it at that time. */
const TIME_LENGTH = 13
const STAMPS_AT = ID_LENGTH + ENTRY.length + TIME_LENGTH

function newId(): string {
  return randomBytes((ID_LENGTH / 4) * 3).toString('base64url')
}

/** `KEYS[1]`: entry; `ARGV`: id that the read found (empty: nothing), new entry, lifetime in milliseconds. */
const WRITE = `
if redis.call('GETRANGE', KEYS[1], 0, ${ID_LENGTH - 1}) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
return 1`

interface Token {
  /** Id of the entry or of the tombstone that was there, empty when there was nothing. */
  readonly id: string
  /** Stamps of the groups. */
  readonly stamps: string
}

type Client = (Redis | Cluster) & {
  znightCacheWrite(key: string, id: string, entry: string, lifetimeMs: number): Promise<number | string>
}

class RedisCacheStore implements CacheStore {
  readonly name = 'redis'
  readonly format = 'string'
  readonly #create: () => Redis | Cluster
  #client: Client | undefined
  /** Why the client is not connected. */
  #lastError: unknown

  constructor(create: () => Redis | Cluster) {
    this.#create = create
  }

  async open(): Promise<void> {
    if (this.#client !== undefined) return
    const client = this.#create()
    client.defineCommand('znightCacheWrite', { numberOfKeys: 1, lua: WRITE })
    client.on('error', (error: unknown) => {
      this.#lastError = error
    })
    client.on('ready', () => {
      this.#lastError = undefined
    })
    this.#client = client as Client
    try {
      await client.connect()
    } catch (error) {
      // the client goes on trying in the background
      throw this.#lastError ?? error
    }
  }

  async read(key: string, groups: readonly string[]): Promise<CacheRead> {
    const client = this.#connected()
    const [found, stamps] = await Promise.all([client.get(key), stampsOf(client, groups)])
    if (found === null) return { hit: false, token: { id: '', stamps } satisfies Token }
    const token: Token = { id: found.slice(0, ID_LENGTH), stamps }
    if (found[ID_LENGTH] !== ENTRY || !found.startsWith(stamps, STAMPS_AT)) return { hit: false, token }
    const endsAt = Number(found.slice(ID_LENGTH + ENTRY.length, STAMPS_AT))
    if (endsAt !== 0 && endsAt <= Date.now()) return { hit: false, token }
    return { hit: true, value: found.slice(STAMPS_AT + stamps.length), token }
  }

  async write(key: string, { value, ttlMs, token, groups }: CacheWrite): Promise<boolean> {
    const client = this.#connected()
    const { id, stamps } = token as Token
    const endsAt = ttlMs < EVICTION_MEMORY_MS ? Date.now() + ttlMs : 0
    const entry = newId() + ENTRY + String(endsAt).padStart(TIME_LENGTH, '0') + stamps + (value as string)
    const [written, current] = await Promise.all([
      client.znightCacheWrite(key, id, entry, Math.max(ttlMs, EVICTION_MEMORY_MS)),
      stampsOf(client, groups),
    ])
    // with an old stamp, the entry has been written, and is a miss already
    return Number(written) === 1 && current === stamps
  }

  async evict(key: string): Promise<void> {
    await this.#connected().set(key, newId() + TOMBSTONE, 'PX', EVICTION_MEMORY_MS)
  }

  async invalidate(group: string): Promise<void> {
    await this.#connected().set(stampKey(group), newId())
  }

  close(): void {
    this.#client?.disconnect()
    this.#client = undefined
  }

  #connected(): Client {
    const client = this.#client
    if (client?.status === 'ready') return client
    throw new Error(
      client === undefined ? 'The Redis store is not open' : `Redis is not connected (${client.status})`,
      this.#lastError === undefined ? undefined : { cause: this.#lastError },
    )
  }
}

/** `#` is not allowed in the name of a cache: no entry has this key. */
function stampKey(group: string): string {
  return `${group}#`
}

/** The stamps of the groups, one after the other. The entries hold them, whatever their number. */
async function stampsOf(client: Client, groups: readonly string[]): Promise<string> {
  const stamps = await Promise.all(groups.map(group => stampOf(client, stampKey(group))))
  return `${stamps.join('')};`
}

async function stampOf(client: Client, key: string): Promise<string> {
  const stamp = await client.get(key)
  if (stamp !== null) return stamp
  const created = newId()
  // another instance may create it at the same time: the first one wins
  if ((await client.set(key, created, 'NX')) === 'OK') return created
  return (await client.get(key)) ?? created
}
