/** Helpers on statically evaluated decorator arguments and their source locations. */
import type { ArgInfo, Location, Project, StaticValue } from '@znight/compiler'

type Expression = ArgInfo['node']

/** An evaluated object literal (not an array, not a reference to an exported binding). */
export function isRecord(value: StaticValue): value is Readonly<Record<string, StaticValue>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Short description of a value for messages (`"orders"`, `42`, `an array`...). */
export function describeValue(value: StaticValue): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value !== 'object') return String(value)
  if (Array.isArray(value)) return 'an array'
  return isRecord(value) ? 'an object' : `a reference to '${(value as { readonly text?: string }).text ?? '?'}'`
}

/** The value of the property `key` of an inline object literal, `undefined` when it cannot be found. */
export function propertyValue(arg: ArgInfo, key: string): Expression | undefined {
  const node = unwrap(arg.node)
  if (node.type !== 'ObjectExpression') return undefined
  for (const property of node.properties) {
    if (property.type !== 'Property' || property.computed) continue
    const { key: name } = property
    const found =
      name.type === 'Identifier' ? name.name : name.type === 'Literal' && typeof name.value === 'string' && name.value
    if (found === key) return property.value as Expression
  }
  return undefined
}

/** The names of the properties of an inline object literal; `undefined` with a spread or a computed name. */
export function propertyNames(arg: ArgInfo): readonly string[] | undefined {
  const node = unwrap(arg.node)
  if (node.type !== 'ObjectExpression') return undefined
  const names: string[] = []
  for (const property of node.properties) {
    if (property.type !== 'Property' || property.computed) return undefined
    const { key: name } = property
    if (name.type === 'Identifier') names.push(name.name)
    else if (name.type === 'Literal' && typeof name.value === 'string') names.push(name.value)
  }
  return names
}

/** Location of the value of `key` in an object literal argument, else of the whole argument. */
export function propertyLocation(project: Project, arg: ArgInfo, key: string): Location {
  const value = propertyValue(arg, key)
  return value === undefined ? arg.location : locationOf(project, arg, value)
}

/** Location of the element `index` of the array `key` of an object literal argument. */
export function elementLocation(project: Project, arg: ArgInfo, key: string, index: number): Location {
  const value = propertyValue(arg, key)
  if (value === undefined) return arg.location
  const array = unwrap(value)
  const element = array.type === 'ArrayExpression' ? array.elements[index] : undefined
  if (!element || element.type === 'SpreadElement') return locationOf(project, arg, value)
  return locationOf(project, arg, element)
}

function locationOf(project: Project, arg: ArgInfo, node: { start: number; end: number }): Location {
  return project.getFile(arg.location.file)?.location(node) ?? arg.location
}

/** ` (did you mean 'x'?)`, or nothing. */
export function didYouMean(input: string, candidates: readonly string[]): string {
  const found = closest(input, candidates)
  return found === undefined ? '' : ` (did you mean '${found}'?)`
}

/** The candidate closest to `input` (edit distance at most 2). */
export function closest(input: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined
  let bestDistance = Math.min(3, input.length)
  for (const candidate of candidates) {
    const distance = editDistance(input.toLowerCase(), candidate.toLowerCase())
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      current[j] = Math.min(
        (previous[j] as number) + 1,
        (current[j - 1] as number) + 1,
        (previous[j - 1] as number) + cost,
      )
    }
    previous = current
  }
  return previous[b.length] as number
}

function unwrap(node: Expression): Expression {
  let current = node
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'ParenthesizedExpression'
  ) {
    current = current.expression
  }
  return current
}
