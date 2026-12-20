import http from "node:http";
import https from "node:https";
import { performance } from "node:perf_hooks";

import { diffJson } from "./diff.mjs";

export function percentile(samples, p) {
    if (!samples || samples.length === 0) return 0;
    const sorted = [...samples].sort((a, b) => a - b);
    const idx = Math.max(
        0,
        Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
    );
    return Number(sorted[idx].toFixed(2));
}

function summarizeLatency(samples) {
    if (samples.length === 0) {
        return { count: 0, p50: 0, p95: 0, p99: 0, max: 0 };
    }
    return {
        count: samples.length,
        p50: percentile(samples, 50),
        p95: percentile(samples, 95),
        p99: percentile(samples, 99),
        max: Number(Math.max(...samples).toFixed(2)),
    };
}

export function httpRequest(baseUrl, reqSpec, timeoutMs = 5000) {
    return new Promise((resolve) => {
        const target = new URL(reqSpec.path, baseUrl);
        const client = target.protocol === "https:" ? https : http;
        const method = (reqSpec.method ?? "GET").toUpperCase();
        const headers = { ...(reqSpec.headers ?? {}) };

        let payload = null;
        if (reqSpec.body !== undefined) {
            payload =
                typeof reqSpec.body === "string"
                    ? reqSpec.body
                    : JSON.stringify(reqSpec.body);
            if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
                headers["Content-Type"] = "application/json";
            }
            headers["Content-Length"] = String(Buffer.byteLength(payload, "utf8"));
        }

        const t0 = performance.now();
        const req = client.request(
            target,
            { method, headers, agent: false },
            (res) => {
                const chunks = [];
                res.on("data", (chunk) => chunks.push(chunk));
                res.on("end", () => {
                    const latencyMs = performance.now() - t0;
                    const body = Buffer.concat(chunks).toString("utf8");
                    const ctype = String(res.headers["content-type"] ?? "");
                    let json = undefined;
                    if (
                        body.length > 0 &&
                        (ctype.includes("json") || body.startsWith("{") || body.startsWith("["))
                    ) {
                        try {
                            json = JSON.parse(body);
                        } catch {
                            json = undefined;
                        }
                    }
                    resolve({
                        status: res.statusCode ?? 0,
                        body,
                        json,
                        latencyMs,
                        error: null,
                    });
                });
            }
        );

        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error(`Timeout after ${timeoutMs}ms`));
        });

        req.on("error", (err) => {
            resolve({
                status: 0,
                body: "",
                json: undefined,
                latencyMs: performance.now() - t0,
                error: err.message,
            });
        });

        if (payload !== null) {
            req.write(payload);
        }
        req.end();
    });
}

export async function replayTraffic(requests, options = {}) {
    const {
        v1Base,
        v2Base,
        concurrency = 4,
        timeoutMs = 5000,
        diffOptions = {},
    } = options;

    if (!v1Base || !v2Base) {
        throw new Error("replayTraffic requires both v1Base and v2Base URLs.");
    }

    const results = new Array(requests.length);
    let cursor = 0;

    async function worker() {
        while (cursor < requests.length) {
            const idx = cursor;
            cursor += 1;
            const spec = requests[idx];
            const route = spec.route ?? spec.path.split("?")[0];
            const [v1, v2] = await Promise.all([
                httpRequest(v1Base, spec, timeoutMs),
                httpRequest(v2Base, spec, timeoutMs),
            ]);

            let diffs = [];
            if (!v1.error && !v2.error) {
                if (v1.json !== undefined && v2.json !== undefined) {
                    diffs = diffJson(v1.json, v2.json, diffOptions);
                } else if (v1.body !== v2.body) {
                    diffs = [
                        {
                            path: "$body",
                            kind: "value_changed",
                            v1: v1.body.slice(0, 80),
                            v2: v2.body.slice(0, 80),
                        },
                    ];
                }
            }

            results[idx] = {
                id: spec.id ?? `REQ-${idx + 1}`,
                method: (spec.method ?? "GET").toUpperCase(),
                path: spec.path,
                route,
                v1Status: v1.status,
                v2Status: v2.status,
                v1Error: v1.error,
                v2Error: v2.error,
                v1LatencyMs: Number(v1.latencyMs.toFixed(2)),
                v2LatencyMs: Number(v2.latencyMs.toFixed(2)),
                diffs,
            };
        }
    }

    const workerCount = Math.min(Math.max(1, concurrency), requests.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    const v1All = [];
    const v2All = [];
    const byRoute = new Map();
    let statusMismatches = 0;
    let transportErrors = 0;
    let bodyDiffCount = 0;
    let totalFieldDiffs = 0;

    for (const r of results) {
        if (r.v1Error || r.v2Error) transportErrors += 1;
        if (r.v1Status !== r.v2Status) statusMismatches += 1;
        if (r.diffs.length > 0) {
            bodyDiffCount += 1;
            totalFieldDiffs += r.diffs.length;
        }

        v1All.push(r.v1LatencyMs);
        v2All.push(r.v2LatencyMs);

        if (!byRoute.has(r.route)) {
            byRoute.set(r.route, { v1: [], v2: [], diffs: 0, statusMismatches: 0 });
        }
        const bucket = byRoute.get(r.route);
        bucket.v1.push(r.v1LatencyMs);
        bucket.v2.push(r.v2LatencyMs);
        if (r.diffs.length > 0) bucket.diffs += 1;
        if (r.v1Status !== r.v2Status) bucket.statusMismatches += 1;
    }

    const routes = [...byRoute.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([route, b]) => {
            const v1Stats = summarizeLatency(b.v1);
            const v2Stats = summarizeLatency(b.v2);
            const p95DeltaMs = Number((v2Stats.p95 - v1Stats.p95).toFixed(2));
            const p95Ratio =
                v1Stats.p95 > 0 ? Number((v2Stats.p95 / v1Stats.p95).toFixed(2)) : 0;
            return {
                route,
                count: b.v1.length,
                diffs: b.diffs,
                statusMismatches: b.statusMismatches,
                v1: v1Stats,
                v2: v2Stats,
                p95DeltaMs,
                p95Ratio,
            };
        });

    return {
        totalRequests: results.length,
        statusMismatches,
        transportErrors,
        bodyDiffCount,
        totalFieldDiffs,
        overall: {
            v1: summarizeLatency(v1All),
            v2: summarizeLatency(v2All),
        },
        routes,
        results,
    };
}

export function evaluateGate(report, thresholds = {}) {
    const {
        maxStatusMismatches = 0,
        maxErrors = 0,
        maxBodyDiffs = 0,
        maxP95DeltaMs = 25,
        maxP95Ratio = 1.5,
    } = thresholds;

    const failures = [];
    if (report.transportErrors > maxErrors) {
        failures.push({
            type: "transport_error",
            message: `${report.transportErrors} transport error(s) (max ${maxErrors}).`,
        });
    }
    if (report.statusMismatches > maxStatusMismatches) {
        failures.push({
            type: "status_mismatch",
            message: `${report.statusMismatches} status mismatch(es) (max ${maxStatusMismatches}).`,
        });
    }
    if (report.bodyDiffCount > maxBodyDiffs) {
        failures.push({
            type: "body_diff",
            message: `${report.bodyDiffCount} request(s) with semantic JSON diffs (max ${maxBodyDiffs}).`,
        });
    }
    for (const route of report.routes) {
        if (route.p95DeltaMs > maxP95DeltaMs && route.p95Ratio > maxP95Ratio) {
            failures.push({
                type: "route_p95_regression",
                route: route.route,
                message: `${route.route} p95 regressed ${route.v1.p95}ms -> ${route.v2.p95}ms (+${route.p95DeltaMs}ms, ${route.p95Ratio}x).`,
            });
        }
    }

    return { passed: failures.length === 0, failures };
}