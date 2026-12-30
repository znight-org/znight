/**
 * `analyzeClass` of the cache extension (RFC 0017 §5): reads the `@Cacheable` and `@CacheEvict` methods
 * of a class, checks the method, the options and the key (ZNIGHT090), and stores what the generated
 * code needs ({@link CacheUse}).
 */
import type {
  AnalyzeContext,
  ArgInfo,
  ClassInfo,
  DecoratorInfo,
  Location,
  MethodInfo,
  ParameterInfo,
  StaticPrimitive,
  StaticValue,
  TypeInfo,
} from '@znight/compiler'
import type { CacheData, CacheUse, KeyElement, KeyStep } from './data.ts'
import type { CacheDefinition } from './definitions.ts'
import type { View } from './shapes.ts'

import { CACHE_OPTION_KEYS, Ids, INVALID_CACHE } from './constants.ts'
import { checkOptions, definitions, KEY_HINT, keyOf, lostValue, VALUE_HINTS, valuesOf } from './definitions.ts'
import { fingerprintOf } from './fingerprint.ts'
import {
  describeShape,
  keyProblem,
  mismatch,
  propertyNamesOf,
  stepInto,
  valueProblem,
  viewOf,
  withUndefined,
} from './shapes.ts'
import { closest, describeValue, didYouMean, elementLocation, isRecord, propertyLocation } from './values.ts'

type Context = AnalyzeContext<CacheData>

/** What a decorator says, once its arguments are read. */
interface Declared {
  readonly cache?: ArgInfo['ref']
  readonly definition?: CacheDefinition
  readonly options?: Readonly<Record<string, StaticValue>>
  /** The paths of `key`, `undefined` for the parameters of the method. */
  readonly paths?: readonly string[]
  readonly all: boolean
  /** The argument with the paths, for their locations. */
  readonly arg: ArgInfo
}

/** Analyses a class carrying at least one decorator of the extension. */
export function analyzeCacheClass(cls: ClassInfo, ctx: Context): void {
  for (const method of cls.methods) {
    const positions = new Map<string, number>()
    for (const decorator of method.decorators) {
      const { identity } = decorator
      if (identity !== Ids.Cacheable && identity !== Ids.CacheEvict) continue
      const index = positions.get(identity) ?? 0
      positions.set(identity, index + 1)
      const use = readUse(cls, method, decorator, identity, index, ctx)
      if (use !== undefined) ctx.store(use)
    }
  }
}

function readUse(
  cls: ClassInfo,
  method: MethodInfo,
  decorator: DecoratorInfo,
  identity: string,
  index: number,
  ctx: Context,
): CacheUse | undefined {
  // the compiler reports the decorators without call, on accessors, static and #private methods (ZNIGHT005)
  if (!decorator.called || method.kind !== 'method' || method.static || method.privateName) return undefined
  const reporter = new Reporter(ctx, `@${decorator.name} on ${cls.displayName}.${method.name}()`)
  if (identity === Ids.Cacheable && index > 0) {
    reporter.fail(decorator.location, 'a method has one cache', ['Keep one @Cacheable'])
    return undefined
  }
  const asynchronous = checkAsync(method, decorator, reporter)
  const declared = readArguments(decorator, identity, reporter, ctx)
  if (declared === undefined || !asynchronous) return undefined
  if (declared.options !== undefined && declared.options['codec'] === undefined) {
    const problem = method.returnType && valueProblem(viewOf({ returnOf: method }, ctx), ctx)
    if (problem !== undefined)
      reporter.fail(
        method.returnType === undefined ? method.location : decorator.location,
        lostValue('the cache', problem),
        VALUE_HINTS,
      )
  }
  const plan = declared.all ? undefined : readKey(method, declared, reporter, ctx)
  if (reporter.failed) return undefined
  const { cache, definition, options } = declared
  const values = options === undefined ? definition && valuesOf(definition, ctx) : viewOf({ returnOf: method }, ctx)
  const fingerprint = values && fingerprintOf(values)
  return {
    kind: 'use',
    cls,
    method: method.name,
    decorator: identity,
    index,
    ...(cache === undefined ? {} : { cache }),
    ...(definition?.name === undefined ? {} : { name: definition.name }),
    ...(options === undefined ? {} : { options }),
    ...(plan === undefined ? {} : { key: plan.elements }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
    typed: plan !== undefined && plan.typed && method.typeParameters.length === 0 && !isOverloaded(cls, method),
    location: decorator.location,
  }
}

/** Reports the problems of one decorator (ZNIGHT090). */
class Reporter {
  failed = false
  readonly #ctx: Context
  readonly #where: string

  constructor(ctx: Context, where: string) {
    this.#ctx = ctx
    this.#where = where
  }

  fail(location: Location, message: string, hints: readonly string[]): void {
    this.failed = true
    this.#ctx.report({
      code: INVALID_CACHE,
      severity: 'error',
      message: `${this.#where}: ${message}`,
      location,
      hints,
    })
  }

  /** Options reported by another function. */
  get where(): string {
    return this.#where
  }
}

// ------------------------------------------------------------------------------------------ method

/** Reads of a store are asynchronous: so is the method. An unknown result is left to TypeScript. */
function checkAsync(method: MethodInfo, decorator: DecoratorInfo, reporter: Reporter): boolean {
  if (method.generator) {
    reporter.fail(decorator.location, 'the method is a generator: its values are read once', [
      'Return an array: async findAll(): Promise<User[]>',
    ])
    return false
  }
  const type = method.returnType
  if (method.async || type === undefined || type.kind === 'opaque' || type.kind === 'typeParameter') return true
  reporter.fail(decorator.location, 'the method is synchronous: a cache is asynchronous', [
    'Make it async: the result becomes a Promise',
  ])
  return false
}

/** `true` when the class has overload signatures of the method: `Parameters<>` only sees the last one. */
function isOverloaded(cls: ClassInfo, method: MethodInfo): boolean {
  const { node } = cls.declaration
  if (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression') return false
  return node.body.body.some(
    member =>
      (member.type === 'MethodDefinition' || member.type === 'TSAbstractMethodDefinition') &&
      member.value.body === null &&
      !member.computed &&
      (member.key.type === 'Identifier' ? member.key.name : undefined) === method.name,
  )
}

// --------------------------------------------------------------------------------------- arguments

const EVICT_KEYS: readonly string[] = ['key', 'all']

/** `undefined` when invalid (reported here, or by the compiler for an argument that is not static). */
function readArguments(
  decorator: DecoratorInfo,
  identity: string,
  reporter: Reporter,
  ctx: Context,
): Declared | undefined {
  const [first, second] = decorator.args
  const evict = identity === Ids.CacheEvict
  if (first === undefined) {
    reporter.fail(decorator.location, 'the cache is missing', [
      evict
        ? '@CacheEvict(UserById)'
        : "@Cacheable(UserById), or @Cacheable({ ttl: '5m' }) for a cache of this method only",
    ])
    return undefined
  }
  if (first.ref !== undefined) {
    const definition = first.ref.identity === undefined ? undefined : definitions(ctx).get(first.ref.identity)
    const base = { cache: first.ref, ...(definition === undefined ? {} : { definition }) }
    if (second === undefined) return { ...base, all: false, arg: first }
    if (!second.evaluated) return undefined
    if (second.value === undefined) return { ...base, all: false, arg: first }
    return readKeyOptions(second, evict ? EVICT_KEYS : ['key'], base, reporter, ctx)
  }
  if (!first.evaluated) return undefined
  if (evict) {
    reporter.fail(first.location, `expected a cache, got ${describeValue(first.value)}`, [
      "Declare the cache to evict: export const UserById = createCache<[id: string], User>('users.by-id', { ttl: '5m' })",
    ])
    return undefined
  }
  if (!isRecord(first.value)) {
    reporter.fail(first.location, `expected a cache or options, got ${describeValue(first.value)}`, [
      "@Cacheable(UserById), or @Cacheable({ ttl: '5m' }) for a cache of this method only",
    ])
    return undefined
  }
  if (second !== undefined) {
    reporter.fail(second.location, "'key' goes with the other options of the cache", [
      "@Cacheable({ ttl: '5m', key: ['user.id'] })",
    ])
    return undefined
  }
  if (!checkOptions(reporter.where, first.value, first, [...CACHE_OPTION_KEYS, 'key'], ctx)) return undefined
  const { key, ...options } = first.value
  const paths = readPaths(first, key, reporter, ctx)
  return paths === false ? undefined : { options, ...(paths === undefined ? {} : { paths }), all: false, arg: first }
}

/** The options after the cache: `{ key }`, and `{ all: true }` for `@CacheEvict`. */
function readKeyOptions(
  arg: ArgInfo,
  keys: readonly string[],
  base: Pick<Declared, 'cache' | 'definition'>,
  reporter: Reporter,
  ctx: Context,
): Declared | undefined {
  const { value } = arg
  if (!isRecord(value)) {
    reporter.fail(arg.location, `the options must be an object, got ${describeValue(value)}`, ["{ key: ['user.id'] }"])
    return undefined
  }
  for (const key of Object.keys(value)) {
    if (keys.includes(key)) continue
    const declared = CACHE_OPTION_KEYS.includes(key)
    reporter.fail(
      propertyLocation(ctx.project, arg, key),
      declared ? `'${key}' is an option of createCache()` : `unknown option '${key}'${didYouMean(key, keys)}`,
      [
        declared
          ? 'Every method that uses the cache shares its options: set them where it is declared'
          : `Options: ${keys.join(', ')}. For a condition, call CacheManager in the method`,
      ],
    )
  }
  const { all, key } = value
  if (all !== undefined && all !== true) {
    reporter.fail(propertyLocation(ctx.project, arg, 'all'), `'all' must be true, got ${describeValue(all)}`, [
      '{ all: true } evicts every entry of the cache; leave it out to evict one',
    ])
  }
  if (all !== undefined && key !== undefined) {
    reporter.fail(propertyLocation(ctx.project, arg, 'key'), "'key' and 'all' exclude each other", [
      'Evict one entry with key, or every entry with all: true',
    ])
  }
  if (reporter.failed) return undefined
  const paths = readPaths(arg, key, reporter, ctx)
  return paths === false ? undefined : { ...base, ...(paths === undefined ? {} : { paths }), all: all === true, arg }
}

const PATH = /^[\p{ID_Start}$_][\p{ID_Continue}$]*(\.[\p{ID_Start}$_][\p{ID_Continue}$]*)*$/u

/** The paths of `key`; `undefined` without key, `false` when invalid (reported). */
function readPaths(
  arg: ArgInfo,
  key: StaticValue,
  reporter: Reporter,
  ctx: Context,
): readonly string[] | undefined | false {
  if (key === undefined) return undefined
  if (!Array.isArray(key)) {
    reporter.fail(
      propertyLocation(ctx.project, arg, 'key'),
      `'key' must be an array of paths, got ${describeValue(key)}`,
      [typeof key === 'string' ? `key: ['${key}']` : "key: ['user.id']: a parameter, or a property of a parameter"],
    )
    return false
  }
  const paths = key as readonly StaticValue[]
  let valid = true
  for (const [index, path] of paths.entries()) {
    if (typeof path === 'string' && PATH.test(path)) continue
    valid = false
    reporter.fail(elementLocation(ctx.project, arg, 'key', index), `invalid path ${describeValue(path)} in 'key'`, [
      "A path is a parameter ('id'), or a property of a parameter ('user.id')",
    ])
  }
  return valid ? (paths as readonly string[]) : false
}

// --------------------------------------------------------------------------------------------- key

interface KeyPlan {
  readonly elements: readonly KeyElement[]
  readonly typed: boolean
}

function readKey(method: MethodInfo, declared: Declared, reporter: Reporter, ctx: Context): KeyPlan | undefined {
  return declared.paths === undefined
    ? readParameters(method, declared, reporter, ctx)
    : readPathKey(method, declared.paths, declared, reporter, ctx)
}

/** Without `key`, the parameters are the key. Their types are compared with it by TypeScript. */
function readParameters(method: MethodInfo, declared: Declared, reporter: Reporter, ctx: Context): KeyPlan {
  const elements: KeyElement[] = []
  for (const param of method.params) {
    const problem = keyProblem(viewOf({ parameter: param }, ctx), ctx)
    if (problem !== undefined) {
      reporter.fail(param.typeLocation, `the parameter '${param.name}' cannot be part of a key: it is ${problem}`, [
        `Name what identifies the entry: ${example(method, declared, ctx)}`,
        KEY_HINT,
      ])
    }
    elements.push(elementOf(param, [], param.rest))
  }
  return { elements, typed: true }
}

/** `{ key: ['id'] }`, with what identifies the entry in the parameters, as far as their types tell. */
function example(method: MethodInfo, declared: Declared, ctx: Context): string {
  const paths = method.params.flatMap(param => {
    const view = viewOf({ parameter: param }, ctx)
    if (keyProblem(view, ctx) === undefined) return [param.name]
    return propertyNamesOf(view).includes('id') ? [`${param.name}.id`] : []
  })
  const key = `key: [${(paths.length === 0 ? ['user.id'] : paths).map(path => `'${path}'`).join(', ')}]`
  return declared.options === undefined ? `{ ${key} } after the cache` : `{ ttl: ..., ${key} }`
}

function readPathKey(
  method: MethodInfo,
  paths: readonly string[],
  declared: Declared,
  reporter: Reporter,
  ctx: Context,
): KeyPlan {
  const elements: KeyElement[] = []
  const views: (View | undefined)[] = []
  let typed = true
  for (const [index, path] of paths.entries()) {
    const location = elementLocation(ctx.project, declared.arg, 'key', index)
    const read = readPath(method, path, location, reporter, ctx)
    views.push(read?.view)
    if (read === undefined) continue
    elements.push(read.element)
    typed &&= read.typed
    const problem = read.view && keyProblem(read.view, ctx)
    if (problem !== undefined) {
      reporter.fail(location, `'${path}' cannot be part of a key: it is ${problem}`, [KEY_HINT])
    }
  }
  if (!reporter.failed) compareWithCache(paths, views, declared, reporter, ctx)
  return { elements, typed }
}

function readPath(
  method: MethodInfo,
  path: string,
  location: Location,
  reporter: Reporter,
  ctx: Context,
): { readonly element: KeyElement; readonly view: View | undefined; readonly typed: boolean } | undefined {
  const [root, ...names] = path.split('.') as [string, ...string[]]
  const param = method.params.find(candidate => candidate.name === root && !isDestructured(candidate, ctx))
  if (param === undefined) {
    const destructured = method.params.find(candidate => isDestructured(candidate, ctx))
    if (destructured !== undefined) {
      reporter.fail(
        location,
        `'${root}' is not a parameter of the method: parameter ${destructured.index + 1} is destructured`,
        [`Give the parameter a name, and read the property from it: key: ['input.${root}']`],
      )
      return undefined
    }
    reporter.fail(location, `'${root}' is not a parameter of the method${suggestion(path, method, ctx)}`, [
      method.params.length === 0
        ? 'The method has no parameter: remove key'
        : `Parameters: ${method.params.map(candidate => candidate.name).join(', ')}`,
    ])
    return undefined
  }
  let view: View | undefined = viewOf({ parameter: param }, ctx)
  if (param.optional || (param.hasDefault && staticDefault(param) === undefined)) view = withUndefined(view)
  const steps: KeyStep[] = []
  let typed = true
  let container = root
  for (const name of names) {
    if (view === undefined) {
      steps.push({ name, optional: true })
      continue
    }
    const step = stepInto(view, name, ctx)
    if (step.kind === 'missing') {
      const near = closest(name, step.properties)
      reporter.fail(
        location,
        `${step.message.replace(/^it /, `'${container}' `)}${near === undefined ? '' : ` (did you mean '${near}'?)`}, in the path '${path}'`,
        [
          step.properties.length === 0
            ? "A path is a parameter ('id'), or a property of a parameter ('user.id')"
            : `Properties: ${step.properties.join(', ')}`,
        ],
      )
      return undefined
    }
    if (step.kind === 'unknown') {
      typed &&= !step.untyped
      steps.push({ name, optional: true })
      view = undefined
      continue
    }
    steps.push({ name, optional: step.nullable })
    view = step.view !== undefined && step.nullable ? withUndefined(step.view) : step.view
    container += `.${name}`
  }
  return { element: elementOf(param, steps, false), view, typed }
}

/** `save({ id }: User)`: the parameter has no name of its own. */
function isDestructured(param: ParameterInfo, ctx: Context): boolean {
  const { file, start } = param.location
  return /^[[{]/.test(ctx.project.getFile(file)?.text.slice(start, start + 1) ?? '')
}

/** `userId` for `save(user: User)`: ` (did you mean 'user.id'?)`. */
function suggestion(path: string, method: MethodInfo, ctx: Context): string {
  const wanted = path.replaceAll('.', '').toLowerCase()
  const candidates = method.params.flatMap(param =>
    propertyNamesOf(viewOf({ parameter: param }, ctx)).map(name => ({ name, path: `${param.name}.${name}` })),
  )
  const found =
    candidates.find(candidate => candidate.path.replace('.', '').toLowerCase() === wanted) ??
    candidates.find(candidate => candidate.name.toLowerCase() === wanted)
  if (found !== undefined) return ` (did you mean '${found.path}'?)`
  return didYouMean(
    path,
    method.params.map(param => param.name),
  )
}

/** The paths against `K`: TypeScript does not see them. */
function compareWithCache(
  paths: readonly string[],
  views: readonly (View | undefined)[],
  { definition, arg }: Declared,
  reporter: Reporter,
  ctx: Context,
): void {
  const tuple = definition && keyOf(definition, ctx)
  if (definition === undefined || tuple === undefined) return
  const { items, minItems, rest } = tuple
  const cache = definition.info.name
  if (paths.length < minItems || (rest === undefined && paths.length > items.length)) {
    const expected = minItems === items.length ? `${minItems}` : `${minItems} to ${items.length}`
    reporter.fail(
      propertyLocation(ctx.project, arg, 'key'),
      `'key' has ${paths.length} path${paths.length === 1 ? '' : 's'}, and the key of ${cache} has ${rest === undefined ? expected : `at least ${minItems}`} element${expected === '1' ? '' : 's'}`,
      [`${cache} is a cache with the key ${ctx.types.format(definition.info.typeArgs[0] as TypeInfo)}`],
    )
    return
  }
  for (const [index, view] of views.entries()) {
    const target = items[index] ?? rest
    if (view === undefined || target === undefined) continue
    const found = mismatch(view, target)
    if (found === undefined) continue
    reporter.fail(
      elementLocation(ctx.project, arg, 'key', index),
      `'${paths[index]}' may be ${found}, and the key of ${cache} has ${describeShape(target)} there`,
      ['The entry would never be the one that the other methods use'],
    )
  }
}

function elementOf(param: ParameterInfo, steps: readonly KeyStep[], spread: boolean): KeyElement {
  const fallback = staticDefault(param)
  return {
    param: param.index,
    rest: param.rest,
    spread,
    steps,
    ...(fallback === undefined || steps.length > 0 ? {} : { fallback }),
  }
}

/** The default value of a parameter, when it is a static primitive. */
function staticDefault(param: ParameterInfo): { readonly value: StaticPrimitive } | undefined {
  const { initializer } = param
  if (initializer?.evaluated !== true) return undefined
  const { value } = initializer
  if (value === undefined || (typeof value === 'object' && value !== null)) return undefined
  return { value: value as StaticPrimitive }
}
