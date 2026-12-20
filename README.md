# ShadowDiff (v0.1)

![CI](https://github.com/TdDebugger/shadowdiff/actions/workflows/ci.yml/badge.svg)

Zero-dependency traffic shadowing and semantic regression engine written in pure Node.js (ESM).

Replays recorded HTTP requests simultaneously against `v1` (baseline) and `v2` (candidate), recursively masks noisy dynamic fields (timestamps, UUIDs, request/trace IDs, hex tokens), flags meaningful JSON drift, and detects **per-route p95 tail-latency regressions** before deploy.

---

## Modules

| File | Role |
| :--- | :--- |
| `diff.mjs` | Recursive noise masking (`maskNoise`) and structural JSON diffing (`diffJson`) with configurable `floatEpsilon` and `ignoreKeys` |
| `replay.mjs` | Bounded-concurrency dual HTTP replay (`node:http`/`https`, `agent: false`), nearest-rank `p50`/`p95`/`p99` stats, and CI gate (`evaluateGate`) |
| `report.mjs` | Terminal CLI and PR-ready Markdown report formatters |
| `demo.mjs` | Self-contained local `v1` vs `v2` loopback servers with planted float drift, dropped schema field, and `80ms` slow-query tail regression |

---

## Quickstart

Requires Node.js (uses built-in `node:http`, `node:test`, and `node:assert/strict` with zero `npm install`).

```bash
# Run the self-contained v1 vs v2 regression demo
node demo.mjs

# Output a PR-ready Markdown report (add --fail-on-regression for CI exit code 1)
node demo.mjs --markdown

# Run the deterministic unit + live HTTP test suite (7 tests)
node --test shadowdiff.test.mjs