import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createDemoServers, DEMO_REQUESTS } from "./demo.mjs";
import { diffJson, maskNoise } from "./diff.mjs";
import { evaluateGate, percentile, replayTraffic } from "./replay.mjs";
import { formatCliReport, formatMarkdownReport } from "./report.mjs";

describe("ShadowDiff masking and structural diffing", () => {
    it("maskNoise masks timestamps, UUIDs, ID keys, hex tokens, and ignoreKeys", () => {
        const out = maskNoise(
            {
                timestamp: 1766250000,
                iso: "2026-12-20T16:45:12.123Z",
                uid: "550e8400-e29b-41d4-a716-446655440000",
                request_id: "req-abc-123",
                token: "a3f190c8e7b24d6f8901ab23cd45ef67",
                region: "ap-south-1",
                stable: "ok",
            },
            { ignoreKeys: ["region"] }
        );

        assert.deepEqual(out, {
            iso: "<ISO_TIMESTAMP>",
            region: "<IGNORED>",
            request_id: "<DYNAMIC_ID>",
            stable: "ok",
            timestamp: "<TIMESTAMP>",
            token: "<HEX_TOKEN>",
            uid: "<UUID>",
        });
    });

    it("diffJson returns empty when only dynamic noise differs", () => {
        const v1 = {
            ok: true,
            request_id: "r1",
            trace_id: "550e8400-e29b-41d4-a716-446655440000",
            timestamp: "2026-12-20T10:00:00Z",
        };
        const v2 = {
            ok: true,
            request_id: "r2",
            trace_id: "11111111-2222-3333-4444-555555555555",
            timestamp: "2026-12-20T10:00:05.500Z",
        };
        assert.deepEqual(diffJson(v1, v2), []);
    });

    it("diffJson respects floatEpsilon for numeric drift", () => {
        assert.deepEqual(
            diffJson({ total: 100.0002 }, { total: 100.0 }, { floatEpsilon: 0.001 }),
            []
        );
        const diffs = diffJson({ total: 110.0 }, { total: 110.5 });
        assert.equal(diffs.length, 1);
        assert.equal(diffs[0].path, "$.total");
        assert.equal(diffs[0].kind, "value_changed");
        assert.equal(diffs[0].delta, 0.5);
    });

    it("diffJson catches missing keys, added keys, type changes, and array lengths", () => {
        const diffs = diffJson(
            { dropped: 1, kind: "10", arr: [1, 2], nested: { ok: true } },
            { added: 2, kind: 10, arr: [1], nested: null }
        );
        const byPath = new Map(diffs.map((d) => [d.path, d.kind]));
        assert.equal(byPath.get("$.dropped"), "missing_in_v2");
        assert.equal(byPath.get("$.added"), "added_in_v2");
        assert.equal(byPath.get("$.kind"), "type_changed");
        assert.equal(byPath.get("$.arr"), "length_mismatch");
        assert.equal(byPath.get("$.nested"), "type_changed");
    });
});

describe("ShadowDiff replay stats, CI gate, and end-to-end loopback test", () => {
    it("percentile calculates exact nearest-rank values and handles empty arrays", () => {
        assert.equal(percentile([], 95), 0);
        const nums = Array.from({ length: 100 }, (_, i) => i + 1);
        assert.equal(percentile(nums, 50), 50);
        assert.equal(percentile(nums, 95), 95);
        assert.equal(percentile(nums, 99), 99);
    });

    it("evaluateGate passes clean reports and flags all regression classes", () => {
        const clean = {
            statusMismatches: 0,
            transportErrors: 0,
            bodyDiffCount: 0,
            routes: [{ route: "/ok", v1: { p95: 4 }, v2: { p95: 6 }, p95DeltaMs: 2, p95Ratio: 1.5 }],
        };
        assert.equal(evaluateGate(clean).passed, true);

        const bad = {
            statusMismatches: 1,
            transportErrors: 1,
            bodyDiffCount: 2,
            routes: [{ route: "/slow", v1: { p95: 5 }, v2: { p95: 85 }, p95DeltaMs: 80, p95Ratio: 17 }],
        };
        const gate = evaluateGate(bad);
        assert.equal(gate.passed, false);
        const types = gate.failures.map((f) => f.type).sort();
        assert.deepEqual(types, [
            "body_diff",
            "route_p95_regression",
            "status_mismatch",
            "transport_error",
        ]);
    });

    it("detects planted v2 float, schema, and latency regressions over live HTTP", async () => {
        const env = await createDemoServers();
        try {
            const report = await replayTraffic(DEMO_REQUESTS, {
                v1Base: env.v1Base,
                v2Base: env.v2Base,
                concurrency: 4,
            });
            const gate = evaluateGate(report);

            assert.equal(report.totalRequests, 12);
            assert.equal(report.transportErrors, 0);
            assert.equal(report.statusMismatches, 0);
            assert.equal(report.bodyDiffCount, 4);

            const byRoute = new Map(report.routes.map((r) => [r.route, r]));
            assert.equal(byRoute.get("/api/health").diffs, 0);
            assert.equal(byRoute.get("/api/quote").diffs, 2);
            assert.equal(byRoute.get("/api/order/:id").diffs, 2);
            assert.equal(byRoute.get("/api/search").diffs, 0);

            assert.equal(gate.passed, false);
            assert.ok(gate.failures.some((f) => f.type === "body_diff"));
            assert.ok(
                gate.failures.some(
                    (f) => f.type === "route_p95_regression" && f.route === "/api/search"
                )
            );

            assert.ok(formatCliReport(report, gate).includes("VERDICT: FAIL"));
            assert.ok(formatMarkdownReport(report, gate).includes("## ShadowDiff Report — FAIL"));
        } finally {
            await env.close();
        }
    });
});