---
"@znight/http": patch
"@znight/observability": patch
---

Start about 15 ms faster on Node.js: `node:http` and the `Response` check no longer load undici before an application needs it.
