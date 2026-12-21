# ShadowDiff — Design Notes

## What problem this solves
Comparing `v1` and `v2` API responses by raw text fails immediately because timestamps, UUIDs, and trace IDs differ on every call. ShadowDiff masks expected dynamic fields first, then checks for real JSON drift and per-route latency regressions.

## Why I built it this way
- **Recursive `maskNoise` before `diffJson`:** Normalizing noisy fields (ISO timestamps, UUIDs, ID/epoch keys, hex tokens, custom `ignoreKeys`) and sorting object keys keeps diff output small and prevents false alarms from key reordering.
- **Float tolerance (`floatEpsilon`):** Comparing floats with a small tolerance (default `1e-6`) avoids spurious rounding noise while still catching real drift (like the planted `+0.50` offset in `demo.mjs`).
- **`agent: false` and bounded workers (`replay.mjs`):** Disabling keep-alive sockets stops hanging connections during quick loopback runs/tests, and a simple cursor-based worker pool caps concurrency without external queue packages.
- **Dual latency gate (`p95DeltaMs > 25 && p95Ratio > 1.5`):** Requiring both an absolute millisecond jump and a relative ratio cuts noisy CI failures on fast local routes where 1 ms vs. 2 ms is technically `2x` slower.

## Known limits and how it breaks
- **Index-based array diffing:** Arrays are compared position by position (`[0]`, `[1]`). If `v2` returns the same items in a different order, every element reports as changed.
- **Not safe for mutating traffic:** Replaying `POST`/`DELETE` requests against two live databases causes duplicate writes unless `v2` runs against an isolated shadow store or read-only replica.
- **Small-sample `p95`:** Nearest-rank `p95` with 5 requests per route (like `/api/search` in `demo.mjs`) just equals the single slowest call, not a meaningful statistical tail.
- **JSON/text bodies only:** Doesn't diff HTTP headers, binary payloads, or streaming/SSE responses, and doesn't yet capture live requests from a reverse proxy.

## What I'd change next
1. Add optional key-based array matching (e.g., match items by `id`) so harmless reordering doesn't trigger diffs.
2. Add a read-only capture proxy that writes sanitized NDJSON request logs for replay.
3. Require a minimum sample count per route before enforcing latency gates, or use a bootstrap/Mann-Whitney comparison.
