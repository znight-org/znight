---
"@znight/graphql": patch
---

A GraphQL guard lets a field through only when it gives `true`, like HTTP and message guards: any other value is `FORBIDDEN`. The error of a subscription resolver that gives no event stream is masked and logged instead of showing the value it returned.
