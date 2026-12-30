---
description: "@znight/messaging - message consumers with typed handlers, retries with backoff and dead-letter queues on RabbitMQ, SQS, Kafka, Google Cloud Pub/Sub, NATS JetStream, Azure Service Bus, Redis Streams or in memory."
---

# @znight/messaging <Badge type="tip" text="since 0.1.0" />

Message consumers for Znight: typed handlers, retries with backoff and dead letters. The same code runs on
RabbitMQ, Amazon SQS, Kafka, Google Cloud Pub/Sub, NATS JetStream, Azure Service Bus or Redis Streams, and
in memory for tests. It runs on Node.js 24+ and Bun 1.3+.

```sh
npm install @znight/messaging amqplib   # and the client of your broker: see Drivers
```

```ts [src/main.ts]
import { MessagingPlugin } from '@znight/messaging'
import { rabbitmq } from '@znight/messaging/rabbitmq'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [MessagingPlugin.configure({ driver: rabbitmq({ url: 'amqp://localhost' }) })],
})
await app.start()
```

::: tip Guide
This page is the reference. To write consumers and workers step by step (validation, failures,
idempotency, publishing, shutdown, tests), read the [Messaging guide](/guide/messaging).
:::

## Consumers

```ts
import { Consumer, Message, OnMessage, Retry } from '@znight/messaging'

@Consumer('orders')
export class OrderConsumer {
  @OnMessage('order.created')
  @Retry({ attempts: 5, backoff: 'exponential', delay: 1_000, maxDelay: 60_000 })
  async onCreated(@Message(OrderCreatedSchema) event: OrderCreated) {}
}
```

A complete consumer, with `@OnError` and `NonRetryableError`:
[Write a consumer](/guide/messaging#consumers).

| Decorator                                           | Target | Description                                                                     |
| --------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| `@Consumer(queue)`, `@Consumer(options)`            | class  | A provider that consumes `queue`                                                |
| `@OnMessage(type?)`                                 | method | Handles the messages of `type`; without `type`, the default handler             |
| `@Retry({ attempts, backoff?, delay?, maxDelay? })` | method | The retry policy                                                                |
| `@OnError()`                                        | method | `(error, message) => void \| 'ack'`, when a message will not be retried anymore |
| `@Message(schema?)`                                 | param  | The payload, validated by a Standard Schema (Zod, Valibot...) when given        |
| `@Headers(name?)`                                   | param  | All headers, or one header                                                      |
| `@Ctx()`                                            | param  | The `InboundMessage`                                                            |

- **`@Consumer` options**: `queue`, `scope`, `concurrency`, `deadLetter`, and the options of the driver.
  A consumer is a singleton. `scope: 'request'` gives one instance per message.
- **`@OnMessage` types** are exact, or patterns where `*` matches anything (`'order.*'`).
- **`@Retry`**: `attempts` counts the first delivery. `backoff` is `'exponential'` (default) or `'fixed'`.

The compiler checks consumers ([`ZNIGHT011`](/reference/error-codes#znight011)): a consumer has a handler,
two handlers never match the same type, and one class consumes each queue. A `@Message()` parameter without
schema is [`ZNIGHT017`](/reference/error-codes#znight017): a warning, or an error with `strictValidation`.

## Delivery semantics

Delivery is **at least once**: the same message can arrive twice, so handlers must be idempotent. The guide
explains [failures and idempotency](/guide/messaging#failures). The rules:

1. Each delivery runs in its own [request scope](/guide/scopes#request-scopes), where `InboundMessage` is
   injectable.
2. The handler is selected by `message.type`: exact match, then patterns, then the default handler.
3. A handler that succeeds **acks** the message.
4. A handler that fails is **retried**, while attempts are left.
5. A failure that cannot be retried **dead-letters** the message, after `@OnError`.

### Retries {#retries}

A short delay is waited in the process. A longer one uses the native mechanism of the broker, listed in
[Drivers](#drivers). The broker counts the attempts, or an `x-znight-attempt` header does.

The application refuses to boot when the driver cannot honour a `@Retry` policy
([`ZNIGHT011`](/reference/error-codes#znight011)).

### Dead letters {#dead-letters}

These failures are terminal: the last attempt, a `NonRetryableError`, a payload that its schema rejects
(`MessageValidationError`), a body that cannot be decoded, a message without a matching handler.

`@OnError` runs first. When it returns `'ack'`, the message is dropped. Otherwise the message goes to the
dead-letter queue, with its body, type, id and headers, plus:

| Header                        | Value                       |
| ----------------------------- | --------------------------- |
| `x-znight-dead-letter-reason` | Why it was dead-lettered    |
| `x-znight-error`              | The error                   |
| `x-znight-original-queue`     | Where it came from          |
| `x-znight-attempts`           | How many times it was tried |

The original is acked only once the dead letter is confirmed. If that publish fails, the message is
released and redelivered.

### Shutdown {#shutdown}

On shutdown, consumers stop receiving and `message.signal` is aborted. Messages waiting for a retry are given
back to the broker, and the handlers in flight are awaited. No message is dropped.

## Publishing

Inject `MessageBroker`, provided by the plugin ([how](/guide/messaging#publish)). `publish(queue, payload,
options?)` resolves with `{ id }` once the broker has **confirmed** the message.

| Option                  | Description                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `type`, `headers`, `id` | The type, the headers and the id of the message                                       |
| `contentType`           | The content type of the body                                                          |
| `key`                   | Kafka partition key, SQS FIFO group, Pub/Sub ordering key, Service Bus session id     |
| `delay`                 | Delayed delivery, at most 15 minutes on SQS; not supported by Kafka, Pub/Sub and NATS |

## Plugin options

`MessagingPlugin.configure(options)`, or a function of the container. Invalid options fail the boot with
[`ZNIGHT011`](/reference/error-codes#znight011).

| Option                  | Default                                        | Description                                              |
| ----------------------- | ---------------------------------------------- | -------------------------------------------------------- |
| `driver`                | required                                       | The [driver](#drivers) of your broker                    |
| `codec`                 | JSON                                           | How payloads are encoded and decoded                     |
| `consume`               | `true`                                         | `false` for a process that only publishes                |
| `defaults.retry`        | 3 attempts, exponential from 1 s, at most 30 s | The policy without `@Retry`; `false`: a single attempt   |
| `defaults.concurrency`  | `1`                                            | Messages of a consumer handled at once                   |
| `defaults.deadLetter`   | the name chosen by the driver                  | `(queue) => name`, or `false`                            |
| `defaults.requeueDelay` | 1 s                                            | Pause before releasing a message whose settlement failed |

A process with consumers stays alive after `app.start()`, whatever the driver. It stops through `app.stop()`
or a signal.

## Drivers

| Driver                                  | Import                                | Peer dependency                                 | Delayed retries            |
| --------------------------------------- | ------------------------------------- | ----------------------------------------------- | -------------------------- |
| In memory                               | `@znight/messaging/memory`            | —                                               | in process                 |
| [RabbitMQ](#rabbitmq)                   | `@znight/messaging/rabbitmq`          | `amqplib`                                       | TTL + dead-letter exchange |
| [Amazon SQS](#sqs)                      | `@znight/messaging/sqs`               | `@aws-sdk/client-sqs`                           | visibility timeout         |
| [Kafka](#kafka)                         | `@znight/messaging/kafka`             | `@platformatic/kafka`                           | retry topic                |
| [Google Cloud Pub/Sub](#pubsub)         | `@znight/messaging/pubsub`            | `@google-cloud/pubsub`                          | ack deadline (≤ 600 s)     |
| [NATS JetStream](#nats-jetstream)       | `@znight/messaging/nats`              | `@nats-io/jetstream`, `@nats-io/transport-node` | `nak(delay)`               |
| [Azure Service Bus](#azure-service-bus) | `@znight/messaging/azure-service-bus` | `@azure/service-bus`                            | scheduled messages         |
| [Redis Streams, Valkey](#redis-streams) | `@znight/messaging/redis`             | `ioredis`                                       | delayed sorted set         |

OCI Streaming and Azure Event Hubs work [through the Kafka driver](#oracle-cloud-infrastructure-streaming).
For another broker, [write your own driver](#writing-your-own-driver).

What follows is what to know about each one. Every option is in the
[package README](../../packages/messaging/README.md#drivers).

### RabbitMQ {#rabbitmq}

- **Delayed messages** go through 32 delay levels shared by the whole virtual host (`znight.delays.0` to
  `.31`, option `delayLevelPrefix`). Retries use one queue per delay of your `@Retry` policies.
- **Quorum queues**: on RabbitMQ 4+, the queues Znight declares get `x-delivery-limit: -1`, because Znight
  counts the attempts. An existing queue without it logs a warning recommending a `delivery-limit` policy.
- **Reconnection**: lost connections, closed channels and cancelled consumers are recovered with backoff.

### Amazon SQS {#sqs}

The visibility of a message is extended while its handler runs. The extension stops before each settlement,
so it never overrides a retry delay.

### Kafka {#kafka}

- Records fetched again after a rebalance are skipped: commits never move back.
- The retry stream has its own back-pressure, so waiting retries never pause the main topic.

### Google Cloud Pub/Sub {#pubsub}

```ts
import { MessagingPlugin } from '@znight/messaging'
import { pubsub } from '@znight/messaging/pubsub'

MessagingPlugin.configure({
  driver: pubsub({ retries: 'subscription', subscriptions: { notifications: 'events-notifications' } }),
  defaults: { retry: { attempts: 5, backoff: 'fixed', delay: 0 } }, // the subscription's maxDeliveryAttempts
})
```

`publish(queue)` targets a topic, and `@Consumer(queue)` a subscription. They have the same name unless you
map them with `topics` and `subscriptions`.

| `retries`            | Who owns redelivery                                                                   |
| -------------------- | ------------------------------------------------------------------------------------- |
| `'znight'` (default) | Znight applies `@Retry` and publishes the dead letters                                |
| `'subscription'`     | Every failure is nacked; the retry and dead-letter policies of the subscription apply |

- The two never add up. A consumer can take the ownership back with
  `@Consumer({ queue, retries: 'znight' })`.
- The attempts come from `deliveryAttempt`, which Pub/Sub sets on subscriptions with a dead-letter policy.
- Topics and subscriptions are created only with `provision: true`.
- `PUBSUB_EMULATOR_HOST` targets the emulator. There is no delayed publishing.

### Azure Service Bus {#azure-service-bus}

```ts
import { MessagingPlugin } from '@znight/messaging'
import { azureServiceBus } from '@znight/messaging/azure-service-bus'

MessagingPlugin.configure({
  driver: azureServiceBus({
    fullyQualifiedNamespace: 'acme.servicebus.windows.net', // DefaultAzureCredential
    subscriptions: { billing: 'orders/billing' }, // @Consumer('billing') reads the subscription
  }),
})
```

`publish(queue)` sends to a queue or a topic. `@Consumer(queue)` receives from a queue, a topic subscription
(`orders/billing`) or a dead-letter sub-queue (`orders/$deadletterqueue`). `entities` and `subscriptions`
map the names.

| `retries`            | Who owns redelivery                                                              |
| -------------------- | -------------------------------------------------------------------------------- |
| `'znight'` (default) | Znight applies `@Retry`, and dead-letters to the native sub-queue                |
| `'entity'`           | Every retryable failure is abandoned; `maxDeliveryCount` and the sub-queue apply |

- **Delayed retries** are a scheduled copy on the queue. On a topic subscription, the message stays locked
  during the delay instead.
- **Terminal failures** go to the sub-queue at once, in both modes.
- **Connection**: a connection string, or `fullyQualifiedNamespace` with a credential
  (`DefaultAzureCredential` of `@azure/identity` by default).
- **Entities** are checked at boot, and created only with `provision: true`.
- **Sessions**: `key` is the session id of published messages. Consuming session-enabled entities is refused
  for now.

### Redis Streams {#redis-streams}

```ts
import { MessagingPlugin } from '@znight/messaging'
import { redis } from '@znight/messaging/redis'

MessagingPlugin.configure({
  driver: redis({ url: process.env['REDIS_URL'], maxLength: 1_000_000, claimIdleMs: 30_000 }),
})
```

Redis 7.0+ or Valkey, through ioredis. Redis Cluster is not supported.

`publish(queue)` adds an entry to the stream `queue`. `@Consumer(queue)` reads it through a consumer group:
`znight`, or the one of `@Consumer({ queue, group })`.

| Key                     | Holds                                                           |
| ----------------------- | --------------------------------------------------------------- |
| `<queue>`               | The messages                                                    |
| `<queue>:retry:<group>` | The retries of a group, so that the other groups never see them |
| `<queue>:delayed`       | The messages published with a `delay`                           |
| `<queue>.dlq`           | The dead letters                                                |

- **Crashed consumers**: their pending entries are claimed back after `claimIdleMs`, and count as attempts.
- **Trimming**: what every group has acknowledged is removed, unless `keepAcknowledged: true`.
- **`maxLength`** caps the streams whether or not the messages were consumed. Size it above any backlog.
- **`replicas`** makes a write wait for that many replicas.

### NATS JetStream

```ts
import { MessagingPlugin } from '@znight/messaging'
import { nats } from '@znight/messaging/nats'

MessagingPlugin.configure({
  driver: nats({
    servers: 'nats://localhost:4222',
    durablePrefix: 'billing', // one prefix per service: each durable receives every message
    subjects: { orders: 'orders.created' },
  }),
})
```

`publish(queue)` publishes to a **subject**: the queue name, or the one `subjects` maps it to. A **stream**
must capture that subject. JetStream drops a message published twice with the same id.

`@Consumer(queue)` reads a **durable pull consumer** named `<durablePrefix>-<queue>`.

- **Consumers** are created when missing. An existing one is checked at boot: a pull consumer with explicit
  acks, on the subject of the queue, whose `max_deliver` allows every attempt. Otherwise the boot fails with
  [`ZNIGHT011`](/reference/error-codes#znight011).
- **Streams** are created only with `provision: true`. `@Consumer({ queue, durable, stream })` names them
  for one consumer.
- **Dead letters** are a copy on `<queue>.dlq`.
- **Headers** are NATS headers. You can publish `Nats-*` headers such as `Nats-TTL`; handlers do not see them.
- **Limits**: no delayed publishing. Order is kept per subject with `concurrency: 1`.

::: warning Two consumer settings to check

- **`max_ack_pending`** bounds all the replicas together, and a message waiting for a retry keeps its slot.
  With long `@Retry` delays, raise it through `consumerConfig`, or waiting retries stop new deliveries.
- **`max_deliver`**: keep `-1`. With a finite value, JetStream stops delivering a message by itself. The
  driver then dead-letters it, but only if a replica is listening at that moment.
  :::

### Oracle Cloud Infrastructure Streaming

OCI Streaming exposes a Kafka-compatible endpoint, so the Kafka driver works with it. The user is
`<tenancy>/<user>/<stream pool OCID>` and the password an auth token:

```ts
import { kafka } from '@znight/messaging/kafka'

kafka({
  bootstrapBrokers: ['cell-1.streaming.eu-frankfurt-1.oci.oraclecloud.com:9092'],
  connection: {
    tls: {}, // TLS with the default certificate authorities
    sasl: { mechanism: 'PLAIN', username: process.env['OCI_STREAM_USER'], password: process.env['OCI_AUTH_TOKEN'] },
  },
})
```

The topics are streams of that pool. Create them beforehand, or let `createTopics` do it where the pool
allows it:

- the topics you consume;
- `<group>.retry`, the retry topic of each consumer group;
- `<topic>.dlq`, the dead-letter topics.

Azure Event Hubs, Kafka-compatible too, works the same way. OCI Queue has no first-party driver
([RFC 0014](../../rfcs/0014-messaging-drivers.md)).

## Concurrency

`@Consumer({ queue, concurrency })` bounds how many messages of a consumer are handled at once. The default is
1, or `defaults.concurrency`. Each delivery has its own request scope
([Concurrency and per-message scope](/guide/messaging#concurrency)).

## Testing

Use the in-memory driver, `memory()`, to test an application without a broker. Its methods drive and inspect
the messages: `send()`, `idle()`, `settlements()`, `published()`, `deadLetters()`, `pending()` and `fail()`.

[Testing](/guide/messaging#testing) in the guide covers it, along with unit tests of handlers and integration
tests against real brokers.

## Writing your own driver

A driver is an object implementing `MessagingDriver`. It is runtime-only: a package exporting a factory, which
applications pass to `MessagingPlugin.configure({ driver })`. The contract is public
([RFC 0014](../../rfcs/0014-messaging-drivers.md), [specification §9.2](/contributing/architecture)).

| Member                            | What it does                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `name`                            | Short name (`acme`), exposed as `InboundMessage.driver`                                        |
| `capabilities`                    | What the broker can do (below)                                                                 |
| `connect({ logger })`             | Opens the connection. The logger is for background failures                                    |
| `subscribe(queue, handler, opts)` | Verifies the queue and its dead-letter destination, then calls `handler(delivery)` per message |
| `publish(queue, message)`         | Resolves once the broker **confirmed** the message; `message.delayMs > 0` asks for a delay     |
| `deadLetterName(queue)`           | Default dead-letter destination (`orders.dlq`, `orders-dlq`...)                                |
| `close()`                         | Closes the subscriptions and the connection. Idempotent                                        |

| Capability            | Meaning                                                               |
| --------------------- | --------------------------------------------------------------------- |
| `nativeDelay`         | The broker can delay a redelivery                                     |
| `maxNativeDelayMs`    | The longest delay it accepts                                          |
| `maxInProcessDelayMs` | The longest retry delay the runtime waits in the process              |
| `deliveryCount`       | `'native'`: the broker counts the attempts; `'header'`: a header does |
| `maxPublishDelayMs`   | The longest publishing delay; `0` for no delayed publishing           |

### A minimal driver {#minimal-driver}

This one runs over an in-process broker; a real driver holds a client instead. It passes the conformance kit.

::: details The code of the driver

<!-- sample: packages/messaging/test/testing/local-driver.ts -->

```ts
/** A minimal messaging driver over an in-process broker, conformant (`describeDriverConformance()`). */
import type {
  DeadLetterRequest,
  DeliveryHandler,
  DriverCapabilities,
  DriverContext,
  DriverDelivery,
  MessagingDriver,
  OutboundMessage,
  RetryRequest,
  SubscribeOptions,
  Subscription,
} from '@znight/messaging'

import { attemptFromHeaders, deadLetterHeaders, MessagingHeaders } from '@znight/messaging'

/** The "broker": queues shared by every driver created on it (a real driver holds a client instead). */
export class LocalBroker {
  readonly #queues = new Map<string, OutboundMessage[]>()

  /** The messages of a queue, oldest first. */
  queue(name: string): OutboundMessage[] {
    const messages = this.#queues.get(name) ?? []
    this.#queues.set(name, messages)
    return messages
  }

  /** Stores a message, now or after `delayMs` (the broker's delayed delivery). */
  enqueue(name: string, message: OutboundMessage, delayMs: number): Promise<void> {
    if (delayMs <= 0) this.queue(name).push(message)
    else setTimeout(() => this.queue(name).push(message), delayMs)
    return Promise.resolve() // a real broker confirms the write
  }
}

export interface LocalDriverOptions {
  /** Longest retry delay the runtime waits in-process. Default: 1000 ms. */
  readonly maxInProcessDelayMs?: number
}

export function localDriver(broker: LocalBroker, options: LocalDriverOptions = {}): MessagingDriver {
  return new LocalDriver(broker, options)
}

const MAX_DELAY_MS = 2 ** 31 - 1

class LocalDriver implements MessagingDriver {
  readonly name = 'local'
  readonly capabilities: DriverCapabilities
  readonly #broker: LocalBroker
  readonly #subscriptions = new Set<LocalSubscription>()
  #context: DriverContext | undefined

  constructor(broker: LocalBroker, options: LocalDriverOptions) {
    this.#broker = broker
    this.capabilities = {
      nativeDelay: true, // retries are enqueued again after their delay
      maxNativeDelayMs: MAX_DELAY_MS,
      maxInProcessDelayMs: options.maxInProcessDelayMs ?? 1000,
      deliveryCount: 'header', // attempts travel in the x-znight-attempt header of the copies
      maxPublishDelayMs: MAX_DELAY_MS,
    }
  }

  connect(context: DriverContext): Promise<void> {
    this.#context = context // a real driver opens its connection here
    return Promise.resolve()
  }

  deadLetterName(queue: string): string {
    return `${queue}.dlq`
  }

  publish(queue: string, message: OutboundMessage): Promise<void> {
    return this.#broker.enqueue(queue, message, message.delayMs)
  }

  subscribe(queue: string, handler: DeliveryHandler, options: SubscribeOptions): Promise<Subscription> {
    // a real driver verifies here that `queue` and `options.deadLetterQueue` exist
    const logger = this.#context?.logger
    const subscription = new LocalSubscription(this.#broker, queue, options.concurrency, delivery =>
      handler(delivery).catch((error: unknown) => logger?.error('[local] delivery failed', { error })),
    )
    this.#subscriptions.add(subscription)
    return Promise.resolve(subscription)
  }

  async close(): Promise<void> {
    for (const subscription of this.#subscriptions) await subscription.close()
    this.#subscriptions.clear()
  }
}

class LocalSubscription implements Subscription {
  readonly #inflight = new Set<Promise<void>>()
  readonly #timer: ReturnType<typeof setInterval>

  constructor(broker: LocalBroker, queue: string, concurrency: number, handle: DeliveryHandler) {
    this.#timer = setInterval(() => {
      const messages = broker.queue(queue)
      // back-pressure: never more than `concurrency` deliveries in flight
      while (this.#inflight.size < concurrency && messages.length > 0) {
        const delivery = toDelivery(broker, queue, messages.shift() as OutboundMessage)
        const handled: Promise<void> = handle(delivery).finally(() => this.#inflight.delete(handled))
        this.#inflight.add(handled)
      }
    }, 10)
  }

  cancel(): Promise<void> {
    clearInterval(this.#timer) // stop receiving
    return Promise.resolve()
  }

  async close(): Promise<void> {
    clearInterval(this.#timer)
    await Promise.all(this.#inflight) // the runtime settles what it received
  }
}

function toDelivery(broker: LocalBroker, queue: string, message: OutboundMessage): DriverDelivery {
  return {
    id: message.id,
    body: message.body,
    contentType: message.contentType,
    headers: message.headers,
    type: message.type,
    key: message.key,
    attempt: attemptFromHeaders(message.headers),
    redelivered: false,
    timestamp: message.timestamp,
    raw: message,
    // a received message left the queue: nothing to acknowledge
    ack: () => Promise.resolve(),
    retry: ({ attempt, delayMs }: RetryRequest) => {
      const headers = { ...message.headers, [MessagingHeaders.Attempt]: String(attempt) }
      return broker.enqueue(queue, { ...message, headers }, delayMs)
    },
    deadLetter: (request: DeadLetterRequest) => {
      // `request.queue` is undefined when dead-lettering is disabled: the message is dropped
      if (request.queue === undefined) return Promise.resolve()
      const headers = deadLetterHeaders(message.headers, request, queue)
      return broker.enqueue(request.queue, { ...message, headers }, 0)
    },
    release: () => {
      broker.queue(queue).unshift(message) // back at the head, for a later redelivery
      return Promise.resolve()
    },
  }
}
```

:::

### Lifecycle {#driver-lifecycle}

1. The plugin validates every `@Retry` policy against `capabilities`. The runtime never asks for more than the
   driver declares.
2. `connect()` runs once, in `onBootstrap`.
3. `onStart` calls `subscribe()` for each consumer. The options hold `concurrency`, `deadLetterQueue`,
   `maxAttempts`, `retryDelays`, `consumer`, and the driver options of `@Consumer({ queue, ...options })`. Never
   have more than `concurrency` pending handler promises.
4. On stop, `subscription.cancel()` stops receiving. The runtime releases the deliveries waiting for a retry and
   awaits the handlers in flight. `subscription.close()` then gives back what was received but not handed over.
5. `close()` comes last, in `onDispose`.

### Settlement {#driver-settlement}

Each delivery gets exactly one settlement. A failed one may be followed by `release()`. Each promise resolves
once the broker acknowledged it.

| Settlement                                      | What to do                                                  |
| ----------------------------------------------- | ----------------------------------------------------------- |
| `ack()`                                         | The message was handled                                     |
| `retry({ attempt, delayMs })`                   | Redeliver it as attempt `attempt`, after `delayMs`          |
| `deadLetter({ queue, reason, error, attempt })` | Publish a copy to `queue`, then settle the original         |
| `release()`                                     | Give the message back for a later redelivery. Never lose it |

- **`retry()`**: the copy, or the native redelivery, must be durable before the original is settled. The runtime
  waits the short delays itself, and then asks for `delayMs: 0`.
- **`deadLetter()`**: build the headers with `deadLetterHeaders(headers, request, originalQueue)`. When `queue`
  is `undefined`, dead-lettering is disabled: reject the message natively, or discard it. A subscription whose
  broker dead-letters by its own policy reports `nativeDeadLetter: true`.

### What a delivery carries {#driver-delivery}

A `DriverDelivery` has `id`, `body`, `contentType`, `headers`, `type`, `key`, `attempt`, `redelivered`,
`timestamp` and `raw`.

- **Attempts** start at 1. Read them from the broker, or from the `x-znight-attempt` header with
  `attemptFromHeaders()`, or combine both.
- **Headers** go through verbatim, both ways, as strings: the `x-znight-*` ones, the application's and the trace
  context (`traceparent`, `tracestate`). If the broker renames headers, map them back.
- **The other fields** (`id`, `type`, `key`, `contentType`, `timestamp`) survive the round trip, in message
  properties or in `x-znight-*` headers (`MessagingHeaders`).

### Conformance kit {#conformance-kit}

`describeDriverConformance()` of `@znight/messaging/testing` registers the scenarios every first-party driver
passes: routing, headers, retries, dead letters, concurrency, shutdown and delayed publishing. It takes the
`describe` and `it` of your test framework:

```ts
import { describeDriverConformance } from '@znight/messaging/testing'
import { describe, it } from 'vitest'

import { acme } from '../src/index.ts'

describeDriverConformance({
  name: 'acme',
  // a driver per application; all of them reach the same broker
  driver: overrides => acme({ url: process.env['ACME_URL'], ...overrides }),
  test: { describe, it },
  // for a driver that never creates resources
  prepareQueue: async (queue, deadLetterQueue) => createQueues(queue, deadLetterQueue),
  nativeDelayMs: 1000, // shortest native delay the broker honours precisely
})
```

| Option                            | Default   | Description                                                                 |
| --------------------------------- | --------- | --------------------------------------------------------------------------- |
| `name`                            | —         | Name in the scenario names (`acme driver conformance`)                      |
| `driver(overrides)`               | —         | A driver for one application                                                |
| `test`                            | —         | `{ describe, it }` of the test framework (`it(name, body, timeoutMs)`)      |
| `prepareQueue(queue, deadLetter)` | none      | Creates a queue and its dead-letter destination before a scenario uses them |
| `consumerOptions(queue)`          | none      | Driver options of `@Consumer` (a consumer group...)                         |
| `nativeDelayMs`                   | `1000`    | Shortest native retry delay the broker honours precisely                    |
| `timeoutMs`                       | `120_000` | Timeout of each scenario                                                    |

- **Honour `overrides.maxInProcessDelayMs`.** The retry scenario lowers it to force a native retry, and the
  restart scenario raises it to have a retry pending when the application stops. A driver that keeps its own value
  fails with an explanation.
- **In-process brokers**: return the same driver instance for the same overrides. It is connected again after
  `close()`.
- **In CI**, run the kit against a real broker (Testcontainers) or an emulator. A failed scenario names what it
  was waiting for.

### Publish the package {#publish-a-driver}

- Name it `znight-messaging-<broker>`, or `@<scope>/znight-messaging-<broker>`.
- Export a factory (`acme(options)`) and the driver class. Ship ESM, for Node.js 24+ and Bun 1.3+.
- Declare `@znight/messaging` as a peer dependency, on the minor you test against (`^0.9.0`). Before 1.0, a minor
  release may change the contract, and the changelog says so.
- Declare the broker client as a dependency, or as a peer dependency when applications configure it themselves.
