---
description: Consume and publish messages with @znight/messaging - choose a driver, write consumers, validate payloads, handle failures with retries and dead letters, idempotency, concurrency, workers, shutdown and tests with the in-memory driver.
---

# Messaging

With `@znight/messaging`, a **consumer** handles the messages of a queue:

```ts
import { Consumer, Message, OnMessage } from '@znight/messaging'
import { z } from 'zod'

const OrderCreated = z.object({ orderId: z.string(), total: z.number() })

@Consumer('orders')
export class OrderConsumer {
  @OnMessage('order.created')
  async onCreated(@Message(OrderCreated) order: z.output<typeof OrderCreated>): Promise<void> {
    // the payload is validated; if this throws, the message is retried, then dead-lettered
  }
}
```

Any provider can publish with the injectable `MessageBroker`:

```ts
await this.broker.publish('orders', { orderId: '42', total: 99 }, { type: 'order.created' })
```

Your code does not depend on the broker. A **driver** connects it to RabbitMQ, SQS, Kafka, Pub/Sub, NATS, Azure
Service Bus or Redis, and switching drivers changes one line.

This page shows how to build consumers and workers. The [package reference](/packages/messaging) lists the
decorators, the options and the details of each driver.

## Choose a driver {#drivers}

| You run                                | Driver              | Import from `@znight/messaging` |
| -------------------------------------- | ------------------- | ------------------------------- |
| Tests, local development               | `memory()`          | `/memory`                       |
| Task queues on your own infrastructure | `rabbitmq()`        | `/rabbitmq`                     |
| Event streams, replay, high throughput | `kafka()`           | `/kafka`                        |
| AWS                                    | `sqs()`             | `/sqs`                          |
| Google Cloud                           | `pubsub()`          | `/pubsub`                       |
| Azure                                  | `azureServiceBus()` | `/azure-service-bus`            |
| NATS                                   | `nats()`            | `/nats`                         |
| Redis or Valkey already in your stack  | `redis()`           | `/redis`                        |

Install the client of your broker next to the package. The [drivers table](/packages/messaging#drivers) says which
one:

```sh
npm install @znight/messaging amqplib   # RabbitMQ
```

Then give the driver to the plugin:

```ts [src/main.ts]
import { MessagingPlugin } from '@znight/messaging'
import { rabbitmq } from '@znight/messaging/rabbitmq'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [MessagingPlugin.configure({ driver: rabbitmq({ url: 'amqp://localhost' }) })],
})
await app.start()
```

To choose the driver from your configuration, pass a function:
`MessagingPlugin.configure(container => ({ driver: ... }))`. The [`worker` example](/examples#worker) does it: it
uses RabbitMQ when `RABBITMQ_URL` is set, and the in-memory driver otherwise.

## Write a consumer {#consumers}

A consumer is a provider: it injects its dependencies through its constructor, and the compiler finds it. This one
sends emails. It limits its concurrency, retries failures and handles rejected addresses:

<!-- sample: examples/worker/src/emails/email.consumer.ts -->

```ts
import type { ErrorHandlerResult, InboundMessage } from '@znight/messaging'
import type { Logger } from '@znight/observability'
import type { EmailService } from './email.service.js'
import type { SuppressionList } from './suppression.list.js'

import { Consumer, Ctx, Message, OnError, OnMessage, Retry } from '@znight/messaging'

import { EMAILS_QUEUE, SEND_EMAIL, SendEmailJob } from './email.jobs.js'
import { RecipientRejectedError } from './smtp.client.js'

/**
 * Consumes the "emails.send" queue.
 *
 * - `concurrency: 4`: up to four emails in flight (sending is I/O bound). Static, like every
 *   decorator argument: read by the compiler (`EMAILS_QUEUE` is a `const` from another file).
 * - Delivery is at-least-once: EmailService passes the message id to the SMTP server, which ignores
 *   a Message-ID it already accepted.
 * - Dead letters go to `emails.send.dlq` (the driver's default naming).
 */
@Consumer({ queue: EMAILS_QUEUE, concurrency: 4 })
export class EmailConsumer {
  constructor(
    private readonly emails: EmailService,
    private readonly suppressions: SuppressionList,
    private readonly logger: Logger,
  ) {}

  /**
   * `@Message(SendEmailJob)`: the payload is validated by the Zod schema before the handler runs; an
   * invalid payload is dead-lettered at once (reason `validation`), never retried. `job` is the
   * schema output (`locale` and `data` defaulted).
   *
   * `@Retry`: 4 attempts in total, waiting 250 ms, 500 ms then 1 s between them. Errors are retried
   * unless they are `NonRetryableError`s (RecipientRejectedError, a template variable missing...).
   */
  @OnMessage(SEND_EMAIL)
  @Retry({ attempts: 4, backoff: 'exponential', delay: 250, maxDelay: 2_000 })
  async send(@Message(SendEmailJob) job: SendEmailJob, @Ctx() message: InboundMessage): Promise<void> {
    await this.emails.send(job, message.id)
  }

  /**
   * Called once a message will not be retried anymore (non-retryable error, invalid payload, last
   * attempt failed). Returning `'ack'` acknowledges it; anything else dead-letters it.
   *
   * A hard bounce is an expected outcome, not an incident: the address is suppressed and the message
   * acknowledged. Everything else goes to the dead-letter queue, to be inspected and replayed.
   */
  @OnError()
  onError(error: unknown, message: InboundMessage): ErrorHandlerResult {
    if (error instanceof RecipientRejectedError) {
      this.suppressions.add(error.recipient, `SMTP ${error.smtpCode}`)
      this.logger.warn('Hard bounce: recipient suppressed', { recipient: error.recipient, jobId: message.id })
      return 'ack'
    }
    return undefined
  }
}
```

**Which handler runs?** `@OnMessage('order.created')` handles one type, and `@OnMessage('order.*')` every type
that matches the pattern. `@OnMessage()` handles what the others do not.

**What can a handler receive?** `@Message()` gives the payload, `@Headers()` the headers, and `@Ctx()` the whole
`InboundMessage`: its id, its type, the attempt number, the abort `signal`.

**What does the compiler check?** A consumer without handler, two handlers for the same type, two consumers for the
same queue or an invalid retry option fail the build with [`ZNIGHT011`](/reference/error-codes#znight011).

## Validate payloads {#validation}

Give a schema to `@Message()`. The handler receives the validated value.

An invalid payload is never retried, since it would fail again. It goes directly to `@OnError` and to the
dead-letter queue.

The compiler warns about a `@Message()` without schema ([`ZNIGHT017`](/reference/error-codes#znight017)). See the
[Validation guide](./validation).

## Handle failures {#failures}

A handler that throws is retried, then dead-lettered:

![Message delivery: receive, request scope with the InboundMessage, decode, select the handler by type, invoke (validate, then the handler). Success: ack. A failure with attempts left: retry, waiting in process or delayed by the broker, then redelivered. A terminal failure (last attempt, NonRetryableError, invalid payload, undecodable body, no matching handler): @OnError returning 'ack' drops the message, otherwise it is dead-lettered (copy published and confirmed, then ack; released and redelivered if the publish fails)](/diagrams/messaging-delivery.svg)

### Retries {#retries}

`@Retry()` sets the policy of a handler:

```ts
@Retry({ attempts: 5, backoff: 'exponential', delay: 1_000, maxDelay: 60_000 })
```

`attempts` counts the first delivery. Without `@Retry`, a handler gets the `defaults.retry` of the plugin: 3
attempts, with a delay that doubles from 1 s and stays under 30 s.

If the driver cannot apply a policy, the application does not start
([`ZNIGHT011`](/reference/error-codes#znight011)). You learn it at boot, not at the first failure.

### Errors that a retry cannot fix {#non-retryable-errors}

Throw a `NonRetryableError`, or a subclass, when a new attempt would fail the same way: an unknown customer, a
rejected address. The message goes to `@OnError` at once.

### The error handler {#error-handler}

`@OnError()` runs once, when the message will not be retried any more. Return `'ack'` to drop the message, when the
failure is an expected outcome. Otherwise, the message is dead-lettered.

### Dead letters {#dead-letters}

A dead letter is a copy of the message in another queue, `orders.dlq` for `orders`. Headers starting with
`x-znight-` give the reason, the error, the original queue and the number of attempts. Read them, fix the problem,
and replay the message.

The original message is acknowledged only when the broker has confirmed the copy, so a failure never loses it.

## At-least-once delivery and idempotency {#idempotency}

A message can be delivered **twice**, for example when a process crashes after the work but before the
acknowledgement. So a handler must give the same result when it runs again:

- **Use the message id** as an idempotency key, as the email consumer does with its SMTP server. It is
  `message.id`, on `@Ctx() message: InboundMessage`.
- **Write with upserts** or unique constraints, rather than plain inserts.
- **Before a side effect that cannot be repeated**, such as a payment, check whether it was already done.

Some brokers remove duplicates themselves, like NATS JetStream and SQS FIFO. They reduce the number of duplicates,
but handlers must still be ready for them.

## Publish {#publish}

Inject `MessageBroker`, which the plugin provides:

```ts
import { Injectable } from '@znight/core'
import { MessageBroker } from '@znight/messaging'

@Injectable()
export class CheckoutService {
  constructor(private readonly broker: MessageBroker) {}

  async complete(order: Order) {
    await this.broker.publish('orders', { orderId: order.id, total: order.total }, { type: 'order.created' })
  }
}
```

When `publish()` resolves, the broker has **confirmed** the message. Its options are:

| Option        | Effect                                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| `type`        | Selects the handler                                                                                       |
| `headers`     | Headers sent with the message                                                                             |
| `key`         | Messages with the same key keep their order, on [brokers that support it](/packages/messaging#publishing) |
| `delay`       | Delivers the message later. Not available on Kafka, Pub/Sub and NATS                                      |
| `id`          | The id of the message. Generated by default                                                               |
| `contentType` | The format of the body                                                                                    |

**After a database commit**, publish from a detached
[application event listener](./events#relay-to-a-message-broker). When the message must never be lost, write it to
an outbox table in the same transaction instead.

## Concurrency and per-message scope {#concurrency}

By default, a consumer handles one message at a time. `@Consumer({ queue: 'orders', concurrency: 10 })` handles up to
ten at once. Keep `1` when the order of the messages matters, or rely on the partitions of your broker.

Each message has its own [request scope](./scopes#request-scopes). Request-scoped providers are created for the
message, and can inject its `InboundMessage`.

## Workers and publish-only processes {#workers}

A **worker** is an application with consumers and no HTTP server. The process stays alive while its consumers are
subscribed, and stops on `SIGINT`, on `SIGTERM` or with `app.stop()`. The [`worker` example](/examples#worker) is a
complete one.

The opposite also exists: an HTTP API that publishes work for a worker, without consuming anything. Pass
`consume: false`, and the consumers of the application are not subscribed:

```ts
MessagingPlugin.configure({ driver: rabbitmq({ url: process.env['RABBITMQ_URL'] }), consume: false })
```

## Shutdown {#shutdown}

When the application stops:

1. consumers stop receiving, and messages waiting for a retry go back to the broker;
2. `message.signal` aborts, so that long operations can stop early if you pass it to them;
3. the plugin waits for the running handlers, then closes the connection.

No message is dropped. Keep the [shutdown timeouts](./lifecycle#shutdown-timeouts) above the duration of your slowest
handler.

## Testing {#testing}

**Unit tests.** Test a handler like any method, with `TestBed` to mock the dependencies:

```ts
import { TestBed } from '@znight/testing'
import { metadata } from '../src/.znight/container.generated.js'

it('sends the email of the job, identified by the message id', async () => {
  const { instance, mocks } = await TestBed.create(EmailConsumer, { metadata })
  const job = { to: 'ada@example.com', template: 'welcome', locale: 'en', data: { name: 'Ada' } } as const

  await instance.send(job, inboundMessage({ id: 'job-42' }))

  expect(mocks.get(EmailService).send).toHaveBeenCalledWith(job, 'job-42')
})
```

**Application tests.** With the in-memory driver, your test sends messages and looks at what happened to them.
Retries and dead letters work as in production:

```ts
import { MessagingPlugin } from '@znight/messaging'
import { memory } from '@znight/messaging/memory'
import { TestApp } from '@znight/testing'

const driver = memory()
await using app = await TestApp.create({ metadata, plugins: [MessagingPlugin.configure({ driver })] })

driver.send('orders', { payload: { orderId: '1', total: 10 }, type: 'order.created' })
await driver.idle() // nothing in flight, scheduled or deliverable
expect(driver.settlements('orders')).toMatchObject([{ action: 'ack' }])
expect(driver.deadLetters('orders')).toEqual([])
```

The driver also has `published()`, `pending()`, and `fail()` to simulate a failure.

**Integration tests.** To test against a real broker, start it with Testcontainers.

## Observability {#observability}

With [`@znight/observability`](./observability), each message gets a log entry, metrics by queue and outcome, and a
trace. The trace continues the one of the publisher, even in another process: the
[`microservice` example](/examples#microservice) follows one from an HTTP request, through RabbitMQ, to the
consumer.
