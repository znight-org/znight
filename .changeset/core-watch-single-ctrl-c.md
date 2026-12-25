---
"@znight/core": patch
---

A single Ctrl+C (or SIGTERM) ends an application run with `bun --watch` or `bun --hot`: Bun kept the process alive after the graceful shutdown, until a second signal.
