---
"@znight/compiler": patch
---

Compile faster: only the declaration files of the package entries an application needs are read, and resolved paths and `export *` targets are reused (examples/rest-api: 500 ms to 310 ms).
