---
"@znight/observability": patch
---

Trace requests with less overhead: a context is activated once instead of twice per request, and nothing is computed for the no-op spans of an application without OpenTelemetry SDK.
