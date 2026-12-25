---
"@znight/http": patch
---

Requests cannot skip the path-scoped middleware or hooks of your own `app` or `instance` any more. A request target holding a `#` is answered `400` on every adapter, and the Hono adapter on Node.js routes the normalised URL, like on Bun, as soon as `app` has middleware or routes of its own. The Fastify instance created by `fastifyAdapter()` now has the `requestTimeout` of the other adapters (5 minutes) instead of none; set another one in `options`.
