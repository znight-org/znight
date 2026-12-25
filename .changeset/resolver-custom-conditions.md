---
"@znight/compiler": patch
---

Packages are resolved with the conditions of the compiler only, whatever version of oxc-resolver is installed: since 11.25, it also applied the `customConditions` of the nearest tsconfig, so a project setting them could have the sources of a package analysed instead of its declarations, and providers went missing (ZNIGHT001).
