/**
 * The fingerprint of the values (RFC 0017 §4.6): it changes with the structure of the type, and with
 * nothing else. The same source gives the same one in every build.
 */
import { cleanupApps, compileAndLoad, tempApp } from './helpers.ts'
import { afterAll, describe, expect, test as it } from 'bun:test'

afterAll(cleanupApps)

const HEAD = "import { createCache } from '@znight/cache'\n"

/** The fingerprints of the caches declared by `source` (the caches need no provider). */
async function fingerprints(files: Readonly<Record<string, string>>): Promise<Readonly<Record<string, string>>> {
  const { metadata } = await compileAndLoad(tempApp(files))
  return metadata.extensions?.cache?.fingerprints ?? {}
}

/** One cache per declaration of `types`: its fingerprint, by name. */
function ofTypes(
  types: Readonly<Record<string, string>>,
  declarations = '',
): Promise<Readonly<Record<string, string>>> {
  const caches = Object.entries(types).map(
    ([name, type]) => `export const ${name} = createCache<[id: string], ${type}>('${name}', { ttl: '5m' })\n`,
  )
  return fingerprints({ 'src/main.ts': `${HEAD}${declarations}\n${caches.join('')}` })
}

describe('fingerprints', () => {
  it('are the same for the same structure', async () => {
    const found = await ofTypes(
      {
        named: 'User',
        moved: 'Person',
        inline: "{ role: 'admin' | 'member'; at: Date; tags: string[]; name?: string; id: string }",
        reordered: "{ id: string; name?: string; tags: Array<string>; at: Date; role: 'member' | 'admin' }",
      },
      `interface User { id: string; name?: string; tags: string[]; at: Date; role: Role }
type Role = 'admin' | 'member'
type Person = { id: string; name?: string; tags: string[]; at: Date; role: Rank }
type Rank = 'admin' | 'member'
`,
    )
    const first = found['named'] as string
    expect(first).toMatch(/^[\w-]{10}$/)
    expect(found).toEqual({ named: first, moved: first, inline: first, reordered: first })
  })

  it('do not depend on the names in a union, nor in a recursive type', async () => {
    const found = await ofTypes(
      { ab: 'A | B', cb: 'C | B', tree: 'Tree', node: 'Node' },
      `interface A { kind: 'a'; id: string }
interface B { kind: 'b'; id: string }
interface C { kind: 'a'; id: string }
interface Tree { value: string; children: Tree[] }
type Node = { value: string; children: Node[] }
`,
    )
    expect(found['ab']).toBe(found['cb'] as string)
    expect(found['tree']).toBe(found['node'] as string)
    expect(found['ab']).not.toBe(found['tree'] as string)
  })

  it('see a change behind a type alias', async () => {
    const role = (values: string) =>
      ofTypes({ user: 'User' }, `type User = { id: string; role: Role }\ntype Role = ${values}\n`)
    expect(await role("'admin' | 'member'")).not.toEqual(await role("'admin' | 'member' | 'guest'"))
  })

  it('change with the type of the values', async () => {
    const types = {
      base: '{ id: string; tags: string[] }',
      added: '{ id: string; tags: string[]; at: string }',
      optional: '{ id: string; tags?: string[] }',
      number: '{ id: number; tags: string[] }',
      renamed: '{ key: string; tags: string[] }',
      nested: '{ id: string; tags: { name: string }[] }',
      nullable: '{ id: string; tags: string[] } | null',
      list: '{ id: string; tags: string[] }[]',
      tuple: '[string, string[]]',
      record: 'Record<string, string[]>',
      map: 'Map<string, string[]>',
      set: 'Set<string>',
      date: 'Date',
      string: 'string',
      literal: "'string'",
      bigint: 'bigint',
      recursive: 'Tree',
      deeper: 'Tree2',
    }
    const found = await ofTypes(
      types,
      `interface Tree { value: string; children: Tree[] }
interface Tree2 { value: string; children: Tree2[][] }
`,
    )
    expect(Object.keys(found).sort()).toEqual(Object.keys(types).sort())
    expect(new Set(Object.values(found)).size).toBe(Object.keys(types).length)
  })

  it('do not exist when nothing is known about the type', async () => {
    expect(await ofTypes({ nothing: 'unknown', anything: 'any', known: 'number' })).toEqual({
      known: expect.any(String),
    })
  })

  it('come from the declared type of a method, for a cache of its own', async () => {
    const service = (type: string): Readonly<Record<string, string>> => ({
      'src/main.ts': `import { Injectable } from '@znight/core'
import { Cacheable } from '@znight/cache'
interface User { id: string; name: string }

@Injectable()
export class Users {
  @Cacheable({ ttl: '1m' })
  async find(id: string)${type} {
    return { id, name: 'Ada' }
  }
}
`,
    })
    const found = await fingerprints(service(': Promise<User>'))
    const declared = await ofTypes({ user: '{ name: string; id: string }' })
    expect(found).toEqual({ 'Users.find': declared['user'] as string })
    expect(await fingerprints(service(''))).toEqual({})
  })

  it('do not see the type that a subclass gives to its base class', async () => {
    const found = await fingerprints({
      'src/main.ts': `import { Injectable } from '@znight/core'
import { Cacheable } from '@znight/cache'

export abstract class Repository<T> {
  abstract load(id: string): T

  @Cacheable({ ttl: '1m' })
  async find(id: string): Promise<T> {
    return this.load(id)
  }
}

@Injectable()
export class Books extends Repository<{ title: string }> {
  load(title: string): { title: string } {
    return { title }
  }
}

@Injectable()
export class Movies extends Repository<{ director: string }> {
  load(director: string): { director: string } {
    return { director }
  }
}
`,
    })
    expect(found).toEqual({})
  })
})
