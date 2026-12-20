export function formatCliReport(report, gate) {
    const lines = [
        `ShadowDiff v0.1 | ${report.totalRequests} shadowed requests`,
        "-".repeat(78),
        `Status mismatches : ${report.statusMismatches}`,
        `Transport errors  : ${report.transportErrors}`,
        `Body diffs        : ${report.bodyDiffCount} req(s) (${report.totalFieldDiffs} field diff(s))`,
        `Overall p95       : v1 ${report.overall.v1.p95}ms -> v2 ${report.overall.v2.p95}ms`,
        "",
        `${"ROUTE".padEnd(20)} ${"N".padStart(3)} ${"DIFF".padStart(5)} ${"V1_P95".padStart(8)} ${"V2_P95".padStart(8)} ${"DELTA".padStart(9)} ${"RATIO".padStart(7)}`,
        "-".repeat(78),
    ];

    for (const r of report.routes) {
        const sign = r.p95DeltaMs >= 0 ? "+" : "";
        lines.push(
            `${r.route.padEnd(20)} ` +
            `${String(r.count).padStart(3)} ` +
            `${String(r.diffs).padStart(5)} ` +
            `${`${r.v1.p95}ms`.padStart(8)} ` +
            `${`${r.v2.p95}ms`.padStart(8)} ` +
            `${`${sign}${r.p95DeltaMs}ms`.padStart(9)} ` +
            `${`${r.p95Ratio}x`.padStart(7)}`
        );
    }

    const diffReqs = report.results.filter((r) => r.diffs.length > 0);
    if (diffReqs.length > 0) {
        lines.push("", "Semantic diffs (after noise masking):");
        for (const r of diffReqs) {
            for (const d of r.diffs) {
                const extra = d.delta !== undefined ? ` (delta=${d.delta})` : "";
                lines.push(
                    `  [${r.id}] ${r.method} ${r.path} -> ${d.path} [${d.kind}]: ` +
                    `${JSON.stringify(d.v1)} -> ${JSON.stringify(d.v2)}${extra}`
                );
            }
        }
    }

    lines.push("", `VERDICT: ${gate.passed ? "PASS" : "FAIL"}`);
    for (const f of gate.failures) {
        lines.push(`  - [${f.type}] ${f.message}`);
    }
    return lines.join("\n");
}

export function formatMarkdownReport(report, gate) {
    const lines = [
        `## ShadowDiff Report — ${gate.passed ? "PASS" : "FAIL"}`,
        "",
        `- **Requests replayed:** ${report.totalRequests}`,
        `- **Status mismatches:** ${report.statusMismatches}`,
        `- **Semantic body diffs:** ${report.bodyDiffCount} request(s) (${report.totalFieldDiffs} field diff(s))`,
        `- **Overall p95:** \`${report.overall.v1.p95}ms\` → \`${report.overall.v2.p95}ms\``,
        "",
        "| Route | N | Diffs | v1 p95 | v2 p95 | Delta | Ratio |",
        "| :--- | :---: | :---: | :---: | :---: | :---: | :---: |",
    ];

    for (const r of report.routes) {
        const sign = r.p95DeltaMs >= 0 ? "+" : "";
        lines.push(
            `| \`${r.route}\` | ${r.count} | ${r.diffs} | ${r.v1.p95}ms | ${r.v2.p95}ms | ${sign}${r.p95DeltaMs}ms | ${r.p95Ratio}x |`
        );
    }

    if (gate.failures.length > 0) {
        lines.push("", "### Gate Failures");
        for (const f of gate.failures) {
            lines.push(`- **\`${f.type}\`**: ${f.message}`);
        }
    }

    return lines.join("\n");
}