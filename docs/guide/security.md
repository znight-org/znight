---
description: Secure a Znight API - access decisions checked at build time and at boot, CORS, security headers and trusted proxies, and recipes for JWT/OIDC, API keys, policies, password hashing, rate limiting, webhook signatures, cookie sessions and CSRF.
---

# Security

This page has two kinds of content.

**What Znight does for you:**

- [Access control](#route-decisions): the build fails if you forget to protect a route;
- [CORS, security headers and proxies](#cors-headers-and-proxies): options of `HttpPlugin`.

**Recipes**, which are code to copy into your application and adapt:

| To...                                             | Read                                                                                            |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Accept the tokens of Auth0, Keycloak, Entra ID... | [JWT and OIDC](#jwt)                                                                            |
| Let another server call your API                  | [API keys](#api-keys), [webhook signatures](#webhooks)                                          |
| Read the user in your code                        | [The current user](#current-user)                                                               |
| Check who owns a resource                         | [Policies](#policies)                                                                           |
| Sign users in with a password and a cookie        | [Password hashing](#password-hashing), [sign-in throttling](#sign-in-throttling), [CSRF](#csrf) |
| Limit the number of requests                      | [Rate limiting](#rate-limiting)                                                                 |
| Check all of this                                 | [Access audit](#access-audit), [tests](#testing)                                                |

Znight has no authentication package, on purpose: guards and request-scoped providers are enough to write one, and the
hard parts are better left to audited libraries such as [`jose`](https://github.com/panva/jose).

::: info The recipes are tested
They are the files of [`examples/secure-api`](/examples#secure-api), an API that you can run. Its tests cover each
rule of this page, and check that the code shown here is the code of the example.
:::

## Access control with route decisions {#route-decisions}

### Declare the access decision

Each route is either public, or open to any signed-in user, or limited to some roles. Declare one decorator for each
case. Give them the same `group`, and make it `required`:

```ts [src/auth/access.ts]
import { createRouteDecorator } from '@znight/http'

/** Every role of the API. `exporter` is the role of the export client, a machine (see `api-keys.ts`). */
export const ROLES = ['admin', 'editor', 'reader', 'exporter'] as const
export type Role = (typeof ROLES)[number]

/** No authentication. */
export const Public = createRouteDecorator('public', { group: 'access', required: true })
/** Any authenticated caller. */
export const Authenticated = createRouteDecorator('authenticated', { group: 'access', required: true })
/** An authenticated caller holding at least one of the roles. */
export const Roles = createRouteDecorator<readonly Role[]>('roles', { group: 'access', required: true })
```

### Apply decisions

A decorator on the controller applies to all its routes. A decorator on a route **replaces** it:

```ts
@Controller('/notes')
@Authenticated() // every route of the controller needs an authenticated caller...
export class NoteController {
  @Get()
  list() {}

  @Post()
  @Roles(['editor']) // ...this one needs the editor role instead
  create() {}
}

@Controller('/status')
@Public() // every route of the controller is public...
export class StatusController {
  @Get()
  status() {}

  @Get('/details')
  @Roles(['admin']) // ...but this one is for administrators only
  details() {}
}
```

So `/status/details` is **not** public: it needs the `admin` role, and nothing else.

Two decorators of the same group on the same method contradict each other, and fail the build:

```txt
✗ ZNIGHT005: @Roles sets the "access" decision of ReportController.list, already set by @Public on the same target
  --> test/fixtures/conflicting.controller.ts:13:3
  = hint: Keep one of @Public, @Roles: the decorators of the "access" group are alternatives
```

### Every route has a decision, checked at build time

If a route has no decision, neither on itself nor on its controller, the build fails:

```txt
✗ ZNIGHT023: Route DELETE /drafts (DraftController.remove) has no "access" decision
  --> test/fixtures/undecided.controller.ts:18:3
  ::: src/auth/access.ts:8:14 The "access" group is required
  = hint: Add @Public(), @Authenticated() or @Roles(...) to the route or to DraftController
```

You get this check as soon as `access.ts` exists. In an existing application, add this file first: the build then
lists all the routes that need a decision.

### Every decision is enforced, checked at boot

A decorator does nothing by itself: a guard must read it. The guard lists the decorators that it enforces in
`static enforces`:

```ts [src/auth/auth.guard.ts]
import type { Lazy } from '@znight/core'
import type { CanActivate, HttpContext } from '@znight/http'
import type { Authenticator } from './authenticator.js'
import type { RequestUser } from './request-user.js'

import { Injectable } from '@znight/core'

import { Authenticated, Public, Roles } from './access.js'

@Injectable()
export class AuthGuard implements CanActivate {
  /** Read by HttpPlugin at boot: every route needs a guard enforcing the "access" group. */
  static readonly enforces = [Public, Authenticated, Roles]

  constructor(
    private readonly authenticator: Authenticator,
    private readonly user: Lazy<RequestUser>,
  ) {}

  async canActivate(ctx: HttpContext): Promise<boolean> {
    if (Public.get(ctx)) return true
    const principal = await this.authenticator.authenticate(ctx) // 401 + WWW-Authenticate, or 503
    this.user.get().authenticate(principal)
    const roles = Roles.get(ctx)
    if (roles !== undefined) return roles.some(role => principal.roles.includes(role)) // false → 403
    return Authenticated.get(ctx) === true // no decision: denied (unreachable with a required group)
  }
}
```

The `Authenticator` reads the credentials of the request: see [several strategies](#several-strategies).

Register the guard for the whole application with `HttpPlugin.configure({ guards: [AuthGuard] })`. If you forget it,
the application does not start, and the error lists the unprotected routes:

```txt
ZNIGHT023: HttpPlugin: No guard enforces the required "access" group on 15 routes: GET /admin/notes (AdminController.all), GET /admin/export (AdminController.export), ...
  hint: Register a guard declaring `static enforces` with the decorators of the "access" group (authenticated, public, roles), e.g. HttpPlugin.configure({ guards: [AuthGuard] })
  hint: Guards of the application enforcing the "access" group: AuthGuard
```

- **Routes of other plugins** need a decision too, such as the OpenAPI document. Give it in their options:
  `meta: [Public.meta()]`.
- **A test that runs without guards on purpose** sets `enforcement: 'warn'` on the plugin. Never do it in production.

Keep the options of the plugin in one file, which `main.ts` and the tests import. They then apply the same rules:

```ts [src/http.ts]
import { HttpPlugin } from '@znight/http'

import { AuthGuard } from './auth/auth.guard.js'
import { CorsConfig } from './config/cors.config.js'
import { ServerConfig } from './config/server.config.js'
import { SessionConfig } from './config/session.config.js'
import { CsrfGuard } from './security/csrf.guard.js'
import { RateLimitGuard } from './security/rate-limit.js'

/** A new plugin instance per application (a plugin instance serves one application at a time). */
export function httpPlugin(): HttpPlugin {
  return HttpPlugin.configure(container => {
    const server = container.get(ServerConfig)
    const { origins } = container.get(CorsConfig)
    return {
      port: server.port,
      host: server.host,
      exposeErrors: server.exposeErrors,
      bodyLimit: '64kb',
      // AuthGuard first: the rate limit keys on the caller, the CSRF check depends on how they authenticated
      guards: [AuthGuard, RateLimitGuard, CsrfGuard],
      // credentials: a front-end of another origin of the same site signs in with the session cookie
      cors: origins.length > 0 && {
        origin: origins,
        credentials: true,
        exposeHeaders: ['location', 'retry-after', 'x-request-id'],
      },
      securityHeaders: { cacheControl: 'no-store' }, // answers depend on the caller: never in a shared cache
      trustProxy: server.trustedProxies.length > 0 && server.trustedProxies,
      cookies: { secrets: container.get(SessionConfig).secrets }, // signs the session cookie
    }
  })
}
```

### Other decisions

You can use the same mechanism for other rules, such as a rate limit or a tenant. If a guard declares a decorator in
`enforces`, a route that uses the decorator without the guard fails the boot. The group does not have to be
`required`: see [rate limiting](#rate-limiting).

## Authentication

### JWT and OIDC resource server {#jwt}

Your users sign in with an identity provider, such as Auth0, Keycloak, Entra ID or Cognito, and your API receives its
tokens. Verify them with [`jose`](https://github.com/panva/jose):

```sh
npm install jose
```

::: code-group

```ts [src/config/auth.config.ts]
import { Config, Env, Secret } from '@znight/config'

@Config('auth')
export class AuthConfig {
  /** The `iss` of the tokens: `https://id.example.com/`. */
  @Env('AUTH_ISSUER')
  issuer!: string

  /** The `aud` this API accepts: `https://api.example.com`. */
  @Env('AUTH_AUDIENCE')
  audience!: string

  /** The JSON Web Key Set of the identity provider (`<issuer>/.well-known/jwks.json`). */
  @Env('AUTH_JWKS_URL')
  jwksUrl?: URL

  /** Development: a key set on disk instead (`scripts/dev-token.ts` writes `.dev/jwks.json`). */
  @Env('AUTH_JWKS_FILE')
  jwksFile?: string

  /** Keys of the export client (see API keys), comma-separated: the current and the next one. */
  @Secret('EXPORT_API_KEYS')
  exportApiKeys: string[] = []
}
```

```ts [src/auth/principal.ts]
import type { Role } from './access.js'

/** Who is calling, whatever the way they authenticated. */
export interface Principal {
  /** The `sub` of a token, the client of an API key, the account of a session. */
  readonly id: string
  readonly roles: readonly Role[]
  /** How the caller authenticated: only cookie sessions need a CSRF token. */
  readonly via: 'token' | 'api-key' | 'session'
}
```

```ts [src/auth/jwks-keys.ts]
import type { AuthConfig } from '../config/auth.config.js'

import { readFileSync } from 'node:fs'
import { Injectable } from '@znight/core'
import { createLocalJWKSet, createRemoteJWKSet, type JSONWebKeySet, type JWTVerifyGetKey } from 'jose'

/** The verification keys. A provider of its own, so that tests can replace the key source. */
@Injectable()
export class JwksKeys {
  readonly getKey: JWTVerifyGetKey

  constructor(config: AuthConfig) {
    if (config.jwksUrl !== undefined) {
      // built once: the key set is cached and refreshed when an unknown `kid` shows up
      this.getKey = createRemoteJWKSet(config.jwksUrl, {
        cooldownDuration: 30_000, // at most one refetch every 30 s, whatever the tokens claim
        cacheMaxAge: 600_000, // refetch at least every 10 minutes (key rotation)
        timeoutDuration: 5_000, // then 503: the identity provider is unavailable
      })
    } else if (config.jwksFile === undefined) {
      throw new Error('Set AUTH_JWKS_URL (the key set of the identity provider), or AUTH_JWKS_FILE in development')
    } else {
      // development: the key set written by scripts/dev-token.ts
      this.getKey = createLocalJWKSet(readKeySet(config.jwksFile))
    }
  }
}

function readKeySet(file: string): JSONWebKeySet {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as JSONWebKeySet
  } catch (error) {
    throw new Error(`Cannot read the key set ${file} (AUTH_JWKS_FILE): run \`bun scripts/dev-token.ts\` once`, {
      cause: error,
    })
  }
}
```

```ts [src/auth/token-verifier.ts]
import type { HttpContext } from '@znight/http'
import type { AuthConfig } from '../config/auth.config.js'
import type { JwksKeys } from './jwks-keys.js'
import type { Principal } from './principal.js'

import { Injectable } from '@znight/core'
import { type HttpException, ServiceUnavailableException, UnauthorizedException } from '@znight/http'
import { errors, type JWTPayload, jwtVerify } from 'jose'

import { ROLES, type Role } from './access.js'

export const BEARER_CHALLENGE = 'Bearer realm="api"'

/** The token of an `Authorization: Bearer <token>` header (RFC 6750), or `undefined`. */
export function bearerToken(ctx: HttpContext): string | undefined {
  const match = /^Bearer +([A-Za-z0-9\-._~+/]+=*)$/i.exec(ctx.header('authorization') ?? '')
  return match?.[1]
}

@Injectable()
export class TokenVerifier {
  constructor(
    private readonly config: AuthConfig,
    private readonly keys: JwksKeys,
  ) {}

  async verify(token: string): Promise<Principal> {
    try {
      const { payload } = await jwtVerify(token, this.keys.getKey, {
        issuer: this.config.issuer,
        audience: this.config.audience,
        algorithms: ['RS256'], // pinned: what the identity provider signs with (never 'none', never HS* here)
        clockTolerance: 30, // seconds of clock skew
        requiredClaims: ['sub', 'exp'],
      })
      return toPrincipal(payload)
    } catch (error) {
      throw toHttpError(error)
    }
  }
}

const KNOWN_ROLES: ReadonlySet<string> = new Set(ROLES)

function toPrincipal(payload: JWTPayload): Principal {
  const claim = payload.roles
  const roles = Array.isArray(claim) ? claim.filter((role): role is Role => KNOWN_ROLES.has(role)) : []
  return { id: payload.sub as string, roles, via: 'token' }
}

/** What the token is to blame for answers 401; an unavailable key source answers 503. */
function toHttpError(error: unknown): HttpException {
  const invalidToken =
    error instanceof errors.JWTExpired || // not a JWTClaimValidationFailed in jose 6
    error instanceof errors.JWTClaimValidationFailed || // not yet valid, wrong iss / aud, missing claim
    error instanceof errors.JWTInvalid ||
    error instanceof errors.JWSInvalid ||
    error instanceof errors.JWSSignatureVerificationFailed ||
    error instanceof errors.JWKSNoMatchingKey || // unknown kid
    error instanceof errors.JOSEAlgNotAllowed ||
    error instanceof errors.JOSENotSupported
  if (invalidToken) {
    return new UnauthorizedException('Invalid token', undefined, {
      headers: { 'www-authenticate': `${BEARER_CHALLENGE}, error="invalid_token"` },
    })
  }
  // JWKSTimeout, a failed fetch, a non-200 or malformed key set: the caller is not to blame
  return new ServiceUnavailableException('Token verification unavailable', undefined, {
    headers: { 'retry-after': '5' },
    cause: error,
  })
}
```

:::

What matters when you adapt it:

- **Always set `algorithms`, `issuer` and `audience`.** Otherwise, a token made for another API opens yours, or a
  token chooses its own algorithm.
- **Answer `503` when the identity provider is down**, never `401`. A `401` makes your clients drop valid tokens and
  sign their users out.
- **Adapt the claim that holds the roles.** It is `roles` here, `realm_access.roles` on Keycloak, `cognito:groups` on
  Cognito, and `permissions` on Auth0. Keep only the values that you know.
- **In development**, the example signs its own tokens: `bun scripts/dev-token.ts --sub u-ada --roles editor`.

The client receives:

| Request                | Answer                                        |
| ---------------------- | --------------------------------------------- |
| Without token          | `401`, `WWW-Authenticate: Bearer realm="api"` |
| With an invalid token  | `401`, with `error="invalid_token"` added     |
| Without the right role | `403`                                         |

### API keys {#api-keys}

A server that calls your API can use a static key. Keep only the SHA-256 digest of the key, and compare the digests in
constant time:

```ts [src/auth/api-keys.ts]
import type { AuthConfig } from '../config/auth.config.js'
import type { Principal } from './principal.js'

import { createHash, timingSafeEqual } from 'node:crypto'
import { Injectable } from '@znight/core'

export const API_KEY_HEADER = 'x-api-key'
export const API_KEY_CHALLENGE = `ApiKey header="${API_KEY_HEADER}"`

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest()

/** Static keys of machine clients. Only their SHA-256 digests are kept. */
@Injectable()
export class ApiKeys {
  readonly #keys: readonly { readonly digest: Buffer; readonly principal: Principal }[]

  constructor(config: AuthConfig) {
    // one principal per client, so that each can be revoked alone; several keys per client during a rotation
    const exporter: Principal = { id: 'export-client', roles: ['exporter'], via: 'api-key' }
    this.#keys = config.exportApiKeys.map(key => ({ digest: sha256(key), principal: exporter }))
  }

  /** The client owning `key`, or `undefined`. */
  identify(key: string): Principal | undefined {
    const digest = sha256(key) // fixed length: timingSafeEqual never throws, the key length does not leak
    let found: Principal | undefined
    for (const entry of this.#keys) if (timingSafeEqual(entry.digest, digest)) found = entry.principal // no early exit
    return found
  }
}
```

- **Give each client its own identity and role.** You can then revoke one without the others. Here, the `exporter` role
  only opens `GET /admin/export`.
- **Rotate the keys without downtime.** Accept two of them for a while: `EXPORT_API_KEYS=current,next`.
- **Load them with [`@Secret`](/packages/config)**, which hides them in logs and errors.

### Several strategies {#several-strategies}

When your API accepts several kinds of credentials, try them in a fixed order. The first one that the request carries
decides:

```ts [src/auth/authenticator.ts]
import type { HttpContext } from '@znight/http'
import type { Logger } from '@znight/observability'
import type { SessionCookies } from '../session/session-cookies.js'
import type { ApiKeys } from './api-keys.js'
import type { Principal } from './principal.js'
import type { TokenVerifier } from './token-verifier.js'

import { Injectable } from '@znight/core'
import { UnauthorizedException } from '@znight/http'

import { API_KEY_CHALLENGE, API_KEY_HEADER } from './api-keys.js'
import { BEARER_CHALLENGE, bearerToken } from './token-verifier.js'

@Injectable()
export class Authenticator {
  constructor(
    private readonly tokens: TokenVerifier,
    private readonly apiKeys: ApiKeys,
    private readonly sessions: SessionCookies,
    private readonly logger: Logger,
  ) {}

  /** The first credentials the request carries decide: a bearer token, an API key, then a session cookie. */
  async authenticate(ctx: HttpContext): Promise<Principal> {
    const token = bearerToken(ctx)
    if (token !== undefined) return await this.tokens.verify(token) // 401 invalid_token, or 503

    const key = ctx.header(API_KEY_HEADER)
    if (key !== undefined) {
      const client = this.apiKeys.identify(key)
      if (client !== undefined) return client
      // an audit trail of wrong keys, never the key itself (ctx.ip: the client behind the trusted proxies)
      this.logger.warn('Invalid API key', { ip: ctx.ip, route: ctx.route?.path })
      throw unauthorized('Invalid API key')
    }

    const session = this.sessions.read(ctx) // signed, unexpired, of an existing account
    if (session !== undefined) return session.principal
    if (this.sessions.isPresent(ctx)) this.sessions.close(ctx) // expired or revoked: the browser drops it

    throw unauthorized('Authentication required')
  }
}

/** A 401 lists every challenge (RFC 9110): the client picks a scheme it supports. */
function unauthorized(message: string): UnauthorizedException {
  return new UnauthorizedException(message, undefined, {
    headers: { 'www-authenticate': [BEARER_CHALLENGE, API_KEY_CHALLENGE] },
  })
}
```

- An invalid token gives a `401` at once, even if the request also has a valid API key.
- A wrong API key is logged with the address of the client, never with the key itself.
- A session cookie that is no longer valid is removed from the browser.

### The current user {#current-user}

The guard stores the user in a **request-scoped** provider, which you can read anywhere during the request:

```ts [src/auth/request-user.ts]
import type { Principal } from './principal.js'

import { Injectable } from '@znight/core'
import { UnauthorizedException } from '@znight/http'

/** One instance per request, disposed with it. */
@Injectable({ scope: 'request' })
export class RequestUser {
  #principal: Principal | undefined

  /** Called by AuthGuard once the caller is authenticated. */
  authenticate(principal: Principal): void {
    this.#principal = principal
  }

  get isAuthenticated(): boolean {
    return this.#principal !== undefined
  }

  /** The caller; 401 on a public route called anonymously. */
  get principal(): Principal {
    if (this.#principal === undefined) throw new UnauthorizedException('Authentication required')
    return this.#principal
  }
}
```

**In a handler**, receive the user as a parameter, with a
[custom parameter decorator](/guide/custom-parameters):

::: code-group

```ts [src/auth/current-user.ts]
import type { ParamResolver } from '@znight/core'
import type { HttpContext } from '@znight/http'
import type { Principal } from './principal.js'
import type { RequestUser } from './request-user.js'

import { createParamDecorator, Injectable } from '@znight/core'

/**
 * Resolves `@CurrentUser()`: a request-scoped provider reading the `RequestUser` that `AuthGuard`
 * filled, so the handler receives the caller in its signature (no `Lazy<RequestUser>` to call).
 */
@Injectable({ scope: 'request' })
export class CurrentUserResolver implements ParamResolver<HttpContext, Principal> {
  constructor(private readonly user: RequestUser) {}

  /** The caller; 401 on a public route called anonymously. */
  resolve(): Principal {
    return this.user.principal
  }
}

/**
 * The authenticated caller of the request, as a handler parameter: `me(@CurrentUser() user: Principal)`.
 * The compiler checks every use (an HTTP route, a parameter accepting `Principal`).
 */
export const CurrentUser = createParamDecorator<Principal>({ http: CurrentUserResolver })
```

```ts [src/auth/me.controller.ts]
import type { Principal } from './principal.js'

import { Controller, Ctx, Get, type HttpContext } from '@znight/http'

import { Authenticated } from './access.js'
import { CurrentUser } from './current-user.js'

/** The caller as the API sees it. */
export interface Me extends Principal {
  /** The client address: behind the trusted proxies (`TRUSTED_PROXIES`), read from `x-forwarded-for`. */
  readonly ip: string | undefined
}

/**
 * Without `@Authenticated()` (or another decision of the "access" group), the build fails with
 * ZNIGHT023: there is no implicit default. `test/build-check.test.ts` keeps that promise.
 */
@Controller('/me')
@Authenticated()
export class MeController {
  /** GET /me: whoever authenticated, with a token, an API key or a session cookie. */
  @Get()
  whoami(@CurrentUser() user: Principal, @Ctx() ctx: HttpContext): Me {
    return { ...user, ip: ctx.ip }
  }
}
```

:::

**In a guard or a service**, inject `Lazy<RequestUser>`, and call `get()` during the request.

`Lazy` is required, because a singleton lives longer than a request. If you inject `RequestUser` directly, the build
fails ([`ZNIGHT003`](/reference/error-codes#znight003)). Otherwise, the service would keep the first user forever.

## Policies are guards {#policies}

"Only the owner can edit this note" needs data. Write such a rule as a guard, and apply it with `@UseGuard`:

```ts [src/notes/note-owner.policy.ts]
import type { Lazy } from '@znight/core'
import type { RequestUser } from '../auth/request-user.js'
import type { NoteRepository } from './note.repository.js'

import { Injectable } from '@znight/core'
import { type CanActivate, type HttpContext, NotFoundException } from '@znight/http'

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD'])

/** The note of the `:id` parameter belongs to the caller (admins read every note, and change none). */
@Injectable()
export class NoteOwnerPolicy implements CanActivate {
  constructor(
    private readonly notes: NoteRepository,
    private readonly user: Lazy<RequestUser>,
  ) {}

  async canActivate(ctx: HttpContext): Promise<boolean> {
    const id = ctx.params.id ?? ''
    const note = await this.notes.find(id)
    const { principal } = this.user.get()
    const isAdmin = principal.roles.includes('admin')
    if (note === undefined || (note.ownerId !== principal.id && !isAdmin)) {
      // 404, not 403: do not tell other users that the note exists
      throw new NotFoundException(`Note ${id} not found`)
    }
    return note.ownerId === principal.id || READ_METHODS.has(ctx.method) // false → 403
  }
}
```

In `src/notes/note.controller.ts`:

```ts
@Controller('/notes')
@Authenticated()
export class NoteController {
  /** GET /notes/:id: the owner, or an administrator; 404 for anyone else. */
  @Get('/:id')
  @UseGuard(NoteOwnerPolicy) // after the global guards: the caller is known
  async get(@Param('id') id: string): Promise<Note> {
    return found(id, await this.notes.find(id))
  }
}
```

- **Answer `404` rather than `403`** when the user should not know that the resource exists.
- **Keep the policy a singleton**, with `Lazy<RequestUser>` as above. If it is request-scoped, its controller must be
  too.
- **For a rule that also applies outside HTTP**, such as in a job, write the check in the service, or use a
  [method interceptor](/guide/aop).

## Password hashing {#password-hashing}

Prefer an identity provider if you can. If your application stores passwords itself, hash them with scrypt, from
`node:crypto`, with the parameters recommended by OWASP:

```ts [src/security/password-hasher.ts]
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { Injectable } from '@znight/core'
import { ServiceUnavailableException } from '@znight/http'

interface Params {
  readonly ln: number // log2 of the cost N
  readonly r: number
  readonly p: number
}

const CURRENT: Params = { ln: 17, r: 8, p: 1 } // N = 2^17: 128 MiB and ~100-300 ms per hash
const KEY_LENGTH = 32
const MAX_MEMORY = 256 * 1024 * 1024 // stored parameters asking for more (128 * N * r bytes) are refused
export const MAX_CONCURRENT = 4 // the libuv thread pool size: 4 hashes at once use 512 MiB
export const MAX_WAITING = 16 // beyond, a flood of sign-ins gets 503 at once instead of minutes of queue
const PHC = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64').replace(/=+$/, '')

@Injectable()
export class PasswordHasher {
  #running = 0
  readonly #waiting: (() => void)[] = []

  /**
   * `$scrypt$ln=17,r=8,p=1$<salt>$<hash>` (PHC string format, base64 without padding). `signal`: the
   * caller gave up (`ctx.signal`), drop the hash if it still waits for a slot.
   */
  async hash(password: string, signal?: AbortSignal): Promise<string> {
    const salt = randomBytes(16)
    const key = await this.#derive(password, salt, CURRENT, signal)
    return `$scrypt$ln=${CURRENT.ln},r=${CURRENT.r},p=${CURRENT.p}$${b64(salt)}$${b64(key)}`
  }

  async verify(password: string, stored: string, signal?: AbortSignal): Promise<boolean> {
    const parsed = parse(stored)
    if (parsed === undefined) return false
    const key = await this.#derive(password, parsed.salt, parsed.params, signal)
    return timingSafeEqual(key, parsed.hash)
  }

  /** True when the stored hash uses older parameters: hash the password again after a successful sign-in. */
  needsRehash(stored: string): boolean {
    const params = parse(stored)?.params
    return params === undefined || params.ln < CURRENT.ln || params.r !== CURRENT.r || params.p !== CURRENT.p
  }

  /** Hashes running and waiting for a slot (exposed by `GET /status/details`). */
  get stats(): { readonly running: number; readonly waiting: number } {
    return { running: this.#running, waiting: this.#waiting.length }
  }

  #derive(password: string, salt: Uint8Array, { ln, r, p }: Params, signal?: AbortSignal): Promise<Buffer> {
    return this.#limit(
      signal,
      () =>
        new Promise<Buffer>((resolve, reject) => {
          const N = 2 ** ln
          // maxmem: scrypt needs 128 * N * r bytes; the default (32 MiB) is too small for N = 2^17
          const options = { N, r, p, maxmem: 2 * 128 * N * r }
          scrypt(password.normalize('NFC'), salt, KEY_LENGTH, options, (error, key) =>
            error ? reject(error) : resolve(key),
          )
        }),
    )
  }

  /**
   * Bounds the hashes running at once (each one holds 128 MiB and a thread of the pool) and the
   * hashes waiting for a slot; a waiting hash whose caller gave up leaves the queue.
   */
  async #limit<T>(signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted()
    if (this.#running < MAX_CONCURRENT) this.#running++
    else await this.#wait(signal) // the slot is handed over
    try {
      return await task()
    } finally {
      const next = this.#waiting.shift()
      if (next === undefined) this.#running--
      else next()
    }
  }

  #wait(signal: AbortSignal | undefined): Promise<void> {
    if (this.#waiting.length >= MAX_WAITING) {
      throw new ServiceUnavailableException('Too many sign-ins in progress', undefined, {
        headers: { 'retry-after': '1' },
      })
    }
    return new Promise<void>((resolve, reject) => {
      const granted = (): void => {
        signal?.removeEventListener('abort', abandoned)
        resolve()
      }
      const abandoned = (): void => {
        this.#waiting.splice(this.#waiting.indexOf(granted), 1)
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', abandoned, { once: true })
      this.#waiting.push(granted)
    })
  }
}

/** The parts of a PHC string, or `undefined` when it is malformed or asks for absurd parameters. */
function parse(stored: string): { params: Params; salt: Buffer; hash: Buffer } | undefined {
  const match = PHC.exec(stored)
  if (match === null) return undefined
  const [, ln, r, p, salt, hash] = match
  const params = { ln: Number(ln), r: Number(r), p: Number(p) }
  const expected = Buffer.from(hash as string, 'base64')
  const memory = 128 * 2 ** params.ln * params.r
  if (params.ln < 1 || params.r < 1 || params.p < 1 || params.p > 16 || memory > MAX_MEMORY) return undefined
  if (expected.length !== KEY_LENGTH) return undefined
  return { params, salt: Buffer.from(salt as string, 'base64'), hash: expected }
}
```

- **Store the whole string that it returns.** It contains the parameters, so you can raise them later: `needsRehash()`
  tells which hashes to renew.
- **Protect the sign-in route.** Each attempt costs 128 MiB of memory, and a few hundred milliseconds of CPU. Limit the
  length of the password in your schema, and [the number of attempts](#sign-in-throttling).
- **A flood of attempts is refused quickly.** When too many hashes wait (`MAX_WAITING`), the next sign-in gets a `503`
  at once.

::: details With less memory, or with Argon2id
OWASP gives the same strength to N = 2^16 with r = 8 and p = 2, and to N = 2^15 with p = 3.

Argon2id also works: `Bun.password` on Bun, or the `argon2` package on Node.js.
:::

This is how the example checks a password:

```ts [src/session/accounts.ts (excerpt)]
  /** The account matching the credentials, or `undefined`. `signal`: the client left (`ctx.signal`). */
  async signIn(username: string, password: string, signal?: AbortSignal): Promise<Principal | undefined> {
    const account = this.#byUsername.get(username)
    // an unknown name costs a hash too: the response time does not tell which names exist
    const stored = account?.passwordHash ?? (await this.#decoyHash())
    const valid = await this.hasher.verify(password, stored, signal)
    if (account === undefined || !valid) return undefined

    if (this.hasher.needsRehash(account.passwordHash)) {
      // the only moment the password is known: upgrade a hash made with older parameters
      account.passwordHash = await this.hasher.hash(password)
      this.logger.info('Password hash upgraded', { account: account.id }) // a database would store it here
    }
    return this.principal(account.id)
  }
  // ...
  /** A hash of a random password, made once: what unknown names are compared with. */
  #decoyHash(): Promise<string> {
    this.#decoy ??= this.hasher.hash(randomBytes(32).toString('base64')).catch((error: unknown) => {
      this.#decoy = undefined // refused (503) while the hasher was busy: try again on the next sign-in
      throw error
    })
    return this.#decoy
  }
```

- An unknown name and a wrong password give the same answer, in the same time. An attacker cannot guess which accounts
  exist.
- The hash is upgraded during the sign-in, the only moment when you know the password.

## Rate limiting {#rate-limiting}

Limit requests in front of your application first, with your load balancer or your API gateway. For a limit per route
and per user, use a route decorator and a guard, with
[`rate-limiter-flexible`](https://github.com/animir/node-rate-limiter-flexible):

```ts [src/security/rate-limit.ts]
import type { Lazy } from '@znight/core'
import type { RequestUser } from '../auth/request-user.js'

import { isIPv6 } from 'node:net'
import { Injectable } from '@znight/core'
import { type CanActivate, createRouteDecorator, type HttpContext, TooManyRequestsException } from '@znight/http'
import { type RateLimiterAbstract, RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible'

/** `points` requests per `duration` seconds. */
export interface RateLimitPolicy {
  readonly points: number
  readonly duration: number
}

/** `@RateLimit({ points: 30, duration: 60 })` on a route or a controller. */
export const RateLimit = createRouteDecorator<RateLimitPolicy>('rateLimit')

@Injectable()
export class RateLimitGuard implements CanActivate {
  /** A route with @RateLimit needs this guard in its chain (checked at boot). */
  static readonly enforces = [RateLimit]

  readonly #limiters = new Map<string, RateLimiterAbstract>()

  constructor(private readonly user: Lazy<RequestUser>) {}

  async canActivate(ctx: HttpContext): Promise<boolean> {
    const policy = RateLimit.get(ctx)
    if (policy === undefined || ctx.route === undefined) return true // no limit on this route
    const user = this.user.get()
    // the caller when known, else the client address (correct behind a proxy only with trustProxy)
    const key = user.isAuthenticated ? `user:${user.principal.id}` : addressKey(ctx.ip)
    try {
      await this.#limiter(`${ctx.route.method} ${ctx.route.path}`, policy).consume(key)
      return true
    } catch (rejection) {
      if (!(rejection instanceof RateLimiterRes)) throw rejection // the store failed: 500
      throw new TooManyRequestsException('Too many requests', undefined, {
        headers: { 'retry-after': String(Math.ceil(rejection.msBeforeNext / 1000)) },
      })
    }
  }

  /** One budget per route. */
  #limiter(route: string, { points, duration }: RateLimitPolicy): RateLimiterAbstract {
    let limiter = this.#limiters.get(route)
    if (limiter === undefined) {
      limiter = new RateLimiterMemory({ keyPrefix: route, points, duration })
      this.#limiters.set(route, limiter)
    }
    return limiter
  }
}

/**
 * The budget key of a client address. An IPv6 client usually holds a whole /64 (2^64 addresses):
 * keyed by address, it would get a fresh budget per request. IPv6 addresses are keyed by /64 prefix.
 */
export function addressKey(ip: string | undefined): string {
  if (ip === undefined || !isIPv6(ip)) return `ip:${ip ?? 'unknown'}`
  const [head = '', tail] = ip.split('::')
  const groups = (part: string): string[] => (part === '' ? [] : part.split(':'))
  // an embedded IPv4 address (`::ffff:192.0.2.1`) counts as two groups
  const size = (parts: string[]): number => parts.reduce((total, part) => total + (part.includes('.') ? 2 : 1), 0)
  const first = groups(head)
  const last = tail === undefined ? [] : groups(tail)
  const all = [...first, ...Array<string>(8 - size(first) - size(last)).fill('0'), ...last].map(group =>
    group.includes('.') ? group : Number.parseInt(group, 16).toString(16),
  )
  if (all.slice(0, 6).join(':') === '0:0:0:0:0:ffff') return `ip:${all[6]}` // IPv4-mapped: an IPv4 client
  return `ip:${all.slice(0, 4).join(':')}::/64`
}
```

- **Who is counted?** A signed-in user by identity, and an anonymous client by address. An IPv6 client is counted by its
  `/64` prefix, since it usually owns all the addresses of this prefix.
- **Order.** The guard runs after `AuthGuard`, so a refused request does not count.
- **Several instances.** The counters live in memory. Use `RateLimiterRedis` to share them.
- **Behind a load balancer**, set [`trustProxy`](#cors-headers-and-proxies). Otherwise, all the clients have the same
  address, and share one limit.
- **You cannot forget the guard.** A route with `@RateLimit` and no `RateLimitGuard` fails the boot.

### Sign-in throttling {#sign-in-throttling}

To protect passwords, a limit per address is not enough: an attacker with thousands of addresses tries a few passwords
from each. A limit per account is not good either: anyone could lock your users out, just by knowing their name.

The example combines three mechanisms, following the OWASP cheat sheets on
[authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#protect-against-automated-attacks)
and
[credential stuffing](https://cheatsheetseries.owasp.org/cheatsheets/Credential_Stuffing_Prevention_Cheat_Sheet.html):

1. **A limit per account and client.** After 5 failures, this client gets a `429` for this account, for 15 minutes.
2. **A queue per account.** After 3 failures from any client, attempts on this account run one at a time: every 250 ms
   at first, and up to every 4 seconds. An attacker is slowed down, whatever the number of addresses, and the account
   is never locked.
3. **A device cookie.** A browser that already signed in to the account skips the queue. Failures of other clients never
   block it.

::: code-group

```ts [src/security/sign-in-throttle.ts]
import { setTimeout as sleep } from 'node:timers/promises'
import { Injectable } from '@znight/core'
import { TooManyRequestsException } from '@znight/http'

import { addressKey } from './rate-limit.js'

export const WINDOW_MS = 15 * 60_000 // failures are forgotten 15 minutes after the last one
export const CLIENT_BUDGET = 5 // failed attempts per account and client (address or known device), then refused
export const FREE_FAILURES = 3 // failures on an account before its attempts are spaced out
export const BASE_INTERVAL_MS = 250 // then one attempt every 250 ms, 500 ms, 1 s, 2 s...
export const MAX_INTERVAL_MS = 4000 // ...up to one every 4 s, from all unknown clients together
export const MAX_WAIT_MS = 4000 // a longer queue on the account: 429 for that attempt, retry in a few seconds
export const MAX_ENTRIES = 10_000 // budgets and accounts kept in memory, each (least recently failed out first)

/**
 * Counters that expire `windowMs` after their last increment, at most `capacity` of them: beyond,
 * the least recently incremented key is dropped. A Map keeps insertion order, and an increment moves
 * its key to the end: the first keys are the oldest, so expired keys are swept from the start.
 * Each counter also holds the next free slot of its key (see {@link reserve}).
 */
export class AttemptCounters {
  readonly #entries = new Map<string, { count: number; expiresAt: number; nextSlot: number }>()

  constructor(
    readonly windowMs: number,
    readonly capacity: number,
  ) {}

  get size(): number {
    return this.#entries.size
  }

  count(key: string): number {
    return this.#live(key)?.count ?? 0
  }

  msBeforeReset(key: string): number {
    const entry = this.#entries.get(key)
    return entry === undefined ? 0 : Math.max(0, entry.expiresAt - Date.now())
  }

  increment(key: string): number {
    const now = Date.now()
    const live = this.#live(key)
    this.#entries.delete(key)
    for (const [oldest, entry] of this.#entries) {
      if (entry.expiresAt > now && this.#entries.size < this.capacity) break
      this.#entries.delete(oldest) // expired, or the least recently incremented one past the capacity
    }
    const count = (live?.count ?? 0) + 1
    this.#entries.set(key, { count, expiresAt: now + this.windowMs, nextSlot: live?.nextSlot ?? 0 })
    return count
  }

  /** Gives back an increment, without extending the expiry. */
  decrement(key: string): void {
    const entry = this.#entries.get(key)
    if (entry !== undefined) entry.count = Math.max(0, entry.count - 1)
  }

  /** How long an attempt starting now would wait for the next free slot of `key`, in milliseconds. */
  waitFor(key: string): number {
    const entry = this.#live(key)
    return entry === undefined ? 0 : Math.max(0, entry.nextSlot - Date.now())
  }

  /**
   * Takes the next free slot of `key` (now, or later when earlier attempts hold the slots before it)
   * and keeps the following one `intervalMs` after it. Returns the wait until the slot taken. A key
   * without failures has no slots: no wait.
   */
  reserve(key: string, intervalMs: number): number {
    const entry = this.#live(key)
    if (entry === undefined) return 0
    const now = Date.now()
    const slot = Math.max(now, entry.nextSlot)
    entry.nextSlot = slot + intervalMs
    return slot - now
  }

  delete(key: string): void {
    this.#entries.delete(key)
  }

  #live(key: string): { count: number; expiresAt: number; nextSlot: number } | undefined {
    const entry = this.#entries.get(key)
    return entry !== undefined && entry.expiresAt > Date.now() ? entry : undefined
  }
}

/** Who is signing in: the client address, and the device id of a valid device cookie for that name. */
export interface SignInClient {
  readonly ip: string | undefined
  /** Set only when the request carries a device cookie signed for the submitted name. */
  readonly device?: string | undefined
}

/**
 * Protects password sign-in against guessing on one account (OWASP Authentication and Credential
 * Stuffing cheat sheets, device cookies), on top of the per-address `@RateLimit` of the route:
 *
 * - **per account and client**: after 5 failures, that client is refused on that account (429)
 *   until 15 minutes after the last one. The client is the address (IPv6: its /64), or the device
 *   when the request carries a device cookie that a successful sign-in to this account set: failures
 *   from a shared address (NAT, office or café network) never refuse a device the user signed in from.
 * - **per account**: past 3 failures from any client, the attempts of clients without a device
 *   cookie take turns: one every 250 ms, then 500 ms, 1 s, 2 s, up to one every 4 seconds, all
 *   addresses together. A botnet gets at most one guess per interval on the account, however many
 *   addresses it holds. An attempt that would wait more than 4 s is refused (429, `retry-after` of a
 *   few seconds), never the account: known devices skip the queue, so the attacker cannot lock their
 *   user out; a user on a new device may have to retry while the account is under attack.
 *
 * Both are keyed by the submitted name, whether an account has it or not: the answers and their
 * timing do not tell which names exist. A successful sign-in resets the budget of its client; the
 * account's failures stay, or an attacker would start afresh each time the user signs in.
 */
@Injectable()
export class SignInThrottle {
  readonly #clients = new AttemptCounters(WINDOW_MS, MAX_ENTRIES)
  readonly #accounts = new AttemptCounters(WINDOW_MS, MAX_ENTRIES)

  /**
   * Runs `verify` (the password check, resolving to `undefined` for wrong credentials) unless the
   * client spent its budget on this account, in the next free slot of the account. `signal`: the
   * client left (`ctx.signal`), stop waiting.
   */
  async attempt<T>(
    username: string,
    client: SignInClient,
    verify: () => Promise<T | undefined>,
    signal?: AbortSignal,
  ): Promise<T | undefined> {
    const known = client.device !== undefined
    const key = `${known ? `device:${client.device}` : addressKey(client.ip)}\n${username}`
    // decided and counted when it starts, before any await: a burst of parallel attempts cannot overspend
    if (this.#clients.count(key) >= CLIENT_BUDGET) {
      throw tooMany('Too many failed sign-ins', this.#clients.msBeforeReset(key))
    }
    let wait = 0
    if (!known) {
      const queued = this.#accounts.waitFor(username)
      if (queued > MAX_WAIT_MS) throw tooMany('Too many sign-in attempts on this account', queued)
      wait = this.#accounts.reserve(username, this.intervalFor(username))
    }
    this.#clients.increment(key)
    let result: T | undefined
    try {
      await this.pause(wait, signal)
      result = await verify()
    } catch (error) {
      this.#clients.decrement(key) // not a failed guess (hasher busy, client gone): no charge
      throw error
    }
    if (result === undefined) this.#accounts.increment(username)
    else this.#clients.delete(key)
    return result
  }

  /** The minimum interval between two attempts on this account (unknown clients), in milliseconds. */
  intervalFor(username: string): number {
    const failures = this.#accounts.count(username)
    return failures < FREE_FAILURES ? 0 : Math.min(BASE_INTERVAL_MS * 2 ** (failures - FREE_FAILURES), MAX_INTERVAL_MS)
  }

  /** Client budgets and accounts with recent failures (bounded by `MAX_ENTRIES` each). */
  get stats(): { readonly clients: number; readonly accounts: number } {
    return { clients: this.#clients.size, accounts: this.#accounts.size }
  }

  protected pause(ms: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    return ms > 0 ? sleep(ms, undefined, signal === undefined ? undefined : { signal }) : Promise.resolve()
  }
}

function tooMany(message: string, ms: number): TooManyRequestsException {
  return new TooManyRequestsException(message, undefined, {
    headers: { 'retry-after': String(Math.max(1, Math.ceil(ms / 1000))) },
  })
}
```

```ts [src/session/session.controller.ts (excerpt)]
  @Post()
  @Public()
  @RateLimit({ points: 5, duration: 60 }) // per client address, whatever the account
  @HttpCode(200)
  async signIn(@Body(SignIn) input: SignIn, @Ctx() ctx: HttpContext): Promise<SessionResponse> {
    const device = this.sessions.knownDevice(ctx, input.username) // signed in with this name before
    const principal = await this.throttle.attempt(
      input.username,
      { ip: ctx.ip, device },
      () => this.accounts.signIn(input.username, input.password, ctx.signal),
      ctx.signal,
    )
    if (principal === undefined) throw new UnauthorizedException('Invalid username or password')
    this.sessions.rememberDevice(ctx, input.username, device)
    return toResponse(this.sessions.open(ctx, principal))
  }
```

```ts [src/session/session-cookies.ts (excerpt)]
  /**
   * The device id of the request for `username`: a valid device cookie that a successful sign-in with
   * that name set. A cookie of another name, tampered or expired is no device: `undefined`.
   */
  knownDevice(ctx: HttpContext, username: string): string | undefined {
    const value = ctx.signedCookie(DEVICE_COOKIE)
    const payload = value === undefined ? undefined : decode(value, DevicePayload)
    if (payload === undefined || payload.name !== username || payload.exp * 1000 <= Date.now()) return undefined
    return payload.id
  }

  /** After a successful sign-in: (re)sets the device cookie for `username`, keeping its id when known. */
  rememberDevice(ctx: HttpContext, username: string, device: string | undefined): void {
    const exp = Math.floor(Date.now() / 1000) + DEVICE_MAX_AGE
    const payload: DevicePayload = { name: username, id: device ?? randomBytes(16).toString('base64url'), exp }
    ctx.setCookie(DEVICE_COOKIE, Buffer.from(JSON.stringify(payload)).toString('base64url'), {
      maxAge: DEVICE_MAX_AGE,
      sameSite: 'strict',
      signed: true,
    })
  }
```

:::

**What it does not solve:**

- **An attack is slowed down, not stopped.** An attacker can still try up to 900 passwords an hour on one account.
  Monitor the failed sign-ins, and add a second factor when it matters.
- **A user on a new device may have to retry** while their account is under attack.
- **The counters live in memory.** With several instances, keep them in Redis. Otherwise, the attacker gets a separate
  limit on each one.

::: details The details, if you adapt it

- **The client** is its address, or its device when the request has a valid device cookie for this name. The cookie is
  signed, `HttpOnly`, and lasts 180 days, even after a sign-out.
- **An attempt counts when it starts**, so parallel requests cannot exceed the limit. It is given back when it fails
  for another reason, such as a client that leaves.
- **A successful sign-in** resets the limit of its client, but not the queue. Otherwise, the attacker would start again
  each time the user signs in.
- **An attempt that would wait more than 4 seconds** gets a `429` with a short `retry-after`. The wait happens before
  the hash, so it uses no memory.
- **Unknown names are treated like the others**: same answers, same delays.
- **Memory is limited.** Counters expire after 15 minutes, and each store keeps at most 10,000 of them.
  :::

## Webhook signatures {#webhooks}

A webhook has no user: the sender signs the body instead. The route is public, and a guard checks the signature before
the body is parsed:

::: code-group

```ts [src/security/webhook-signature.guard.ts]
import type { CanActivate, HttpContext } from '@znight/http'
import type { WebhookConfig } from '../config/webhook.config.js'

import { createHmac, timingSafeEqual } from 'node:crypto'
import { Injectable } from '@znight/core'
import { UnauthorizedException } from '@znight/http'

const TOLERANCE_SECONDS = 300

/** `x-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` */
@Injectable()
export class WebhookSignatureGuard implements CanActivate {
  constructor(private readonly config: WebhookConfig) {}

  async canActivate(ctx: HttpContext): Promise<boolean> {
    const fields = new Map<string, string>()
    for (const part of (ctx.header('x-signature') ?? '').split(',')) {
      const separator = part.indexOf('=')
      if (separator > 0) fields.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim())
    }
    const timestamp = Number(fields.get('t'))
    const signature = Buffer.from(fields.get('v1') ?? '', 'hex')
    if (!Number.isSafeInteger(timestamp) || signature.length === 0) throw new UnauthorizedException('Missing signature')
    if (Math.abs(Date.now() / 1000 - timestamp) > TOLERANCE_SECONDS) throw new UnauthorizedException('Stale signature')

    const body = await ctx.rawBody() // the exact bytes; @Body() parses them afterwards
    const expected = createHmac('sha256', this.config.secret).update(`${timestamp}.`).update(body).digest()
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      throw new UnauthorizedException('Invalid signature')
    }
    return true
  }
}
```

```ts [src/webhooks/webhook.controller.ts]
import type { BillingLedger } from './billing-ledger.js'

import { Body, Controller, HttpCode, Post, UseGuard } from '@znight/http'

import { Public } from '../auth/access.js'
import { RateLimit } from '../security/rate-limit.js'
import { WebhookSignatureGuard } from '../security/webhook-signature.guard.js'
import { BillingEvent } from './billing-event.js'

@Controller('/webhooks')
@Public() // no user: the signature authenticates the sender
export class WebhookController {
  constructor(private readonly ledger: BillingLedger) {}

  /** POST /webhooks/billing: 204 once processed (or already processed), 401 for a bad signature. */
  @Post('/billing')
  @UseGuard(WebhookSignatureGuard)
  @RateLimit({ points: 120, duration: 60 })
  @HttpCode(204)
  billing(@Body(BillingEvent) event: BillingEvent): void {
    this.ledger.record(event)
  }
}
```

:::

- **Check the raw bytes**, with `ctx.rawBody()`. If you serialise a parsed body again, the order of its keys and its
  spaces change, and so does the signature. `@Body()` still works afterwards.
- **Refuse old requests.** The signature covers a timestamp, which must be recent. Nobody can then send a captured
  request again later.
- **Process each event once.** The same event can arrive twice within this time. The example keeps the ids that it has
  processed.
- **Compare with `timingSafeEqual`**, after a check of the lengths, because it throws when they differ.

## CSRF {#csrf}

**You need this only if you authenticate with cookies.** Browsers send cookies by themselves, even when another site
makes the request. They never do it with a token or an API key in a header.

When a user signs in, the example sets two cookies, with the [cookie helpers](/guide/http#cookies) of `@znight/http`:

```ts [src/session/session-cookies.ts (excerpt)]
/**
 * Who the caller is: signed with `SESSION_SECRETS`, `HttpOnly`. The `__Host-` prefix makes browsers
 * require `Secure`, `Path=/` and no `Domain`: a sibling subdomain cannot set or shadow it.
 */
export const SESSION_COOKIE = '__Host-session'
/** The CSRF token of the session, readable by the pages of this origin (not `HttpOnly`). */
export const CSRF_COOKIE = '__Host-csrf'
  // ...
  /** Opens a session for `principal`: sets both cookies on the response. */
  open(ctx: HttpContext, principal: Principal): Session {
    const exp = Math.floor(Date.now() / 1000) + this.config.maxAge
    const payload: SessionPayload = { sub: principal.id, exp, csrf: randomBytes(32).toString('base64url') }
    // Strict: never sent with a request started by another site, links included (an API has no landing page)
    const options = { maxAge: this.config.maxAge, sameSite: 'strict' } as const
    ctx.setCookie(SESSION_COOKIE, Buffer.from(JSON.stringify(payload)).toString('base64url'), {
      ...options,
      signed: true,
    })
    ctx.setCookie(CSRF_COOKIE, payload.csrf, { ...options, httpOnly: false })
    return { principal, csrfToken: payload.csrf, expiresAt: new Date(exp * 1000) }
  }
```

- **`__Host-session`** identifies the user. It is signed, and your pages cannot read it (`HttpOnly`). It contains the
  account, an expiry date and a random CSRF token.
- **`__Host-csrf`** contains the same CSRF token, and your pages can read it. `POST /session` and `GET /session` return
  it too, for a front-end on another host.

With the `__Host-` prefix, the browser refuses a cookie set by another subdomain.

A global guard, registered after `AuthGuard`, then refuses the requests made by other sites:

```ts [src/security/csrf.guard.ts]
import type { Lazy } from '@znight/core'
import type { CanActivate, HttpContext } from '@znight/http'
import type { RequestUser } from '../auth/request-user.js'
import type { CorsConfig } from '../config/cors.config.js'
import type { SessionCookies } from '../session/session-cookies.js'

import { timingSafeEqual } from 'node:crypto'
import { Injectable } from '@znight/core'

/** The header carrying the CSRF token of the session (double submit). */
export const CSRF_HEADER = 'x-csrf-token'

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Registered globally, after AuthGuard: it needs to know how the caller authenticated. */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    private readonly cors: CorsConfig,
    private readonly user: Lazy<RequestUser>,
    private readonly sessions: SessionCookies,
  ) {}

  canActivate(ctx: HttpContext): boolean {
    if (SAFE_METHODS.has(ctx.method)) return true // safe methods must not change state
    const user = this.user.get()
    // a bearer token or an API key is never attached by the browser itself: nothing to forge
    if (user.isAuthenticated && user.principal.via !== 'session') return true
    // 1. Fetch metadata: no unsafe request from another site (the anonymous sign-in included: login CSRF)
    if (!this.#fromTrustedSite(ctx)) return false // → 403
    if (!user.isAuthenticated) return true
    // 2. Double submit: a cookie-authenticated request echoes the CSRF token bound to its session
    const expected = this.sessions.read(ctx)?.csrfToken
    const sent = ctx.header(CSRF_HEADER)
    return expected !== undefined && sent !== undefined && safeEqual(sent, expected)
  }

  #fromTrustedSite(ctx: HttpContext): boolean {
    const origin = ctx.header('origin')
    if (origin !== undefined && this.cors.origins.includes(origin)) return true // one of our front-ends
    const site = ctx.header('sec-fetch-site') // sent by every current browser
    if (site !== undefined) return site !== 'cross-site'
    // older browsers: an origin that is not ours is another site; no origin at all is not a browser
    return origin === undefined
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
```

It makes two checks:

1. **Where does the request come from?** The browser says it, in `Sec-Fetch-Site` or `Origin`. A request that changes
   data from another site is refused with a `403`, unless this site is in your CORS origins. This also protects the
   sign-in.
2. **Does it know the token?** The front-end must send the CSRF token in the `x-csrf-token` header. Another site cannot
   read it, and the token of another session does not work.

Two common mistakes:

- **CORS does not protect you here.** A request from a refused origin is still executed. Only its answer is hidden from
  the page.
- **Signing out does not revoke a session.** It removes the cookies, but a stolen copy still works until it expires
  (`SESSION_MAX_AGE`). Keep sessions short, or store them on the server. To end them all, change `SESSION_SECRETS`.

## CORS, headers and proxies {#cors-headers-and-proxies}

```ts
HttpPlugin.configure({
  cors: {
    origin: ['https://app.example.com', /^https:\/\/[a-z0-9-]+\.preview\.example\.com$/],
    credentials: true, // cookies or Authorization from the browser
  },
  securityHeaders: { hsts: true, cacheControl: 'no-store' }, // merged over the defaults
  trustProxy: 1, // one load balancer in front of the instances
})
```

- **`cors`** lists the sites whose pages may read your answers. See [CORS](/packages/http#cors).
- **`securityHeaders`** is on by default, with strict values made for an API. A header that your code sets wins. See
  [security headers](/packages/http#security-headers).
- **`trustProxy`** gives the real address of the client in `ctx.ip`. Set it when your application runs behind a load
  balancer. See [behind a proxy](/packages/http#behind-a-proxy).

### Common mistakes {#common-mistakes}

Znight refuses these at boot:

| Mistake                                | Why                                  | Write instead                                       |
| -------------------------------------- | ------------------------------------ | --------------------------------------------------- |
| `origin: 'https://app.example.com/'`   | Browsers send no trailing slash      | `'https://app.example.com'`                         |
| `origin: '*'` with `credentials: true` | Browsers refuse it                   | The list of the origins                             |
| `origin: /example\.com$/`              | It also matches `evil-example.com`   | `/^https:\/\/(?:a\|b)\.example\.com$/`              |
| `trustProxy: true`                     | Any client could choose its `ctx.ip` | The number of proxies, or `['loopback', 'private']` |

It cannot see these:

| Mistake                                | Consequence                                   | Fix                                                           |
| -------------------------------------- | --------------------------------------------- | ------------------------------------------------------------- |
| No `trustProxy` behind a load balancer | Limits and logs see one address for everybody | Set it                                                        |
| CORS used as access control            | `curl` and servers ignore CORS                | Use guards                                                    |
| `cors`, plus a CORS middleware         | Headers sent twice                            | Keep one of them                                              |
| An HTML page with the default headers  | No script nor style is loaded                 | `@Header('content-security-policy', ...)` on this route       |
| HSTS set by the application            | Often sent twice, or over plain HTTP          | Set it where TLS ends. `hsts: true` if it is your application |
| `compression`, a secret and user input | The size of the reply may reveal the secret   | [Exclude the route](/packages/http#compression)               |

## Secrets and logs {#secrets}

- **Declare secrets with [`@Secret`](/packages/config)**, which hides them in logs and errors. You can load them from
  [Vault, AWS, Google Cloud, Azure or OCI](/packages/config#secret-stores).
- **Never log credentials.** Znight does not log the headers. If you do, redact them:

  ```ts
  ObservabilityPlugin.configure({
    logging: { redact: ['*.headers.authorization', '*.headers.cookie', '*.headers["x-api-key"]'] },
  })
  ```

- **Rotate keys without downtime**: accept the current and the next one for a while.

## Auditing access {#access-audit}

`HttpPlugin.routes` lists all the routes, with their decisions and their guards. Take a snapshot of it in a test. Each
pull request that changes who can call what then shows it in its diff:

```ts [test/access-matrix.test.ts]
import { HttpPlugin } from '@znight/http'

import { createTestApp } from './support/app.js'
import { expect, test as it } from 'bun:test'

function describeAccess(meta: Readonly<Record<string, unknown>>): string {
  if (meta.public === true) return 'public'
  if (Array.isArray(meta.roles)) return `roles ${meta.roles.join(' | ')}`
  if (meta.authenticated === true) return 'authenticated'
  return 'NO DECISION'
}

function describeLimit(meta: Readonly<Record<string, unknown>>): string {
  const limit = meta.rateLimit as { points: number; duration: number } | undefined
  return limit === undefined ? '' : `, ${limit.points} per ${limit.duration} s`
}

/**
 * Who can call what, as `HttpPlugin` registered it: the effective decision and the guard chain of
 * every route. A pull request that changes access changes the snapshot (`bun test -u` once reviewed).
 */
it('access matrix', async () => {
  await using app = await createTestApp()
  const matrix = app
    .get(HttpPlugin)
    .routes.filter(route => route.method !== 'HEAD')
    .map(
      route =>
        `${route.method} ${route.path} → ${describeAccess(route.meta)}${describeLimit(route.meta)} [${route.guards.join(', ')}]`,
    )
  expect(matrix).toMatchSnapshot()
})
```

```txt
GET /admin/export → roles admin | exporter [AuthGuard, RateLimitGuard, CsrfGuard]
GET /admin/notes → roles admin [AuthGuard, RateLimitGuard, CsrfGuard]
GET /health → public [AuthGuard, RateLimitGuard, CsrfGuard]
GET /me → authenticated [AuthGuard, RateLimitGuard, CsrfGuard]
GET /notes → authenticated [AuthGuard, RateLimitGuard, CsrfGuard]
POST /notes → roles editor, 30 per 60 s [AuthGuard, RateLimitGuard, CsrfGuard]
DELETE /notes/:id → authenticated [AuthGuard, RateLimitGuard, CsrfGuard, NoteOwnerPolicy]
GET /notes/:id → authenticated [AuthGuard, RateLimitGuard, CsrfGuard, NoteOwnerPolicy]
PATCH /notes/:id → authenticated [AuthGuard, RateLimitGuard, CsrfGuard, NoteOwnerPolicy]
DELETE /session → authenticated [AuthGuard, RateLimitGuard, CsrfGuard]
GET /session → authenticated [AuthGuard, RateLimitGuard, CsrfGuard]
POST /session → public, 5 per 60 s [AuthGuard, RateLimitGuard, CsrfGuard]
GET /status → public [AuthGuard, RateLimitGuard, CsrfGuard]
GET /status/details → roles admin [AuthGuard, RateLimitGuard, CsrfGuard]
POST /webhooks/billing → public, 120 per 60 s [AuthGuard, RateLimitGuard, CsrfGuard, WebhookSignatureGuard]
```

## Testing authenticated routes {#testing}

Keep the real guard, and create real tokens with a key made for the tests. Your tests then cover the check of the
tokens too:

```ts [test/support/tokens.ts (excerpt)]
import { exportJWK, generateKeyPair, type JSONWebKeySet, SignJWT } from 'jose'

export const ISSUER = 'https://id.test/'
export const AUDIENCE = 'https://api.test'

const { publicKey, privateKey } = await generateKeyPair('RS256')
export const jwks: JSONWebKeySet = { keys: [{ ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256' }] }

export interface TestClaims {
  readonly sub: string
  readonly roles?: readonly string[]
  readonly iss?: string
  readonly aud?: string
  /** `'5m'` (default), or an absolute time in Unix seconds (in the past for an expired token). */
  readonly exp?: string | number
  /** Not before: an absolute time in Unix seconds. */
  readonly nbf?: number
  /** The key id of the header (`'test'`, the key of the key set). */
  readonly kid?: string
}

/** A token as the identity provider would issue it, signed with the test key pair. */
export function mintToken(claims: TestClaims): Promise<string> {
  const token = new SignJWT({ roles: claims.roles ?? [] })
    .setProtectedHeader({ alg: 'RS256', kid: claims.kid ?? 'test' })
    .setSubject(claims.sub)
    .setIssuer(claims.iss ?? ISSUER)
    .setAudience(claims.aud ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(claims.exp ?? '5m')
  if (claims.nbf !== undefined) token.setNotBefore(claims.nbf)
  return token.sign(privateKey)
}
```

The test application uses the `httpPlugin()` of `main.ts`, so it has the real guards. A small local server plays the
identity provider, and gives the public key:

```ts [test/support/app.ts (excerpt)]
export async function createTestApp({ env = {}, http = httpPlugin(), logs, ...options }: TestAppSetup = {}) {
  const idp = await testJwksServer()
  return await TestApp.create({
    metadata,
    plugins: [
      ObservabilityPlugin.configure({
        logging:
          logs === undefined
            ? { level: 'silent' }
            : { level: 'info', destination: { write: line => void logs.push(JSON.parse(line) as LogEntry) } },
        metrics: false,
      }),
      ConfigPlugin.configure({
        loaders: [
          inline({
            AUTH_ISSUER: ISSUER,
            AUTH_AUDIENCE: AUDIENCE,
            AUTH_JWKS_URL: idp.jwksUrl,
            EXPORT_API_KEYS: `${EXPORT_KEY},${NEXT_EXPORT_KEY}`,
            SESSION_SECRETS: SESSION_SECRET,
            LOCAL_ACCOUNTS: JSON.stringify(LOCAL_ACCOUNTS),
            WEBHOOK_SECRET,
            CORS_ORIGINS: BROWSER_ORIGIN,
            TRUSTED_PROXIES: 'loopback',
            PORT: '0', // app.inject() needs no port; a free one when the server listens
            ...env,
          }),
        ],
      }),
      http,
    ],
    ...options,
  })
}
```

```ts [test/notes.http.test.ts]
import { bearer, createTestApp } from './support/app.js'
import { mintToken } from './support/tokens.js'
import { expect, test as it } from 'bun:test'

it('only editors create notes', async () => {
  await using app = await createTestApp()
  const note = { text: 'hi' }

  const anonymous = await app.inject({ method: 'POST', url: '/notes', body: note })
  expect(anonymous.status).toBe(401)
  expect(anonymous.headers['www-authenticate']).toBe('Bearer realm="api", ApiKey header="x-api-key"')

  const reader = await mintToken({ sub: 'u-1', roles: ['reader'] })
  expect((await app.inject({ method: 'POST', url: '/notes', headers: bearer(reader), body: note })).status).toBe(403)

  const expired = await mintToken({ sub: 'u-1', roles: ['editor'], exp: Math.floor(Date.now() / 1000) - 60 })
  const rejected = await app.inject({ method: 'POST', url: '/notes', headers: bearer(expired), body: note })
  expect(rejected.status).toBe(401)
  expect(rejected.headers['www-authenticate']).toContain('error="invalid_token"')

  const editor = await mintToken({ sub: 'u-1', roles: ['editor'] })
  expect((await app.inject({ method: 'POST', url: '/notes', headers: bearer(editor), body: note })).status).toBe(201)
})
```

Write a test for each of these cases. They are all in the example:

- **tokens**: another audience or issuer, `alg: none`, an HS256 token signed with the public key, an identity provider
  that does not answer (`503`);
- **access**: the note of another user (`404`), an API key, the snapshot of the routes;
- **requests**: a missing CSRF token, the token of another session, a webhook whose body was changed.

## Not included

Use a library or your infrastructure for these:

- **Sign-in flows**: OAuth2 and OIDC clients, refresh tokens, multi-factor authentication, password reset, SAML,
  WebAuthn.
- **Sessions** stored on the server.
- **HTTP**: CORS per route, the `Forwarded` header, mTLS.

The [roadmap](/roadmap#considered) says when a `@znight/security` package would make sense.
