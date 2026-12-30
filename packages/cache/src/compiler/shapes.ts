/**
 * What the compiler knows about the types of keys and values (RFC 0017 §5), read from their shapes
 * (`ctx.types.shape`). Every function here is conservative: it reports a problem only when it is
 * certain, and what cannot be read (`unknown`, a type parameter, an unresolved import) is never one.
 */
import type {
  ClassInfo,
  NamedShape,
  Project,
  Shape,
  ShapeOptions,
  ShapeResult,
  ShapeTarget,
  TypeHelpers,
} from '@znight/compiler'

/** What the functions of this module need: the analyze and the validate contexts have it. */
export interface ShapeContext {
  readonly project: Project
  readonly types: TypeHelpers
  classInfo(identity: string): ClassInfo | undefined
}

/** A shape and the named declarations it refers to. */
export interface View {
  readonly shape: Shape
  readonly named: ShapeResult['named']
}

/** Global types that a shared store writes with a codec: their type arguments are read instead. */
const KEPT_BY_CODECS: ReadonlySet<string> = new Set([
  'globalThis#Map',
  'globalThis#Set',
  'globalThis#ReadonlyMap',
  'globalThis#ReadonlySet',
])

/** Streams and files, which a shape shows like bytes: kept apart from them. */
const STREAMS: readonly string[] = [
  'globalThis#ReadableStream',
  'globalThis#Blob',
  'globalThis#File',
  'node:stream#Readable',
  'node:stream#Duplex',
  'node:stream#Transform',
  'node:stream/web#ReadableStream',
  'node:buffer#Blob',
  'node:buffer#File',
]

const OPTIONS: ShapeOptions = Object.freeze({
  members: 'instance',
  jsdoc: false,
  keep: Object.freeze([...KEPT_BY_CODECS, ...STREAMS]),
})

/** The shape of a type annotation. */
export function viewOf(target: ShapeTarget, ctx: ShapeContext): View {
  const { root, named } = ctx.types.shape(target, OPTIONS)
  return { shape: root, named }
}

/** The elements of a tuple. */
export interface TupleView {
  readonly items: readonly View[]
  readonly minItems: number
  readonly rest: View | undefined
}

/** The shapes of the elements of a key type, `undefined` when it is not a tuple that can be read. */
export function tupleOf(target: ShapeTarget, ctx: ShapeContext): TupleView | undefined {
  const { shape, named } = resolve(viewOf(target, ctx))
  if (shape.kind !== 'tuple') return undefined
  return {
    items: shape.items.map((item, index) =>
      index < shape.minItems ? { shape: item, named } : withUndefined({ shape: item, named }),
    ),
    minItems: shape.minItems,
    rest: shape.rest === undefined ? undefined : { shape: shape.rest, named },
  }
}

/** The type of an optional parameter, property or element. */
export function withUndefined(view: View): View {
  return { shape: { kind: 'union', members: [view.shape, { kind: 'undefined' }] }, named: view.named }
}

/** Follows the names of declarations down to their structure. */
function resolve(view: View): View & { readonly declaration: NamedShape | undefined } {
  let { shape } = view
  let declaration: NamedShape | undefined
  const seen = new Set<string>()
  while (shape.kind === 'named' && !seen.has(shape.key)) {
    seen.add(shape.key)
    const found = view.named.get(shape.key)
    if (found === undefined) break
    declaration = found
    shape = found.shape
  }
  return { shape, named: view.named, declaration }
}

/** The members of a union, names followed; one member for anything else. */
function membersOf(view: View): readonly ReturnType<typeof resolve>[] {
  const resolved = resolve(view)
  if (resolved.shape.kind !== 'union') return [resolved]
  return resolved.shape.members.flatMap(member => membersOf({ shape: member, named: view.named }))
}

// ------------------------------------------------------------------------------------------- paths

/** Result of {@link stepInto}. */
export type Step =
  /** The property exists. `view` is `undefined` when its type cannot be read. */
  | { readonly kind: 'found'; readonly view: View | undefined; readonly nullable: boolean }
  /** The type is not known enough to tell. `untyped`: reading the property would not type-check. */
  | { readonly kind: 'unknown'; readonly untyped: boolean }
  | { readonly kind: 'missing'; readonly message: string; readonly properties: readonly string[] }

/**
 * Reads the property `name` of a type. `nullable` tells that the container itself may be `null` or
 * `undefined`, so that the generated code uses `?.`.
 */
export function stepInto(view: View, name: string, ctx: ShapeContext): Step {
  const members = membersOf(view)
  const containers = members.filter(member => !isNullish(member.shape))
  const nullable = containers.length < members.length
  if (containers.length === 0) {
    return { kind: 'missing', message: `it has no property '${name}': it is always empty`, properties: [] }
  }
  const steps = containers.map(container => propertyOf(container, name, ctx))
  const missing = steps.filter(step => step.kind === 'missing')
  if (missing.length === steps.length) return missing[0] as Step
  // a property that only some members of a union have: legal in no type-checked code
  if (missing.length > 0) return { kind: 'unknown', untyped: true }
  const unknown = steps.find(step => step.kind === 'unknown')
  if (unknown !== undefined) return unknown
  const views = steps.map(step => (step as Extract<Step, { kind: 'found' }>).view)
  if (views.length === 1) return { kind: 'found', view: views[0], nullable }
  if (views.includes(undefined)) return { kind: 'found', view: undefined, nullable }
  return {
    kind: 'found',
    view: { shape: { kind: 'union', members: views.map(item => (item as View).shape) }, named: view.named },
    nullable,
  }
}

function propertyOf(container: ReturnType<typeof resolve>, name: string, ctx: ShapeContext): Step {
  const { shape, named, declaration } = container
  switch (shape.kind) {
    case 'object': {
      const property = shape.properties.find(candidate => candidate.name === name)
      if (property !== undefined) {
        const own = { shape: property.shape, named }
        return { kind: 'found', view: property.optional ? withUndefined(own) : own, nullable: false }
      }
      if (shape.additional !== undefined) {
        return { kind: 'found', view: withUndefined({ shape: shape.additional, named }), nullable: false }
      }
      const members = declaration === undefined ? undefined : declaredMembers(declaration, ctx)
      if (members?.methods.includes(name)) return missing(`'${name}' is a method of ${declaration?.name}`)
      if (members?.hidden.includes(name)) return missing(`'${name}' is not public in ${declaration?.name}`)
      if (members !== undefined && !members.complete) return { kind: 'unknown', untyped: false }
      return missing(
        declaration === undefined ? `it has no property '${name}'` : `${declaration.name} has no property '${name}'`,
        shape.properties.map(candidate => candidate.name),
      )
    }
    case 'intersection': {
      const steps = shape.members.map(member => stepInto({ shape: member, named }, name, ctx))
      const found = steps.find(step => step.kind === 'found') ?? steps.find(step => step.kind === 'unknown')
      return found ?? (steps[0] as Step)
    }
    case 'array':
    case 'tuple':
    case 'string':
      if (name === 'length') {
        return { kind: 'found', view: { shape: { kind: 'number' }, named }, nullable: false }
      }
      return missing(`${article(shape.kind)} has no property '${name}'`)
    case 'number':
    case 'boolean':
    case 'bigint':
      return missing(`${article(shape.kind)} has no property '${name}'`)
    case 'literal':
      return missing(`${JSON.stringify(shape.value)} has no property '${name}'`)
    case 'unknown':
      return { kind: 'unknown', untyped: true }
    default:
      return { kind: 'unknown', untyped: false }
  }
}

function missing(message: string, properties: readonly string[] = []): Step {
  return { kind: 'missing', message, properties }
}

/** The property names of a parameter type, for "did you mean" hints. */
export function propertyNamesOf(view: View): readonly string[] {
  return membersOf(view).flatMap(member =>
    member.shape.kind === 'object' ? member.shape.properties.map(property => property.name) : [],
  )
}

// ----------------------------------------------------------------------------------- keys and values

/** Why no value of this type can be part of a key (`an AbortSignal`), `undefined` when some can. */
export function keyProblem(view: View, ctx: ShapeContext): string | undefined {
  return problemOf(view, ctx, 'key', new Set())
}

/** Why a store that keeps strings loses a value of this type, `undefined` when it does not. */
export function valueProblem(view: View, ctx: ShapeContext): string | undefined {
  return problemOf(view, ctx, 'value', new Set())
}

function problemOf(view: View, ctx: ShapeContext, role: 'key' | 'value', seen: Set<string>): string | undefined {
  const inside = (shape: Shape | undefined): string | undefined =>
    shape === undefined ? undefined : problemOf({ shape, named: view.named }, ctx, role, seen)
  const first = (shapes: readonly Shape[]): string | undefined => {
    for (const shape of shapes) {
      const problem = inside(shape)
      if (problem !== undefined) return problem
    }
    return undefined
  }
  const { shape } = view
  switch (shape.kind) {
    case 'named': {
      if (seen.has(shape.key)) return undefined
      seen.add(shape.key)
      const declaration = view.named.get(shape.key)
      if (declaration === undefined) return undefined
      const methods = declaredMembers(declaration, ctx)?.methods ?? []
      if (methods.length > 0) {
        const { name } = declaration
        const what = declaration.declaration === 'class' ? `an instance of ${name}` : withArticle(name)
        return `${what}, which has methods (${methods[0]}())`
      }
      return inside(declaration.shape)
    }
    case 'array':
      return inside(shape.items)
    case 'tuple':
      return first(shape.rest === undefined ? shape.items : [...shape.items, shape.rest])
    case 'object':
      return first([
        ...shape.properties.map(property => property.shape),
        ...(shape.additional ? [shape.additional] : []),
      ])
    case 'union':
    case 'intersection':
      return first(shape.members)
    case 'reference':
      if (!KEPT_BY_CODECS.has(shape.identity)) return withArticle(shape.name)
      return role === 'key' ? `a ${shape.name}` : first(shape.typeArgs)
    case 'binary':
      return role === 'key' ? 'binary data' : undefined
    case 'url':
      return 'a URL'
    case 'opaque':
      if (shape.reason === 'function') return 'a function'
      if (shape.reason === 'symbol') return 'a symbol'
      return shape.reason === 'non-json' ? withArticle(shape.text) : undefined
    default:
      return undefined
  }
}

/** Kinds of plain values, to compare the type of a path with the type of a key element. */
type Family = 'string' | 'number' | 'boolean' | 'bigint' | 'date' | 'null' | 'undefined' | 'array' | 'object'

/**
 * What `source` may hold and `target` certainly never does (`a number`), `undefined` when every value
 * may fit. Only the kinds are compared: `string` fits `'a' | 'b'`, any object fits any other.
 */
export function mismatch(source: View, target: View): string | undefined {
  const accepted = new Set<Family>()
  for (const member of membersOf(target)) {
    const family = familyOf(member.shape)
    if (family === undefined) return undefined
    accepted.add(family)
  }
  for (const member of membersOf(source)) {
    const family = familyOf(member.shape)
    if (family !== undefined && !accepted.has(family)) return article(family)
  }
  return undefined
}

function familyOf(shape: Shape): Family | undefined {
  switch (shape.kind) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'bigint':
    case 'date':
    case 'null':
    case 'undefined':
    case 'array':
    case 'object':
      return shape.kind
    case 'literal':
      return typeof shape.value as 'string' | 'number' | 'boolean'
    case 'tuple':
      return 'array'
    default:
      return undefined
  }
}

/** `a string`, `string | undefined`... for the messages about the elements of a key. */
export function describeShape(view: View): string {
  const families = [...new Set(membersOf(view).map(member => familyOf(member.shape)))]
  if (families.length === 1 && families[0] !== undefined) return article(families[0])
  return families.map(family => family ?? 'unknown').join(' | ')
}

function isNullish(shape: Shape): boolean {
  return shape.kind === 'null' || shape.kind === 'undefined'
}

const NO_ARTICLE: ReadonlySet<string> = new Set(['null', 'undefined'])

function article(word: string): string {
  return NO_ARTICLE.has(word) ? word : withArticle(word)
}

function withArticle(word: string): string {
  return `${/^[aeio]/i.test(word) ? 'an' : 'a'} ${word}`
}

// -------------------------------------------------------------------------------------- declarations

/** What a shape leaves out of a class or an interface. */
interface DeclaredMembers {
  /** Methods, inherited ones included. */
  readonly methods: readonly string[]
  /** Private and protected fields. */
  readonly hidden: readonly string[]
  /** `false` when a base type cannot be read: a member that is not found may be there. */
  readonly complete: boolean
}

/** By compile: the type helpers are created for each one. */
const MEMBERS = new WeakMap<TypeHelpers, Map<string, DeclaredMembers>>()

function declaredMembers(declaration: NamedShape, ctx: ShapeContext): DeclaredMembers | undefined {
  if (declaration.declaration !== 'class' && declaration.declaration !== 'interface') return undefined
  return membersOfIdentity(declaration.identity, ctx)
}

function membersOfIdentity(identity: string, ctx: ShapeContext): DeclaredMembers {
  let cache = MEMBERS.get(ctx.types)
  if (cache === undefined) {
    cache = new Map()
    MEMBERS.set(ctx.types, cache)
  }
  const cached = cache.get(identity)
  if (cached !== undefined) return cached
  cache.set(identity, NOTHING) // cycles
  const cls = ctx.classInfo(identity)
  const found = cls === undefined ? interfaceMembers(identity, ctx) : classMembers(cls, ctx)
  cache.set(identity, found)
  return found
}

const NOTHING: DeclaredMembers = Object.freeze({ methods: [], hidden: [], complete: true })

function classMembers(cls: ClassInfo, ctx: ShapeContext): DeclaredMembers {
  const methods = cls.methods
    .filter(method => !method.static && !method.privateName && method.kind === 'method')
    .map(method => method.name)
  const hidden = [
    ...cls.properties.filter(property => !property.static && property.visibility !== 'public'),
    ...cls.ctor.params.flatMap(param =>
      param.property !== undefined && param.property.visibility !== 'public' ? [{ name: param.name }] : [],
    ),
  ].map(property => property.name)
  const extended = (cls.declaration.node as { readonly superClass?: unknown }).superClass
  if (!extended) return { methods, hidden, complete: true }
  const base = cls.superClass === undefined ? undefined : membersOfIdentity(cls.superClass.identity, ctx)
  if (base === undefined || cls.superClass?.identity.startsWith('globalThis#'))
    return { methods, hidden, complete: false }
  return { methods: [...methods, ...base.methods], hidden: [...hidden, ...base.hidden], complete: base.complete }
}

function interfaceMembers(identity: string, ctx: ShapeContext): DeclaredMembers {
  const symbol = ctx.project.lookupIdentity(identity)
  if (symbol.kind !== 'declaration') return { ...NOTHING, complete: false }
  const methods: string[] = []
  const hidden: string[] = []
  let complete = true
  for (const declaration of symbol.declarations) {
    const { node } = declaration
    if (node.type !== 'TSInterfaceDeclaration') continue
    for (const member of node.body.body) {
      if (member.type !== 'TSMethodSignature' || member.kind !== 'method' || member.computed) continue
      if (member.key.type === 'Identifier') methods.push(member.key.name)
    }
    const file = ctx.project.getFile(declaration.file)
    for (const heritage of node.extends) {
      const base =
        file === undefined ? undefined : ctx.project.resolveIdentifier({ file }, heritage.expression, 'type').identity
      if (base === undefined || base.identity.startsWith('globalThis#')) {
        complete = false
        continue
      }
      const inherited = membersOfIdentity(base.identity, ctx)
      methods.push(...inherited.methods)
      hidden.push(...inherited.hidden)
      complete &&= inherited.complete
    }
  }
  return { methods, hidden, complete }
}
