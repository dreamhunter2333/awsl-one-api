import { OpenAPIRoute } from "chanfana";
import type { Context } from "hono";
import { z } from "zod";
import { adminOperation, adminResponses, badRequest, validationError } from "../model";
import { logs, report, type UsageReport, type UsageLogs } from "../usage";

const period = z.object({ days: z.enum(["1", "7", "30"]).optional().describe("UTC window in days, defaults to 7") });
const field = z.string().min(1).max(512).optional();
const filters = period.extend({
    channel: field, model: field, token: field.describe("Stable token ID"),
    status: z.enum(["pending", "settled", "estimated"]).optional(),
    bucket: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/).optional().describe("UTC bucket within the window, YYYY-MM-DDTHH for 1 day, YYYY-MM-DD otherwise"),
    page: z.string().regex(/^[1-9]\d{0,5}$/).optional(),
});

function windowFor(days = "7") {
    const hourly = days === "1";
    const step = hourly ? 3600000 : 86400000;
    const size = hourly ? 24 : Number(days);
    const end = (Math.floor(Date.now() / step) + 1) * step;
    const start = end - size * step;
    const labels = Array.from({ length: size }, (_, i) =>
        new Date(start + i * step).toISOString().slice(0, hourly ? 13 : 10));
    return { labels, end: new Date(end).toISOString() };
}

const tokenFields = ["prompt_tokens", "completion_tokens", "cached_tokens", "cache_write_tokens",
    "image_input_tokens", "image_output_tokens", "image_cached_tokens"];
const tokenCount = tokenFields.map(key => `coalesce(json_extract(usage, '$.${key}'), 0)`).join(" + ");

export class UsageEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation, summary: "Billing trends and top costs by channel and model (UTC)",
        request: { query: period },
        responses: { ...adminResponses({ data: report }), 400: validationError },
    };

    async handle(c: Context<HonoCustomType>) {
        const { query } = await this.getValidatedData<typeof this.schema>();
        const { labels, end } = windowFor(query.days);
        const ranking = (column: "channel" | "model") => `
            SELECT '${column}' AS kind, label, cost, count, NULL, NULL, NULL FROM (
                SELECT ${column} AS label, SUM(cost) AS cost, COUNT(*) AS count FROM events
                GROUP BY ${column} ORDER BY cost DESC, count DESC, label LIMIT 5
            )`;
        type Row = UsageReport["series"][number] & { kind: string };
        const { results } = await c.env.DB.prepare(`
            WITH events AS MATERIALIZED (
                SELECT substr(occurred_at, 1, ?) AS label, channel, model, cost, estimated,
                    settled_at IS NULL AS pending, CASE WHEN json_valid(usage) THEN
                        coalesce(json_extract(usage, '$.total_tokens'), ${tokenCount}) ELSE 0 END AS tokens
                FROM billing_event WHERE occurred_at >= ? AND occurred_at < ?
            )
            SELECT 'time' AS kind, label, SUM(cost) AS cost, COUNT(*) AS count,
                SUM(tokens) AS tokens, SUM(estimated) AS estimated, SUM(pending) AS pending
            FROM events GROUP BY label
            UNION ALL ${ranking("channel")}
            UNION ALL ${ranking("model")}
        `).bind(labels[0].length, labels[0], end).all<Row>();
        const data: UsageReport = {
            series: labels.map(label => ({ label, cost: 0, count: 0, tokens: 0, estimated: 0, pending: 0 })),
            channels: [], models: [],
        };
        for (const { kind, label, cost, count, ...metrics } of results) {
            if (kind === "time") data.series[labels.indexOf(label)] = { label, cost, count, ...metrics };
            else (kind === "model" ? data.models : data.channels).push({ label, cost, count });
        }
        return { success: true, data };
    }
}

export class UsageLogEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation, summary: "Search billing events without disclosing API keys",
        request: { query: filters },
        responses: { ...adminResponses({ data: logs }), 400: badRequest },
    };

    async handle(c: Context<HonoCustomType>) {
        const { query } = await this.getValidatedData<typeof this.schema>();
        const { labels, end } = windowFor(query.days);
        const { bucket, status } = query;
        const index = bucket ? labels.indexOf(bucket) : 0;
        if (index < 0) return c.text("Time bucket outside selected period", 400);
        const args = [labels[index], bucket ? labels[index + 1] ?? end : end];
        const where = ["occurred_at >= ?", "occurred_at < ?"];
        for (const [column, value] of Object.entries({ channel: query.channel, model: query.model, token_id: query.token })) {
            if (!value) continue;
            where.push(column + " = ?");
            args.push(value);
        }
        if (status === "estimated") where.push("estimated = 1");
        if (status === "pending") where.push("settled_at IS NULL");
        if (status === "settled") where.push("settled_at IS NOT NULL");
        const condition = where.join(" AND ");
        const pageSize = 20;
        type Row = Omit<UsageLogs["items"][number], "usage" | "metrics"> & { usage: string | null; count: number; total: number };
        const { results } = await c.env.DB.prepare(`
            WITH page AS (
                SELECT * FROM billing_event WHERE ${condition} ORDER BY occurred_at DESC, id DESC LIMIT ? OFFSET ?
            ), totals AS (
                SELECT COUNT(*) AS count, COALESCE(SUM(cost), 0) AS total FROM billing_event WHERE ${condition}
            )
            SELECT totals.*, page.id, page.token_id, page.channel, page.model, page.cost,
                page.estimated, page.occurred_at, page.settled_at,
                CASE WHEN json_valid(page.usage) THEN page.usage END AS usage,
                CASE WHEN json_valid(t.value) THEN json_extract(t.value, '$.name') END AS name
            FROM totals LEFT JOIN page ON 1 LEFT JOIN api_token t ON page.token_id = t.billing_id
            ORDER BY page.occurred_at DESC, page.id DESC
        `).bind(...args, pageSize, (Number(query.page ?? 1) - 1) * pageSize, ...args).all<Row>();
        const { count, total } = results[0];
        const items = results.filter(row => row.id).map(({ count, total, usage, ...event }) => {
            const { _metrics, ...tokens } = usage ? JSON.parse(usage) ?? {} : {};
            return { ...event, metrics: _metrics ?? null, usage: Object.keys(tokens).length ? tokens : null };
        });
        return { success: true, data: { count, cost: total, pageSize, items } };
    }
}
