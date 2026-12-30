# @znight/cli

## 0.9.7

### Patch Changes

- Updated dependencies [aba59c9]
  - @znight/compiler@0.9.7
  - @znight/openapi@0.9.7
  - @znight/core@0.9.7

## 0.9.6

### Patch Changes

- @znight/openapi@0.9.6
  - @znight/compiler@0.9.6
  - @znight/core@0.9.6

## 0.9.5

### Patch Changes

- Updated dependencies [0a60a55]
  - @znight/core@0.9.5
  - @znight/compiler@0.9.5
  - @znight/openapi@0.9.5

## 0.9.4

### Patch Changes

- fa4b8dd: Update @clack/prompts from ^1.9.0 to ^1.9.1, magic-string from ^1.5.3 to ^1.5.4, oxc-parser from ^0.164.0 to ^0.165.1.
- Updated dependencies [5693c09]
- Updated dependencies [fa4b8dd]
- Updated dependencies [714a9ce]
  - @znight/core@0.9.4
  - @znight/compiler@0.9.4
  - @znight/openapi@0.9.4

## 0.9.3

### Patch Changes

- 49e8700: Accept Hono 5 and light-my-request 7 as peer dependencies, next to Hono 4 and light-my-request 6. `znight new` installs the new majors.
- Updated dependencies [1e493a5]
- Updated dependencies [afadd62]
- Updated dependencies [49e8700]
- Updated dependencies [49e8700]
  - @znight/compiler@0.9.3
  - @znight/core@0.9.3
  - @znight/openapi@0.9.3

## 0.9.2

### Patch Changes

- 5dda63f: Update @clack/prompts from ^1.8.1 to ^1.9.0, oxc-parser from ^0.157.0 to ^0.158.0.
- Updated dependencies [5dda63f]
  - @znight/compiler@0.9.2
  - @znight/openapi@0.9.2
  - @znight/core@0.9.2

## 0.9.1

### Patch Changes

- Updated dependencies [5e828fc]
  - @znight/compiler@0.9.1
  - @znight/openapi@0.9.1
  - @znight/core@0.9.1

## 0.9.0

### Minor Changes

- 394c247: `znight new` scaffolds `src/main.ts` with the generated `createApplication()` and a `src/app.ts` exporting `plugins(options)`, the plugin list shared by `main.ts` and the `TestApp` tests (which pass `{ port: 0, logLevel: 'silent', config: { loaders: [inline({})] } }`, so that no `.env` file or environment variable reaches them), so that the tests run the production wiring; the tests import `{ metadata }` from the generated module (RFC 0015). The generator hints point at `src/app.ts`.

### Patch Changes

- Updated dependencies [394c247]
- Updated dependencies [394c247]
  - @znight/compiler@0.9.0
  - @znight/core@0.9.0
  - @znight/openapi@0.9.0

## 0.8.0

### Patch Changes

- @znight/compiler@0.8.0
  - @znight/core@0.8.0
  - @znight/openapi@0.8.0

## 0.7.3

### Patch Changes

- Updated dependencies [bb1c8f1]
  - @znight/core@0.7.3
  - @znight/compiler@0.7.3
  - @znight/openapi@0.7.3

## 0.7.2

### Patch Changes

- @znight/compiler@0.7.2
  - @znight/core@0.7.2
  - @znight/openapi@0.7.2

## 0.7.1

### Patch Changes

- 3cbfd77: The `homepage` of every package points to its page of the documentation site.
- Updated dependencies [3cbfd77]
  - @znight/compiler@0.7.1
  - @znight/core@0.7.1
  - @znight/openapi@0.7.1

## 0.7.0

### Patch Changes

- 209fe6a: `znight new`: the generated `AppConfig.environment` defaults to `'production'`, so an application started without `NODE_ENV` logs JSON; `znight dev` still sets `development`.
- 4bb74a2: `znight new`: the OpenAPI document is `src/openapi.ts` and sets `info` (title, description, version), `--openapi-ui none` (and a "No UI" choice) configures no API reference UI, and observability logs are pretty-printed in development (`NODE_ENV`, read through `AppConfig.environment` with `config`; `pino-pretty` added as a dev dependency) and JSON in production, with metrics and tracing off.
- Updated dependencies [8dbbb4b]
  - @znight/openapi@0.7.0
  - @znight/compiler@0.7.0
  - @znight/core@0.7.0

## 0.6.6

### Patch Changes

- Updated dependencies [d85b11b]
  - @znight/compiler@0.6.6
  - @znight/openapi@0.6.6
  - @znight/core@0.6.6

## 0.6.5

### Patch Changes

- @znight/openapi@0.6.5
  - @znight/compiler@0.6.5
  - @znight/core@0.6.5

## 0.6.4

### Patch Changes

- Updated dependencies [74b6b04]
- Updated dependencies [74b6b04]
  - @znight/compiler@0.6.4
  - @znight/core@0.6.4
  - @znight/openapi@0.6.4

## 0.6.3

### Patch Changes

- 345cd53: Cancel znight dev restarts already in flight, never restart while it shuts down, stop generate --watch cleanly on Ctrl+C, and let the application stop gracefully on Ctrl+C on Windows.
- a962d75: `znight new`: Fastify is the default adapter, new `graphql` and `websocket` features, `--openapi-ui scalar|swagger`, a named logger with the `observability` feature, and a multi-stage `Dockerfile` (`--no-docker` to skip it).
- Updated dependencies [345cd53]
- Updated dependencies [0eeac37]
- Updated dependencies [dede0c2]
  - @znight/openapi@0.6.3
  - @znight/compiler@0.6.3
  - @znight/core@0.6.3

## 0.6.2

### Patch Changes

- @znight/compiler@0.6.2
  - @znight/core@0.6.2
  - @znight/openapi@0.6.2

## 0.6.1

### Patch Changes

- @znight/openapi@0.6.1
  - @znight/compiler@0.6.1
  - @znight/core@0.6.1

## 0.6.0

### Patch Changes

- Updated dependencies [f6cbef6]
  - @znight/core@0.6.0
  - @znight/openapi@0.6.0
  - @znight/compiler@0.6.0

## 0.5.1

### Patch Changes

- @znight/compiler@0.5.1
  - @znight/core@0.5.1
  - @znight/openapi@0.5.1

## 0.5.0

### Patch Changes

- Updated dependencies [469d6bf]
  - @znight/core@0.5.0
  - @znight/compiler@0.5.0
  - @znight/openapi@0.5.0

## 0.4.0

### Patch Changes

- Updated dependencies [3bb4597]
  - @znight/core@0.4.0
  - @znight/compiler@0.4.0
  - @znight/openapi@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [75f4b8c]
  - @znight/core@0.3.0
  - @znight/compiler@0.3.0
  - @znight/openapi@0.3.0

## 0.2.2

### Patch Changes

- @znight/compiler@0.2.2
  - @znight/core@0.2.2
  - @znight/openapi@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [1ecae4f]
  - @znight/compiler@0.2.1
  - @znight/core@0.2.1
  - @znight/openapi@0.2.1

## 0.2.0

### Patch Changes

- Updated dependencies [b6119e6]
  - @znight/compiler@0.2.0
  - @znight/openapi@0.2.0
  - @znight/core@0.2.0

## 0.1.4

### Patch Changes

- c21ef01: Type shapes gain instance members (getters, visibility), enum members and literal order; extensions can declare lazy edges and emit extra files, which `znight generate --check` reports when stale.
- Updated dependencies [1fb7b0e]
- Updated dependencies [c21ef01]
- Updated dependencies [c21ef01]
  - @znight/openapi@0.1.4
  - @znight/compiler@0.1.4
  - @znight/core@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [39f7f5f]
- Updated dependencies [39f7f5f]
  - @znight/core@0.1.3
  - @znight/compiler@0.1.3
  - @znight/openapi@0.1.3

## 0.1.2

### Patch Changes

- @znight/openapi@0.1.2
  - @znight/compiler@0.1.2
  - @znight/core@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [dc8ac11]
  - @znight/compiler@0.1.1
  - @znight/openapi@0.1.1
  - @znight/core@0.1.1

## 0.1.0

### Initial release

- First public release of `@znight/cli`. Znight CLI: scaffold projects, generate code, run dev server and builds.
