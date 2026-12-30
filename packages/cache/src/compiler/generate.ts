/**
 * Code generation of the cache extension (RFC 0017 §6): the options of the interceptors and the list of
 * the caches.
 *
 * ```ts
 * chain: [{ dep: 2, options: { ['cache']: UserById, ['key']: (a: Parameters<UserService['save']>) => [a[0]['id']] } }]
 * // metadata.extensions.cache
 * { ['caches']: [UserById], ['fingerprints']: { ['users.by-id']: 'x4Qz0c1dVb' } }
 * ```
 *
 * A cache of one method is a constant of the module: `const UserService$top = createCache('UserService.top', {...})`.
 */
import type { GenerateContext, GenNode, GenParam, InterceptorUse, ProviderNode } from '@znight/compiler'
import type { CacheData, CacheUse, KeyElement } from './data.ts'

import { Ids, PACKAGE } from './constants.ts'
import { byName } from './definitions.ts'
import { inlineName, modelOf, providerUses } from './validate.ts'

type Context = GenerateContext<CacheData>

/** The options of the interceptor of one use. */
export function cacheInterceptorOptions(use: InterceptorUse, ctx: Context): GenNode | undefined {
  const data = ctx.stored.find(
    candidate =>
      candidate.method === use.method &&
      candidate.index === use.index &&
      candidate.decorator === use.decorator &&
      candidate.cls.identity === use.declaredBy,
  )
  if (data === undefined) return undefined
  const entries: [string, GenNode][] = [['cache', cacheOf(data, use.provider, ctx)]]
  if (data.key !== undefined) entries.push(['key', keyReader(data, data.key, use.provider, ctx)])
  return ctx.obj(entries)
}

/** The list of the caches; `undefined` (no section) when the application has none. */
export function generateCaches(ctx: Context): GenNode | undefined {
  const caches = new Map<string, GeneratedCache>()
  for (const { identity, name, fingerprint } of modelOf(ctx.graph).declared) {
    caches.set(identity, { id: identity, name, fingerprint, node: ctx.importValue(identity) })
  }
  for (const { provider, use } of providerUses(ctx.graph.providers, ctx.stored)) {
    if (use.cache === undefined) {
      if (use.decorator !== Ids.Cacheable) continue
      const name = inlineName(provider, use.method)
      const id = `${provider.token}.${use.method}`
      caches.set(id, { id, name, fingerprint: use.fingerprint, node: cacheOf(use, provider, ctx) })
      continue
    }
    const id = use.cache.identity ?? use.cache.text
    if (!caches.has(id)) {
      caches.set(id, { id, name: use.name, fingerprint: use.fingerprint, node: ctx.ref(use.cache) })
    }
  }
  if (caches.size === 0) return undefined
  const sorted = [...caches.values()].sort(byName)
  const entries: [string, GenNode][] = [['caches', ctx.arr(sorted.map(cache => cache.node))]]
  const fingerprints = sorted.flatMap(({ name, fingerprint }): [string, GenNode][] =>
    name === undefined || fingerprint === undefined ? [] : [[name, ctx.lit(fingerprint)]],
  )
  if (fingerprints.length > 0) entries.push(['fingerprints', ctx.obj(fingerprints)])
  return ctx.obj(entries)
}

interface GeneratedCache {
  readonly id: string
  readonly name: string | undefined
  readonly fingerprint: string | undefined
  readonly node: GenNode
}

function cacheOf(use: CacheUse, provider: ProviderNode, ctx: Context): GenNode {
  if (use.cache !== undefined) return ctx.ref(use.cache)
  const name = inlineName(provider, use.method)
  return ctx.constant(
    identifierOf(name),
    ctx.call(ctx.importFrom(PACKAGE, 'createCache'), [ctx.lit(name), ctx.lit(use.options)]),
  )
}

/** `UserService.top` → `UserService$top`. Two names never give one identifier: names are unique. */
function identifierOf(name: string): string {
  return name.replace(/[^\p{ID_Continue}]/gu, character =>
    character === '.' ? '$' : `$${(character.codePointAt(0) as number).toString(16)}$`,
  )
}

/** `(a: Parameters<UserService['save']>) => [a[0]['id']]`. */
function keyReader(use: CacheUse, key: readonly KeyElement[], provider: ProviderNode, ctx: Context): GenNode {
  if (key.length === 0) return ctx.arrow([], () => ctx.arr([]))
  const type = use.typed
    ? ctx.code`Parameters<${ctx.importType(provider.classIdentity)}[${ctx.lit(use.method)}]>`
    : ctx.code`any[]`
  return ctx.arrow([['a', type]], a => ctx.arr(key.map(element => elementNode(element, a, ctx))))
}

function elementNode(element: KeyElement, a: GenParam, ctx: Context): GenNode {
  const index = ctx.lit(element.param)
  if (element.rest) {
    const rest = element.param === 0 ? a : ctx.code`${a}.slice(${index})`
    return element.spread ? ctx.code`...${rest}` : rest
  }
  let node: GenNode = ctx.code`${a}[${index}]`
  for (const { name, optional } of element.steps) {
    // brackets: a property of an index signature cannot be read with a dot under strict options
    node = optional ? ctx.code`${node}?.[${ctx.lit(name)}]` : ctx.code`${node}[${ctx.lit(name)}]`
  }
  if (element.fallback === undefined) return node
  return ctx.code`${node} === undefined ? ${ctx.lit(element.fallback.value)} : ${node}`
}
