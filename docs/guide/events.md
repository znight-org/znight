---
description: Application events with @znight/events - publish class instances, listen with @OnEvent, choose inline or detached listeners, handle errors, transactions and the relay to a message broker.
---

# Application events

Application events separate the code that does something from the code that reacts to it. A use case
publishes `UserCreated`; the welcome mail, the audit trail and the search index listen to it.

The compiler finds the listeners at build time, from the type of their parameter. Events stay inside the
process: to reach another service, [relay them to a broker](#relay-to-a-message-broker).

## Set up {#setup}

```sh
npm install @znight/events
```

```ts
import { EventsPlugin } from '@znight/events'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({ plugins: [EventsPlugin.configure()] })
```

List `EventsPlugin` before the plugins that receive traffic, such as `HttpPlugin`. Plugins stop in
reverse order, so it stops last, once nothing can publish any more.

## Publish

An event is an instance of a class. The class needs no decorator and no base class, but a base class
is handy to listen to a family of events:

```ts
export abstract class UserEvent {
  readonly occurredAt = new Date()
  abstract readonly userId: string
}

export class UserCreated extends UserEvent {
  constructor(
    readonly userId: string,
    readonly email: string,
  ) {
    super()
  }
}
```

Inject `EventPublisher` and publish:

```ts
import { Injectable } from '@znight/core'
import { EventPublisher } from '@znight/events'
import { UserCreated } from './user.events.js'

@Injectable()
export class CreateUser {
  constructor(private readonly events: EventPublisher) {}

  async execute(email: string): Promise<void> {
    const id = crypto.randomUUID()
    // ... insert the user
    await this.events.publish(new UserCreated(id, email))
  }
}
```

## Listen

The type of the parameter is the subscription:

```ts
import { OnEvent } from '@znight/events'
import { UserCreated, UserEvent } from './user.events.js'

export class SearchIndex {
  @OnEvent()
  async add(event: UserCreated): Promise<void> {
    // inline: part of the operation
  }
}

export class Audit {
  @OnEvent({ order: 100 })
  record(event: UserEvent): void {
    // every subclass of UserEvent
  }
}
```

- **A class** receives the events of this class and of its subclasses.
- **A union** (`event: Started | Cancelled`) receives several events.

A class with `@OnEvent` methods is a singleton provider: it needs no other decorator. To share the unit
of work of the publisher, make it request-scoped with `@Injectable({ scope: 'request' })`.

## Inline or detached

|             | Inline (default)                                | `detached: true`                              |
| ----------- | ----------------------------------------------- | --------------------------------------------- |
| When        | during `publish()`, in `order`                  | after the inline phase, concurrently          |
| Scope       | the publisher's (same request-scoped instances) | a fresh scope per listener                    |
| An error    | rejects `publish()` unchanged, stops the rest   | goes to `onError`; other listeners unaffected |
| Typical use | invariants, same-transaction writes             | e-mails, notifications, cache warm-up         |

**Detached listeners cannot use request values** such as `HttpContext`, `InboundMessage` or
`JobContext`: the request may be over when they run. The compiler rejects it
([`ZNIGHT070`](/reference/error-codes#znight070)). Put what the listener needs in the event.

**To not wait at all, use `emit(event)`** instead of `publish()`. The whole publication then runs after
the caller continued, in a fresh scope, and every error goes to `onError`.

## Errors

```ts
import { EventsPlugin } from '@znight/events'

EventsPlugin.configure({
  onError: (error, info) => {
    console.error(`${info.listener} failed on ${info.eventName}`, error)
  },
})
```

`onError` receives the errors of detached listeners and of `emit()`. Without it, the application logger
logs them. It may be async: the shutdown waits for it.

There are no retries. Work that must eventually succeed belongs to a [message consumer](./messaging).

## Transactions

Znight leaves the ORM to you, so events know nothing about your transactions. Pick the pattern you need:

1. **Publish after the commit.** This is the common case: call `publish()` once the transaction callback
   returned.
2. **Publish inside the transaction.** The use case and an inline listener share a request-scoped
   transaction handle. The writes of the listener commit or roll back with the use case.
3. **Defer until the commit.** A request-scoped buffer collects the events. Your transaction helper
   publishes them after the commit, and drops them on a rollback.

## Relay to a message broker

To notify another service, publish a message from a detached listener:

```ts
import { OnEvent } from '@znight/events'
import { MessageBroker } from '@znight/messaging'
import { OrderPlaced } from './order.events.js'

export class OrderEventsRelay {
  constructor(private readonly broker: MessageBroker) {}

  @OnEvent({ detached: true })
  async relay(event: OrderPlaced): Promise<void> {
    await this.broker.publish('orders', { id: event.orderId }, { type: 'order.placed' })
  }
}
```

::: warning This relay is not durable
A crash between the commit and the relay loses the message. If that matters, write the message to an
outbox table in the same transaction.
:::

## Testing

```ts
import { recordEvents } from '@znight/events/testing'

const events = recordEvents(app) // a TestApp or an Application, after create()
await createUser.execute('ada@example.com')
await events.idle() // detached listeners settled
expect(events.of(UserCreated)).toHaveLength(1)
expect(events.failures()).toEqual([])
```

In unit tests, `TestBed` auto-mocks `EventPublisher`:
`expect(mocks.get(EventPublisher).publish).toHaveBeenCalledWith(expect.any(UserCreated))`.

## Shutdown

On `app.stop()`, the plugin waits for the detached listeners that are still running, up to
`drainTimeoutMs` (4 s by default).

The shutdown of the application has its own limits: `hookTimeoutMs` per step (5 s) and `timeoutMs` in
total (10 s). If you raise `drainTimeoutMs`, raise them too
([Deployment](/guide/deployment#graceful-shutdown-in-orchestrators)).

## Observability

With [`@znight/observability`](/packages/observability), every publication that has listeners gives you:

- **a trace**: a span `publish <Event>` with a child span `<Event> → <Class.method>` per listener,
  detached ones included;
- **metrics**: `znight_events_published_total{event}` and
  `znight_event_listener_duration_seconds{event, listener, detached, outcome}`;
- **a log entry**: `event published`, at `debug`.

For your own instrumentation, use the `events:publish` and `events:listener`
[hooks](/guide/plugins#hooks).
