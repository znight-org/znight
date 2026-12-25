---
"@znight/config": patch
---

`vault()` refuses a redirect from `https:` to `http:` instead of sending the token over an unencrypted connection, and follows at most three redirects. Error messages about an invalid connection string hide its credentials, even when the field is not `@Secret`.
