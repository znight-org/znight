# @znight/cloudflare

## 0.9.7

### Patch Changes

- @znight/http@0.9.7
  - @znight/schedule@0.9.7
  - @znight/core@0.9.7

## 0.9.6

### Patch Changes

- Updated dependencies [2e67ed8]
  - @znight/http@0.9.6
  - @znight/core@0.9.6
  - @znight/schedule@0.9.6

## 0.9.5

### Patch Changes

- Updated dependencies [08bdfcc]
- Updated dependencies [0a60a55]
  - @znight/http@0.9.5
  - @znight/core@0.9.5
  - @znight/schedule@0.9.5

## 0.9.4

### Patch Changes

- 5693c09: New package `@znight/cloudflare` (RFC 0016, milestone 2): `createWorker(app)` returns the `fetch` and `scheduled` handlers of a Cloudflare Worker, and `CloudflarePlugin` lets providers inject its bindings and `waitUntil()` as `WorkerContext`. `SchedulerRegistry.runDue(date)` runs the `@Cron()` jobs due in a minute, for Cron Triggers and any other external scheduler. New error code `ZNIGHT080`.
- Updated dependencies [0a9cb7a]
- Updated dependencies [5693c09]
- Updated dependencies [714a9ce]
- Updated dependencies [0a9cb7a]
  - @znight/http@0.9.4
  - @znight/schedule@0.9.4
  - @znight/core@0.9.4
