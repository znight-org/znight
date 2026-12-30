---
description: "@znight/observability - structured logging with Pino, Prometheus metrics and OpenTelemetry tracing, wired into HTTP requests, message deliveries, scheduled runs, GraphQL operations, WebSocket messages and application events."
---

# @znight/observability <Badge type="tip" text="since 0.1.0" />

Logs, metrics and traces for everything your application does: HTTP requests, message deliveries,
scheduled runs, GraphQL operations, WebSocket messages and application events. Add the plugin, and they
are wired through [hooks](/guide/plugins#hooks). It runs on Node.js 24+ and Bun 1.3+.

```sh
npm install @znight/observability prom-client   # prom-client only for metrics
npm install -D pino-pretty                       # optional: pretty logs in development
```

::: code-group

```ts [src/main.ts]
import { ObservabilityPlugin } from '@znight/observability'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [
    ObservabilityPlugin.configure({
      logging: { level: 'info', redact: ['*.password', 'req.headers.authorization'] },
      metrics: { prefix: 'orders_', server: { port: 9464, path: '/metrics' } },
      tracing: { http: { responseHeader: 'x-trace-id' } },
    }),
    HttpPlugin.configure({ port: 3000 }),
  ],
})
```

:::

::: tip Guide
This page is the reference. To set up logs, metrics and traces step by step, read the
[Observability guide](/guide/observability).
:::

Register `ObservabilityPlugin` **before** the plugins it observes, so that its wrappers are the
outermost.

Each part can be turned off: `metrics: false`, `tracing: false`, `logging: { requests: false }`. The
options may also be a function of the container, to read them from your configuration:

```ts
ObservabilityPlugin.configure(container => ({ logging: { level: container.get(AppConfig).logLevel } }))
```

## What it provides

| Injectable                                                    | Description                                           |
| ------------------------------------------------------------- | ----------------------------------------------------- |
| `Logger`                                                      | Structured pino logger with automatic request context |
| `MetricsRegistry`                                             | Prometheus registry (counters, histograms, gauges)    |
| `Tracer`                                                      | OpenTelemetry tracer                                  |
| `LoggedInterceptor`, `TracedInterceptor`, `MetricInterceptor` | Interceptors behind `@Logged`, `@Traced`, `@Metric`   |

- **The core logs through pino too.** The plugin installs its logger as the application logger, and tags
  those entries with `component: 'znight'`. `replaceCoreLogger: false` opts out.
- **Nothing is lost on shutdown.** Logs and spans are flushed when the application stops.
- **Error reporters** such as Sentry listen to the `error:report` hook, next to this plugin. Nothing is
  logged twice. See [Report errors](/guide/plugins#report-errors-error-report).

## Logging

How to log: [Logging](/guide/observability#logging) in the guide.

`Logger` accepts `(message, context | Error)`, and pino's `(context, message)`. `child()`,
`isLevelEnabled()`, `level` and `flush()` work as in pino. Every entry written while handling a request
or a message carries `requestId`, `traceId` and `spanId`.

The plugin writes one entry per HTTP request (`request completed`) and one per message delivery.

| `logging` option    | Default                  | Description                                                  |
| ------------------- | ------------------------ | ------------------------------------------------------------ |
| `level`             | `LOG_LEVEL`, else `info` | Minimum level                                                |
| `name`              |                          | The name of the logger                                       |
| `base`              | `{ pid, hostname }`      | Fields added to every entry; `null` for none                 |
| `redact`            |                          | Paths censored by pino                                       |
| `pretty`            | `false`                  | Readable logs with `pino-pretty`: `true`, or `PrettyOptions` |
| `timestamp`         | `'epoch'`                | `'epoch'`, `'iso'` or `false`                                |
| `transport`         | `consoleTransport()`     | Where the logs go (below)                                    |
| `replaceCoreLogger` | `true`                   | Install the logger as the application logger                 |

| Transport               | Output                                                |
| ----------------------- | ----------------------------------------------------- |
| `consoleTransport()`    | JSON lines on stdout                                  |
| `prettyTransport()`     | Readable lines, with `pino-pretty`                    |
| `cloudwatchTransport()` | The JSON format of Lambda and CloudWatch              |
| `datadogTransport()`    | The HTTP intake of Datadog, with batching and retries |

With `pretty: true`, each entry is one line, without `pid`, `hostname`, `traceId` and `spanId`. The
[package README](../../packages/observability/README.md#pretty-output-development) lists the
`PrettyOptions` that change this.

`datadogTransport()` renames the fields that clash with Datadog's reserved attributes, such as the HTTP
`status` of request logs.

### Static loggers

`getLogger(name)` returns a logger for code outside dependency injection, even at module load
([how](/guide/observability#static-loggers)).

- Its entries go through the logger of the running application, with `{ logger: name }`.
- The first 1000 entries written before the application exists are buffered.
- `setFallbackLogger()` sets the logger used when no application runs.

The [package README](../../packages/observability/README.md) covers several applications in one process.

## Metrics

Metrics need the optional peer `prom-client`. The plugin serves them on a dedicated server,
`http://0.0.0.0:9464/metrics` by default (`server: false` disables it).

It records the rate, the errors and the duration of HTTP requests and message deliveries, plus process
metrics. The main ones are `http_server_requests_total` and `http_server_request_duration_seconds`.

**Labels stay bounded.** Requests are labelled by route pattern, never by raw path. The `type` label of
messages is `unmatched` when no handler matched, and capped per handler: `maxTypesPerHandler` (50), then
`_OTHER`.

Add your own metrics with `MetricsRegistry` or the `@Metric()` decorator. `counter`, `gauge`,
`histogram` and `summary` return the metric of that name, and create it the first time.

## Tracing

| Span       | Created for                                                                                     |
| ---------- | ----------------------------------------------------------------------------------------------- |
| `SERVER`   | every HTTP request                                                                              |
| `CONSUMER` | every message delivery                                                                          |
| `PRODUCER` | every message published through `MessageBroker`, which carries the trace context in its headers |

Traces cross services with the W3C trace context: an incoming `traceparent` is continued, and responses
carry a `traceresponse` header.

**Exporting spans needs an SDK.** Znight only uses the OpenTelemetry **API**. Register any SDK before
the first request, such as the Node SDK with a `serviceName` and an exporter.

**Without an SDK**, spans are no-ops. The incoming trace ids still reach the logs, the `traceresponse`
header and the messages you publish while handling the request.

Add spans to your own methods with `@Traced()`, or with the `Tracer`: `withSpan`, `startSpan`, `inject`
and `extract`.

## GraphQL operations

With [`@znight/graphql`](/packages/graphql), the plugin also observes every operation:

- **One span** per operation, `query Books` for instance, child of the span of the HTTP request. The span
  of a subscription covers its whole life. The query text is recorded only when you ask for it, with
  `document: true`.
- **Two metrics**: `graphql_operations_total{type, name, outcome}` and
  `graphql_operation_duration_seconds{type, name}`.
- **Logs**, off by default because the HTTP request is logged already. An entry is a `warn` for the
  `partial` and `rejected` outcomes, and an `error` for `error`.

```ts
ObservabilityPlugin.configure({
  logging: { graphql: true },
  metrics: { graphql: { maxOperationNames: 50 } },
  tracing: { graphql: { document: true } },
})
```

Each part takes `false`, or its options. With all three off, operations do not pay for the hook.

Clients choose operation names, so the `name` label is capped: `maxOperationNames` (100), then
`_OTHER`. Anonymous operations are `anonymous`.

## Scheduled jobs, WebSockets and application events

The plugin observes [`@znight/schedule`](/packages/schedule), [`@znight/websocket`](/packages/websocket)
and [`@znight/events`](/packages/events) too. Every part is on by default, with its own switch:

|           | Logs                | Metrics             | Spans               |
| --------- | ------------------- | ------------------- | ------------------- |
| Schedule  | `logging.jobs`      | `metrics.schedule`  | `tracing.schedule`  |
| WebSocket | `logging.websocket` | `metrics.websocket` | `tracing.websocket` |
| Events    | `logging.events`    | `metrics.events`    | `tracing.events`    |

### Scheduled runs

- **Logs**: one entry per run.
- **Span**: `schedule <job>`, the root of a new trace, except for manual runs.
- **Metrics**: `schedule_runs_total{job, outcome}`, `schedule_run_duration_seconds`,
  `schedule_run_lateness_seconds`, `schedule_active_runs` and
  `schedule_last_success_timestamp_seconds{job}`. Use the last one to alert on a job that has not
  succeeded for a while.

### WebSocket messages

- **Logs**: one entry per closed connection and per failed message.
  `logging: { websocket: { messages: true } }` adds a `debug` entry per message.
- **Span**: `WS <path> <event>` per inbound message, the root of a new trace linked to the handshake.
- **Metrics**: `websocket_connections_active{gateway}`,
  `websocket_connections_total{gateway, initiator}`, `websocket_messages_received_total` and
  `websocket_message_duration_seconds{gateway, event, outcome}`.

### Application events

- **Logs**: a `debug` entry per publication.
- **Spans**: `publish <Event>` around the inline phase, and one per listener.
- **Metrics**: `znight_events_published_total{event}` and
  `znight_event_listener_duration_seconds{event, listener, detached, outcome}`.

### Caches {#caches}

[`@znight/cache`](/packages/cache) has metrics only (`metrics.cache`):

- `cache_calls_total{cache, operation, outcome}`. `outcome` is `hit`, `miss`, `shared` (the call joined another one),
  `done` or `error` (the store failed).
- `cache_load_duration_seconds{cache}`: the time spent in the cached method, when it ran.

The [package README](../../packages/observability/README.md) lists every attribute, label and option.

## Interceptor decorators

```ts
import { Logged, Metric, Traced } from '@znight/observability'

@Injectable()
export class InvoiceService {
  @Logged({ level: 'debug', args: true }) // one entry per call: duration, or the error
  @Traced() // a span per call
  @Metric() // method_duration_seconds{class, method, outcome}
  async issue(order: Order): Promise<Invoice> {
    // ...
  }
}
```

They work on any provider method, sync or async, because they are
[method interceptors](/guide/aop). A synchronous method stays synchronous. Their options are literals,
validated when the application is created.

| Decorator        | Options                                                                    |
| ---------------- | -------------------------------------------------------------------------- |
| `@Logged(opts?)` | `level` (`'debug'`), `errorLevel` (`'error'`), `args`, `result`, `message` |
| `@Traced(opts?)` | `name` (`<Class>.<method>`), `attributes`, `kind` (`'internal'`)           |
| `@Metric(opts?)` | `type` (`'histogram'` or `'counter'`), `name`, `help`, `labels`, `buckets` |
