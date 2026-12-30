/**
 * The "Serve the schema with Apollo Server" recipe of the GraphQL guide (`docs/guide/graphql.md`),
 * shown there as is from its first import and tested by `apollo.test.ts`: the plugins of the library
 * application, with Apollo Server as the driver of `GraphQLPlugin` (RFC 0009).
 */
// biome-ignore-all lint/suspicious/useAwait: the hooks of an Apollo Server plugin return promises
import type { ApolloServerPlugin } from '@apollo/server'
import type { Plugin } from '@znight/core'

import { GraphQLPlugin } from '@znight/graphql'
import { apolloDriver } from '@znight/graphql/apollo'
import { HttpPlugin } from '@znight/http'

/** An Apollo Server plugin: usage reporting, response cache and your own plugins go to the driver. */
const servedBy: ApolloServerPlugin = {
  async requestDidStart() {
    return {
      async willSendResponse({ response }) {
        response.http.headers.set('x-graphql-server', 'apollo')
      },
    }
  },
}

export function plugins(): Plugin[] {
  return [
    HttpPlugin.configure(),
    GraphQLPlugin.configure({
      graphiql: process.env['NODE_ENV'] === 'development', // Apollo Sandbox
      driver: apolloDriver({ plugins: [servedBy] }),
    }),
  ]
}
