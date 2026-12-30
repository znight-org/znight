---
"@znight/cache": patch
"@znight/compiler": patch
---

`@znight/cache/redis` shares the entries and the evictions of `@znight/cache` between the instances of an application, on Redis, Valkey or a Redis Cluster (`redisCacheStore({ url })`, with `ioredis`). `jsonCodec()` writes the values of a shared store, dates, maps, sets, `bigint` and binary data included, and an entry written by a previous version of the application is ignored when the type of its values has changed (RFC 0017, milestone 2). For the authors of compiler extensions, `types.shape()` accepts `{ definition, typeArgument }`.
