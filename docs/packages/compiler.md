---
description: "@znight/compiler - the Vite plugin, CLI and Bun integration that analyses your code at build time and generates the dependency injection container."
---

# @znight/compiler <Badge type="tip" text="since 0.1.0" />

The compiler analyses your sources at build time and generates the module that your application runs:
its `metadata` and `createApplication()`.

```sh
npm install -D @znight/compiler vite   # vite is only needed for the Vite plugin
```

It is a build-time dependency only, on Node.js 24+ or Bun 1.3+.

::: tip Guide
This page is the API reference. [The compiler](/guide/compiler) explains the options, the generated module
and the workflow.
:::

## Entry points

| Import                 | Description                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `@znight/compiler`     | The `znight()` Vite plugin, also the default export, and the [API](#programmatic-api) |
| `@znight/compiler/bun` | The [Bun preload](/guide/compiler#bun-preload). Importing it runs it                  |

::: code-group

```ts [vite.config.ts]
import { znight } from '@znight/compiler'
import { defineConfig } from 'vite'

import options from './znight.config.ts'

export default defineConfig({ plugins: [znight(options)] })
```

```ts [znight.config.ts]
import type { ZnightOptions } from '@znight/compiler'

export default { strictValidation: true } satisfies ZnightOptions
```

```toml [bunfig.toml]
[test]
preload = ["@znight/compiler/bun"]
```

:::

## Options

See the [options tables](/guide/compiler#options) of the guide.

## Features

- **Fast.** Parsing and module resolution use [oxc](https://oxc.rs), a native toolchain. In watch mode, only
  the files that changed are parsed again.
- **Real TypeScript semantics.** Renamed imports, barrels, namespace imports, tsconfig `paths`, Vite
  aliases, package `exports`, generics and inherited constructors are all followed.
- **Static evaluation** of decorator arguments: constants across files and packages, template literals,
  arithmetic, `as const`, spreads.
- **Precise errors.** Every [diagnostic](/reference/error-codes) has a location, a code frame and hints.
- **Deterministic output**, byte-identical for full and incremental builds, on every OS.
- **Decorator stripping**, with high-resolution source maps.
- **[Provider libraries](/guide/compiler#provider-libraries)**, from their sources or compiled.
- **[Extensions](/guide/compiler#compiler-extensions)**: feature packages bring their own analysis.

## Programmatic API

```ts
import { compile, formatDiagnostics, generate } from '@znight/compiler'

// Analyse in memory: reads the sources, writes nothing
const { ok, diagnostics, stats } = await compile({ root: process.cwd() })
if (diagnostics.length > 0) console.error(formatDiagnostics(diagnostics, { color: true }))

// Compile and write the generated module, or only check that it is up to date
const { stale } = await generate({ check: true })
```

| Export                     | Description                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------- |
| `znight(options)`          | The Vite plugin                                                                    |
| `compile(options)`         | Compiles in memory and returns a [`CompileResult`](#compile-result)                |
| `generate(options)`        | Compiles and writes the files that changed. `check: true` only compares            |
| `createCompiler(options)`  | Keeps the parse cache between compiles, for watchers                               |
| `formatDiagnostics()`      | Prints diagnostics with code frames. Options: `color`, `cwd`, `summary`            |
| `loadZnightConfig(cwd?)`   | Reads `znight.config.*`, or the file named by `ZNIGHT_CONFIG`: `{ file, options }` |
| `createPreload(options)`   | The Bun preload, with these options. Bun only                                      |
| `znightBunPlugin(options)` | The Bun plugin alone: serves the container from memory, removes the decorators     |
| `renderErrorModule()`      | The module served instead of the container when the compilation fails              |

`generate()` returns the compile result plus three fields: `written` (the files whose content changed), and
in check mode `stale` and `staleFiles`. It never writes when there are errors.

The compiler returned by `createCompiler()` has the same two methods, `compile(changes)` and
`generate(changes)`, where `changes` is `{ changed, added, removed }`.

### Compile result {#compile-result}

```ts
interface CompileResult {
  ok: boolean // no error diagnostic
  diagnostics: Diagnostic[] // syntax errors (ZNIGHT022) first, then by file and position
  code: string // the generated module, or the error module when !ok
  diskCode: string // the copy written to outFile, the same in every mode
  outFile: string // absolute path
  graph: ApplicationGraph
  stats: { files: number; providers: number; durationMs: number; parsed: number }
  library: LibraryOutput | undefined // library mode: dist/znight.providers.json
  extraFiles: ExtraFile[] // written by compiler extensions (an SDL schema...); empty on errors
  watchFiles: string[] // every file the result depends on
  decorators: ReadonlyMap<string, DecoratorRanges> // what the Vite plugin and the Bun preload remove
}

interface Diagnostic {
  code: ErrorCode // 'ZNIGHT001'...
  severity: 'error' | 'warning'
  message: string
  location?: {
    file: string
    line: number
    column: number
    endLine: number
    endColumn: number
    start: number
    end: number
  }
  hints?: string[]
  related?: { message: string; location: Location }[]
}
```

## Learn more

- [The compiler guide](/guide/compiler): how it works, options, generated module, Vite, Bun, CI.
- [Package README](https://github.com/znight-org/znight/tree/main/packages/compiler#readme): every option,
  diagnostic and API in detail.
- [Architecture specification](/contributing/architecture): identities, binding algorithm, extension API.
