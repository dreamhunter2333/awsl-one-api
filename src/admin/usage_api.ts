import { OpenAPIRoute } from "chanfana";
import type { Context } from "hono";
import { z } from "zod";
import { adminOperation, adminResponses, badRequest, validationError } from "../model";
import { logs, report, trends, options, type UsageReport, type UsageLogs, type UsageTrends } from "../usage";

const period = z.object({ days: z.enum(["1", "7", "30"]).optional().describe("UTC window in days, defaults to 7") });
const field = z.string().min(1).max(512).optional();
const scope = period.extend({
    channel: field, model: field, token: field.describe("Stable token ID"),
    status: z.enum(["pending", "settled", "estimated"]).optional(),
});
const filters = scope.extend({
    bucket: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/).optional().describe("UTC bucket within the window, YYYY-MM-DDTHH for 1 day, YYYY-MM-DD otherwise"),
    page: z.string().regex(/^[1-9]\d{0,5}$/).optional(),
});

function windowFor(days = "7") {
    const hourly = days === "1";
    const step = hourly ? 3600000 : 86400000;
    const size = hourly ? 24 : Number(days);
    const end = (Math.floor(Date.now() / step) + 1) * step;
    const start = end - size * step;
    const label = (time: number) => new Date(time).toISOString().slice(0, hourly ? 13 : 10);
    const labels = Array.from({ length: size }, (_, i) => label(start + i * step));
    return { labels, end: label(end) };
}

const tokenFields = ["prompt_tokens", "completion_tokens", "cached_tokens", "cache_write_tokens",
    "image_input_tokens", "image_output_tokens", "image_cached_tokens"];
const tokenCount = tokenFields.map(key => `coalesce(json_extract(usage, '$.${key}'), 0)`).join(" + ");

const totalTokens = `CASE WHEN json_valid(usage) THEN coalesce(json_extract(usage, '$.total_tokens'), ${tokenCount}) ELSE 0 END`;

function selectEvents(query: z.infer<typeof scope>, start: string, end: string) {
    const { status } = query;
    const hourly = start.length === 13;
    const label = hourly ? "replace(substr(occurred_at, 1, 13), ' ', 'T')" : "substr(occurred_at, 1, 10)";
    const args = [start.replace("T", " "), end];
    const where = ["occurred_at >= ?", "occurred_at < ?"];
    if (hourly) {
        // Keep the indexed range above, then compare SQLite and ISO timestamps in the same format.
        where.push(`${label} >= ? AND ${label} < ?`);
        args.push(start, end);
    }
    for (const [column, value] of Object.entries({ channel: query.channel, model: query.model, token_id: query.token })) {
        if (!value) continue;
        where.push(column + " = ?");
        args.push(value);
    }
    if (status === "estimated") where.push("estimated = 1");
    if (status === "pending") where.push("settled_at IS NULL");
    if (status === "settled") where.push("settled_at IS NOT NULL");
    return { args, condition: where.join(" AND "), label };
}

export class UsageEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation, summary: "Billing trends and top costs by channel and model (UTC)",
        request: { query: period },
        responses: { ...adminResponses({ data: report }), 400: validationError },
    };

    async handle(c: Context<HonoCustomType>) {
        const { query } = await this.getValidatedData<typeof this.schema>();
        const { labels, end } = windowFor(query.days);
        const { condition, args, label } = selectEvents(query, labels[0], end);
        const ranking = (column: "channel" | "model") => `
            SELECT '${column}' AS kind, label, cost, count, NULL, NULL, NULL FROM (
                SELECT ${column} AS label, SUM(cost) AS cost, COUNT(*) AS count FROM events
                GROUP BY ${column} ORDER BY cost DESC, count DESC, label LIMIT 5
            )`;
        type Row = UsageReport["series"][number] & { kind: string };
        const { results } = await c.env.DB.prepare(`
            WITH events AS MATERIALIZED (
                SELECT ${label} AS label, channel, model, cost, estimated,
                    settled_at IS NULL AS pending, ${totalTokens} AS tokens
                FROM billing_event WHERE ${condition}
            )
            SELECT 'time' AS kind, label, SUM(cost) AS cost, COUNT(*) AS count,
                SUM(tokens) AS tokens, SUM(estimated) AS estimated, SUM(pending) AS pending
            FROM events GROUP BY label
            UNION ALL ${ranking("channel")}
            UNION ALL ${ranking("model")}
        `).bind(...args).all<Row>();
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
        const index = query.bucket ? labels.indexOf(query.bucket) : 0;
        if (index < 0) return c.text("Time bucket outside selected period", 400);
        const { condition, args } = selectEvents(query, labels[index], query.bucket ? labels[index + 1] ?? end : end);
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

export class UsageTrendsEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation, summary: "Filtered billing totals and mean per-request metrics by UTC day or hour",
        description: "Each metric averages only records reporting that metric. Missing measurements are null.",
        request: { query: scope },
        responses: { ...adminResponses({ data: trends }), 400: validationError },
    };

    async handle(c: Context<HonoCustomType>) {
        const { query } = await this.getValidatedData<typeof this.schema>();
        const { labels, end } = windowFor(query.days);
        const { condition, args, label } = selectEvents(query, labels[0], end);
        const fields = ["duration_ms", "first_token_ms", "tokens_per_second", "cache_hit_percent", "routing_ms", "headers_ms"];
        const measurements = fields.map(key =>
            `CASE WHEN json_valid(usage) THEN json_extract(usage, '$._metrics.${key}') END AS ${key}`);
        const averages = fields.map(key => `AVG(${key}) AS ${key}`);
        const totals = `COUNT(*) AS count, COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(tokens), 0) AS tokens, ${averages.join(", ")}`;
        type Row = UsageTrends["summary"] & { label: string | null };
        const { results } = await c.env.DB.prepare(`
            WITH events AS MATERIALIZED (
                SELECT ${label} AS label, cost, ${totalTokens} AS tokens, ${measurements.join(", ")}
                FROM billing_event WHERE ${condition}
            )
            SELECT NULL AS label, ${totals} FROM events
            UNION ALL SELECT label, ${totals} FROM events GROUP BY label
            ORDER BY label
        `).bind(...args).all<Row>();
        const [{ label: _, ...summary }, ...rows] = results;
        const byTime = new Map(rows.map(row => [row.label, row]));
        const series = labels.map(label => ({
            count: 0, cost: 0, tokens: 0, duration_ms: null, first_token_ms: null,
            tokens_per_second: null, cache_hit_percent: null, routing_ms: null, headers_ms: null,
            ...byTime.get(label), label,
        }));
        return { success: true, data: { summary, series } };
    }
}

export class UsageOptionsEndpoint extends OpenAPIRoute {
    schema = {
        ...adminOperation, summary: "List token IDs, channel keys and models with billing events in the selected period",
        request: { query: period },
        responses: { ...adminResponses({ data: options }), 400: validationError },
    };

    async handle(c: Context<HonoCustomType>) {
        const { query } = await this.getValidatedData<typeof this.schema>();
        const { labels, end } = windowFor(query.days);
        const { condition, args } = selectEvents(query, labels[0], end);
        const { results } = await c.env.DB.prepare(`
            WITH events AS MATERIALIZED (
                SELECT DISTINCT token_id, channel, model FROM billing_event WHERE ${condition}
            )
            SELECT 'token' AS kind, token_id AS id,
                CASE WHEN json_valid(t.value) THEN json_extract(t.value, '$.name') END AS name
            FROM (SELECT DISTINCT token_id FROM events) LEFT JOIN api_token t ON t.billing_id = token_id
            UNION ALL SELECT DISTINCT 'channel', channel, NULL FROM events
            UNION ALL SELECT DISTINCT 'model', model, NULL FROM events
            ORDER BY name, id
        `).bind(...args).all<{ kind: string; id: string; name: string | null }>();
        const data = {
            tokens: results.filter(row => row.kind === "token").map(({ id, name }) => ({ id, name })),
            channels: results.filter(row => row.kind === "channel").map(row => row.id),
            models: results.filter(row => row.kind === "model").map(row => row.id),
        };
        return { success: true, data };
    }
}
