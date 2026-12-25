---
description: Write your own parameter decorators such as @CurrentUser() with createParamDecorator, one resolver per transport (HTTP, GraphQL, messaging), checked at build time and called directly by the generated code.
---

# Custom parameter decorators

`@Param()`, `@Query()` and `@Body()` fill the parameters of your handlers. With `createParamDecorator`, you add
your own, such as `@CurrentUser()` or `@Tenant()`.

Define it once, with one **resolver** per transport where you use it:

```ts
import { createParamDecorator } from '@znight/core'
import { UnauthorizedException } from '@znight/http'
import type { User } from './user.js'

/** The authenticated user, stored in the request state by the authentication guard. */
export const CurrentUser = createParamDecorator<User>({
  http: ctx => {
    const user = ctx.state.get('user') as User | undefined
    if (user === undefined) throw new UnauthorizedException()
    return user
  },
  graphql: ctx => ctx.operation.state.get('user') as User,
})
```

```ts
@Controller('/wishlists')
export class WishlistController {
  constructor(private readonly wishlists: WishlistService) {}

  @Get()
  list(@CurrentUser() user: User, @Query('page') page = 1) {
    return this.wishlists.listFor(user.id, { page })
  }
}
```

The generated code calls the resolver directly, with the other arguments of the handler. There is no reflection
and no lookup per request.

## The definition

`createParamDecorator<T, D>(resolvers)` takes:

- **`T`**, the type of the injected value. The compiler checks it against every decorated parameter.
- **`D`**, the type of the argument of the decorator, if it has one: see [`@Claim`](#with-an-argument) below.
- **`resolvers`**, one per transport:

| Key         | The resolver receives                                                        | Needs               |
| ----------- | ---------------------------------------------------------------------------- | ------------------- |
| `http`      | The `HttpContext`                                                            | `@znight/http`      |
| `graphql`   | The `ResolverContext` of the field: `parent`, `args`, `info`, `operation`... | `@znight/graphql`   |
| `messaging` | The `InboundMessage`                                                         | `@znight/messaging` |

A resolver returns the value, or a promise of it. The definition must be an **exported** top-level `const`, because
the generated module imports it.

### With an argument {#with-an-argument}

```ts
import { createParamDecorator } from '@znight/core'
import type { User } from './user.js'

export const Claim = createParamDecorator<string, keyof User>({
  http: (ctx, key) => String((ctx.state.get('user') as User)[key]),
})

// @Get('/me/name') name(@Claim('name') name: string) { ... }
```

The argument is required, unless `D` includes `undefined`. It can be a literal, a constant, an object or array of
those, or an exported binding such as a schema. The compiler rejects an expression it cannot evaluate, like
`@Claim(name())`: extract it to an exported `const`.

## Resolvers with dependencies

When a resolver needs a service, write it as a provider that implements `ParamResolver`. Make it request-scoped
to load the value once per request:

```ts
import type { ParamResolver } from '@znight/core'
import type { HttpContext } from '@znight/http'
import { createParamDecorator, Injectable } from '@znight/core'
import { UnauthorizedException } from '@znight/http'
import { UserRepository } from './user.repository.js'
import type { User } from './user.js'

@Injectable({ scope: 'request' })
export class CurrentUserResolver implements ParamResolver<HttpContext, User> {
  #user: Promise<User> | undefined

  constructor(private readonly users: UserRepository) {}

  resolve(ctx: HttpContext): Promise<User> {
    const id = ctx.state.get('userId') as string | undefined
    if (id === undefined) throw new UnauthorizedException()
    // several @CurrentUser() parameters of one request load the user once
    this.#user ??= this.users.findById(id).then(user => user ?? Promise.reject(new UnauthorizedException()))
    return this.#user
  }
}

export const CurrentUser = createParamDecorator<User>({ http: CurrentUserResolver })
```

A singleton controller may use a request-scoped resolver. The [Security guide](/guide/security#current-user) uses
this form for its `@CurrentUser()`.

## What the compiler checks

These mistakes fail the build with [`ZNIGHT005`](/reference/error-codes#znight005):

- **The type does not match.** A decorator that injects `User | undefined` cannot fill a parameter typed `User`.
  Write `user?: User` or give it a default value.
- **The transport has no resolver**: `@CurrentUser has no 'messaging' resolver`.
- **The decorator is in the wrong place**: on a constructor parameter, a rest parameter, a method that is not a
  handler, or next to another parameter decorator.
- **The parentheses are missing**: `@CurrentUser` instead of `@CurrentUser()`.
- **The definition cannot be read**: it is not exported, it has no type argument, or its resolvers are not an
  object of functions and classes.

A type that the compiler cannot describe, such as `any`, is not checked.

## Order and errors

**Resolvers run after the guards**, just before the handler, in the order of the parameters. A resolver can
therefore read what a guard stored in `ctx.state`. Over HTTP, the body is already parsed when the route has a
`@Body()` or an upload; otherwise, call `await ctx.parseBody()`.

**An error in a resolver is an error of the handler.** Over HTTP, an `UnauthorizedException` is answered with
`401`. In GraphQL, the error goes to `errors[]`. A message is retried, then dead-lettered.

**To validate a value**, call `validate(schema, value, label)` of `@znight/http` in the resolver. It answers `400`,
like `@Body(S)`.

## Testing

**In a unit test**, call the method and pass the value: `controller.list(user, 1)`. Decorators do nothing at
runtime.

**In an application test**, `TestApp` runs the resolvers. Replace a class resolver like any provider:

```ts
overrides: [override(CurrentUserResolver, createMock(CurrentUserResolver, { resolve: async () => alice }))]
```

**To test a resolver function**, take it from the definition:

```ts
const resolve = CurrentUser.resolvers.http as ParamFunctionOf<typeof CurrentUser, 'http'>
expect(resolve(ctx, undefined)).toBe(alice)
```

## Performance

A function resolver costs one property read and one call, without a promise when it returns a value. Class
resolvers that are singletons are resolved once, at boot. Handlers without custom parameters pay nothing.

## Limits

- **Transports.** Only HTTP routes, GraphQL fields and message handlers accept custom parameters. In a WebSocket
  handler, an event listener or a scheduled job, use `@Ctx()`, the event or the `JobContext`.
- **Libraries.** A provider library that exports custom decorators must be a
  [source library](./compiler#provider-libraries).
- **OpenAPI.** Custom parameters are not documented. Describe the header that a decorator reads with
  `@ApiHeader` or `@ApiSecurity`.
- **Composition.** There is no `applyDecorators`: apply each decorator directly.
