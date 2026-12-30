---
"@znight/http": patch
---

Add `bunAdapter()` (`@znight/http/bun`): Znight routes on `Bun.serve()` directly, without dependency nor framework in between. Same behaviour as the other adapters, WebSocket gateways included. A route injecting `@Res()` is refused at boot, since Bun has no response object.
