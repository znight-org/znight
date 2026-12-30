/**
 * The caches of the scanned files: every top-level `const X = createCache<K, V>(name, options)`.
 * Read once per compile; {@link checkDefinitions} reports what is wrong with them (ZNIGHT090).
 */
import type { AnalyzeContext, ArgInfo, DefinitionInfo, Location, StaticValue, ValidateContext } from '@znight/compiler'
import type { ShapeContext, TupleView, View } from './shapes.ts'

import { checkDuration } from '@znight/core'

import { nameProblem } from '../names.ts'
import { CACHE_OPTION_KEYS, compareStrings, Ids, INVALID_CACHE } from './constants.ts'
import { keyProblem, tupleOf, valueProblem, viewOf } from './shapes.ts'
import { describeValue, didYouMean, isRecord, propertyLocation, propertyNames, propertyValue } from './values.ts'

type Context = Pick<AnalyzeContext | ValidateContext, 'project' | 'types' | 'classInfo' | 'report' | 'definitionsOf'>

/** A cache declared with `createCache()`. */
export interface CacheDefinition {
  readonly info: DefinitionInfo
  /** `undefined` when it is not static, or invalid. */
  readonly name: string | undefined
  readonly nameLocation: Location
}

/** `K`, when it is written and can be read as a tuple. */
export function keyOf({ info }: CacheDefinition, ctx: ShapeContext): TupleView | undefined {
  return info.typeArgs[0] === undefined ? undefined : tupleOf({ definition: info, typeArgument: 0 }, ctx)
}

/** `V`, when it is written. */
export function valuesOf({ info }: CacheDefinition, ctx: ShapeContext): View | undefined {
  return info.typeArgs[1] === undefined ? undefined : viewOf({ definition: info, typeArgument: 1 }, ctx)
}

const DEFINITIONS = new WeakMap<readonly DefinitionInfo[], ReadonlyMap<string, CacheDefinition>>()

/** The caches by identity of their constant, sorted by identity. */
export function definitions(ctx: Pick<Context, 'definitionsOf'>): ReadonlyMap<string, CacheDefinition> {
  const infos = ctx.definitionsOf(Ids.createCache)
  let found = DEFINITIONS.get(infos)
  if (found === undefined) {
    found = new Map(infos.map(info => [info.identity, read(info)]))
    DEFINITIONS.set(infos, found)
  }
  return found
}

function read(info: DefinitionInfo): CacheDefinition {
  const arg = info.args[0]
  const name = arg?.evaluated === true && nameProblem(arg.value) === undefined ? (arg.value as string) : undefined
  return { info, name, nameLocation: arg?.location ?? info.call }
}

/** Checks the declarations. The names are compared in `validate`, with those of the methods. */
export function checkDefinitions(ctx: Context): void {
  for (const definition of definitions(ctx).values()) {
    checkName(definition, ctx)
    checkDeclaredOptions(definition, ctx)
    checkTypes(definition, ctx)
  }
}

function checkName({ info }: CacheDefinition, ctx: Context): void {
  const arg = info.args[0]
  if (arg === undefined) return // does not type-check
  const hint = "Write the name in the call: createCache('users.by-id', { ttl: '5m' })"
  if (!arg.evaluated) {
    report(ctx, arg.location, `The name of the cache ${info.name} is not static`, [hint])
    return
  }
  const problem = nameProblem(arg.value)
  if (problem === undefined) return
  report(
    ctx,
    arg.location,
    `The name of the cache ${info.name} is invalid (${describeValue(arg.value)}): ${problem.message}`,
    [problem.hint],
  )
}

function checkDeclaredOptions({ info }: CacheDefinition, ctx: Context): void {
  const arg = info.args[1]
  if (arg === undefined) return // does not type-check
  const where = `The cache ${info.name}`
  if (arg.evaluated && isRecord(arg.value)) {
    checkOptions(where, arg.value, arg, CACHE_OPTION_KEYS, ctx)
    return
  }
  // a codec made by a call (`codec: superjson()`) is fine: what must be static is the time to live
  const names = propertyNames(arg)
  const ttl = propertyValue(arg, 'ttl')
  const file = ctx.project.getFile(arg.location.file)
  if (names === undefined || file === undefined || ttl === undefined) {
    if (names !== undefined && ttl === undefined) checkOptions(where, {}, arg, CACHE_OPTION_KEYS, ctx)
    else {
      report(ctx, arg.location, `The time to live of the cache ${info.name} cannot be read`, [
        "Write the options in the call: createCache('users.by-id', { ttl: '5m', codec })",
      ])
    }
    return
  }
  const options: Record<string, StaticValue> = {}
  for (const name of names) options[name] = undefined
  const result = ctx.project.evaluate({ file }, ttl, { refs: 'none' })
  if (result.kind !== 'value') {
    const message = `The time to live of the cache ${info.name} is not static`
    report(ctx, propertyLocation(ctx.project, arg, 'ttl'), message, [STATIC_TTL])
    return
  }
  options['ttl'] = result.value
  checkOptions(where, options, arg, CACHE_OPTION_KEYS, ctx)
}

const STATIC_TTL =
  "What depends on the environment goes through the plugin: CachePlugin.configure({ caches: { 'users.by-id': { ttl: config.userTtl } } })"

/** Unknown options, `ttl` and `nullish` (ZNIGHT090). `keys`: the options that this place accepts. */
export function checkOptions(
  where: string,
  options: Readonly<Record<string, StaticValue>>,
  arg: ArgInfo,
  keys: readonly string[],
  ctx: Pick<Context, 'project' | 'report'>,
): boolean {
  let valid = true
  const fail = (key: string, message: string, hints: readonly string[]): void => {
    valid = false
    report(ctx, propertyLocation(ctx.project, arg, key), `${where}: ${message}`, hints)
  }
  for (const key of Object.keys(options)) {
    if (keys.includes(key)) continue
    fail(key, `unknown option '${key}'${didYouMean(key, keys)}`, [`Options: ${keys.join(', ')}`])
  }
  const { ttl, nullish } = options
  if (ttl === undefined) {
    fail('ttl', "'ttl' is required", ["Give the entries a time to live: { ttl: '5m' }"])
  } else {
    const duration = checkDuration(ttl)
    if (!duration.ok) fail('ttl', `'ttl': ${duration.message}`, duration.hint === undefined ? [] : [duration.hint])
    else if (duration.ms === 0) fail('ttl', "'ttl' must be longer than 0", ["{ ttl: '5m' }"])
  }
  if (nullish !== undefined && typeof nullish !== 'boolean') {
    fail('nullish', `'nullish' must be a boolean, got ${describeValue(nullish)}`, [
      '{ nullish: false } does not keep the null and undefined results',
    ])
  }
  return valid
}

function checkTypes(definition: CacheDefinition, ctx: Context): void {
  const { info } = definition
  const tuple = keyOf(definition, ctx)
  const elements = tuple === undefined ? [] : [...tuple.items, ...(tuple.rest === undefined ? [] : [tuple.rest])]
  for (const [index, element] of elements.entries()) {
    const problem = keyProblem(element, ctx)
    if (problem === undefined) continue
    report(ctx, info.location, `Element ${index + 1} of the key of the cache ${info.name} cannot be ${problem}`, [
      KEY_HINT,
    ])
  }
  const values = valuesOf(definition, ctx)
  if (values === undefined || hasCodec(info)) return
  const problem = valueProblem(values, ctx)
  if (problem !== undefined) report(ctx, info.location, lostValue(`The cache ${info.name}`, problem), VALUE_HINTS)
}

/** Hint on the keys. */
export const KEY_HINT =
  'A key is made of strings, numbers, booleans, bigints, dates, null, undefined, arrays and plain objects'

/** Message about a value that does not survive a store that keeps strings. */
export function lostValue(where: string, problem: string): string {
  return `${where} holds ${problem}: a shared store cannot give it back`
}

/** Hints of {@link lostValue}. */
export const VALUE_HINTS: readonly string[] = [
  'Cache plain data, and build the object from it after the call',
  'Or say how it is written: codec: { encode: value => string, decode: text => value }',
]

function hasCodec(info: DefinitionInfo): boolean {
  const arg = info.args[1]
  if (arg === undefined) return false
  if (arg.evaluated && isRecord(arg.value)) return arg.value['codec'] !== undefined
  // options that cannot be read may have one
  return propertyNames(arg)?.includes('codec') ?? true
}

function report(ctx: Pick<Context, 'report'>, location: Location, message: string, hints: readonly string[]): void {
  ctx.report({ code: INVALID_CACHE, severity: 'error', message, location, hints })
}

/** Sorts by name, then identity. */
export function byName(
  a: { readonly name: string | undefined; readonly id: string },
  b: { readonly name: string | undefined; readonly id: string },
): number {
  return compareStrings(a.name ?? '', b.name ?? '') || compareStrings(a.id, b.id)
}
