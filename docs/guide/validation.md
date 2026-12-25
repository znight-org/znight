---
description: Validate inputs with any Standard Schema library (Zod, Valibot, ArkType) - HTTP bodies, queries and parameters, message payloads, WebSocket events and GraphQL arguments, the error format, unvalidated inputs reported at build time, and schemas reused by OpenAPI.
---

# Validation

Znight validates inputs with **schemas**. Pass a schema where the input enters, and your handler receives
the validated, typed value:

```ts
@Post()
create(@Body(CreateUser) input: CreateUser) {}
```

Any library that implements [Standard Schema](https://standardschema.dev) works: Zod (3.24+ or 4),
Valibot 1, ArkType 2+, Effect Schema... There is no adapter to install and no global pipe to configure.

## Validate an HTTP request {#http}

Pass the schema to `@Body()`, `@Query()` or `@Param()`:

```ts
import { Body, Controller, Post, Query, Get } from '@znight/http'
import { z } from 'zod'

export const CreateUser = z.object({
  email: z.email(),
  name: z.string().min(2),
  role: z.enum(['admin', 'member']).default('member'),
})
export type CreateUser = z.output<typeof CreateUser>

export const SearchQuery = z.object({ q: z.string(), limit: z.coerce.number().int().max(100).default(10) })

@Controller('/users')
export class UserController {
  @Post()
  create(@Body(CreateUser) input: CreateUser) {
    // input.role is 'member' when omitted: handlers receive the schema output
  }

  @Get('/search')
  search(@Query(SearchQuery) query: z.output<typeof SearchQuery>) {
    // query.limit is a number, unknown keys are stripped by the schema
  }
}
```

- **You receive the output of the schema**, with its defaults, transforms and stripped keys. Async
  schemas work.
- **Export your schemas.** The generated module imports them.
- **Simple parameters need no schema.** `@Param('id') id: number` and `@Query('page') page = 1` are
  converted from their declared type ([coercion](./http#parameters)). Add a schema to check a range or a
  format: `@Param('id', z.uuid())`.
- **Guards run first.** The body of an unauthenticated request is neither read nor validated.

`@Validate(schema)` on a method is a shortcut for `@Body(schema)`.

## The error response {#errors}

An invalid input is answered with `400`, and one entry per problem:

```json
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "Invalid body",
  "details": [{ "path": "user.emails.1", "message": "Invalid email address" }]
}
```

The response lists the first 100 problems.

To answer in your own format, map the error with an [exception mapper](./http#exception-mappers). It is a
`ValidationException`, with the `location` of the input (`body`, `query`, `param "id"`...) and all the
`issues` of the schema:

```ts
import { Injectable } from '@znight/core'
import { type ExceptionMapper, type ExceptionMapperResult, HttpResponse, ValidationException } from '@znight/http'

@Injectable()
export class ValidationErrorMapper implements ExceptionMapper {
  map(error: unknown): ExceptionMapperResult {
    if (!(error instanceof ValidationException)) return undefined
    return new HttpResponse({ location: error.location, errors: error.issues }, { status: 422 })
  }
}
```

## Messages, WebSocket events and GraphQL {#other-transports}

The same schemas validate every other input. The handler never runs with an invalid one:

| Transport                              | Where the schema goes                                      | On failure                                      |
| -------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------- |
| [Messaging](./messaging#validation)    | `@Message(schema)` on the parameter                        | The message is dead-lettered, without a retry   |
| [WebSockets](./websockets)             | `@Payload(schema)` on the parameter                        | A `BAD_REQUEST` reply with the problems         |
| [GraphQL](./graphql#arguments)         | A schema named after the input type, next to the interface | A `BAD_USER_INPUT` error with the problems      |
| [Configuration](./configuration#types) | None: the declared types are checked at boot               | [`ZNIGHT006`](/reference/error-codes#znight006) |

For example, a message handler:

```ts
import { Consumer, Message, OnMessage } from '@znight/messaging'
import { z } from 'zod'

export const OrderCreatedSchema = z.object({ orderId: z.string(), total: z.number() })
export type OrderCreated = z.output<typeof OrderCreatedSchema>

@Consumer('orders')
export class OrderConsumer {
  @OnMessage('order.created')
  onCreated(@Message(OrderCreatedSchema) event: OrderCreated) {}
}
```

## Unvalidated inputs are reported {#unvalidated-inputs}

Forget a schema, and the compiler tells you. An object received by `@Body()`, `@Query()`, `@Message()` or
`@Payload()` without a schema is reported as [`ZNIGHT017`](/reference/error-codes#znight017).

It is a warning by default. Make it an error, so that no route or consumer ships without validation:

```ts [znight.config.ts]
import type { ZnightOptions } from '@znight/compiler'

export default { strictValidation: true } satisfies ZnightOptions
```

## Schemas in the API documentation {#openapi}

With [`@znight/openapi`](./openapi), your schemas are also the documentation, so the two never drift
apart. `@Body(S)` describes the request body, and `z.output<typeof S>` as a return type describes the
response.

In tests, `validateResponse()` checks that a response matches what is documented
([OpenAPI testing](./openapi#testing)).

## Coming from `class-validator` {#class-validator}

Replace each DTO class with an exported schema, and drop the global `ValidationPipe`. The
[migration guide](./migrating-from-nestjs#validationpipe-schemas) shows both side by side.
