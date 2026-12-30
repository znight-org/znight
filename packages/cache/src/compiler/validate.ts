/**
 * `validate` of the cache extension (RFC 0017 §5): checks that need every cache of the application or
 * the bound graph. The declarations (ZNIGHT090), the names used twice, `@Cacheable` on a class that
 * lives in a request, and the evictions of a cache that nothing fills (warning). It also gathers what
 * `generate` needs, which has no access to the declarations.
 */
import type { GraphEdge, Location, ProviderNode, ValidateContext } from '@znight/compiler'
import type { CacheData, CacheUse } from './data.ts'

import { nameProblem } from '../names.ts'
import { compareStrings, Ids, INVALID_CACHE } from './constants.ts'
import { checkDefinitions, definitions, valuesOf } from './definitions.ts'
import { fingerprintOf } from './fingerprint.ts'

type Context = ValidateContext<CacheData>

/** A use of a decorator by a provider. A decorated base class gives one per subclass. */
export interface ProviderUse {
  readonly provider: ProviderNode
  readonly use: CacheUse
}

/** An exported cache of the scanned files. */
export interface DeclaredCache {
  readonly identity: string
  readonly name: string
  /** Fingerprint of the type of its values. */
  readonly fingerprint: string | undefined
}

/** The exported caches of the scanned files, for `generate`. */
export interface CacheModel {
  readonly declared: readonly DeclaredCache[]
}

const MODELS = new WeakMap<object, CacheModel>()

/** The model of `validate`; empty when the application was not validated. */
export function modelOf(graph: { readonly extensions: object }): CacheModel {
  return MODELS.get(graph.extensions) ?? { declared: [] }
}

/** Name of the cache of a `@Cacheable({ ttl })` method. */
export function inlineName(provider: ProviderNode, method: string): string {
  return `${provider.displayName}.${method}`
}

/** Graph-wide checks. */
export function validateCaches(ctx: Context): void {
  checkDefinitions(ctx)
  const declared: DeclaredCache[] = []
  for (const [identity, definition] of definitions(ctx)) {
    const { info, name } = definition
    if (!info.exported || name === undefined) continue
    const values = valuesOf(definition, ctx)
    declared.push({ identity, name, fingerprint: values && fingerprintOf(values) })
  }
  MODELS.set(ctx.graph.extensions, { declared })
  const uses = providerUses(ctx.graph.providers, ctx.stored)
  checkNames(uses, ctx)
  checkScopes(uses, ctx)
  checkEvictions(ctx)
}

/** The uses of each provider, in the order of the graph. */
export function providerUses(providers: readonly ProviderNode[], stored: readonly CacheData[]): ProviderUse[] {
  const byMethod = new Map<string, CacheUse[]>()
  for (const use of stored) {
    const key = `${use.cls.identity}.${use.method}`
    const list = byMethod.get(key)
    if (list === undefined) byMethod.set(key, [use])
    else list.push(use)
  }
  if (byMethod.size === 0) return []
  return providers.flatMap(provider =>
    provider.interceptors.flatMap(({ declaredBy, method }) =>
      (byMethod.get(`${declaredBy}.${method}`) ?? []).map(use => ({ provider, use })),
    ),
  )
}

function checkNames(uses: readonly ProviderUse[], ctx: Context): void {
  const names = new Map<string, { readonly id: string; readonly location: Location; readonly what: string }>()
  // the declaration of a cache, then each of its uses, claim the same name
  const refused = new Set<string>()
  const claim = (name: string, id: string, location: Location, what: string, hint: string): void => {
    const first = names.get(name)
    if (first === undefined) {
      names.set(name, { id, location, what })
      return
    }
    if (first.id === id || refused.has(id)) return
    refused.add(id)
    ctx.report({
      code: INVALID_CACHE,
      severity: 'error',
      message: `Two caches are named '${name}': ${first.what} and ${what}`,
      location,
      hints: [hint],
      related: [{ message: 'The other one', location: first.location }],
    })
  }
  const rename = 'Their entries would mix: rename one of them'
  for (const [identity, { info, name, nameLocation }] of definitions(ctx)) {
    if (name !== undefined) claim(name, identity, nameLocation, info.name, rename)
  }
  for (const { provider, use } of uses) {
    if (use.cache !== undefined) {
      // a cache of a compiled library
      if (use.name !== undefined)
        claim(use.name, use.cache.identity ?? use.cache.text, use.location, use.cache.name, rename)
      continue
    }
    const name = inlineName(provider, use.method)
    const declare = `Declare the cache with a name of its own: createCache('...', { ttl: ... })`
    const problem = nameProblem(name)
    if (problem === undefined) {
      claim(name, `${provider.token}.${use.method}`, use.location, `the one of ${name}()`, declare)
    } else {
      ctx.report({
        code: INVALID_CACHE,
        severity: 'error',
        message: `The method ${name} cannot name a cache: ${problem.message}`,
        location: use.location,
        hints: [declare],
      })
    }
  }
}

/** Edges followed when an instance is created. */
const INSTANTIATING: ReadonlySet<GraphEdge['kind']> = new Set([
  'dependency',
  'multi',
  'optional',
  'factory',
  'interceptor',
])

/** The instance of a request-scoped class holds data of the request, which the cache gives to others. */
function checkScopes(uses: readonly ProviderUse[], ctx: Context): void {
  const reported = new Set<string>()
  for (const { provider, use } of uses) {
    if (use.decorator !== Ids.Cacheable || reported.has(provider.token)) continue
    const reached = provider.scope === 'transient' ? requestScopedBelow(provider.token, ctx) : undefined
    if (provider.scope !== 'request' && reached === undefined) continue
    reported.add(provider.token)
    ctx.report({
      code: INVALID_CACHE,
      severity: 'error',
      message: `@Cacheable on ${provider.displayName}.${use.method}(): ${
        reached === undefined
          ? `${provider.displayName} is request-scoped`
          : `${provider.displayName} depends on ${reached}, which is request-scoped`
      }, and its result would be served to other requests`,
      location: use.location,
      hints: [
        'Move the method to a singleton, and pass what it needs from the request as parameters: they are part of the key',
      ],
    })
  }
}

function requestScopedBelow(token: string, ctx: Context): string | undefined {
  const scopes = new Map<string, { readonly scope: string; readonly displayName: string }>()
  for (const node of [...ctx.graph.providers, ...ctx.graph.externals]) scopes.set(node.token, node)
  const seen = new Set([token])
  const queue = [token]
  for (let index = 0; index < queue.length; index++) {
    for (const edge of ctx.graph.edges) {
      if (edge.from !== queue[index] || !INSTANTIATING.has(edge.kind) || seen.has(edge.to)) continue
      const node = scopes.get(edge.to)
      if (node?.scope === 'request') return node.displayName
      seen.add(edge.to)
      if (node?.scope === 'transient') queue.push(edge.to)
    }
  }
  return undefined
}

/** `@CacheEvict` of a cache that no method fills. `CacheManager` may fill any. */
function checkEvictions(ctx: Context): void {
  if (ctx.options.library || ctx.graph.externals.some(external => external.token === Ids.CacheManager)) return
  const known = definitions(ctx)
  const filled = new Set(ctx.stored.filter(use => use.decorator === Ids.Cacheable).map(use => use.cache?.identity))
  const evictions = ctx.stored
    .filter(use => use.decorator === Ids.CacheEvict)
    .sort((a, b) => compareStrings(a.location.file, b.location.file) || a.location.start - b.location.start)
  for (const use of evictions) {
    const identity = use.cache?.identity
    if (identity === undefined || filled.has(identity) || !known.has(identity)) continue
    ctx.report({
      code: INVALID_CACHE,
      severity: 'warning',
      message: `${use.cls.displayName}.${use.method}() evicts ${use.cache?.name}, which no method fills`,
      location: use.location,
      hints: [`Add @Cacheable(${use.cache?.text}) to the method that reads the value, or remove this eviction`],
    })
  }
}
