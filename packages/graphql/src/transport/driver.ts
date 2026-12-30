/**
 * What the drivers of `@znight/graphql` (`/yoga`, `/apollo`) share with each other and with the
 * built-in transport: the refusals a driver answers without its server (its JSON type, a `GET` that
 * is off, a stopped server) and the masking of the errors thrown outside the engine.
 */
import type { CoreLogger } from '@znight/core'
import type { HttpContext } from '@znight/http'

import { GraphQLError } from 'graphql'

import { GraphQLErrorCode } from '../errors.ts'
import { MEDIA, Media, type MediaKind, negotiate } from './accept.ts'

/** Whether the client lists `text/html` (a browser opening the endpoint: the server's IDE). */
export function acceptsHtml(ctx: HttpContext): boolean {
  return ctx.headers['accept']?.includes('text/html') === true
}

/** The JSON type a refusal is written in, like the built-in transport: `application/json` unless the client prefers `application/graphql-response+json`. */
export function jsonMedia(accept: string | undefined): MediaKind {
  const media = (negotiate(accept, (1 << Media.GraphQLJson) | (1 << Media.Json)) & MEDIA) as MediaKind
  return media === Media.None ? Media.Json : media
}

/** A request reaching the driver once it stopped (after `HttpPlugin` drained): 503. */
export function shuttingDown(): Response {
  return Response.json(
    {
      errors: [
        {
          message: 'The server is shutting down, retry later',
          extensions: { code: GraphQLErrorCode.ServiceUnavailable },
        },
      ],
    },
    { status: 503 },
  )
}

/** A `GET` when neither queries over `GET` nor the IDE apply: 405. */
export function getNotAllowed(): Response {
  return Response.json(
    {
      errors: [
        { message: 'GraphQL operations are sent with POST on this endpoint', extensions: { code: 'BAD_REQUEST' } },
      ],
    },
    { status: 405, headers: { allow: 'POST' } },
  )
}

/** A `GraphQLError` that wraps no other error: the engine's, or thrown on purpose. */
export function isOriginalGraphQLError(error: unknown): error is GraphQLError {
  if (!(error instanceof GraphQLError)) return false
  const original = error.originalError
  return original === undefined || original === null || isOriginalGraphQLError(original)
}

/**
 * An error thrown outside the engine (by the server or one of its plugins), logged and masked like
 * the engine masks one: `message` (`Unexpected error.`), or its own message with `exposeErrors`.
 */
export function maskOutsideError(
  error: unknown,
  options: { readonly expose: boolean; readonly message: string; readonly by: string; readonly logger?: CoreLogger },
): GraphQLError {
  options.logger?.error(`GraphQL: an error was thrown outside the engine (by ${options.by})`, { err: error })
  const original = error instanceof Error ? error : new Error(String(error))
  return new GraphQLError(options.expose ? original.message : options.message, {
    originalError: original,
    extensions: { code: GraphQLErrorCode.InternalServerError },
  })
}
