---
"@znight/http": patch
"@znight/core": patch
---

Cloudflare Workers (RFC 0016, milestone 1): `honoAdapter().fetch` takes the execution context of the Worker, so that request-scoped providers are disposed of after the response instead of being cut (`c.executionCtx` works in Hono middleware too), and the client address for `ctx.ip`. Adapters can implement `AdapterRequest.waitUntil()`. Calling `app.start()` on Workers and opening a connection in a singleton there now fail with an explicit message.
