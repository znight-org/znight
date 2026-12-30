---
"@znight/graphql": patch
---

Fix the GraphiQL page of `yogaDriver()`, which the default `content-security-policy` of `HttpPlugin` blocked: that page now has its own policy.
