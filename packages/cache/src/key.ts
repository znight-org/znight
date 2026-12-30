/**
 * Encoding of keys (RFC 0017 §4.2). A key is a list of plain values: strings, numbers, booleans,
 * bigints, dates, `null`, `undefined`, and arrays or plain objects of them.
 *
 * - Types stay apart: `1`, `'1'` and `1n` are three keys.
 * - The properties of an object are sorted, and the ones that are `undefined` are left out, like in
 *   JSON: `{ page: 1, sort: undefined }` is `{ page: 1 }`.
 * - The `undefined` at the end of the list are left out: `find(id)` and `find(id, undefined)` have one key.
 * - Everything else is refused (ZNIGHT090): two instances of a class can differ in ways that their
 *   properties do not show, and would share an entry.
 *
 * An encoded key starts with `[`, or with `#` when it is long and replaced by its SHA-256.
 */
import { createHash } from 'node:crypto'

import { invalidCache } from './errors.ts'

/** Longest encoded key kept as is. */
const MAX_KEY_LENGTH = 200
const MAX_DEPTH = 32

/** Encodes the key of an entry of the cache `cache` (named in errors only). */
export function encodeKey(parts: readonly unknown[], cache: string): string {
  let length = parts.length
  while (length > 0 && parts[length - 1] === undefined) length--
  let text = '['
  for (let index = 0; index < length; index++) {
    if (index > 0) text += ','
    text += encodePart(parts[index], cache, 0)
  }
  text += ']'
  return text.length > MAX_KEY_LENGTH ? `#${createHash('sha256').update(text).digest('hex')}` : text
}

function encodePart(value: unknown, cache: string, depth: number): string {
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value)
    case 'number':
    case 'boolean':
    case 'undefined':
      return String(value)
    case 'bigint':
      return `${value}n`
    case 'object':
      return value === null ? 'null' : encodeObject(value, cache, depth)
    default:
      throw notAKey(cache, `a ${typeof value}`)
  }
}

function encodeObject(value: object, cache: string, depth: number): string {
  if (depth > MAX_DEPTH) throw notAKey(cache, 'an object nested too deeply, or cyclic')
  if (Array.isArray(value)) {
    // `Array.from` reads the holes of a sparse array as `undefined`
    return `[${Array.from(value, item => encodePart(item, cache, depth + 1)).join(',')}]`
  }
  if (value instanceof Date) return `Date(${value.getTime()})`
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    const name = (value as { constructor?: { name?: unknown } }).constructor?.name
    throw notAKey(cache, typeof name === 'string' && name !== '' ? `an instance of ${name}` : 'a class instance')
  }
  const record = value as Readonly<Record<string, unknown>>
  let text = '{'
  for (const key of Object.keys(record).sort()) {
    const item = record[key]
    if (item === undefined) continue
    if (text.length > 1) text += ','
    text += `${JSON.stringify(key)}:${encodePart(item, cache, depth + 1)}`
  }
  return `${text}}`
}

function notAKey(cache: string, what: string): Error {
  return invalidCache(`The key of the cache '${cache}' contains ${what}`, [
    'A key is made of strings, numbers, booleans, bigints, dates, null, undefined, arrays and plain objects',
    "Name what identifies the entry: @Cacheable(cache, { key: ['user.id'] })",
  ])
}
