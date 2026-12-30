---
"@znight/http": patch
---

`honoAdapter()` on Bun 1.3 releases a streamed reply whose client left before it was ready. Its request scope and in-flight count stayed open, so the shutdown waited for `drainTimeoutMs`.
