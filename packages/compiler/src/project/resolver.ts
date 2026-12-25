/**
 * Module resolution (§4.3): a thin wrapper over oxc-resolver with two condition sets.
 *
 * - **scan** mode finds the files to analyse: TypeScript sources first (`.js` → `.ts`), declaration
 *   files (`types` condition and field, `.d.ts`/`.d.mts`), and the scan conditions (which may include
 *   `@znight/source`). When a bare specifier resolves to JavaScript, the TypeScript declaration
 *   lookup (`@types/*`, sibling `.d.ts`) is tried as a fallback.
 * - **runtime** mode answers "what does Node/Vite load for this specifier" and is used to validate
 *   import routes and to load compiler extensions.
 *
 * tsconfig `paths` come from the nearest tsconfig of the importing file (`tsconfig: 'auto'`), from
 * a fixed tsconfig file, or are disabled (`false`). They are looked up first, by a resolver that
 * never enters a package: oxc-resolver adds the `customConditions` of a tsconfig to the condition
 * names, and packages must be resolved with the conditions of the mode only.
 */

import type { NapiResolveOptions, ResolveResult } from 'oxc-resolver'
import type { StringAlias } from '../options.ts'

import { ResolverFactory } from 'oxc-resolver'

import { dirName, isBareSpecifier, isJavaScriptPath, realPath, toPosixPath } from './paths.ts'

/** Which condition set to resolve with. */
export type ResolutionMode = 'scan' | 'runtime'

/** A specifier resolved to a file. */
export interface ResolvedFile {
  readonly kind: 'file'
  /** Absolute POSIX real path with the on-disk casing. */
  readonly path: string
  /** Path as produced by the resolver (casing of the specifier, before `realpath`). */
  readonly requestedPath: string
  /**
   * The specifier's casing differs from the file on disk (only possible on case-insensitive file
   * systems; the import would fail on Linux). Reported as a ZNIGHT010 warning.
   */
  readonly casingMismatch: boolean
}

/** A Node.js or Bun builtin module. */
export interface ResolvedBuiltin {
  readonly kind: 'builtin'
  /** Normalized specifier: `node:`-prefixed for Node.js (`fs` → `node:fs`), as is for Bun (`bun`, `bun:sqlite`). */
  readonly specifier: string
}

/** The specifier could not be resolved. */
export interface UnresolvedModule {
  readonly kind: 'not-found'
  readonly message: string
}

/** Result of {@link ModuleResolver.resolve}. */
export type ModuleResolution = ResolvedFile | ResolvedBuiltin | UnresolvedModule

/** Configuration of a {@link ModuleResolver}. */
export interface ModuleResolverOptions {
  /** `'auto'`: nearest tsconfig of each importing file; a path: that tsconfig; `false`: none. */
  readonly tsconfig: 'auto' | false | string
  readonly scanConditions: readonly string[]
  readonly runtimeConditions: readonly string[]
  /** String aliases (Vite `resolve.alias` entries with a string `find`). */
  readonly aliases: readonly StringAlias[]
}

const SCAN_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.d.ts',
  '.d.mts',
  '.d.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
]
const RUNTIME_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.json', '.node']

/** The resolvers of a mode, in lookup order. */
interface ModeResolvers {
  /** tsconfig `paths`, aliases and relative specifiers; `undefined` when tsconfig files are disabled. */
  readonly paths: ResolverFactory | undefined
  /** Aliases, relative specifiers and packages, without any tsconfig. */
  readonly packages: ResolverFactory
}

/** oxc-resolver wrapper with a scan and a runtime condition set sharing their caches. */
export class ModuleResolver {
  readonly options: ModuleResolverOptions
  readonly #scan: ModeResolvers
  readonly #runtime: ModeResolvers
  readonly #memo = new Map<string, ModuleResolution>()
  /** Resolved files by the path oxc-resolver returned: many specifiers lead to the same file. */
  readonly #files = new Map<string, ResolvedFile>()

  constructor(options: ModuleResolverOptions) {
    this.options = options
    const alias: Record<string, string[]> = {}
    for (const entry of options.aliases) {
      alias[entry.find] = [entry.replacement]
    }
    const common: NapiResolveOptions = {
      alias,
      builtinModules: true,
      symlinks: true,
      nodePath: false,
    }
    const scan: NapiResolveOptions = {
      ...common,
      conditionNames: [...options.scanConditions],
      extensions: SCAN_EXTENSIONS,
      extensionAlias: {
        '.js': ['.ts', '.tsx', '.d.ts', '.js', '.jsx'],
        '.jsx': ['.tsx', '.jsx'],
        '.mjs': ['.mts', '.d.mts', '.mjs'],
        '.cjs': ['.cts', '.d.cts', '.cjs'],
      },
      mainFields: ['types', 'typings', 'module', 'main'],
    }
    const runtime: NapiResolveOptions = {
      ...common,
      conditionNames: [...options.runtimeConditions],
      extensions: RUNTIME_EXTENSIONS,
      extensionAlias: { '.js': ['.ts', '.tsx', '.js'], '.mjs': ['.mts', '.mjs'], '.cjs': ['.cts', '.cjs'] },
      mainFields: ['module', 'main'],
    }
    const tsconfig = options.tsconfig === false ? undefined : pathsOptions(options.tsconfig)
    const paths = tsconfig && new ResolverFactory({ ...scan, ...tsconfig })
    const packages = new ResolverFactory(scan)
    this.#scan = { paths, packages }
    this.#runtime = {
      paths: paths?.cloneWithOptions({ ...runtime, ...tsconfig }),
      packages: packages.cloneWithOptions(runtime),
    }
  }

  /**
   * Resolves `specifier` as imported by `fromFile` (absolute path). Results are memoized until
   * {@link clearCache}.
   */
  resolve(fromFile: string, specifier: string, mode: ResolutionMode = 'scan'): ModuleResolution {
    const key = `${mode}\0${fromFile}\0${specifier}`
    const cached = this.#memo.get(key)
    if (cached) {
      return cached
    }
    if (isBunBuiltin(specifier)) return { kind: 'builtin', specifier }
    const resolution = this.#toResolution(
      this.#lookup(mode, fromFile, specifier, factory =>
        this.options.tsconfig === 'auto'
          ? factory.resolveFileSync(fromFile, specifier)
          : factory.sync(dirName(fromFile), specifier),
      ),
    )
    this.#memo.set(key, resolution)
    return resolution
  }

  /**
   * Resolves `specifier` from a directory (no tsconfig lookup). Used for package self-references
   * (`@acme/lib` from the package's own directory) when computing public entries.
   */
  resolveFromDirectory(directory: string, specifier: string, mode: ResolutionMode = 'scan'): ModuleResolution {
    const key = `${mode}:dir\0${directory}\0${specifier}`
    const cached = this.#memo.get(key)
    if (cached) {
      return cached
    }
    const resolution = this.#toResolution(
      this.#lookup(mode, `${directory}/index.ts`, specifier, factory => factory.sync(directory, specifier)),
    )
    this.#memo.set(key, resolution)
    return resolution
  }

  /** Runs `resolve` on the `paths` resolver of the mode, then on its `packages` resolver. */
  #lookup(
    mode: ResolutionMode,
    fromFile: string,
    specifier: string,
    resolve: (factory: ResolverFactory) => ResolveResult,
  ): ResolveResult {
    const { paths, packages } = mode === 'scan' ? this.#scan : this.#runtime
    if (paths !== undefined) {
      const mapped = resolve(paths)
      if (mapped.path !== undefined) return this.#withDeclarations(paths, mode, fromFile, specifier, mapped)
      // the import may rely on the `paths` of that tsconfig: report why they cannot be read
      if (mapped.error?.startsWith('Failed to load tsconfig')) return mapped
    }
    return this.#withDeclarations(packages, mode, fromFile, specifier, resolve(packages))
  }

  /**
   * In scan mode, a bare specifier resolving to JavaScript is looked up again with the TypeScript
   * declaration algorithm (`types` next to the file, `@types/*`).
   */
  #withDeclarations(
    factory: ResolverFactory,
    mode: ResolutionMode,
    fromFile: string,
    specifier: string,
    result: ResolveResult,
  ): ResolveResult {
    if (mode !== 'scan' || result.path === undefined || !isJavaScriptPath(result.path) || !isBareSpecifier(specifier)) {
      return result
    }
    const declarations = factory.resolveDtsSync(fromFile, specifier)
    return declarations.path !== undefined && !isJavaScriptPath(declarations.path) ? declarations : result
  }

  #toResolution(result: ResolveResult): ModuleResolution {
    if (result.builtin) {
      return { kind: 'builtin', specifier: result.builtin.resolved }
    }
    if (result.path === undefined) {
      return { kind: 'not-found', message: result.error ?? 'Cannot resolve module' }
    }
    let file = this.#files.get(result.path)
    if (file === undefined) {
      const requestedPath = toPosixPath(result.path)
      const path = realPath(result.path) ?? requestedPath
      const casingMismatch = path !== requestedPath && path.toLowerCase() === requestedPath.toLowerCase()
      file = { kind: 'file', path, requestedPath, casingMismatch }
      this.#files.set(result.path, file)
    }
    return file
  }

  /** Clears the oxc-resolver cache and the memo (call on file create/unlink and config changes). */
  clearCache(): void {
    this.#memo.clear()
    this.#files.clear()
    for (const { paths, packages } of [this.#scan, this.#runtime]) {
      paths?.clearCache()
      packages.clearCache()
    }
  }
}

/** Options of a `paths` resolver: the tsconfig, and no way into a package (`node_modules`, `exports`, `imports`). */
function pathsOptions(tsconfig: 'auto' | string): NapiResolveOptions {
  return {
    tsconfig: tsconfig === 'auto' ? 'auto' : { configFile: tsconfig, references: 'auto' },
    modules: [],
    exportsFields: [],
    importsFields: [],
  }
}

/**
 * Bun's own modules (`bun`, `bun:sqlite`...), which oxc-resolver does not know: their types come from
 * `@types/bun` (`declare module 'bun'`), so they are builtins like `node:*`, never files.
 */
function isBunBuiltin(specifier: string): boolean {
  return specifier === 'bun' || specifier.startsWith('bun:')
}
