---
"@znight/cloudflare": patch
"@znight/schedule": patch
"@znight/core": patch
---

New package `@znight/cloudflare` (RFC 0016, milestone 2): `createWorker(app)` returns the `fetch` and `scheduled` handlers of a Cloudflare Worker, and `CloudflarePlugin` lets providers inject its bindings and `waitUntil()` as `WorkerContext`. `SchedulerRegistry.runDue(date)` runs the `@Cron()` jobs due in a minute, for Cron Triggers and any other external scheduler. New error code `ZNIGHT080`.
