/**
 * Fingerprint of the type of the values (RFC 0017 §4.6). A shared store outlives a deployment: an entry
 * whose fingerprint is not the one of the running application is a miss, so a method never returns a
 * value of a previous shape.
 *
 * It depends on the structure only: a type that is renamed or moved keeps its fingerprint, and so does an
 * object whose properties are written in another order.
 */
import type { Shape } from '@znight/compiler'
import type { View } from './shapes.ts'

import { createHash } from 'node:crypto'

import { compareStrings } from './constants.ts'

/** Characters of a fingerprint: 60 bits. */
const LENGTH = 10

/** `undefined` when the compiler cannot read the type: no annotation, `unknown`, a type parameter. */
export function fingerprintOf(view: View): string | undefined {
  if (view.shape.kind === 'unknown' || view.shape.kind === 'opaque') return undefined
  return createHash('sha256').update(structureOf(view)).digest('base64url').slice(0, LENGTH)
}

/**
 * The structure as a text. A named type is written like an inline one, except when it comes several
 * times: it is then written once, with a number, so that a recursive type has an end.
 */
export function structureOf({ shape: root, named }: View): string {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  const numbers = new Map<string, number>()
  const write = (shape: Shape): string => {
    switch (shape.kind) {
      case 'literal':
        return JSON.stringify(shape.value)
      case 'array':
        return `[]${write(shape.items)}`
      case 'tuple':
        return `[${shape.items.map(write).join(',')};${shape.minItems};${shape.rest === undefined ? '' : write(shape.rest)}]`
      case 'object': {
        const properties = [...shape.properties]
          .sort((a, b) => compareStrings(a.name, b.name))
          .map(property => `${JSON.stringify(property.name)}${property.optional ? '?' : ''}:${write(property.shape)}`)
        return `{${properties.join(',')};${shape.additional === undefined ? '' : write(shape.additional)}}`
      }
      // the compiler sorts the members by name
      case 'union':
        return `(${shape.members.map(write).sort(compareStrings).join('|')})`
      case 'intersection':
        return `(${shape.members.map(write).sort(compareStrings).join('&')})`
      case 'named': {
        const number = numbers.get(shape.key)
        if (number !== undefined) return `#${number}`
        const declaration = named.get(shape.key)
        if (declaration === undefined) return `?${shape.key}`
        if (seen.has(shape.key)) {
          repeated.add(shape.key)
          return ''
        }
        // on the second pass, only the types that come several times have a number
        if (!repeated.has(shape.key)) {
          seen.add(shape.key)
          return write(declaration.shape)
        }
        numbers.set(shape.key, numbers.size)
        return `#${numbers.size - 1}=${write(declaration.shape)}`
      }
      case 'reference':
        return `${shape.identity}<${shape.typeArgs.map(write).join(',')}>`
      case 'opaque':
        return `?${shape.text}`
      case 'schema':
        return `${shape.io} ${shape.ref.identity ?? shape.ref.text}`
      default:
        return shape.kind
    }
  }
  write(root)
  seen.clear()
  return write(root)
}
