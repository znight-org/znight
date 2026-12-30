import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import * as apollo from '../src/apollo.ts'
import * as compiler from '../src/compiler/index.ts'
import * as entry from '../src/index.ts'
import * as testing from '../src/testing.ts'
import * as yoga from '../src/yoga.ts'
import { expect, test as it } from 'bun:test'

interface Manifest {
  readonly name: string
  readonly znight: {
    readonly apiVersion: number
    readonly compiler: string
    readonly provides: readonly { readonly export: string; readonly plugin: string; readonly scope: string }[]
  }
}

const manifest = JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')) as Manifest

/**
 * Manifest exports implemented with the plugin runtime. Remove an entry when its export lands: the
 * test below then requires it to be a runtime value of the entry.
 */
const PENDING_RUNTIME_EXPORTS: ReadonlySet<string> = new Set()

/** Type-only exports of `src/index.ts` (read from the source: types do not exist at runtime). */
function typeExports(): Set<string> {
  const source = readFileSync(join(import.meta.dir, '..', 'src', 'index.ts'), 'utf8')
  const names = new Set<string>()
  for (const match of source.matchAll(/export (type )?\{([^}]*)\}/g)) {
    for (const item of (match[2] ?? '').split(',')) {
      const name = item
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)
        .pop()
      if (name !== undefined && name !== '') names.add(name)
    }
  }
  return names
}

it('exports the public runtime API', () => {
  expect(Object.keys(entry).sort()).toEqual([
    'Args',
    'Ctx',
    'GRAPHQL_METADATA_VERSION',
    'GraphQLErrorCode',
    'GraphQLException',
    'GraphQLPlugin',
    'GraphQLTokens',
    'Info',
    'Loader',
    'MemoryPubSub',
    'Mutation',
    'Parent',
    'PubSub',
    'Query',
    'ResolveField',
    'Resolver',
    'Subscription',
    'UseGuard',
    'orderByKeys',
    'scalar',
    'validateArgs',
  ])
})

it('exports the types of the catalogue (RFC 0005 §5.14)', () => {
  const types = typeExports()
  for (const name of [
    'ID',
    'Int',
    'Float',
    'JSONValue',
    'Loader',
    'BatchLoad',
    'LoaderOptions',
    'GraphQLContext',
    'ResolverContext',
    'GraphQLGuard',
    'GraphQLErrorMapper',
    'GraphQLArgs',
    'GraphQLMetadata',
    'ScalarDefinition',
    'StandardSchemaV1',
  ]) {
    expect(types.has(name) || name in entry).toBe(true)
  }
})

it('declares the manifest of RFC 0005 §7.4, whose exports exist', () => {
  expect(manifest.znight.apiVersion).toBe(1)
  expect(manifest.znight.compiler).toBe(`${manifest.name}/compiler`)
  expect(manifest.znight.provides).toEqual([
    { export: 'GraphQLContext', plugin: 'GraphQLPlugin', scope: 'request' },
    { export: 'PubSub', plugin: 'GraphQLPlugin', scope: 'singleton' },
    { export: 'GraphQLPlugin', plugin: 'GraphQLPlugin', scope: 'singleton' },
  ])
  const types = typeExports()
  const names = manifest.znight.provides.map(entry => entry.export)
  const pending = names.filter(name => PENDING_RUNTIME_EXPORTS.has(name))
  // an export that landed must leave PENDING_RUNTIME_EXPORTS
  expect(pending.filter(name => name in entry)).toEqual([])
  expect(names.filter(name => !PENDING_RUNTIME_EXPORTS.has(name) && !(name in entry) && !types.has(name))).toEqual([])
})

it('exports the compiler extension and the testing helpers', () => {
  expect(Object.keys(testing).sort()).toEqual([
    'describeDriverConformance',
    'executeOperation',
    'fakeLoader',
    'subscribeOperation',
  ])
  expect(compiler.default).toBe(compiler.graphqlCompilerExtension)
  expect(compiler.default).toMatchObject({ apiVersion: 1, name: 'graphql' })
  expect(Object.keys(compiler.default.decorators).sort()).toEqual([
    '@znight/graphql#Args',
    '@znight/graphql#Ctx',
    '@znight/graphql#Info',
    '@znight/graphql#Loader',
    '@znight/graphql#Mutation',
    '@znight/graphql#Parent',
    '@znight/graphql#Query',
    '@znight/graphql#ResolveField',
    '@znight/graphql#Resolver',
    '@znight/graphql#Subscription',
    '@znight/graphql#UseGuard',
  ])
  expect(compiler.default.decorators['@znight/graphql#UseGuard']).toEqual({
    targets: ['class', 'method'],
    params: [],
    rest: 'value',
  })
})

for (const [name, subpath, exported, peer, range] of [
  ['Yoga', './yoga', yoga, 'graphql-yoga', /^\^6\./],
  ['Apollo', './apollo', apollo, '@apollo/server', /^\^6\./],
] as const) {
  const entryName = subpath.slice(2)
  it(`exports the ${name} driver from @znight/graphql/${entryName} (RFC 0009 §4.15)`, () => {
    expect(Object.keys(exported).sort()).toEqual([`${entryName}Context`, `${entryName}Driver`])
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>
      peerDependencies: Record<string, string>
      peerDependenciesMeta: Record<string, { optional?: boolean }>
      devDependencies: Record<string, string>
    }
    expect(manifest.exports[subpath]).toEqual({
      '@znight/source': `./src/${entryName}.ts`,
      types: `./dist/${entryName}.d.mts`,
      default: `./dist/${entryName}.mjs`,
    })
    expect(manifest.peerDependencies[peer]).toMatch(range)
    expect(manifest.peerDependenciesMeta[peer]).toEqual({ optional: true })
    expect(manifest.devDependencies[peer]).toMatch(/^\d+\.\d+\.\d+$/)
  })
}

it('names every decorator after the export the compiler resolves', () => {
  for (const identity of Object.keys(compiler.default.decorators)) {
    const name = identity.slice('@znight/graphql#'.length)
    expect(typeof (entry as Record<string, unknown>)[name]).toBe('function')
  }
})

it('decorators are no-op markers', () => {
  const marker = entry.Resolver()
  for (const decorator of [
    entry.Resolver({ scope: 'request' }),
    entry.Query(),
    entry.Mutation('rename'),
    entry.Subscription(),
    entry.ResolveField(),
    entry.Args(),
    entry.Args('id'),
    entry.Parent(),
    entry.Ctx(),
    entry.Info(),
    entry.Loader(),
  ]) {
    expect(decorator).toBe(marker)
  }
  expect(marker(class {})).toBeUndefined()
})
