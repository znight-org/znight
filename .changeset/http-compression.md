---
"@znight/http": patch
---

New option `compression` of `HttpPlugin.configure()`: `true`, or `{ threshold }`, sends JSON and text replies of 1 KiB and more with gzip to the clients that accept it, the same way on every adapter, plugin routes such as GraphQL included. Streams, event streams and files are never compressed, and `cache-control: no-transform` excludes a reply. Off by default. On Cloudflare Workers, the Hono adapter now sends a body that already has a `content-encoding` as its bytes, instead of letting the platform encode it twice.
