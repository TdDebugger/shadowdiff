import { randomUUID } from "node:crypto";
import http from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { replayTraffic, evaluateGate } from "./replay.mjs";
import { formatCliReport, formatMarkdownReport } from "./report.mjs";

export const DEMO_REQUESTS = [
    { id: "R-01", method: "GET", path: "/api/health" },
    { id: "R-02", method: "GET", path: "/api/health" },
    { id: "R-03", method: "GET", path: "/api/health" },
    { id: "R-04", method: "POST", path: "/api/quote", body: { subtotal: 100 } },
    { id: "R-05", method: "POST", path: "/api/quote", body: { subtotal: 200 } },
    { id: "R-06", method: "GET", path: "/api/order/101", route: "/api/order/:id" },
    { id: "R-07", method: "GET", path: "/api/order/102", route: "/api/order/:id" },
    { id: "R-08", method: "GET", path: "/api/search?q=widgets", route: "/api/search" },
    { id: "R-09", method: "GET", path: "/api/search?q=cache", route: "/api/search" },
    { id: "R-10", method: "GET", path: "/api/search?q=proxy", route: "/api/search" },
    { id: "R-11", method: "GET", path: "/api/search?q=diff", route: "/api/search" },
    { id: "R-12", method: "GET", path: "/api/search?q=trace", route: "/api/search" },
];

function sendJson(res, status, body) {
    const raw = JSON.stringify(body);
    res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(raw, "utf8")),
    });
    res.end(raw);
}

function readJsonBody(req) {
    return new Promise((resolveBody) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            if (chunks.length === 0) return resolveBody({});
            try {
                resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
                resolveBody({});
            }
        });
    });
}

function makeServer(version) {
    return http.createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const envelope = {
            request_id: `req-${version}-${randomUUID().slice(0, 8)}`,
            trace_id: randomUUID(),
            timestamp: new Date().toISOString(),
        };

        if (url.pathname === "/api/health") {
            return sendJson(res, 200, { status: "ok", channel: "stable", ...envelope });
        }

        if (url.pathname === "/api/quote" && req.method === "POST") {
            const body = await readJsonBody(req);
            const subtotal = Number(body.subtotal ?? 0);
            // Planted v2 bug: subtle +0.50 rounding/offset drift
            const total =
                version === "v2"
                    ? Number((subtotal * 1.1 + 0.5).toFixed(2))
                    : Number((subtotal * 1.1).toFixed(2));
            return sendJson(res, 200, { subtotal, total, ...envelope });
        }

        if (url.pathname.startsWith("/api/order/")) {
            const id = Number(url.pathname.split("/").pop());
            const order = {
                order_id: id,
                items: [{ sku: "A1", qty: 2 }],
                ...envelope,
            };
            // Planted v2 bug: dropped `currency` field
            if (version === "v1") order.currency = "USD";
            return sendJson(res, 200, order);
        }

        if (url.pathname === "/api/search") {
            const q = url.searchParams.get("q") ?? "";
            // Planted v2 bug: 80ms slow-query tail-latency regression
            if (version === "v2") {
                await new Promise((r) => setTimeout(r, 80));
            }
            return sendJson(res, 200, { query: q, hits: 3, ...envelope });
        }

        return sendJson(res, 404, { error: "not_found", ...envelope });
    });
}

async function listenLocal(server) {
    await new Promise((res) => server.listen(0, "127.0.0.1", res));
    const { port } = server.address();
    return `http://127.0.0.1:${port}`;
}

async function closeServer(server) {
    server.closeAllConnections?.();
    await new Promise((res) => server.close(res));
}

export async function createDemoServers() {
    const v1 = makeServer("v1");
    const v2 = makeServer("v2");
    const [v1Base, v2Base] = await Promise.all([listenLocal(v1), listenLocal(v2)]);
    return {
        v1Base,
        v2Base,
        async close() {
            await Promise.all([closeServer(v1), closeServer(v2)]);
        },
    };
}

async function main() {
    const args = process.argv.slice(2);
    const env = await createDemoServers();
    try {
        const report = await replayTraffic(DEMO_REQUESTS, {
            v1Base: env.v1Base,
            v2Base: env.v2Base,
            concurrency: 4,
        });
        const gate = evaluateGate(report);

        if (args.includes("--json")) {
            console.log(JSON.stringify({ report, gate }, null, 2));
        } else if (args.includes("--markdown")) {
            console.log(formatMarkdownReport(report, gate));
        } else {
            console.log(formatCliReport(report, gate));
        }

        if (args.includes("--fail-on-regression") && !gate.passed) {
            process.exitCode = 1;
        }
    } finally {
        await env.close();
    }
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
    main();
}