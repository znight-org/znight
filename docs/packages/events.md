---
description: "@znight/events - in-process application events: listeners found and checked at build time, inline in the publisher's scope or detached, with ordering, error reporting and graceful shutdown."
---

# @znight/events <Badge type="tip" text="since 0.5.0" />

In-process application events. An event is an instance of a class, and the compiler finds its listeners from the
type of their parameter.

::: tip Guide
This page is the reference. To publish and listen to events step by step, read the
[Application events guide](/guide/events).
:::

## Install

```sh
npm install @znight/events
```

```ts
import { EventsPlugin } from '@znight/events'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [EventsPlugin.configure()], // list it before HttpPlugin, MessagingPlugin, SchedulePlugin
})
```

## `@OnEvent(options?)`

Marks a method of a provider as a listener. Its parameter is an event class, a union of classes, or a base class
to receive every subclass.

| Option     | Default | Effect                                                                       |
| ---------- | ------- | ---------------------------------------------------------------------------- |
| `order`    | `0`     | Lower runs first. Ties are broken by provider token, then by method name     |
| `detached` | `false` | Run after the publication, in a fresh scope. Errors are reported, not thrown |

```ts
import { OnEvent } from '@znight/events'
import { UserCreated, UserEvent } from './user.events.js'

export class Audit {
  @OnEvent({ order: 100 })
  record(event: UserEvent): void {
    // every UserEvent subclass, after the other inline listeners
  }
}

export class WelcomeMail {
  @OnEvent({ detached: true })
  async send(event: UserCreated): Promise<void> {
    // after publish() resolved
  }
}
```

These are build errors ([`ZNIGHT070`](/reference/error-codes#znight070)): a parameter typed with an interface, a
type alias or a generic class, an invalid option, and a detached listener that depends on a request value.

## `EventPublisher`

| Method           | Returns         | Errors                                                                      |
| ---------------- | --------------- | --------------------------------------------------------------------------- |
| `publish(event)` | `Promise<void>` | Rejects with the first inline error, unchanged; detached errors → `onError` |
| `emit(event)`    | `void`          | Every error → `onError`                                                     |

Publishing a plain object or a primitive throws a `TypeError`. Publishing before the plugin is ready, in a
constructor for example, or after it is disposed, throws [`ZNIGHT021`](/reference/error-codes#znight021).

## `EventsPlugin.configure(options?)`

| Option           | Default             | Effect                                                                          |
| ---------------- | ------------------- | ------------------------------------------------------------------------------- |
| `onError`        | `logger.error(...)` | `(error, { event, eventName, listener, detached, mode }) => unknown`            |
| `drainTimeoutMs` | `4000`              | How long `onStop` waits for detached listeners in flight (`Infinity`: no limit) |

Keep `drainTimeoutMs` below the `hookTimeoutMs` of the [application shutdown](/guide/lifecycle#shutdown-timeouts)
(5 s by default), or raise both. Otherwise the stop fails with [`ZNIGHT021`](/reference/error-codes#znight021).

## Testing

```ts
import { recordEvents } from '@znight/events/testing'

const events = recordEvents(app) // a TestApp or an Application
await events.idle() // wait for the detached listeners
events.of(UserCreated) // the events of this class
events.failures() // the errors of the listeners
```

`TestBed` mocks `EventPublisher` for you.

## Hooks

| Hook              | Event                | Fields                                                                      |
| ----------------- | -------------------- | --------------------------------------------------------------------------- |
| `events:publish`  | `EventPublishEvent`  | `event`, `payload`, `mode`, `inline`, `detached`, `error`, `failedListener` |
| `events:listener` | `EventListenerEvent` | `event`, `payload`, `listener`, `detached`, `error`                         |

See [Hooks](/guide/plugins#hooks).

## Limitations

- Events stay in the process, and are lost when it crashes.
- There are no retries, and no limit on how many detached listeners run at once.
- Listeners know nothing about your transactions.

The guide has recipes for [transactions](/guide/events#transactions) and for the
[relay to a broker](/guide/events#relay-to-a-message-broker).
