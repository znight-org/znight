---
"@znight/websocket": patch
---

The `details` of a 5xx `HttpException`, and its message as the close reason of `@OnConnect`, are no longer sent to clients unless `exposeErrors` is set.
