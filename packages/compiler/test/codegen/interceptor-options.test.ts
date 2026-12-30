/**
 * Decorators of an extension that add a method interceptor (`DecoratorSpec.interceptor`, §6.5): place
 * in the chain, generated options (`interceptorOptions`), inheritance, compiled libraries, failures.
 */
import type { ZnightMetadata } from '@znight/core'
import type { CompilerExtension, GenerateContext, GenNode, InterceptorUse } from '../../src/index.ts'
import type { ProvidersFile } from '../../src/library/schema.ts'
import type { TempDir } from '../project/helpers.ts'

import fs from 'node:fs'
import { Application } from '@znight/core'

import { compile, generate } from '../../src/compiler.ts'
import { validateExtension } from '../../src/extensions/loader.ts'
import { tempApp } from '../analysis/helpers.ts'
import { render } from './helpers.ts'
import { afterAll, describe, expect, test as it } from 'bun:test'

const TAG = '@acme/tags#Tag'

interface TagData {
  readonly cls: string
  readonly method: string
  readonly labels: readonly string[]
}

function tags(options?: (use: InterceptorUse, ctx: GenerateContext<TagData>) => GenNode | undefined) {
  return {
    apiVersion: 1,
    name: 'tags',
    decorators: { [TAG]: { targets: ['method'], params: ['static'], interceptor: '@acme/tags#TagInterceptor' } },
    analyzeClass(cls, ctx) {
      for (const method of cls.methods) {
        const uses = method.decorators.filter(decorator => decorator.identity === TAG)
        if (uses.length > 0) {
          ctx.store({ cls: cls.name, method: method.name, labels: uses.map(use => String(use.args[0]?.value)) })
        }
      }
    },
    interceptorOptions:
      options ??
      ((use, ctx) => {
        const name = use.declaredBy.slice(use.declaredBy.lastIndexOf('#') + 1)
        const data = ctx.stored.find(entry => entry.cls === name && entry.method === use.method)
        const label = data?.labels[use.index]
        if (label === 'none') return undefined
        return ctx.obj({
          label: label ?? '?',
          on: use.provider.displayName,
          read: ctx.arrow([['a', ctx.code`readonly unknown[]`]], a => ctx.code`${a as never}[0]`),
        })
      }),
  } satisfies CompilerExtension<TagData>
}

const TAGS_PACKAGE = {
  'node_modules/@acme/tags/package.json': JSON.stringify({
    name: '@acme/tags',
    version: '1.0.0',
    type: 'module',
    exports: { '.': { types: './index.d.ts', default: './index.js' } },
  }),
  'node_modules/@acme/tags/index.d.ts': `import type { MethodInterceptor, MethodInvocation, MethodMarker } from '@znight/core'
export declare function Tag(label: string): MethodMarker
export declare const LOG: string[]
export declare class TagInterceptor implements MethodInterceptor<unknown> {
  intercept(invocation: MethodInvocation, options: unknown): unknown
}
`,
  'node_modules/@acme/tags/index.js': `export const Tag = () => () => {}
export const LOG = []
export class TagInterceptor {
  intercept(invocation, options) {
    LOG.push(options === undefined ? 'none' : \`\${options.on}:\${options.label}(\${options.read(invocation.args)})\`)
    return invocation.proceed()
  }
}
`,
}

const temporary: TempDir[] = []
function application(files: Readonly<Record<string, string>>): TempDir {
  const app = tempApp({ ...TAGS_PACKAGE, ...files })
  temporary.push(app)
  return app
}
afterAll(() => {
  for (const app of temporary) app.cleanup()
})

function run(app: TempDir, extension: CompilerExtension<TagData> = tags()) {
  return compile({ root: app.root, conditions: ['@znight/source'], extensions: [extension] as never, mode: 'build' })
}

/** The `interceptors: ...` line of the generated module for the provider `token`. */
function interceptorsOf(code: string, token: string): string {
  const start = code.indexOf(`['${token}']: {`)
  const from = code.indexOf('interceptors: ', start)
  const end = code.indexOf('\n    },', start)
  return from === -1 || from > end ? '' : code.slice(from, end).replace(/\s+/g, ' ').trim()
}

describe('DecoratorSpec.interceptor', () => {
  const app = application({
    'src/log.ts': `import type { MethodInterceptor, MethodInvocation } from '@znight/core'
import { LOG } from '@acme/tags'
export class LogInterceptor implements MethodInterceptor<{ level: string }> {
  intercept(invocation: MethodInvocation, options: { level: string }): unknown {
    LOG.push(options.level)
    return invocation.proceed()
  }
}
`,
    'src/base.ts': `import { Tag } from '@acme/tags'
export abstract class Repository<T> {
  abstract readonly name: T
  @Tag('all')
  all(prefix: string): string {
    return prefix + String(this.name)
  }
  @Tag('overridden')
  one(): string {
    return 'base'
  }
}
`,
    'src/users.ts': `import { Injectable, Intercept } from '@znight/core'
import { Tag } from '@acme/tags'
import { Repository } from './base.js'
import { LogInterceptor } from './log.js'

@Injectable()
export class Users extends Repository<string> {
  readonly name = 'users'

  @Tag('outer')
  @Intercept(LogInterceptor, { level: 'debug' })
  @Tag('inner')
  @Tag('none')
  save(id: string): string {
    return id
  }

  override one(): string {
    return 'users'
  }
}

@Injectable()
export class Books extends Repository<number> {
  readonly name = 1
}
`,
  })

  it('takes its place in the chain, with one set of generated options per use and per provider', async () => {
    const result = await run(app)
    expect(render(app.root, result.diagnostics)).toBe('')
    expect(interceptorsOf(result.code, 'src/users.ts#Users')).toBe(
      "interceptors: { ['all']: { async: false, chain: [ { dep: 0, options: { ['label']: 'all', ['on']: 'Users', ['read']: (a: readonly unknown[]) => a[0] } }, ], }, " +
        "['save']: { async: false, chain: [ { dep: 0, options: { ['label']: 'outer', ['on']: 'Users', ['read']: (a: readonly unknown[]) => a[0] } }, " +
        "{ dep: 1, options: { ['level']: 'debug' } }, " +
        "{ dep: 0, options: { ['label']: 'inner', ['on']: 'Users', ['read']: (a: readonly unknown[]) => a[0] } }, " +
        '{ dep: 0 }, ], }, },',
    )
    // the inherited methods have their own options in the other provider, the override none
    const books = interceptorsOf(result.code, 'src/users.ts#Books')
    expect(books).toContain("['label']: 'all', ['on']: 'Books'")
    expect(books).toContain("['label']: 'overridden', ['on']: 'Books'")

    app.write('src/.znight/container.generated.ts', result.code)
    const { metadata } = (await import(`${app.root}/src/.znight/container.generated.ts`)) as {
      metadata: ZnightMetadata
    }
    const { LOG } = (await import(`${app.root}/node_modules/@acme/tags/index.js`)) as { LOG: string[] }
    const running = await Application.create({ metadata })
    try {
      const users = running.get<{ save(id: string): string; all(prefix: string): string; one(): string }>(
        'src/users.ts#Users',
      )
      expect([users.save('7'), users.all('the '), users.one()]).toEqual(['7', 'the users', 'users'])
      expect(LOG).toEqual(['Users:outer(7)', 'debug', 'Users:inner(7)', 'none', 'Users:all(the )'])
    } finally {
      await running.stop()
    }
  })

  it('reports a failing hook with the name of the extension and the use', async () => {
    const failing = await run(
      app,
      tags(() => {
        throw new Error('boom')
      }),
    )
    expect(render(app.root, failing.diagnostics)).toContain(
      "Compiler extension 'tags' (generating the options of @Tag on Books.all) failed: boom",
    )
    const broken = await run(
      app,
      tags((_use, ctx) => ctx.code`{ label: ! ! }`),
    )
    expect(render(app.root, broken.diagnostics)).toContain("in the code produced by compiler extension 'tags'")
  })

  it('follows the rules of @Intercept: instance methods with a plain name, on a provider', async () => {
    const invalid = application({
      'src/a.ts': `import { Injectable } from '@znight/core'
import { Tag } from '@acme/tags'
@Injectable()
export class A {
  @Tag('static') static create(): void {}
  @Tag('private') #secret(): void {}
  @Tag('getter') get size(): number { return 1 }
}
export class NotAProvider {
  @Tag('lost') run(): void {}
}
`,
    })
    const result = await run(invalid)
    expect(result.diagnostics.map(diagnostic => `${diagnostic.code} ${diagnostic.message}`)).toEqual([
      'ZNIGHT005 Static method A.create cannot be intercepted',
      'ZNIGHT005 #private method A.#secret cannot be intercepted',
      'ZNIGHT005 A.size cannot be intercepted: interceptors apply to methods with a plain name',
      'ZNIGHT005 @Tag has no effect: NotAProvider is not a provider',
    ])
  })

  it('checks the specification', () => {
    const invalid = (spec: object) =>
      validateExtension({
        apiVersion: 1,
        name: 'x',
        decorators: { [TAG]: { targets: ['method'], params: [], ...spec } },
      })
    expect(invalid({ interceptor: '@acme/tags#TagInterceptor' })).toBeUndefined()
    expect(invalid({ interceptor: 'TagInterceptor' })).toBe(
      `decorator ${TAG}: "interceptor" must be a canonical identity ('<package>#<Export>')`,
    )
    expect(invalid({ interceptor: '@acme/tags#T', targets: ['class', 'method'] })).toBe(
      `decorator ${TAG}: "targets" must be ['method'] for a decorator with an "interceptor"`,
    )
    expect(validateExtension({ apiVersion: 1, name: 'x', decorators: {}, interceptorOptions: true })).toBe(
      '"interceptorOptions" must be a function',
    )
  })

  it('generates the options again for the providers of a compiled library', async () => {
    const library = application({
      'src/index.ts': "export * from './base.ts'\nexport * from './mail.ts'\n",
      'src/base.ts': `import { Tag } from '@acme/tags'
export abstract class Base {
  @Tag('inherited') ping(id: string): string { return id }
}
`,
      'src/mail.ts': `import { Injectable } from '@znight/core'
import { Tag } from '@acme/tags'
import { Base } from './base.ts'
@Injectable()
export class Mail extends Base {
  @Tag('first') @Tag('second') send(to: string): string { return to }
}
`,
    })
    library.write(
      'package.json',
      JSON.stringify({
        name: '@acme/mail',
        version: '1.0.0',
        type: 'module',
        exports: { '.': { 'acme-source': './src/index.ts', types: './dist/index.d.ts', default: './dist/index.js' } },
        znight: { apiVersion: 1, providers: './dist/znight.providers.json' },
        dependencies: { '@acme/tags': '1.0.0', '@znight/core': '0.1.0' },
      }),
    )
    const built = await generate({
      root: library.root,
      library: true,
      conditions: ['acme-source'],
      extensions: [tags()] as never,
      mode: 'build',
    })
    expect(render(library.root, built.diagnostics)).toBe('')
    const fragment = JSON.parse(fs.readFileSync(`${library.root}/dist/znight.providers.json`, 'utf8')) as ProvidersFile
    const link = { token: '@acme/tags#TagInterceptor', decorator: TAG }
    expect(fragment.providers.find(provider => provider.token === '@acme/mail#Mail')?.interceptors).toEqual([
      { method: 'ping', async: false, declaredBy: '@acme/mail#Base', chain: [link] },
      { method: 'send', async: false, chain: [link, link] },
    ])
    library.write(
      'dist/index.d.ts',
      'export declare abstract class Base { ping(id: string): string }\nexport declare class Mail extends Base { send(to: string): string }\n',
    )
    library.write('dist/index.js', 'export class Base {}\nexport class Mail extends Base {}\n')
    const consumer = application({
      'src/main.ts': "import '@acme/mail'\nimport '@acme/tags'\nexport const app = 1\n",
    })
    consumer.write(
      'package.json',
      JSON.stringify({
        name: 'consumer',
        private: true,
        type: 'module',
        dependencies: { '@acme/mail': '1.0.0', '@acme/tags': '1.0.0', '@znight/core': '0.1.0' },
      }),
    )
    fs.symlinkSync(library.root, `${consumer.root}/node_modules/@acme/mail`, 'dir')
    const result = await run(consumer)
    expect(render(consumer.root, result.diagnostics)).toBe('')
    const generated = interceptorsOf(result.code, '@acme/mail#Mail')
    expect([...generated.matchAll(/\['label'\]: '(\w+)'/g)].map(match => match[1])).toEqual([
      'inherited',
      'first',
      'second',
    ])
  })
})
