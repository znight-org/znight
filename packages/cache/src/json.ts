/**
 * The default codec of the stores that keep strings (RFC 0017 §4.6): JSON that also keeps what
 * `JSON.stringify` loses. Plain data is written as plain JSON. When something else is found, the text
 * starts with {@link TAGGED}, and `{ "$": [type, ...] }` stands for each of these values.
 */
import type { CacheCodec } from './cache.ts'

/** Starts a text with tagged values. No JSON text starts with it. */
const TAGGED = '~'
/** The only property of a tagged value. */
const TAG = '$'
/** Deeper values are cyclic, or close to exhaust the stack. */
const MAX_DEPTH = 500

/**
 * JSON that keeps `Date`, `bigint`, `Map`, `Set`, binary data (`Uint8Array`, `Buffer`...), `undefined`,
 * `NaN` and the infinities.
 *
 * `encode` throws on what cannot be given back: a function, a symbol, an instance of a class with
 * methods. The compiler reports most of them (ZNIGHT090), when it can read the type of the value. An
 * instance of a class without methods comes back as a plain object.
 */
export function jsonCodec<V = unknown>(): CacheCodec<V> {
  return JSON_CODEC as CacheCodec<V>
}

const JSON_CODEC: CacheCodec = Object.freeze({
  encode(value: unknown): string {
    const packed = pack(value, 0)
    return packed === value ? JSON.stringify(value) : TAGGED + JSON.stringify(packed)
  },
  decode(text: string): unknown {
    return text.startsWith(TAGGED) ? unpack(JSON.parse(text.slice(TAGGED.length))) : JSON.parse(text)
  },
})

/** What `JSON.stringify` writes without loss: the value itself when it has nothing special. */
function pack(value: unknown, depth: number): unknown {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      return Number.isFinite(value) ? value : tagged('number', String(value))
    case 'undefined':
      return tagged('undefined')
    case 'bigint':
      return tagged('bigint', String(value))
    case 'object':
      return value === null ? null : packObject(value, depth + 1)
    default:
      throw notKept(`a ${typeof value}`)
  }
}

function packObject(value: object, depth: number): unknown {
  if (depth > MAX_DEPTH) throw notKept('an object nested too deeply, or cyclic')
  if (Array.isArray(value)) return packArray(value, depth)
  if (value instanceof Date) return tagged('date', value.getTime())
  if (value instanceof Map) return tagged('map', packArray([...value].flat(1), depth))
  if (value instanceof Set) return tagged('set', packArray([...value], depth))
  if (value instanceof ArrayBuffer) return tagged('binary', 'ArrayBuffer', base64(new Uint8Array(value)))
  if (ArrayBuffer.isView(value)) return tagged('binary', binaryName(value), base64(value))
  if (hasMembers(value)) throw notKept(`an instance of ${nameOf(value)}, which has methods`)
  const source = value as Readonly<Record<string, unknown>>
  let copy: Record<string, unknown> | undefined
  for (const key of Object.keys(source)) {
    const item = source[key]
    const packed = pack(item, depth)
    if (packed === item) continue
    copy ??= { ...source }
    copy[key] = packed
  }
  // an object that looks like a tagged value is written inside of one
  return Object.hasOwn(source, TAG) ? tagged('object', copy ?? source) : (copy ?? source)
}

function packArray(source: readonly unknown[], depth: number): readonly unknown[] {
  let copy: unknown[] | undefined
  // not `entries()` nor `map()`: the holes of a sparse array are read as `undefined`
  for (let index = 0; index < source.length; index++) {
    const item = source[index]
    const packed = pack(item, depth)
    if (packed === item) continue
    copy ??= [...source]
    copy[index] = packed
  }
  return copy ?? source
}

/** Undoes {@link pack}, in place: the value has just been parsed. */
function unpack(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return unpackItems(value)
  if (!Object.hasOwn(value, TAG)) return unpackItems(value)
  const [type, content, data] = (value as { readonly [TAG]: readonly [string, unknown, string] })[TAG]
  switch (type) {
    case 'undefined':
      return undefined
    case 'number':
      return Number(content)
    case 'bigint':
      return BigInt(content as string)
    case 'date':
      return new Date((content as number | null) ?? Number.NaN)
    case 'set':
      return new Set(unpackItems(content as unknown[]))
    case 'map': {
      const items = unpackItems(content as unknown[])
      const map = new Map<unknown, unknown>()
      for (let index = 0; index < items.length; index += 2) map.set(items[index], items[index + 1])
      return map
    }
    case 'binary':
      return binaryOf(content as string, data)
    case 'object':
      return unpackItems(content as Record<string, unknown>)
    default:
      throw new TypeError(`Unknown type ${JSON.stringify(type)} in a cached value`)
  }
}

function unpackItems<T extends unknown[] | object>(container: T): T {
  const items = container as Record<string, unknown>
  for (const key of Object.keys(items)) items[key] = unpack(items[key])
  return container
}

function tagged(...content: readonly unknown[]): { readonly [TAG]: readonly unknown[] } {
  return { [TAG]: content }
}

// ------------------------------------------------------------------------------------------- binary

type View = new (buffer: ArrayBuffer) => ArrayBufferView

/** `DataView` and the typed arrays, `Float16Array` included where it exists. */
const VIEW_NAME = /^(DataView|(Big)?(Int|Uint|Float)\d+(Clamped)?Array)$/

function binaryName(value: ArrayBufferView): string {
  return Buffer.isBuffer(value) ? 'Buffer' : (value as Uint8Array)[Symbol.toStringTag]
}

function base64(view: ArrayBufferView): string {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('base64')
}

function binaryOf(name: string, data: string): unknown {
  const bytes = Buffer.from(data, 'base64')
  if (name === 'Buffer') return bytes
  // a small Buffer is a part of a larger memory: the view gets its own
  const buffer = Uint8Array.from(bytes).buffer
  if (name === 'ArrayBuffer') return buffer
  const type = VIEW_NAME.test(name) ? (globalThis as unknown as Record<string, View | undefined>)[name] : undefined
  if (type === undefined) throw new TypeError(`Unknown binary type ${JSON.stringify(name)} in a cached value`)
  return new type(buffer)
}

// ---------------------------------------------------------------------------------------- instances

/** Whether something else than its own properties makes the object: methods, accessors. */
function hasMembers(value: object): boolean {
  let prototype: object | null = Object.getPrototypeOf(value)
  while (prototype !== null) {
    const parent: object | null = Object.getPrototypeOf(prototype)
    // `Object.prototype`, of any realm
    if (parent === null) return false
    for (const key of Reflect.ownKeys(prototype)) if (key !== 'constructor') return true
    prototype = parent
  }
  return false
}

function nameOf(value: object): string {
  const name: unknown = (value as { constructor?: { name?: unknown } }).constructor?.name
  return typeof name === 'string' && name !== '' ? name : 'a class'
}

function notKept(what: string): TypeError {
  return new TypeError(`The value holds ${what}: it cannot be written as JSON and read back`)
}
