# @znight/testing

## 0.9.7

### Patch Changes

- @znight/core@0.9.7

## 0.9.6

### Patch Changes

- @znight/core@0.9.6

## 0.9.5

### Patch Changes

- Updated dependencies [0a60a55]
  - @znight/core@0.9.5

## 0.9.4

### Patch Changes

- Updated dependencies [5693c09]
- Updated dependencies [714a9ce]
  - @znight/core@0.9.4

## 0.9.3

### Patch Changes

- Updated dependencies [afadd62]
  - @znight/core@0.9.3

## 0.9.2

### Patch Changes

- @znight/core@0.9.2

## 0.9.1

### Patch Changes

- @znight/core@0.9.1

## 0.9.0

### Patch Changes

- 394c247: `znight openapi` reads the `metadata` export of the generated module, and the `@znight/testing` messages and JSDoc name `{ metadata }` instead of `__ZNIGHT_METADATA__` (RFC 0015).
- Updated dependencies [394c247]
  - @znight/core@0.9.0

## 0.8.0

### Patch Changes

- @znight/core@0.8.0

## 0.7.3

### Patch Changes

- Updated dependencies [bb1c8f1]
  - @znight/core@0.7.3

## 0.7.2

### Patch Changes

- @znight/core@0.7.2

## 0.7.1

### Patch Changes

- 3cbfd77: The `homepage` of every package points to its page of the documentation site.
- Updated dependencies [3cbfd77]
  - @znight/core@0.7.1

## 0.7.0

### Patch Changes

- @znight/core@0.7.0

## 0.6.6

### Patch Changes

- @znight/core@0.6.6

## 0.6.5

### Patch Changes

- @znight/core@0.6.5

## 0.6.4

### Patch Changes

- Updated dependencies [74b6b04]
  - @znight/core@0.6.4

## 0.6.3

### Patch Changes

- Updated dependencies [dede0c2]
  - @znight/core@0.6.3

## 0.6.2

### Patch Changes

- @znight/core@0.6.2

## 0.6.1

### Patch Changes

- @znight/core@0.6.1

## 0.6.0

### Patch Changes

- f6cbef6: `TestApp.connect()` opens in-memory WebSocket connections through `WebSocketPlugin`, `connectWebSocket()` connects over the network with the same `TestWsClient`, and `TestApp` boots the gateways of `metadata.extensions.websocket` with their guards (RFC 0003).
- Updated dependencies [f6cbef6]
  - @znight/core@0.6.0

## 0.5.1

### Patch Changes

- @znight/core@0.5.1

## 0.5.0

### Patch Changes

- Updated dependencies [469d6bf]
  - @znight/core@0.5.0

## 0.4.0

### Minor Changes

- 3bb4597: Custom parameter decorators (RFC 0010): `createParamDecorator<T, D>({ http, graphql, messaging })` defines a `@CurrentUser()` of your own, checked at build time (target, transport, data argument, value type) and called directly by the generated `invoke` of routes, GraphQL fields and message handlers; resolvers are functions or `ParamResolver` providers in any scope. The compiler adds `AnalyzeContext.paramDecorator` and `TypeHelpers.assignable` to the extension API; `TestApp` instantiates parameter resolvers with the controllers, resolvers and consumers.

### Patch Changes

- Updated dependencies [3bb4597]
  - @znight/core@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [75f4b8c]
  - @znight/core@0.3.0

## 0.2.2

### Patch Changes

- @znight/core@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [1ecae4f]
  - @znight/core@0.2.1

## 0.2.0

### Patch Changes

- @znight/core@0.2.0

## 0.1.4

### Patch Changes

- c21ef01: `TestApp` boots GraphQL resolvers, their guards and loaders by default.
- Updated dependencies [c21ef01]
  - @znight/core@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [39f7f5f]
  - @znight/core@0.1.3

## 0.1.2

### Patch Changes

- @znight/core@0.1.2

## 0.1.1

### Patch Changes

- @znight/core@0.1.1

## 0.1.0

### Initial release

- First public release of `@znight/testing`. Znight testing utilities: TestBed with auto-mocking and TestApp for end-to-end tests.
