---
description: Logs, metrics and traces with @znight/observability - set up the plugin, what is instrumented automatically, structured logging with request context, static loggers, custom Prometheus metrics, OpenTelemetry tracing across HTTP and messaging, and error reporting.
---

# Observability

Register `ObservabilityPlugin`, and every request, message and scheduled job of your application is logged,
measured and traced. You do not touch your controllers.

- **Logs** are written by Pino.
- **Metrics** are served to Prometheus.
- **Traces** use OpenTelemetry.

This page shows how to use them. The [package reference](/packages/observability) lists the options and the name of
every metric and span.

## Set up {#setup}

```sh
npm install @znight/observability prom-client   # prom-client only for metrics
npm install -D pino-pretty                       # optional: pretty logs in development
```

```ts [src/main.ts]
import { HttpPlugin } from '@znight/http'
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
await app.start()
```

Register `ObservabilityPlugin` **first**: it then sees everything that the other plugins do.

To read an option from your configuration, pass a function:
`ObservabilityPlugin.configure(c => ({ logging: { level: c.get(AppConfig).logLevel } }))`.

## What is instrumented {#instrumented}

| Activity                           | Logs                                       | Metrics                   | Traces                                 |
| ---------------------------------- | ------------------------------------------ | ------------------------- | -------------------------------------- |
| HTTP requests                      | One entry per request                      | Count, duration, by route | One span, continues the caller's trace |
| [Messages](./messaging)            | One entry per message                      | Count, duration, by queue | One span to publish, one to consume    |
| [Scheduled jobs](./scheduling)     | One entry per run                          | Count, duration, lateness | One span per run                       |
| [GraphQL operations](./graphql)    | With `logging: { graphql: true }`          | Count, duration           | One span per operation                 |
| [WebSocket messages](./websockets) | One entry per closed connection or failure | Connections, messages     | One span per inbound message           |
| [Application events](./events)     | One `debug` entry per publication          | Publications, durations   | One span per publication and listener  |
| [Cached methods](./caching)        | Only when the store fails                  | Hits, misses, load time   | None                                   |
| Your methods                       | With `@Logged()`                           | With `@Metric()`          | With `@Traced()`                       |

- **To turn a part off**, use its option: `metrics: false`, `tracing: false`, `logging: { requests: false }`...
- **To find the exact names** of the metrics and spans, see the
  [reference](/packages/observability#metrics).

The number of metric series stays small. Routes are labelled by pattern (`/users/:id`), never by path, and names
chosen by clients are capped.

## Logging {#logging}

Inject the `Logger`:

```ts
import { Injectable } from '@znight/core'
import { Logger } from '@znight/observability'

@Injectable()
export class PaymentService {
  constructor(private readonly logger: Logger) {}

  async charge(order: Order) {
    this.logger.info('charging order', { orderId: order.id, amount: order.total })
  }
}
```

- **Request context.** Every entry written during a request carries its `requestId`, `traceId` and `spanId`. You find
  all the lines of a request without passing anything around.
- **Level.** It comes from the `level` option, else from `LOG_LEVEL`, else it is `info`.
- **Redaction.** `redact` hides fields in every entry, such as `'*.password'` or `'req.headers.authorization'`.
- **One format.** Znight and its plugins write through the same logger as your code.
- **Shutdown.** The last entries are written before the process exits.

### Pretty output in development {#pretty}

With `pretty: true` and `pino-pretty` installed, each entry is one readable line:

```txt
[14:38:00.040] INFO (users-api): [UserService] User created {"requestId":"req-7f3a","userId":42}
[14:38:00.041] INFO (users-api): [GET] [/users/42] - [200] 3.3ms {"requestId":"req-7f3a"}
[14:38:00.041] INFO (users-api): [queue orders] message processed 12ms {"type":"order.created","messageId":"msg-1","attempt":1,"consumer":"OrderConsumer","handler":"onCreated"}
```

Use it in development only. A project created by `znight new` is already set up this way: readable lines with
`znight dev`, JSON lines in production.

### Choose a transport {#transports}

| Transport               | Where the logs go                                                     |
| ----------------------- | --------------------------------------------------------------------- |
| `consoleTransport()`    | JSON lines on stdout. The default, made for containers and Kubernetes |
| `cloudwatchTransport()` | Stdout, in the format of Lambda and CloudWatch                        |
| `datadogTransport()`    | Datadog, over HTTP, in batches and with retries                       |

Their options are in the [reference](/packages/observability#logging).

### Static loggers {#static-loggers}

Prefer the injected `Logger`. For code that is not a provider, `getLogger()` returns a logger that works anywhere,
even when a module loads. It also replaces the `new Logger(X.name)` of NestJS without changing your constructors:

```ts
import { getLogger } from '@znight/observability'

export class UserImporter {
  private readonly logger = getLogger(UserImporter.name)

  import(rows: readonly unknown[]): void {
    this.logger.info('Importing users', { count: rows.length })
  }
}
```

Its entries go through the logger of the running application, with the same level, redaction and request context.
Entries written before the application exists are kept, then written.

In tests without an application, silence it in the test preload with
`setFallbackLogger(new Logger({ level: 'silent' }))`.

## Metrics {#metrics}

When `prom-client` is installed, metrics are served on their own port: `http://0.0.0.0:9464/metrics` by default. They
are therefore never exposed with your API, nor blocked by its guards.

To expose them yourself, set `metrics: { server: false }` and return `MetricsRegistry.metrics()`.

### Your own metrics {#custom-metrics}

Inject `MetricsRegistry`, and create a counter, a gauge, a histogram or a summary:

```ts
import { Injectable } from '@znight/core'
import { type Counter, MetricsRegistry } from '@znight/observability'

@Injectable()
export class OrderService {
  readonly #placed: Counter

  constructor(metrics: MetricsRegistry) {
    this.#placed = metrics.counter('orders_placed_total', { help: 'Orders placed', labelNames: ['channel'] })
  }

  place(order: Order) {
    this.#placed.inc({ channel: order.channel })
  }
}
```

Do not use an id or an email as a label: each value creates a new series.

To measure the duration of a method, `@Metric()` is enough: see [below](#decorators).

## Tracing {#tracing}

Znight creates the spans, and **your OpenTelemetry SDK exports them**. Register the SDK before the first request,
for example the Node SDK with an OTLP exporter, or pass a `tracerProvider` in the options. Without an SDK, no span is
recorded, but the trace ids that you receive still appear in the logs.

**One trace crosses your services.** An incoming `traceparent` header is continued, and the trace also travels in the
headers of the messages you publish. In the [`microservice` example](/examples#microservice), `POST /orders`, its
message in RabbitMQ and the consumer in another process share the same trace id.

**To add your own spans**, use `@Traced()` on a method, or inject the `Tracer` for finer control.

## Interceptor decorators {#decorators}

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

They work on any method of a provider, synchronous or not. Their
[options](/packages/observability#interceptor-decorators) are in the reference.

## Report errors {#error-reporting}

Unexpected failures, such as a `500`, a dead-lettered message or a failed job, are logged. They are also sent once to
the `error:report` hook. To forward them to Sentry or another tracker, listen to this hook in a small plugin: see
[the Sentry recipe](./plugins#report-errors-error-report).

## Testing {#testing}

In tests, silence the logs and turn the metrics off:

```ts
ObservabilityPlugin.configure({ logging: { level: 'silent' }, metrics: false })
```

To check log entries, give `logging` a `destination` and parse its JSON lines, as the tests of the `worker` example
do.
