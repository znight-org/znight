# @znight/observability

## 0.9.7

### Patch Changes

- @znight/core@0.9.7

## 0.9.6

### Patch Changes

- @znight/core@0.9.6

## 0.9.5

### Patch Changes

- 0a60a55: New package `@znight/cache` (RFC 0017, milestone 1): cache the results of methods with typed caches. `createCache()` declares a cache, `@Cacheable()` fills it, `@CacheEvict()` empties it, and the compiler checks the keys and the values (`ZNIGHT090`). Concurrent calls share one load, and a load that started before an eviction is never stored. In-memory store, `CacheManager`, and a conformance suite to write a store of your own. `@znight/observability` adds the metrics `cache_calls_total` and `cache_load_duration_seconds`. Compiler extensions can now add method interceptors with generated options (`DecoratorSpec.interceptor`, `CompilerExtension.interceptorOptions`). `Duration` moves to `@znight/core`, and `@znight/schedule` still exports it.
- Updated dependencies [0a60a55]
  - @znight/core@0.9.5

## 0.9.4

### Patch Changes

- Updated dependencies [5693c09]
- Updated dependencies [714a9ce]
  - @znight/core@0.9.4

## 0.9.3

### Patch Changes

- 1e493a5: Start about 15 ms faster on Node.js: `node:http` and the `Response` check no longer load undici before an application needs it.
- 1e493a5: Trace requests with less overhead: a context is activated once instead of twice per request, and nothing is computed for the no-op spans of an application without OpenTelemetry SDK.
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

- cf435ed: Pretty (development) logs print one line per entry: short messages for HTTP requests (`[GET] [/users/42] - [200] 3.3ms`), message deliveries, scheduled runs, GraphQL operations, WebSocket messages and events, a `[name]` prefix for named loggers, `pid`, `hostname`, `traceId` and `spanId` hidden; the JSON output is unchanged.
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

- 74b6b04: Datadog transport: during `flush()` / `close()`, a batch that fails with an error status loses only itself; the rest of the buffer is dropped only when the intake is unreachable (network error, timeout).
- Updated dependencies [74b6b04]
  - @znight/core@0.6.4

## 0.6.3

### Patch Changes

- 345cd53: Bound GraphQL operation names and message types in metric labels, take span client addresses from the trustProxy-aware HTTP context, bound the Datadog flush when the intake is down, and harden Logger.flush()/close() and MetricsServer.listen().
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

- f6cbef6: WebSocket instrumentation (RFC 0003 §8.10): a `SERVER` span per inbound message (a new trace linked to the handshake span), `websocket_*` connection and message metrics, and logs of closed connections and failed messages, switchable with `tracing.websocket`, `metrics.websocket` and `logging.websocket`.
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

### Patch Changes

- Updated dependencies [3bb4597]
  - @znight/core@0.4.0

## 0.3.0

### Patch Changes

- 75f4b8c: GraphQL operation spans carry `znight.graphql.driver` when a GraphQL driver other than the built-in transport received the operation (RFC 0009).
- Updated dependencies [75f4b8c]
  - @znight/core@0.3.0

## 0.2.2

### Patch Changes

- 90cf396: Add `getLogger(name)`, a static logger for code outside dependency injection (or migrating NestJS `new Logger(X.name)`), routed to the running application's logger, buffered before it exists, and `setFallbackLogger()` to silence or capture it in tests without an application.
- @znight/core@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [1ecae4f]
  - @znight/core@0.2.1

## 0.2.0

### Patch Changes

- 5306d9f: Observe GraphQL operations (RFC 0005 O1): the plugin wraps the `graphql:operation` hook with a span per operation (`tracing.graphql`, `graphql.document` opt-in), `graphql_operations_total` and `graphql_operation_duration_seconds` with operation names capped at `maxOperationNames` (`metrics.graphql`), and opt-in operation logs (`logging.graphql`); no wrapper is registered when all three are off.
- @znight/core@0.2.0

## 0.1.4

### Patch Changes

- b6d42bc: `ObservabilityPlugin` registers only the hooks of the features its options enable: with HTTP logging, metrics and tracing off, no `http:request` wrapper slows requests down.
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

- First public release of `@znight/observability`. Znight observability plugin: structured logging (Pino), Prometheus metrics and OpenTelemetry tracing.
