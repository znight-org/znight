---
"@znight/http": patch
---

`bunAdapter()` and `honoAdapter()` on Bun no longer cut a request whose handler takes more than 10 s to answer: the `idleTimeout` of `Bun.serve()` is lifted while a request is handled, like on the other adapters. It still closes unused connections and requests whose body stops coming.
